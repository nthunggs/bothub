-- Giới tính của khách để xưng hô (anh, chị) trong câu trả lời bình luận tự động khi nhắn riêng.
-- Nhân viên chọn lúc nhắn riêng thì lưu lại; để trống = chưa rõ, hệ thống đoán theo tên.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS customer_gender TEXT CHECK (customer_gender IS NULL OR customer_gender IN ('male', 'female'));
