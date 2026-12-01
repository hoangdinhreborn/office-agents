"""
DPO (Direct Preference Optimization) Training Script for Human-Corrected Feedback Pairs.

Consumes real pairwise preference data (prompt, chosen, rejected) exported from SQLite
RLFeedbackRecord rows, rejects empty datasets with non-zero exit code, logs real metrics
to metrics.jsonl, and writes manifest.json alongside the trained LoRA adapter.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import sys
from typing import Any, Dict, List, Optional

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from _common import (
    build_bnb_config,
    configure_checkpoint_gradients,
    load_jsonl,
    load_yaml_config,
    make_metrics_callback,
    resolve_repo_path,
    sha256_records,
    utc_now_iso,
    write_manifest,
)


def load_dpo_pairs(dataset_path: str | Path) -> List[Dict[str, str]]:
    pairs: List[Dict[str, str]] = []
    for row in load_jsonl(dataset_path):
        prompt = str(row.get("prompt") or "").strip()
        chosen = str(row.get("chosen") or "").strip()
        rejected = str(row.get("rejected") or "").strip()
        if not prompt or not chosen or not rejected or chosen == rejected:
            continue
        pairs.append({"prompt": prompt, "chosen": chosen, "rejected": rejected})
    return pairs


def run_dpo_training(
    config_path: str,
    dataset_override: Optional[str] = None,
    base_model_override: Optional[str] = None,
    output_dir_override: Optional[str] = None,
    epochs_override: Optional[int] = None,
    resume_adapter: Optional[str] = None,
) -> Path:
    cfg = load_yaml_config(config_path)
    model_cfg = cfg.get("model", {})
    lora_cfg = cfg.get("lora", {})
    dpo_cfg = cfg.get("dpo", {})
    ds_cfg = cfg.get("datasets", {})

    base_model_name = base_model_override or model_cfg["base_model_name"]
    dataset_path = resolve_repo_path(dataset_override or ds_cfg.get("dpo_file", "./training/datasets/dpo_train.jsonl"))
    output_dir = resolve_repo_path(output_dir_override or dpo_cfg.get("output_dir", "./training/outputs/dpo_run"))
    num_train_epochs = epochs_override if epochs_override is not None else int(dpo_cfg.get("num_train_epochs", 2))
    profile = str(cfg.get("profile", "local-6gb"))

    pairs = load_dpo_pairs(dataset_path)
    if not pairs:
        print(
            f"LỖI: Không có cặp dữ liệu DPO hợp lệ trong '{dataset_path}' (cần ít nhất 1 cặp có chosen != rejected).",
            file=sys.stderr,
        )
        sys.exit(2)

    eval_records = load_jsonl(ds_cfg.get("eval_file", "./training/datasets/eval_heldout.jsonl"))
    dataset_hash = sha256_records(pairs)

    try:
        import torch
        from datasets import Dataset
        from peft import LoraConfig, PeftModel
        from transformers import AutoModelForCausalLM, AutoTokenizer
        from trl import DPOConfig, DPOTrainer
    except ImportError as exc:
        print(
            f"LỖI: Thiếu thư viện huấn luyện ({exc}). Hãy cài đặt trên máy có GPU: pip install -r training/requirements.txt",
            file=sys.stderr,
        )
        sys.exit(2)

    if not torch.cuda.is_available():
        print(
            "LỖI: Không phát hiện GPU CUDA khả dụng để chạy DPO QLoRA. "
            "Hãy chạy trên máy host có RTX GPU hoặc dùng training/notebooks/train_rl_cloud.ipynb.",
            file=sys.stderr,
        )
        sys.exit(2)

    output_dir.mkdir(parents=True, exist_ok=True)
    metrics_path = output_dir / "metrics.jsonl"
    adapter_dir = output_dir / "adapter"

    write_manifest(output_dir, {
        "method": "dpo",
        "profile": profile,
        "config_path": str(config_path),
        "base_model": base_model_name,
        "resume_adapter": str(resume_adapter) if resume_adapter else None,
        "dataset_path": str(dataset_path),
        "dataset_sha256": dataset_hash,
        "train_samples": len(pairs),
        "eval_samples": len(eval_records),
        "metrics_path": str(metrics_path),
        "status": "running",
        "started_at": utc_now_iso(),
    })

    train_dataset = Dataset.from_list(pairs)
    bnb_config = build_bnb_config(model_cfg)
    use_bf16 = str(model_cfg.get("torch_dtype", "float16")).lower() == "bfloat16" and torch.cuda.is_bf16_supported()

    tokenizer = AutoTokenizer.from_pretrained(base_model_name)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    model = AutoModelForCausalLM.from_pretrained(
        base_model_name,
        quantization_config=bnb_config,
        device_map="auto",
    )
    gradient_checkpointing = bool(model_cfg.get("gradient_checkpointing", True))
    if gradient_checkpointing:
        model.config.use_cache = False

    peft_config = None
    if resume_adapter:
        adapter_path = resolve_repo_path(resume_adapter)
        if not adapter_path.exists():
            print(f"LỖI: Không tìm thấy adapter để tiếp tục: {adapter_path}", file=sys.stderr)
            sys.exit(2)
        model = PeftModel.from_pretrained(model, str(adapter_path), is_trainable=True)
    else:
        peft_config = LoraConfig(
            r=int(lora_cfg.get("r", 8)),
            lora_alpha=int(lora_cfg.get("lora_alpha", 16)),
            target_modules=list(lora_cfg.get("target_modules", ["q_proj", "k_proj", "v_proj", "o_proj"])),
            lora_dropout=float(lora_cfg.get("lora_dropout", 0.05)),
            bias="none",
            task_type="CAUSAL_LM",
        )

    training_args = DPOConfig(
        output_dir=str(output_dir / "checkpoints"),
        beta=float(dpo_cfg.get("beta", 0.1)),
        max_length=int(dpo_cfg.get("max_length", 1024)),
        max_prompt_length=int(dpo_cfg.get("max_prompt_length", 512)),
        learning_rate=float(dpo_cfg.get("learning_rate", 5.0e-5)),
        weight_decay=float(dpo_cfg.get("weight_decay", 0.01)),
        warmup_ratio=float(dpo_cfg.get("warmup_ratio", 0.1)),
        lr_scheduler_type=str(dpo_cfg.get("lr_scheduler_type", "cosine")),
        optim=str(dpo_cfg.get("optim", "paged_adamw_8bit")),
        per_device_train_batch_size=int(dpo_cfg.get("per_device_train_batch_size", 1)),
        gradient_accumulation_steps=int(dpo_cfg.get("gradient_accumulation_steps", 4)),
        num_train_epochs=num_train_epochs,
        logging_steps=int(dpo_cfg.get("logging_steps", 1)),
        save_strategy=str(dpo_cfg.get("save_strategy", "epoch")),
        seed=int(dpo_cfg.get("seed", 42)),
        gradient_checkpointing=gradient_checkpointing,
        gradient_checkpointing_kwargs={"use_reentrant": False} if gradient_checkpointing else None,
        bf16=use_bf16,
        fp16=not use_bf16,
        report_to=[],
    )

    trainer = DPOTrainer(
        model=model,
        ref_model=None,
        args=training_args,
        train_dataset=train_dataset,
        processing_class=tokenizer,
        peft_config=peft_config,
        callbacks=[make_metrics_callback(metrics_path)],
    )

    print(f"Bắt đầu huấn luyện DPO ({profile}) trên {len(pairs)} cặp ưu tiên với {base_model_name}...")
    configure_checkpoint_gradients(trainer.model, gradient_checkpointing)
    trainer.train()
    trainer.save_model(str(adapter_dir))
    tokenizer.save_pretrained(str(adapter_dir))

    manifest_path = write_manifest(output_dir, {
        "method": "grpo+dpo" if resume_adapter else "dpo",
        "profile": profile,
        "base_model": base_model_name,
        "adapter_path": str(adapter_dir),
        "dataset_path": str(dataset_path),
        "dataset_sha256": dataset_hash,
        "train_samples": len(pairs),
        "eval_samples": len(eval_records),
        "metrics_path": str(metrics_path),
        "status": "completed",
        "finished_at": utc_now_iso(),
    })
    print(f"Hoàn tất huấn luyện DPO! Adapter: {adapter_dir} | Manifest: {manifest_path}")
    return manifest_path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Real DPO trainer for human-corrected feedback pairs.")
    parser.add_argument("--config", default="./training/configs/dpo_local_6gb.yaml", help="Đường dẫn file YAML cấu hình")
    parser.add_argument("--dataset", default=None, help="File JSONL chứa các cặp (prompt, chosen, rejected)")
    parser.add_argument("--base_model", default=None, help="Ghi đè tên base model HuggingFace")
    parser.add_argument("--output_dir", default=None, help="Ghi đè thư mục lưu adapter/manifest")
    parser.add_argument("--epochs", type=int, default=None, help="Ghi đè số epoch")
    parser.add_argument("--resume_adapter", default=None, help="Adapter LoRA có sẵn để huấn luyện tiếp")
    args = parser.parse_args()

    run_dpo_training(
        config_path=args.config,
        dataset_override=args.dataset,
        base_model_override=args.base_model,
        output_dir_override=args.output_dir,
        epochs_override=args.epochs,
        resume_adapter=args.resume_adapter,
    )
