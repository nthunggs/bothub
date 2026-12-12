-- Bình luận botHub đã ẩn trên Facebook, Instagram: tự động theo Cài đặt chung, theo từng bài (mục Bài viết), theo luật bình luận,
-- hoặc ẩn hàng loạt ở Công cụ. Ghi lại để hiện "Đã ẩn" trong khung chat, không ẩn lặp, và hiện lại đúng hạn.
CREATE TABLE comment_hides (
  message_id BIGINT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  comment_id TEXT NOT NULL,
  -- auto: Cài đặt chung của gian | post: cấu hình của bài | rule: luật bình luận | bulk: ẩn hàng loạt
  reason TEXT NOT NULL CHECK (reason IN ('auto','post','rule','bulk')),
  hidden_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Hạn tự hiện lại (Cài đặt chung > "hiển thị lại sau"); NULL = không tự hiện lại
  unhide_at TIMESTAMPTZ,
  unhide_attempts SMALLINT NOT NULL DEFAULT 0,
  unhide_error TEXT
);
CREATE INDEX comment_hides_due_idx ON comment_hides (unhide_at) WHERE unhide_at IS NOT NULL;
