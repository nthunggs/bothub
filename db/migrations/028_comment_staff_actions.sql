-- Nút trên từng bình luận khách trong hội thoại bình luận Facebook, Instagram (như Pancake): "Thích" và "Nhắn riêng". Chỉ thêm, không đổi gì cũ.
-- comment_likes: page đã thích bình luận nào (một dòng mỗi bình luận, bỏ thích thì xoá dòng). Gắn với dòng tin của bình luận nên xoá tin
-- (dọn theo hạn giữ, xoá dữ liệu khách) thì dấu thích đi theo.
CREATE TABLE IF NOT EXISTS comment_likes (
  message_id BIGINT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  liked_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  liked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Nhắn riêng bằng tay dùng chung bảng private_replies với luật bình luận (mỗi bình luận một lần). Meta trả mã khách trên Messenger/Instagram
-- (recipient_id) khi nhắn riêng xong: ghi lại để khung chat mở đúng hộp thư của khách. Dòng cũ để trống.
ALTER TABLE private_replies ADD COLUMN IF NOT EXISTS recipient_id TEXT;
