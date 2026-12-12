-- Nhân viên bấm "Ẩn" trên một bình luận trong hộp thư: thêm lý do 'manual' bên cạnh ẩn tự động, theo bài, theo luật, hàng loạt.
ALTER TABLE comment_hides DROP CONSTRAINT IF EXISTS comment_hides_reason_check;
ALTER TABLE comment_hides ADD CONSTRAINT comment_hides_reason_check CHECK (reason IN ('auto','post','rule','bulk','manual'));

-- Nhân viên sửa tay tên và số điện thoại khách ở khung Thông tin: tên đã sửa không bị tên của nền tảng ghi đè khi có tin mới,
-- số nhân viên nhập (nguồn 'staff') không bị lượt dò số trong tin nhắn thay.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS customer_name_locked BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_customer_phone_source_check;
ALTER TABLE conversations ADD CONSTRAINT conversations_customer_phone_source_check CHECK (customer_phone_source IS NULL OR customer_phone_source IN ('sapo', 'staff'));
