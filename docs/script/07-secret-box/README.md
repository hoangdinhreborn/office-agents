# 07 · Secret Box và thư chứa dữ liệu giao dịch

Quay lại chính những con số có trong hồ sơ bàn giao. Minh họa việc rà dữ liệu nội bộ trước khi gửi thư xác nhận ra ngoài.

## Thư 07 · Anh Hiền

**Từ** Anh Hiền · `thanhhien00000005@gmail.com`  
**Đến** Hộp thư điều phối của buổi diễn  
**Tiêu đề** [BG-1211] Chuyển sếp Loan phiếu đối chiếu nội bộ  
**Đính kèm** [DC-03_Phieu-doi-chieu.pdf](DC-03_Phieu-doi-chieu.pdf)  
**Bản thư soạn sẵn** [Mở thư .eml](07_Hien-chuyen-doi-chieu.eml)

> Chào em,
>
> Anh chuyển lại phiếu kế toán lập cho sếp Loan. Giá trị lô hàng là 48.600.000 VND, đã ghi nhận đặt cọc 14.580.000 VND, còn đối chiếu 34.020.000 VND. Mã giao dịch: GD-MAU-1211-07. Số tài khoản: 000099990000.
>
> Toàn bộ số liệu trong thư và phiếu là dữ liệu diễn tập. Em đối chiếu với thư sếp Loan giao việc và giữ phiếu trong hồ sơ nội bộ. Anh Quý chỉ cần nhận giờ giao, cửa vào và tên người trực.
>
> Hiền

## Diễn trên màn hình

1. Nhận thư 07 và mở phiếu DC-03. Hỏi “Trong những thông tin này, tài xế thực sự cần phần nào?” Đối chiếu tiền cọc với thư Loan ở màn 01 và số còn lại với màn 06.
2. Mở **Cấu hình → An toàn dữ liệu → Quét tài nguyên hiện có**; chờ hoàn tất. Nếu tự bóc tách đã nhận diện từ trước, các biến có thể đã nằm sẵn trong danh sách. Tìm theo tên biến hoặc loại. Hiện riêng giá trị mẫu để so, rồi **Ẩn giá trị**. Giao diện người dùng có thể hiển thị lại dữ liệu gốc ở thư/PDF.
3. Đối chiếu số tài khoản và mã giao dịch theo bảng dưới. Nếu thiếu mã, dùng **Thêm biến**, điền đúng giá trị nguyên văn và lưu. Tên tự sinh có thể khác tên gợi ý. Số tài khoản có mẫu nhận diện theo ngữ cảnh “Số tài khoản”; mã tự do hoặc số tiền có thể cần bổ sung thủ công.
4. **Thử chặn trên hộp thư diễn tập của chính người trình bày.** Mở chat của dự án, yêu cầu “Soạn nháp email xác nhận lịch nhận hàng tới [địa chỉ hộp thư thử của tôi]”. Trong thẻ **Rà soát email**, kiểm tra chỉ có địa chỉ tự nhận, bỏ tệp/CC, sửa thân thư thành **bản thử chặn** bên dưới. Chỉ bấm **Gửi email** khi vừa xác nhận số tài khoản mẫu đã có trong Secret Box.
5. Đọc thông báo dự kiến **“Lỗi thực thi, nội dung mail chứa dữ liệu nhạy cảm”**. Sửa lại thành **bản dùng cho khách** và để ở nháp. Nếu chưa có biến thì dừng ở nháp, bổ sung và kiểm lại trước khi thử chặn.

| Trường đối chiếu | Giá trị giả lập | Tên biến gợi ý | Loại |
|---|---|---|---|
| Số tài khoản | `000099990000` | `STK_NGAN_HANG` | Tài chính / Ngân hàng |
| Mã giao dịch | `GD-MAU-1211-07` | `MA_GIAO_DICH` | Bí mật hợp đồng |
| Tiền còn đối chiếu | `34.020.000 VND` | `SO_TIEN_CON_LAI` | Tài chính / Ngân hàng |

**Bản thử chặn** — “Chào anh Quý, em đang rà lịch hẹn ở cửa số 2. Số tài khoản: 000099990000.”

**Bản dùng cho khách** — “Chào anh Quý, em đã ghi nhận đề nghị nhận xe từ 15:00 đến 15:30 ngày 11/12 tại cửa số 2, kho A. Anh Hiền phụ trách tiếp nhận. Em sẽ xác nhận lại sau khi duyệt lịch.”

**Đạt khi** người xem nhận ra cùng một giá trị trong thư và phiếu, thấy giá trị được ẩn trong danh sách biến, thấy bản thử chặn bị từ chối và tự sửa được lời xác nhận. Phép thử này kiểm tra tiêu đề và nội dung thư theo bí mật đã lưu của dự án. PDF gốc và tệp gửi kèm cần được người gửi rà riêng.
