-- Bài viết: chủ đề và cờ theo bài. Danh sách bài dựng từ hội thoại bình luận (conversations.source='comment'),
-- post_ref là post_id (Facebook, Instagram) hoặc video_id (TikTok) trong conversations.meta.
CREATE TABLE post_prefs (
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  post_ref TEXT NOT NULL CHECK (char_length(post_ref) BETWEEN 1 AND 200),
  topic TEXT CHECK (topic IS NULL OR char_length(topic) BETWEEN 1 AND 40),
  ignored BOOLEAN NOT NULL DEFAULT false,                 -- bỏ qua bình luận: cờ lưu ở bot-cs
  hidden_comments TEXT NOT NULL DEFAULT 'none' CHECK (hidden_comments IN ('none','all','phone')),  -- ẩn bình luận: cờ lưu ở bot-cs
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (page_id, post_ref)
);
CREATE INDEX post_prefs_topic_idx ON post_prefs (page_id, topic) WHERE topic IS NOT NULL;
-- Dựng danh sách bài: lọc hội thoại bình luận theo gian
CREATE INDEX conversations_comment_page_idx ON conversations (page_id) WHERE source = 'comment';
