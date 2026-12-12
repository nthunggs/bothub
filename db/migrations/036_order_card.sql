-- Gửi thẻ đơn hàng cho khách sau khi nhân viên tạo đơn Sapo (yêu cầu 05/12/2026, theo mẫu Sapo Social):
-- Messenger nhận thẻ hoá đơn, kênh khác nhận tin chữ tóm tắt, kèm một tin xác nhận theo mẫu của gian. Chỉ thêm cột, mặc định không đổi gì cũ.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới (deploy/DEPLOY.md).

-- Mẫu tin xác nhận đơn hàng của gian (tối đa 1000 ký tự, chỗ điền {ten} {ma_don} {tong_tien} {dia_chi} {ten_gian}); trống = dùng mẫu mặc định
ALTER TABLE pages ADD COLUMN IF NOT EXISTS order_confirm_text TEXT CHECK (order_confirm_text IS NULL OR char_length(order_confirm_text) <= 1000);

-- Trạng thái gửi thẻ của đơn nháp đã duyệt: sending (đang gửi, khoá chống bấm đúp) | sent | failed (kèm card_error, gửi lại được) | skipped (nhân viên bỏ tích)
ALTER TABLE draft_orders ADD COLUMN IF NOT EXISTS card_status TEXT CHECK (card_status IS NULL OR card_status IN ('sending','sent','failed','skipped'));
ALTER TABLE draft_orders ADD COLUMN IF NOT EXISTS card_error TEXT;
ALTER TABLE draft_orders ADD COLUMN IF NOT EXISTS card_sent_at TIMESTAMPTZ;
