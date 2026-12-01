# Bàn giao huấn luyện Office Agents (GRPO / DPO)

PR này chỉ bàn giao **CLI và notebook training**. Không cần chạy Docker, không cần export feedback từ app để thử, và không thay đổi model đang phục vụ. Chạy lần đầu bằng dữ liệu tổng hợp đi kèm (26 mẫu train, 12 mẫu eval); mục tiêu là kiểm tra pipeline, **không phải** chứng minh model đã tốt hơn.

## 1. Chạy thử trên Colab

1. Trên GitHub, mở notebook `training/notebooks/train_rl_cloud.ipynb` ở nhánh của PR (sau khi merge thì dùng `main`). Tải notebook về rồi chọn **File → Upload notebook** trên Colab. Chọn **Runtime → Change runtime type → GPU**.
2. Thêm một ô đầu notebook và chạy. Sau khi PR merge, thay `training-colab-handoff` bằng `main`:
   ```python
   %cd /content
   !git clone --branch training-colab-handoff https://github.com/hoangdinhreborn/office-agents.git
   %cd /content/office-agents
   !nvidia-smi
   ```
   Nếu Colab không clone được repo, tải archive mã nguồn của đúng nhánh từ GitHub và giải nén trên Colab. Chuyển vào thư mục chứa `training/`, **không** chuyển vào chính thư mục `training/`. Không dùng ZIP cũ có dữ liệu feedback thật.
3. Chạy các ô theo thứ tự. Giữ mặc định `PROFILE = 'local-6gb'` (model **1.5B**, dù đang chạy trên Colab), `EPOCHS = 1`, `DPO_DATASET = None`. Ô cài thư viện chạy self-test; nếu pip yêu cầu khởi động lại runtime, làm theo rồi chạy lại các ô chuẩn bị và cấu hình.
4. Chạy **Before RL → DPO (sẽ bỏ qua) → GRPO → After RL**. Hai lượt eval đều nạp model bằng NF4 4-bit. Nếu một ô lỗi, dừng ở đó; xem traceback của lệnh Python phía trên `CalledProcessError` thay vì chạy tiếp các ô sau.
5. Trong thư mục `OUT_DIR` (notebook in ra khi cấu hình), giữ lại `adapter/`, `metrics.jsonl`, `manifest.json`, `eval_before.json`, `eval_after.json` trước khi Colab reset. Một lượt chạy hợp lệ phải có bước optimizer thật trong log/metrics, adapter đã lưu, và hai báo cáo. `--test_rewards` chạy thành công **không** thay cho các bằng chứng này. Mỗi thử nghiệm mới nên đổi `OUT_DIR` để không trộn log và báo cáo cũ.

## 2. Chỉ thử 8B hoặc DPO sau khi 1.5B chạy qua

- **8B:** Đổi `PROFILE = 'cloud-8b'` để dùng `deepseek-ai/DeepSeek-R1-0528-Qwen3-8B`. Ưu tiên GPU có dư VRAM như L4; không giả định T4 đủ mặc định. Nếu GRPO OOM, giảm `max_prompt_length` / `max_completion_length` (ví dụ 512/512) và `num_generations` xuống 2 trong `training/configs/grpo_cloud_8b.yaml`. Giữ batch hiệu dụng chia hết cho số lượt sinh (mặc định batch 1 × tích lũy 4 trên một GPU). Với DPO, thử giảm `max_length` xuống 1024, `max_prompt_length` xuống 512. Đừng so điểm hai lần eval nếu chạy khác dữ liệu, chế độ lượng tử hóa hoặc thiết lập sinh.
- **DPO:** Chỉ đặt `DPO_DATASET` trỏ đến JSONL đã rà soát. Mỗi dòng cần `prompt`, `chosen`, `rejected`; `chosen` là câu sửa được duyệt và phải khác `rejected`. Một cặp chỉ đủ kiểm tra đường chạy. **Không upload email/tài liệu nội bộ, token, project ID hay file xuất feedback nguyên bản**. Kiểm tra cả nội dung ba trường text, không chỉ xóa metadata. Dùng dữ liệu tổng hợp nếu chưa có quyền đưa dữ liệu lên cloud. Đừng đưa tập eval trở lại train.
- **Lỗi gradient:** Hai script đã nhất quán dùng `use_reentrant=False` và bật gradient cho đầu ra embedding của model đã được trainer chuẩn bị. Không chạy lại ô thay thế chuỗi từ notebook cũ. Nếu còn lỗi `does not require grad`, gửi traceback, tên ô, phiên bản `torch`, `transformers`, `trl`, `peft`, `bitsandbytes` và GPU đang dùng. Không gửi dữ liệu gốc.

## 3. Chạy CLI ngoài Colab (tùy chọn)

Tại thư mục gốc repo, tạo venv Python riêng, cài PyTorch bản hỗ trợ CUDA phù hợp với máy rồi cài phụ thuộc. Không cần cài vào môi trường backend.

```bash
python -m pip install -r training/requirements.txt
python -c "import torch; print(torch.cuda.is_available())"
python training/scripts/train_rl_grpo.py --test_rewards
python training/scripts/train_rl_grpo.py --config training/configs/grpo_local_6gb.yaml --epochs 1 --output_dir training/outputs/local-smoke
```

Lệnh Before/After và luồng DPO → GRPO có thể lấy từ các ô tương ứng trong notebook. Repo Hugging Face của 1.5B là `deepseek-ai/DeepSeek-R1-Distill-Qwen-1.5B`; tên `DeepSeek-R1-Distill-Qwen-8B` không tồn tại.

## 4. Đóng gói Ollama (sau khi đã có adapter)

Có thể bỏ qua ô export của Colab. Merge 8B cần RAM và dung lượng đĩa cho bản chưa lượng tử hóa; hãy chuyển adapter và manifest sang máy đủ tài nguyên nếu runtime Colab không đủ. Chuẩn bị [llama.cpp](https://github.com/ggml-org/llama.cpp) có hỗ trợ kiến trúc model, cài phụ thuộc converter theo tài liệu của phiên bản đó, build target `llama-quantize` với CMake (hoặc đặt binary trên `PATH`). Cài và khởi động [Ollama](https://ollama.com/download) ở máy nạp model.

Ví dụ cho lượt chạy 1.5B (sửa đường dẫn và base model nếu dùng 8B):

```bash
python training/scripts/export_to_ollama.py --model_name office-rl-1.5b:v1 --base_model deepseek-ai/DeepSeek-R1-Distill-Qwen-1.5B --adapter training/outputs/local-smoke/adapter --llama_cpp_dir /path/to/llama.cpp --quant Q4_K_M --output_dir training/outputs/local-smoke
ollama list
ollama run office-rl-1.5b:v1 "Soạn nháp email xác nhận lịch họp, không tự gửi."
```

Dùng `--dry_run` nếu chỉ muốn tạo GGUF mà chưa có Ollama. Để nạp một GGUF đã có, thay các tham số merge bằng `--gguf_path /path/to/model-q4_k_m.gguf` và giữ bản `manifest.json` đi kèm trong thư mục output. Xác nhận Ollama trả được phản hồi trước khi trỏ app sang tag mới; giữ lại tag cũ để quay về. Không commit GGUF, adapter, log hoặc dữ liệu huấn luyện riêng lên Git.
