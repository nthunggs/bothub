-- Logo (ảnh đại diện) của từng gian. Meta: địa chỉ ảnh lấy từ Graph; Shopee/TikTok/Zalo: ảnh Quản trị tải lên hoặc dán.
-- Ảnh đã lưu trên đĩa ghi dạng 'local:avatars/<tên tệp>'; còn lại là địa chỉ https gốc (chỉ máy chủ gọi, không trả cho trình duyệt).
ALTER TABLE pages ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS avatar_updated_at TIMESTAMPTZ;
