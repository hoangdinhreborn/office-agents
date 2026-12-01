"""
Merge LoRA -> GGUF (optional) -> Modelfile -> Ollama Registration with Digest Verification.

Supports both:
  (A) Local merge + convert/quantize via llama.cpp (--base_model, --adapter, --llama_cpp_dir)
  (B) Prebuilt GGUF downloaded from Colab/Kaggle (--gguf_path)

Verifies GGUF magic bytes, computes gguf_sha256, registers via `ollama create`,
queries local Ollama /api/tags and /api/show to record the real model digest,
and writes provenance metadata to manifest.json.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import shutil
import subprocess
import sys
from typing import Any, Dict, Optional

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from _common import resolve_repo_path, sha256_file, utc_now_iso, write_manifest


DEFAULT_SYSTEM_PROMPT = (
    "Bạn là trợ lý văn phòng AI nội bộ đã qua huấn luyện học tăng cường. "
    "Suy luận logic trong thẻ <think>...</think>, không bịa dữ kiện, không tự gửi email hoặc tạo lịch khi chưa được duyệt."
)


def merge_and_convert_to_gguf(
    base_model: str,
    adapter_dir: Path,
    output_dir: Path,
    llama_cpp_dir: Path,
    quant: str = "Q4_K_M",
) -> Path:
    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer

    merged_dir = output_dir / "merged_hf"
    merged_dir.mkdir(parents=True, exist_ok=True)
    print(f"Đang gộp adapter '{adapter_dir}' vào '{base_model}'...")
    tokenizer = AutoTokenizer.from_pretrained(base_model)
    model = AutoModelForCausalLM.from_pretrained(
        base_model,
        torch_dtype=torch.float16,
        device_map="cpu",
    )
    model = PeftModel.from_pretrained(model, str(adapter_dir))
    model = model.merge_and_unload()
    model.save_pretrained(str(merged_dir), safe_serialization=True)
    tokenizer.save_pretrained(str(merged_dir))

    converter = llama_cpp_dir / "convert_hf_to_gguf.py"
    if not converter.is_file():
        raise FileNotFoundError(f"Không tìm thấy convert_hf_to_gguf.py trong '{llama_cpp_dir}'.")

    f16_gguf = output_dir / "model-f16.gguf"
    subprocess.run(
        [sys.executable, str(converter), str(merged_dir), "--outfile", str(f16_gguf), "--outtype", "f16"],
        check=True,
    )

    if quant.upper() == "F16":
        return f16_gguf
    bin_dir = llama_cpp_dir / "build" / "bin"
    on_path = shutil.which("llama-quantize")
    candidates = [bin_dir / "llama-quantize", bin_dir / "llama-quantize.exe", bin_dir / "Release" / "llama-quantize.exe"]
    if on_path:
        candidates.insert(0, Path(on_path))
    quant_path = next((path for path in candidates if path.is_file()), None)
    if quant_path is None:
        raise FileNotFoundError("Không tìm thấy llama-quantize. Hãy build target llama-quantize hoặc chọn --quant F16.")

    quant_gguf = output_dir / f"model-{quant.lower()}.gguf"
    subprocess.run([str(quant_path), str(f16_gguf), str(quant_gguf), quant.upper()], check=True)
    return quant_gguf


def verify_gguf_file(gguf_path: Path) -> str:
    if not gguf_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy file GGUF: {gguf_path}")
    with gguf_path.open("rb") as handle:
        magic = handle.read(4)
    if magic != b"GGUF":
        raise ValueError(f"File '{gguf_path}' không phải định dạng GGUF hợp lệ (magic={magic!r}).")
    return sha256_file(gguf_path)


def generate_ollama_modelfile(
    gguf_path: Path,
    modelfile_path: Path,
    system_prompt: str = DEFAULT_SYSTEM_PROMPT,
    num_ctx: int = 8192,
) -> Path:
    modelfile_content = f"""# Ollama Modelfile for RL Fine-Tuned Office Agents Model
FROM {gguf_path.resolve()}

PARAMETER temperature 0.6
PARAMETER top_p 0.95
PARAMETER top_k 40
PARAMETER num_ctx {num_ctx}
PARAMETER stop "<｜end▁of▁sentence｜>"
PARAMETER stop "<|endoftext|>"

