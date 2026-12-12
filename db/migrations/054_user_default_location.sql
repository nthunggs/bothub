-- Kho chính của nhân viên được phân nhiều kho: dùng làm kho mặc định khi xem tồn, gửi sản phẩm, tạo đơn ở gian không gắn kho
-- (hoặc gắn kho người đó không được phép). Trống thì giữ cách cũ: kho có mã nhỏ nhất. Phải nằm trong user_sapo_locations (kiểm ở API).
ALTER TABLE users ADD COLUMN IF NOT EXISTS sapo_default_location_id BIGINT;
