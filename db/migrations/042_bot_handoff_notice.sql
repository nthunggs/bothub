-- Bot chuyển hội thoại cho nhân viên: dòng báo mờ trong khung chat, và mốc để hội thoại nổi lên đầu danh sách như có tin mới.
CREATE TABLE conversation_notices (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('bot_handoff')),
  note TEXT NOT NULL CHECK (char_length(note) BETWEEN 1 AND 300),
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX conversation_notices_conv_idx ON conversation_notices (conversation_id, at);

ALTER TABLE conversations
  -- Lúc bot chuyển cho nhân viên gần nhất: danh sách xếp theo mốc mới hơn giữa tin cuối và mốc này; ai chưa mở từ mốc này thì thấy chưa đọc
  ADD COLUMN attention_at TIMESTAMPTZ,
  -- Gian vừa bật bot: hội thoại nhân viên đang giữ (hoặc đã xong) về bot khi khách nhắn tin tiếp theo; nhân viên thao tác thì cờ tắt
  ADD COLUMN bot_takes_next BOOLEAN NOT NULL DEFAULT false;
