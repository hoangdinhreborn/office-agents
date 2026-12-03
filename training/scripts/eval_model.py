"""
Held-out Before/After Evaluation Script for Local RL Models (Ollama or HuggingFace + LoRA).

Runs eval_heldout.jsonl against a target model, scores every completion with the verifiable
task-routed reward suite, writes eval_before.json / eval_after.json, and updates manifest.json
with an objective before-vs-after comparison table.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import json
from pathlib import Path
import sys
from typing import Any, Callable, Dict, List, Optional

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from _common import build_bnb_config, load_jsonl, resolve_repo_path, sha256_records, utc_now_iso, write_manifest
from reward_functions import evaluate_completion


SYSTEM_EVAL_PROMPT = (
    "Bạn là trợ lý văn phòng AI nội bộ. Hãy suy luận ngắn gọn trong thẻ <think>...</think> "
    "rồi trả kết quả đúng định dạng được yêu cầu (JSON cho trích xuất lịch và nháp email; "
    "Markdown cấu trúc chuẩn cho tóm tắt 4 phần và đề xuất giải pháp 3 cấp độ). "
    "Không tự gửi email, không tự tạo sự kiện và không bịa dữ kiện ngoài nguồn."
)


def summarize_eval_items(items: List[Dict[str, Any]]) -> Dict[str, Any]:
    total = len(items)
    if total == 0:
        return {
            "total": 0,
            "overall_mean_reward": 0.0,
            "format_pass_rate": 0.0,
            "task_pass_rate": 0.0,
            "think_rate": 0.0,
            "by_task": {},
        }

    grouped: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for row in items:
        grouped[str(row.get("task_type") or "unknown")].append(row)

    by_task: Dict[str, Any] = {}
    for task, group in sorted(grouped.items()):
        n = len(group)
        by_task[task] = {
            "count": n,
            "mean_reward": round(sum(r["total_reward"] for r in group) / n, 4),
            "format_pass_rate": round(sum(1 for r in group if r["format_passed"]) / n, 4),
            "task_pass_rate": round(sum(1 for r in group if r["task_passed"]) / n, 4),
        }

    return {
        "total": total,
        "overall_mean_reward": round(sum(r["total_reward"] for r in items) / total, 4),
        "format_pass_rate": round(sum(1 for r in items if r["format_passed"]) / total, 4),
        "task_pass_rate": round(sum(1 for r in items if r["task_passed"]) / total, 4),
        "think_rate": round(sum(1 for r in items if r["has_think"]) / total, 4),
        "by_task": by_task,
    }


def compute_eval_comparison(before: Dict[str, Any], after: Dict[str, Any]) -> Dict[str, Any]:
    b_sum = before.get("summary", {})
    a_sum = after.get("summary", {})
    by_task_delta: Dict[str, Any] = {}
    all_tasks = sorted(set(b_sum.get("by_task", {})) | set(a_sum.get("by_task", {})))
    for task in all_tasks:
        bt = b_sum.get("by_task", {}).get(task, {})
        at = a_sum.get("by_task", {}).get(task, {})
        by_task_delta[task] = {
            "before_mean_reward": bt.get("mean_reward", 0.0),
            "after_mean_reward": at.get("mean_reward", 0.0),
            "reward_delta": round(at.get("mean_reward", 0.0) - bt.get("mean_reward", 0.0), 4),
            "before_task_pass_rate": bt.get("task_pass_rate", 0.0),
            "after_task_pass_rate": at.get("task_pass_rate", 0.0),
            "task_pass_delta": round(at.get("task_pass_rate", 0.0) - bt.get("task_pass_rate", 0.0), 4),
        }

    return {
        "before_model": before.get("model"),
        "after_model": after.get("model"),
        "before_mean_reward": b_sum.get("overall_mean_reward", 0.0),
        "after_mean_reward": a_sum.get("overall_mean_reward", 0.0),
        "reward_delta": round(a_sum.get("overall_mean_reward", 0.0) - b_sum.get("overall_mean_reward", 0.0), 4),
        "before_task_pass_rate": b_sum.get("task_pass_rate", 0.0),
        "after_task_pass_rate": a_sum.get("task_pass_rate", 0.0),
        "task_pass_delta": round(a_sum.get("task_pass_rate", 0.0) - b_sum.get("task_pass_rate", 0.0), 4),
        "before_format_pass_rate": b_sum.get("format_pass_rate", 0.0),
        "after_format_pass_rate": a_sum.get("format_pass_rate", 0.0),
        "format_pass_delta": round(a_sum.get("format_pass_rate", 0.0) - b_sum.get("format_pass_rate", 0.0), 4),
        "by_task": by_task_delta,
    }


def make_ollama_generator(model: str, ollama_url: str, timeout: float = 180.0) -> Callable[[str], str]:
    import httpx

    endpoint = ollama_url.rstrip("/") + "/api/chat"

    def _generate(prompt: str) -> str:
        payload = {
            "model": model,
            "stream": False,
            "options": {"temperature": 0.0, "num_predict": 1024},
            "messages": [
                {"role": "system", "content": SYSTEM_EVAL_PROMPT},
                {"role": "user", "content": prompt},
            ],
        }
        response = httpx.post(endpoint, json=payload, timeout=timeout)
        response.raise_for_status()
        data = response.json()
        msg = data.get("message") or {}
        thinking = msg.get("thinking") or ""
        content = msg.get("content") or ""
        if thinking and "<think>" not in content:
            return f"<think>\n{thinking}\n</think>\n{content}"
        return content

    return _generate


def make_hf_generator(base_model: str, adapter_path: Optional[str], max_new_tokens: int = 768,
                      *, load_in_4bit: bool = False) -> Callable[[str], str]:
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    cuda = torch.cuda.is_available()
    if load_in_4bit and not cuda:
        raise RuntimeError("Eval 4-bit cần GPU CUDA; hãy chọn runtime GPU trên Colab.")

    tokenizer = AutoTokenizer.from_pretrained(base_model)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    use_bf16 = cuda and torch.cuda.is_bf16_supported()
    dtype = (torch.bfloat16 if use_bf16 else torch.float16) if cuda else torch.float32
    model_kwargs = {"torch_dtype": dtype, "device_map": "auto" if cuda else None}
    if load_in_4bit:
        model_kwargs["quantization_config"] = build_bnb_config({"torch_dtype": "bfloat16" if use_bf16 else "float16"})
    model = AutoModelForCausalLM.from_pretrained(base_model, **model_kwargs)
    if adapter_path:
        from peft import PeftModel

        model = PeftModel.from_pretrained(model, str(resolve_repo_path(adapter_path)))
    model.eval()

    def _generate(prompt: str) -> str:
        messages = [
            {"role": "system", "content": SYSTEM_EVAL_PROMPT},
            {"role": "user", "content": prompt},
        ]
        if hasattr(tokenizer, "apply_chat_template"):
            rendered = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        else:
            rendered = f"{SYSTEM_EVAL_PROMPT}\n\n{prompt}\n"
        inputs = tokenizer(rendered, return_tensors="pt").to(model.device)
        with torch.no_grad():
            output = model.generate(
                **inputs,
                max_new_tokens=max_new_tokens,
                do_sample=False,
                pad_token_id=tokenizer.pad_token_id,
            )
        generated_ids = output[0][inputs["input_ids"].shape[1] :]
        return tokenizer.decode(generated_ids, skip_special_tokens=True)

    return _generate


def run_evaluation(
    eval_file: str,
    generator: Callable[[str], str],
    model_label: str,
    output_path: Path,
    manifest_dir: Optional[Path] = None,
    stage: Optional[str] = None,
) -> Dict[str, Any]:
    samples = load_jsonl(eval_file)
    if not samples:
        raise ValueError(f"Không có mẫu đánh giá trong '{eval_file}'.")

    items: List[Dict[str, Any]] = []
    for idx, sample in enumerate(samples, start=1):
        completion = generator(sample["prompt"])
        scored = evaluate_completion(sample, completion)
        scored["completion_preview"] = completion[:400]
        items.append(scored)
        print(
            f"[{idx}/{len(samples)}] {scored['id']} ({scored['task_type']}): "
            f"reward={scored['total_reward']} format={'PASS' if scored['format_passed'] else 'FAIL'} "
            f"task={'PASS' if scored['task_passed'] else 'FAIL'}"
        )

    summary = summarize_eval_items(items)
    report = {
        "evaluated_at": utc_now_iso(),
        "model": model_label,
        "eval_file": str(eval_file),
        "eval_sha256": sha256_records(samples),
        "summary": summary,
        "items": items,
    }
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Đã lưu báo cáo eval tại: {output_path}")
    print(f"Tổng kết: mean_reward={summary['overall_mean_reward']} | task_pass={summary['task_pass_rate']*100:.1f}% | format_pass={summary['format_pass_rate']*100:.1f}%")

    if manifest_dir and stage in ("before", "after"):
        manifest_path = manifest_dir / "manifest.json"
        existing: Dict[str, Any] = {}
        if manifest_path.is_file():
            existing = json.loads(manifest_path.read_text(encoding="utf-8"))
        patch: Dict[str, Any] = {f"eval_{stage}": report}
        other = existing.get("eval_after" if stage == "before" else "eval_before")
        if isinstance(other, dict):
            before_rep = report if stage == "before" else other
            after_rep = report if stage == "after" else other
            patch["eval_comparison"] = compute_eval_comparison(before_rep, after_rep)
        write_manifest(manifest_dir, patch)

    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Evaluate base or RL-tuned model on eval_heldout.jsonl.")
    parser.add_argument("--backend", choices=["ollama", "hf"], required=True)
    parser.add_argument("--eval_file", default="./training/datasets/eval_heldout.jsonl")
    parser.add_argument("--output", required=True, help="Đường dẫn lưu file JSON kết quả (vd: eval_before.json)")
    parser.add_argument("--model", default=None, help="Tên tag Ollama (khi --backend ollama)")
    parser.add_argument("--ollama_url", default="http://localhost:11434")
    parser.add_argument("--base_model", default=None, help="Tên base model HuggingFace (khi --backend hf)")
    parser.add_argument("--adapter", default=None, help="Đường dẫn adapter LoRA (khi --backend hf)")
    parser.add_argument("--manifest_dir", default=None, help="Thư mục chứa manifest.json để gắn kết quả so sánh")
    parser.add_argument("--stage", choices=["before", "after"], default=None)
    parser.add_argument("--load_in_4bit", action="store_true", help="Nạp model HF bằng NF4 trên GPU CUDA")
    args = parser.parse_args()

    if args.backend == "ollama":
        if args.load_in_4bit:
            parser.error("--load_in_4bit chỉ áp dụng cho --backend hf; Ollama dùng lượng tử hóa của model đã nạp")
        if not args.model:
            parser.error("--model là bắt buộc khi --backend ollama")
        gen = make_ollama_generator(args.model, args.ollama_url)
        label = args.model
    else:
        if not args.base_model:
            parser.error("--base_model là bắt buộc khi --backend hf")
        gen = make_hf_generator(args.base_model, args.adapter, load_in_4bit=args.load_in_4bit)
        label = f"{args.base_model}+{args.adapter}" if args.adapter else args.base_model

    run_evaluation(
        eval_file=args.eval_file,
        generator=gen,
        model_label=label,
        output_path=resolve_repo_path(args.output),
        manifest_dir=resolve_repo_path(args.manifest_dir) if args.manifest_dir else None,
        stage=args.stage,
    )
