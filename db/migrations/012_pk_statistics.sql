-- Thống kê kiểu Pancake, tab Sao lưu: mỗi yêu cầu xuất tin nhắn là một dòng, nội dung file giữ trong bảng tới khi quá 30 ngày (máy chủ dọn mỗi lần có yêu cầu mới).
-- Các số thống kê khác tính thẳng từ messages, conversations, conversation_labels nên không thêm bảng tổng hợp.
CREATE TABLE pk_stat_exports (
  id BIGSERIAL PRIMARY KEY,
  requested_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  page_ids BIGINT[] NOT NULL,
  source TEXT NOT NULL DEFAULT 'messages' CHECK (source IN ('messages')),
  from_at TIMESTAMPTZ NOT NULL,
  to_at TIMESTAMPTZ NOT NULL,
  filters JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done','failed')),
  row_count INT NOT NULL DEFAULT 0,
  file_name TEXT,
  content TEXT,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX pk_stat_exports_created_idx ON pk_stat_exports (created_at DESC);
