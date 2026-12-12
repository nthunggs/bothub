-- Ảnh, tệp gắn sẵn vào mẫu trả lời nhanh (Cài đặt > Hỗ trợ trả lời): chọn mẫu ở khung chat thì tệp vào danh sách gửi kèm của tin.
-- Tệp nằm trong thư mục lưu trữ chung của tin đi; việc dọn tệp mồ côi coi dòng ở đây là tệp còn dùng.
CREATE TABLE quick_reply_files (
  id UUID PRIMARY KEY,
  quick_reply_id BIGINT NOT NULL REFERENCES quick_replies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('image','file')),
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX quick_reply_files_reply_idx ON quick_reply_files (quick_reply_id, created_at);
