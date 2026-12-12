-- Công cụ hộp thư: mẫu trả lời nhanh (gõ / để chèn), nhãn hội thoại, ghi chú về khách.
-- Mẫu và nhãn dùng chung cho mọi gian; Trưởng nhóm CS trở lên quản lý.

-- shortcut = tên gõ tắt sau dấu /, chữ thường không dấu
CREATE TABLE quick_replies (
  id BIGSERIAL PRIMARY KEY,
  shortcut TEXT NOT NULL UNIQUE CHECK (shortcut ~ '^[a-z0-9_-]{1,24}$'),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- tone: một trong 6 màu chip của giao diện (0–5)
-- name_key: tên đã về chữ thường do máy chủ tính (không dựa vào lower() của Postgres, vì DB locale C không đổi được chữ có dấu), chống trùng tên khác hoa thường
CREATE TABLE labels (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 24),
  name_key TEXT NOT NULL UNIQUE,
  tone SMALLINT NOT NULL DEFAULT 0 CHECK (tone BETWEEN 0 AND 5),
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE conversation_labels (
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  label_id BIGINT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  added_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, label_id)
);
CREATE INDEX conversation_labels_label_idx ON conversation_labels (label_id);

-- Ghi chú của nhân viên về khách (khác handoff_note là lý do bot chuyển nhân viên)
ALTER TABLE conversations
  ADD COLUMN note TEXT CHECK (note IS NULL OR char_length(note) <= 1000),
  ADD COLUMN note_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN note_at TIMESTAMPTZ;
