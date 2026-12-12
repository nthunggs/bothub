-- Hộp thư riêng của bot (bỏ Pancake): hội thoại và tin nhắn lưu ở đây, nhân viên đọc và trả lời trong trang quản trị.
-- Page / gian của kênh mới không có token Pancake.
ALTER TABLE pages ALTER COLUMN page_token_enc DROP NOT NULL;

-- status: bot = bot đang trả lời; draft = có nháp chờ duyệt; staff = nhân viên đang xử lý (bot im); closed = xong
CREATE TABLE conversations (
  id BIGSERIAL PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,                     -- id hội thoại trên nền tảng / app nguồn
  source TEXT NOT NULL CHECK (source IN ('inbox','comment')),
  customer_external_id TEXT,
  customer_name TEXT,
  status TEXT NOT NULL DEFAULT 'bot' CHECK (status IN ('bot','draft','staff','closed')),
  assignee_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  draft_turn_id BIGINT REFERENCES turns(id) ON DELETE SET NULL,
  needs_check BOOLEAN NOT NULL DEFAULT false,    -- gửi mà không rõ khách đã nhận chưa: nhân viên kiểm tay
  needs_check_note TEXT,
  handoff_note TEXT,                             -- vì sao bot chuyển nhân viên (lý do ngắn, không phải lỗi thô)
  unread INT NOT NULL DEFAULT 0,
  last_message_at TIMESTAMPTZ,
  last_customer_at TIMESTAMPTZ,
  last_preview TEXT,
  meta JSONB,                                    -- order_id, product_id, video_id… lần gần nhất
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (page_id, external_id)
);
CREATE INDEX conversations_list_idx ON conversations (status, last_message_at DESC);
CREATE INDEX conversations_page_idx ON conversations (page_id, last_message_at DESC);

-- sender: customer | bot | staff. send_status cho tin đi: sending | sent | failed | unknown
CREATE TABLE messages (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  external_id TEXT,
  sender TEXT NOT NULL CHECK (sender IN ('customer','bot','staff')),
  staff_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  text TEXT NOT NULL DEFAULT '',
  attachments JSONB,
  meta JSONB,
  send_status TEXT,
  send_error TEXT,
  idempotency_key TEXT UNIQUE,
  at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX messages_external_uq ON messages (conversation_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX messages_conv_idx ON messages (conversation_id, at);
CREATE INDEX messages_at_idx ON messages (at);
