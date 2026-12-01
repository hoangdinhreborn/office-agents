"""Shared helpers for YAML config loading, dataset hashing, metrics logging, and manifest I/O."""
from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from typing import Any, Dict, List, Optional


REPO_ROOT = Path(__file__).resolve().parent.parent.parent


def resolve_repo_path(raw: str | Path) -> Path:
    path = Path(raw)
    return path if path.is_absolute() else (REPO_ROOT / path).resolve()


def load_yaml_config(path: str | Path) -> Dict[str, Any]:
    try:
        import yaml
    except ImportError as exc:
        raise RuntimeError(
            "Thiếu thư viện PyYAML. Hãy cài đặt môi trường training: pip install -r training/requirements.txt"
        ) from exc
    cfg_path = resolve_repo_path(path)
    if not cfg_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy file cấu hình YAML: {cfg_path}")
    data = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"Cấu hình YAML không hợp lệ: {cfg_path}")
    return data


def load_jsonl(path: str | Path) -> List[Dict[str, Any]]:
    file_path = resolve_repo_path(path)
    if not file_path.is_file():
        return []
    rows: List[Dict[str, Any]] = []
    with file_path.open("r", encoding="utf-8") as handle:
        for line_no, raw in enumerate(handle, start=1):
            stripped = raw.strip()
            if not stripped:
                continue
            try:
                item = json.loads(stripped)
            except json.JSONDecodeError as exc:
                raise ValueError(f"JSONL lỗi ở {file_path}:{line_no}: {exc}") from exc
            if isinstance(item, dict):
                rows.append(item)
    return rows


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_records(records: List[Dict[str, Any]]) -> str:
    digest = hashlib.sha256()
    for row in records:
        digest.update(json.dumps(row, sort_keys=True, ensure_ascii=False).encode("utf-8"))
        digest.update(b"\n")
    return digest.hexdigest()


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def write_manifest(output_dir: Path, payload: Dict[str, Any]) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = output_dir / "manifest.json"
    existing: Dict[str, Any] = {}
    if manifest_path.is_file():
        try:
            loaded = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                existing = loaded
        except Exception:
            existing = {}
    merged = {**existing, **payload, "updated_at": utc_now_iso()}
    manifest_path.write_text(json.dumps(merged, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return manifest_path


def make_metrics_callback(metrics_path: Path):
    """Build a HuggingFace TrainerCallback that appends real training metrics to metrics.jsonl."""
    from transformers import TrainerCallback
    import torch

    metrics_path.parent.mkdir(parents=True, exist_ok=True)

    class JsonlMetricsCallback(TrainerCallback):
        def on_log(self, args, state, control, logs=None, **kwargs):
            if not logs:
                return
            entry: Dict[str, Any] = {
                "timestamp": utc_now_iso(),
                "step": int(state.global_step),
                "epoch": float(state.epoch) if state.epoch is not None else None,
            }
            for key, value in logs.items():
                if isinstance(value, (int, float, str, bool)) or value is None:
                    entry[key] = value
            if torch.cuda.is_available():
                entry["vram_allocated_mb"] = round(torch.cuda.memory_allocated() / (1024 * 1024), 1)
                entry["vram_reserved_mb"] = round(torch.cuda.memory_reserved() / (1024 * 1024), 1)
            with metrics_path.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps(entry, ensure_ascii=False) + "\n")

    return JsonlMetricsCallback()


def configure_checkpoint_gradients(model, enabled: bool) -> None:
    """Reapply checkpoint settings after TRL has wrapped or prepared the model."""
    if not enabled:
        return
    model.config.use_cache = False
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    model.enable_input_require_grads()


def build_bnb_config(model_cfg: Dict[str, Any]):
    import torch
    from transformers import BitsAndBytesConfig

    if not model_cfg.get("use_4bit", True):
        return None
    dtype_name = str(model_cfg.get("torch_dtype", "float16")).lower()
    compute_dtype = torch.bfloat16 if (dtype_name == "bfloat16" and torch.cuda.is_bf16_supported()) else torch.float16
    return BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type=str(model_cfg.get("bnb_4bit_quant_type", "nf4")),
        bnb_4bit_use_double_quant=bool(model_cfg.get("bnb_4bit_use_double_quant", True)),
        bnb_4bit_compute_dtype=compute_dtype,
    )
