-- Gửi tin hàng loạt trong khung nền tảng cho phép. Chỉ thêm bảng mới.
-- Quản trị/Quản lý soạn một tin (chữ + tối đa một ảnh) cho nhóm khách (gian, thẻ, khách nhắn trong N giờ). Khi tạo, mỗi khách một dòng
-- broadcast_recipients: trong khung cho phép thì 'queued', ngoài khung thì 'skipped' kèm lý do. Worker gửi lần lượt, giãn theo gian,
-- kiểm lại khung ngay lúc gửi; bấm Dừng thì các dòng còn chờ thành 'cancelled'.
-- Ảnh tải lên cho đợt gửi (lưu trên đĩa như ảnh nhân viên gửi). Tên tệp trên đĩa là id nên việc dọn tệp mồ côi nhận ra;
-- ảnh không gắn vào đợt nào sau 1 ngày thì bỏ dòng, tệp được dọn ở lượt sau.
CREATE TABLE IF NOT EXISTS broadcast_uploads (
  id UUID PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('image')),
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INT NOT NULL,
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadcasts (
  id BIGSERIAL PRIMARY KEY,
  text TEXT NOT NULL,
  image_id UUID REFERENCES broadcast_uploads(id) ON DELETE SET NULL,  -- null = chỉ chữ
  page_ids BIGINT[] NOT NULL,
  label_ids BIGINT[] NOT NULL DEFAULT '{}',        -- rỗng = không lọc theo thẻ
  within_hours INT,                                -- khách nhắn trong N giờ; null = không lọc thêm (khung nền tảng vẫn áp dụng)
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'stopped', 'done')),
  total INT NOT NULL DEFAULT 0,
  eligible INT NOT NULL DEFAULT 0,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  stopped_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  stopped_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS broadcasts_created_idx ON broadcasts (created_at DESC);

CREATE TABLE IF NOT EXISTS broadcast_recipients (
  id BIGSERIAL PRIMARY KEY,
  broadcast_id BIGINT NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  customer_key TEXT NOT NULL,                      -- mã khách trên gian (hoặc mã hội thoại khi không có): một khách một dòng mỗi đợt
  customer_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'unknown', 'skipped', 'cancelled')),
  reason TEXT,                                     -- lý do bỏ qua hoặc lỗi gửi (tiếng Việt)
  message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
  attempts INT NOT NULL DEFAULT 0,
  not_before TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  UNIQUE (broadcast_id, conversation_id),
  UNIQUE (broadcast_id, page_id, customer_key)
);
CREATE INDEX IF NOT EXISTS broadcast_recipients_queue_idx ON broadcast_recipients (broadcast_id, id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS broadcast_recipients_page_idx ON broadcast_recipients (page_id, started_at DESC);
