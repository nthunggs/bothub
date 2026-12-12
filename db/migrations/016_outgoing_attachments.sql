-- Ảnh và tệp nhân viên gửi kèm trong ô soạn. Tệp nằm trên đĩa của máy chủ (thư mục UPLOAD_DIR); bảng này giữ thông tin
-- và là chỗ kiểm quyền theo gian khi tải lại. messages.attachments giữ bản rút gọn để giao diện vẽ bong bóng (không có đường dẫn đĩa).
CREATE TABLE outgoing_attachments (
  id UUID PRIMARY KEY,
  message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  position SMALLINT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'file')),
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id, position)
);
