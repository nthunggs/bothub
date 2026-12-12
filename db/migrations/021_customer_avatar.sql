-- Ảnh đại diện khách (từ nền tảng). Chỉ lưu địa chỉ ảnh gốc và giờ lấy; ảnh không được lưu trên đĩa.
-- Địa chỉ có hạn (Instagram vài ngày, TikTok có chữ ký): máy chủ làm mới khi quá 3 ngày hoặc khi tải ảnh lỗi.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS customer_avatar_url TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS customer_avatar_at TIMESTAMPTZ;
