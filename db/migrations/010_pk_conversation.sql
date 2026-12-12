-- Màn hội thoại kiểu Pancake: ghi chú dạng danh sách, đánh dấu sao, đánh dấu chưa đọc, người đang xem, lịch sử gắn thẻ,
-- thông tin khách tự nhận từ tin nhắn, cờ spam và chặn. Chỉ thêm, không đổi dữ liệu cũ.

ALTER TABLE conversations
  ADD COLUMN has_phone BOOLEAN NOT NULL DEFAULT false,        -- tin khách có số điện thoại Việt Nam
  ADD COLUMN customer_phone TEXT,                             -- số mới nhất khách nhắn, dạng 0xxxxxxxxx
  ADD COLUMN customer_email TEXT,
  ADD COLUMN customer_birthday TEXT CHECK (customer_birthday IS NULL OR char_length(customer_birthday) <= 20),
  ADD COLUMN customer_address TEXT CHECK (customer_address IS NULL OR char_length(customer_address) <= 300),
  ADD COLUMN contact_scanned_at TIMESTAMPTZ,                  -- lần quét SĐT/email gần nhất (quét lại khi có tin khách mới hơn)
  ADD COLUMN spam_reported_at TIMESTAMPTZ,
  ADD COLUMN spam_reported_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN blocked_at TIMESTAMPTZ,
  ADD COLUMN blocked_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN block_reason TEXT CHECK (block_reason IS NULL OR char_length(block_reason) <= 200),
  ADD COLUMN source_ref JSONB;                                -- bài viết, quảng cáo khách bấm vào; để trống thì lấy từ meta
CREATE INDEX conversations_phone_idx ON conversations (has_phone) WHERE has_phone;

CREATE TABLE conversation_notes (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX conversation_notes_conv_idx ON conversation_notes (conversation_id, created_at);

-- Ghi chú một dòng cũ (conversations.note) thành ghi chú đầu tiên trong danh sách
INSERT INTO conversation_notes (conversation_id, user_id, body, created_at)
SELECT id, note_by, note, COALESCE(note_at, updated_at) FROM conversations WHERE note IS NOT NULL AND btrim(note) <> '';

CREATE TABLE conversation_stars (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, conversation_id)
);
CREATE INDEX conversation_stars_conv_idx ON conversation_stars (conversation_id);

-- "Đánh dấu chưa đọc" của riêng một người; mở hội thoại thì xoá dấu
CREATE TABLE conversation_unread_marks (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  marked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, conversation_id)
);

-- Ai đang xem: còn hiệu lực khi seen_at trong 60 giây gần nhất
CREATE TABLE conversation_views (
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, user_id)
);

-- Lịch sử gắn và gỡ thẻ (tên thẻ lưu kèm để còn đọc được khi thẻ bị xoá)
CREATE TABLE label_events (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  label_id BIGINT REFERENCES labels(id) ON DELETE SET NULL,
  label_name TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('add','remove')),
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX label_events_conv_idx ON label_events (conversation_id, at);
CREATE INDEX label_events_label_idx ON label_events (label_id, at);
