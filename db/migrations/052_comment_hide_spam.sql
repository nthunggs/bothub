-- Bình luận spam tự ẩn theo Cài đặt chung của gian: thêm lý do 'spam' bên cạnh ẩn tự động, theo bài, theo luật, hàng loạt, ẩn tay.
ALTER TABLE comment_hides DROP CONSTRAINT IF EXISTS comment_hides_reason_check;
ALTER TABLE comment_hides ADD CONSTRAINT comment_hides_reason_check CHECK (reason IN ('auto','post','rule','bulk','manual','spam'));