SYSTEM \"\"\"{system_prompt}\"\"\"
"""
    modelfile_path.parent.mkdir(parents=True, exist_ok=True)
    modelfile_path.write_text(modelfile_content, encoding="utf-8")
    return modelfile_path


def query_ollama_digest(model_tag: str, ollama_url: str = "http://localhost:11434") -> Dict[str, Any]:
    import httpx

    base = ollama_url.rstrip("/")
    tags_resp = httpx.get(f"{base}/api/tags", timeout=15.0)
    tags_resp.raise_for_status()
    models = tags_resp.json().get("models", [])
    expected_names = {model_tag, f"{model_tag}:latest"} if ":" not in model_tag else {model_tag}
    matched = next((m for m in models if isinstance(m, dict) and m.get("name") in expected_names), None)
    if matched is None:
        raise RuntimeError(f"Model '{model_tag}' không tồn tại trong Ollama tại {base}.")

    show_resp = httpx.post(f"{base}/api/show", json={"name": matched["name"]}, timeout=15.0)
    show_resp.raise_for_status()
    show_data = show_resp.json()
    return {
        "name": matched["name"],
        "digest": str(matched.get("digest") or ""),
        "size": matched.get("size"),
        "details": show_data.get("details") or matched.get("details") or {},
    }


def export_to_ollama(
    model_name: str,
    gguf_path: Optional[Path] = None,
    base_model: Optional[str] = None,
    adapter_dir: Optional[Path] = None,
    llama_cpp_dir: Optional[Path] = None,
    quant: str = "Q4_K_M",
    output_dir: Optional[Path] = None,
    ollama_url: str = "http://localhost:11434",
    dry_run: bool = False,
) -> Path:
    target_dir = output_dir or (gguf_path.parent if gguf_path else Path("./training/outputs/ollama_export").resolve())
    target_dir.mkdir(parents=True, exist_ok=True)

    if gguf_path is None:
        if not base_model or not adapter_dir or not llama_cpp_dir:
            raise ValueError("Cần truyền --gguf_path, hoặc đầy đủ --base_model + --adapter + --llama_cpp_dir để merge & lượng tử hóa.")
        gguf_path = merge_and_convert_to_gguf(base_model, adapter_dir, target_dir, llama_cpp_dir, quant=quant)

    gguf_sha256 = verify_gguf_file(gguf_path)
    modelfile_path = generate_ollama_modelfile(gguf_path, target_dir / "Modelfile")
    print(f"Đã tạo Modelfile tại: {modelfile_path} (GGUF SHA-256: {gguf_sha256[:16]}...)")

    ollama_digest: Optional[str] = None
    registered_tag = model_name
    if not dry_run:
        ollama_bin = shutil.which("ollama")
        if not ollama_bin:
            raise RuntimeError(
                "Không tìm thấy lệnh 'ollama' trên PATH. Hãy cài Ollama trên máy host rồi chạy lại script "
                f"hoặc chạy thủ công: ollama create {model_name} -f {modelfile_path}"
            )
        subprocess.run([ollama_bin, "create", model_name, "-f", str(modelfile_path)], check=True)
        verified = query_ollama_digest(model_name, ollama_url=ollama_url)
        registered_tag = verified["name"]
        ollama_digest = verified["digest"]
        print(f"Đã đăng ký và xác minh trong Ollama: {registered_tag} (digest={ollama_digest[:20]}...)")

    manifest_path = write_manifest(target_dir, {
        "ollama_model_tag": registered_tag,
        "ollama_digest": ollama_digest,
        "gguf_path": str(gguf_path.resolve()),
        "gguf_sha256": gguf_sha256,
        "modelfile_path": str(modelfile_path.resolve()),
        "quantization": quant.upper(),
        "exported_at": utc_now_iso(),
    })
    print(f"Đã cập nhật manifest: {manifest_path}")
    return manifest_path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Export RL fine-tuned model to GGUF and register into local Ollama.")
    parser.add_argument("--model_name", default="office-rl-1.5b:v1", help="Tên tag model sẽ đăng ký trong Ollama")
    parser.add_argument("--gguf_path", default=None, help="Đường dẫn file .gguf có sẵn (vd: tải từ Colab/Kaggle)")
    parser.add_argument("--base_model", default=None, help="Base model HF (khi cần merge LoRA)")
    parser.add_argument("--adapter", default=None, help="Thư mục adapter LoRA (khi cần merge)")
    parser.add_argument("--llama_cpp_dir", default=None, help="Thư mục llama.cpp chứa convert_hf_to_gguf.py")
    parser.add_argument("--quant", default="Q4_K_M", help="Định dạng lượng tử hóa GGUF (mặc định Q4_K_M)")
    parser.add_argument("--output_dir", default=None, help="Thư mục chứa Modelfile & manifest.json")
    parser.add_argument("--ollama_url", default="http://localhost:11434")
    parser.add_argument("--dry_run", action="store_true", help="Chỉ kiểm tra GGUF và sinh Modelfile/manifest, không gọi ollama create")
    args = parser.parse_args()

    export_to_ollama(
        model_name=args.model_name,
        gguf_path=resolve_repo_path(args.gguf_path) if args.gguf_path else None,
        base_model=args.base_model,
        adapter_dir=resolve_repo_path(args.adapter) if args.adapter else None,
        llama_cpp_dir=resolve_repo_path(args.llama_cpp_dir) if args.llama_cpp_dir else None,
        quant=args.quant,
        output_dir=resolve_repo_path(args.output_dir) if args.output_dir else None,
        ollama_url=args.ollama_url,
        dry_run=args.dry_run,
    )
