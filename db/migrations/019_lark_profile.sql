-- Hồ sơ Lark của người đăng nhập: tên Lark và ảnh đại diện (ảnh nhỏ, máy chủ tải về để trình duyệt không gọi CDN ngoài).
ALTER TABLE users ADD COLUMN IF NOT EXISTS lark_name TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS lark_avatar BYTEA;
ALTER TABLE users ADD COLUMN IF NOT EXISTS lark_avatar_type TEXT;
