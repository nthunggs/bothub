-- Mẫu câu tự động của từng Trang (lời chào, trả lời nhanh của hộp thư Meta) học từ các tin đã gắn cờ tự động.
-- Mỗi dòng: Trang này đã thấy mẫu câu (hash của câu sau khi bỏ tên khách) tự động ở hội thoại này.
-- Số hội thoại khác nhau trong 30 ngày đủ ngưỡng thì tin cùng mẫu của Trang là tin tự động, bất kể về sau tin khách bao lâu.
CREATE TABLE meta_auto_patterns (
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  pattern_hash TEXT NOT NULL,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (page_id, pattern_hash, conversation_id)
);
CREATE INDEX meta_auto_patterns_seen_idx ON meta_auto_patterns (seen_at);
