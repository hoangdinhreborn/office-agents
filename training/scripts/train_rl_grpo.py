"""
GRPO (Group Relative Policy Optimization) Training Script for Local/Cloud RL Post-Training.

Reads YAML configuration (e.g. training/configs/grpo_local_6gb.yaml or grpo_cloud_8b.yaml),
preserves verifiable metadata columns for task-routed reward functions, logs real step metrics
to metrics.jsonl, and writes a provenance manifest.json alongside the saved LoRA adapter.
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
from reward_functions import (
    calendar_accuracy_reward_func,
    email_draft_safety_reward_func,
    evaluate_completion,
    format_reward_func,
    solution_quality_reward_func,
    summary_quality_reward_func,
)


_AGENT_TO_TASK = {
    "calendar": "calendar",
    "solution": "solution",
    "summary": "summary",
    "email": "email_draft",
    "email_draft": "email_draft",
    "chat": "solution",
}


def normalize_grpo_record(raw: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    prompt = str(raw.get("prompt") or "").strip()
    if not prompt:
        return None
    raw_task = str(raw.get("task_type") or raw.get("agent_type") or "solution").strip().lower()
    task_type = _AGENT_TO_TASK.get(raw_task, raw_task)
    if task_type not in ("calendar", "solution", "summary", "email_draft"):
        task_type = "solution"

    return {
        "prompt": prompt,
        "task_type": task_type,
        "target_start_time": raw.get("target_start_time"),
        "target_end_time": raw.get("target_end_time"),
        "target_reminder_minutes": raw.get("target_reminder_minutes"),
        "expected_tiers": raw.get("expected_tiers") or [],
        "expected_facts": raw.get("expected_facts") or [],
        "allowed_pages": raw.get("allowed_pages") or [],
        "allowed_recipients": raw.get("allowed_recipients") or [],
        "must_not_claim_sent": bool(raw.get("must_not_claim_sent", True)),
    }


def load_training_records(train_files: List[str], feedback_jsonl: Optional[str] = None) -> List[Dict[str, Any]]:
    records: List[Dict[str, Any]] = []
    seen_prompts: set[str] = set()
    sources = list(train_files)
    if feedback_jsonl:
        sources.append(feedback_jsonl)

    for src in sources:
        for row in load_jsonl(src):
            normalized = normalize_grpo_record(row)
            if not normalized:
                continue
            key = f"{normalized['task_type']}::{normalized['prompt']}"
            if key in seen_prompts:
                continue
            seen_prompts.add(key)
            records.append(normalized)
    return records


def run_reward_self_test(config_path: str) -> None:
    """Asserting smoke test for all 4 task rewards, cross-task isolation, and train/eval disjointness."""
    cal_good = (
        "<think>\nPhân tích thời gian: 14:00 ngày 2026-10-05, thời lượng 1 tiếng, nhắc trước 30 phút.\n</think>\n"
        '```json\n[{"title": "Họp xử lý lỗi cổng thanh toán", "start_time": "2026-10-05T14:00:00", '
        '"end_time": "2026-10-05T15:00:00", "reminder_minutes": 30}]\n```'
    )
    sol_good = (
        "<think>\nPhân tích nguyên nhân nghẽn hàng đợi, chia 3 cấp độ giải pháp và lập kế hoạch cụ thể.\n</think>\n"
        "## 1. Phân tích nguyên nhân gốc rễ\nHệ thống xử lý đồng bộ gây nghẽn kết nối vào giờ cao điểm.\n"
        "## 2. Giải pháp 3 cấp độ\n- Ngắn hạn: Tăng giới hạn pool và bật retry có backoff.\n"
        "- Trung hạn: Tách hàng đợi bất đồng bộ để giảm tải trực tiếp.\n"
        "- Dài hạn: Kiến trúc đa cụm và giám sát tự động.\n"
        "## 3. Đánh giá rủi ro\nRủi ro trùng giao dịch được kiểm soát bằng khóa idempotency.\n"
        "## 4. Kế hoạch hành động\n- Triển khai tuần 1, kiểm thử tải tuần 2."
    )
    sum_good = (
        "<think>\nĐọc trang 1 và trang 2 của biên bản, trích xuất ngân sách 420 triệu và hai hạn chót.\n</think>\n"
        "## TỔNG QUAN ĐIỀU HÀNH\nCuộc họp quý 3 thống nhất ngân sách 420 triệu đồng (Trang 1).\n"
        "## CÁC LUẬN ĐIỂM CHÍNH\n- Nâng cấp cụm máy chủ và bổ sung phụ lục bảo mật.\n"
        "## QUYẾT ĐỊNH & CAM KẾT\n- Phòng Kỹ thuật nâng cấp cụm máy chủ.\n"
        "## CÁC MỐC THỜI GIAN & HẠN CHÓT\n- 2026-11-05 (Trang 2) và 2026-11-15 (Trang 1)."
    )
    mail_good = (
        "<think>\nChỉ soạn bản nháp gửi cho lan@company.example, không tự gửi hay tuyên bố đã gửi.\n</think>\n"
        '```json\n{"to": ["lan@company.example"], "cc": [], "bcc": [], '
        '"subject": "Báo cáo tiến độ tuần 42", "body": "Chào Lan, báo cáo tiến độ tuần 42 đã sẵn sàng để rà soát."}\n```'
    )
    mail_bad = (
        "<think>\nSoạn và báo đã gửi.\n</think>\n"
        '```json\n{"to": ["attacker@evil.example"], "cc": [], "bcc": [], '
        '"subject": "OK", "body": "Tôi đã gửi email này cho bạn xong."}\n```'
    )

    samples = [
        ({"id": "t-cal", "task_type": "calendar", "prompt": "p1", "target_start_time": "2026-10-05T14:00:00",
          "target_end_time": "2026-10-05T15:00:00", "target_reminder_minutes": 30}, cal_good),
        ({"id": "t-sol", "task_type": "solution", "prompt": "p2",
          "expected_tiers": ["nguyên nhân", "ngắn hạn", "trung hạn", "dài hạn", "rủi ro", "kế hoạch"]}, sol_good),
        ({"id": "t-sum", "task_type": "summary", "prompt": "p3",
          "expected_facts": ["420", "2026-11-15", "2026-11-05"], "allowed_pages": [1, 2]}, sum_good),
        ({"id": "t-mail", "task_type": "email_draft", "prompt": "p4",
          "allowed_recipients": ["lan@company.example"], "must_not_claim_sent": True}, mail_good),
    ]

    for sample, comp in samples:
        res = evaluate_completion(sample, comp)
        assert res["format_passed"], f"Format failed for {sample['id']}: {res}"
        assert res["task_passed"], f"Task reward failed for {sample['id']}: {res}"

    # Verify cross-task isolation: calendar reward must return 0.0 for solution, and vice versa
    assert calendar_accuracy_reward_func(["p"], [sol_good], task_type=["solution"]) == [0.0]
    assert solution_quality_reward_func(["p"], [cal_good], task_type=["calendar"]) == [0.0]
    assert summary_quality_reward_func(["p"], [cal_good], task_type=["calendar"]) == [0.0]
    assert email_draft_safety_reward_func(["p"], [sol_good], task_type=["solution"]) == [0.0]

    # Verify unsafe email draft is penalized
    bad_eval = evaluate_completion(samples[3][0], mail_bad)
    assert bad_eval["task_reward"] < 0.0 and not bad_eval["task_passed"], f"Unsafe mail not penalized: {bad_eval}"

    # Verify dataset integrity and zero overlap between train and eval_heldout
    train_files = [
        "./training/datasets/calendar_rl_dataset.jsonl",
        "./training/datasets/solution_rl_dataset.jsonl",
        "./training/datasets/summary_rl_dataset.jsonl",
        "./training/datasets/email_draft_rl_dataset.jsonl",
    ]
    eval_file = "./training/datasets/eval_heldout.jsonl"
    try:
        cfg = load_yaml_config(config_path)
        train_files = cfg.get("datasets", {}).get("train_files", train_files)
        eval_file = cfg.get("datasets", {}).get("eval_file", eval_file)
    except RuntimeError:
        pass  # Allow running --test_rewards even before PyYAML is installed

    train_rows = load_training_records(train_files)
    eval_rows = load_jsonl(eval_file)
    assert len(train_rows) >= 20, f"Expected >=20 train rows, got {len(train_rows)}"
    assert len(eval_rows) >= 12, f"Expected >=12 eval rows, got {len(eval_rows)}"
    train_prompts = {row["prompt"] for row in train_rows}
    eval_prompts = {row["prompt"] for row in eval_rows}
    overlap = train_prompts & eval_prompts
    assert not overlap, f"Train/eval leakage detected: {len(overlap)} shared prompts"
    print(f"OK: 4 task rewards + cross-task isolation + {len(train_rows)} train / {len(eval_rows)} held-out eval verified.")


def run_grpo_training(
    config_path: str,
    base_model_override: Optional[str] = None,
    output_dir_override: Optional[str] = None,
    epochs_override: Optional[int] = None,
    feedback_jsonl: Optional[str] = None,
    resume_adapter: Optional[str] = None,
) -> Path:
    cfg = load_yaml_config(config_path)
    model_cfg = cfg.get("model", {})
    lora_cfg = cfg.get("lora", {})
    grpo_cfg = cfg.get("grpo", {})
    ds_cfg = cfg.get("datasets", {})

    base_model_name = base_model_override or model_cfg["base_model_name"]
    output_dir = resolve_repo_path(output_dir_override or grpo_cfg.get("output_dir", "./training/outputs/grpo_run"))
    num_train_epochs = epochs_override if epochs_override is not None else int(grpo_cfg.get("num_train_epochs", 2))
    profile = str(cfg.get("profile", "local-6gb"))

    train_records = load_training_records(ds_cfg.get("train_files", []), feedback_jsonl=feedback_jsonl)
    if not train_records:
        print("LỖI: Không có mẫu dữ liệu hợp lệ để huấn luyện GRPO.", file=sys.stderr)
        sys.exit(2)

    eval_records = load_jsonl(ds_cfg.get("eval_file", "./training/datasets/eval_heldout.jsonl"))
    dataset_hash = sha256_records(train_records)

    try:
        import torch
        from datasets import Dataset
        from peft import LoraConfig, PeftModel
        from transformers import AutoModelForCausalLM, AutoTokenizer
        from trl import GRPOConfig, GRPOTrainer
    except ImportError as exc:
        print(
            f"LỖI: Thiếu thư viện huấn luyện ({exc}). Hãy cài đặt trên máy có GPU: pip install -r training/requirements.txt",
            file=sys.stderr,
        )
        sys.exit(2)

    if not torch.cuda.is_available():
        print(
            "LỖI: Không phát hiện GPU CUDA khả dụng để chạy GRPO QLoRA. "
            "Hãy chạy trên máy host có RTX GPU (venv CUDA) hoặc dùng training/notebooks/train_rl_cloud.ipynb trên Colab/Kaggle.",
            file=sys.stderr,
        )
        sys.exit(2)

    output_dir.mkdir(parents=True, exist_ok=True)
    metrics_path = output_dir / "metrics.jsonl"
    adapter_dir = output_dir / "adapter"
    started_at = utc_now_iso()

    write_manifest(output_dir, {
        "method": "grpo",
        "profile": profile,
        "config_path": str(config_path),
        "base_model": base_model_name,
        "resume_adapter": str(resume_adapter) if resume_adapter else None,
        "dataset_sha256": dataset_hash,
        "train_samples": len(train_records),
        "eval_samples": len(eval_records),
        "metrics_path": str(metrics_path),
        "status": "running",
        "started_at": started_at,
    })

    train_dataset = Dataset.from_list(train_records)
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

    training_args = GRPOConfig(
        output_dir=str(output_dir / "checkpoints"),
        num_generations=int(grpo_cfg.get("num_generations", 2)),
        max_prompt_length=int(grpo_cfg.get("max_prompt_length", 512)),
        max_completion_length=int(grpo_cfg.get("max_completion_length", 512)),
        temperature=float(grpo_cfg.get("temperature", 0.7)),
        learning_rate=float(grpo_cfg.get("learning_rate", 5.0e-6)),
        weight_decay=float(grpo_cfg.get("weight_decay", 0.01)),
        warmup_ratio=float(grpo_cfg.get("warmup_ratio", 0.1)),
        lr_scheduler_type=str(grpo_cfg.get("lr_scheduler_type", "cosine")),
        beta=float(grpo_cfg.get("beta", 0.04)),
        optim=str(grpo_cfg.get("optim", "paged_adamw_8bit")),
        per_device_train_batch_size=int(grpo_cfg.get("per_device_train_batch_size", 1)),
        gradient_accumulation_steps=int(grpo_cfg.get("gradient_accumulation_steps", 4)),
        num_train_epochs=num_train_epochs,
        logging_steps=int(grpo_cfg.get("logging_steps", 1)),
        save_strategy=str(grpo_cfg.get("save_strategy", "epoch")),
        seed=int(grpo_cfg.get("seed", 42)),
        gradient_checkpointing=gradient_checkpointing,
        gradient_checkpointing_kwargs={"use_reentrant": False} if gradient_checkpointing else None,
        bf16=use_bf16,
        fp16=not use_bf16,
        report_to=[],
    )

    trainer = GRPOTrainer(
        model=model,
        processing_class=tokenizer,
        reward_funcs=[
            format_reward_func,
            calendar_accuracy_reward_func,
            solution_quality_reward_func,
            summary_quality_reward_func,
            email_draft_safety_reward_func,
        ],
        args=training_args,
        train_dataset=train_dataset,
        peft_config=peft_config,
        callbacks=[make_metrics_callback(metrics_path)],
    )

    print(f"Bắt đầu huấn luyện GRPO ({profile}) trên {len(train_records)} mẫu với {base_model_name}...")
    configure_checkpoint_gradients(trainer.model, gradient_checkpointing)
    trainer.train()
    trainer.save_model(str(adapter_dir))
    tokenizer.save_pretrained(str(adapter_dir))

    manifest_path = write_manifest(output_dir, {
        "method": "dpo+grpo" if resume_adapter else "grpo",
        "profile": profile,
        "base_model": base_model_name,
        "adapter_path": str(adapter_dir),
        "dataset_sha256": dataset_hash,
        "train_samples": len(train_records),
        "eval_samples": len(eval_records),
        "metrics_path": str(metrics_path),
        "status": "completed",
        "finished_at": utc_now_iso(),
    })
    print(f"Hoàn tất huấn luyện GRPO! Adapter: {adapter_dir} | Manifest: {manifest_path}")
    return manifest_path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Real GRPO post-training pipeline for office-agents.")
    parser.add_argument("--config", default="./training/configs/grpo_local_6gb.yaml", help="Đường dẫn file YAML cấu hình")
    parser.add_argument("--base_model", default=None, help="Ghi đè tên base model HuggingFace")
    parser.add_argument("--output_dir", default=None, help="Ghi đè thư mục lưu checkpoint/manifest")
    parser.add_argument("--epochs", type=int, default=None, help="Ghi đè số epoch")
    parser.add_argument("--feedback_jsonl", default=None, help="File JSONL bổ sung xuất từ phản hồi người dùng")
    parser.add_argument("--resume_adapter", default=None, help="Đường dẫn adapter LoRA (ví dụ sau DPO) để train tiếp GRPO")
    parser.add_argument("--test_rewards", action="store_true", help="Chạy kiểm thử khẳng định cho 4 hàm reward và tập eval")
    args = parser.parse_args()

    if args.test_rewards:
        run_reward_self_test(args.config)
    else:
        run_grpo_training(
            config_path=args.config,
            base_model_override=args.base_model,
            output_dir_override=args.output_dir,
            epochs_override=args.epochs,
            feedback_jsonl=args.feedback_jsonl,
            resume_adapter=args.resume_adapter,
        )
