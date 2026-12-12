-- Đánh giá Google (Google Business Profile) vào hộp thư: kênh mới `google`, mỗi địa điểm là một gian, mỗi đánh giá là một hội thoại bình luận.
--  - pages.channel_kind thêm 'google'; gian Google có platform 'google', external_id = 'accounts/<a>/locations/<l>'.
--  - Mã làm mới Google (refresh token) lưu mã hoá ở channel_credentials kind 'google' (đăng nhập: account_id 'user:<sub>'; gian: account_id = external_id).
--  - google_reviews: trạng thái từng đánh giá (số sao, đã trả lời, nháp AI, việc theo luật số sao); xoá theo hội thoại.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới. Chỉ nới điều kiện và thêm bảng; mã cũ không đụng tới.
ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_channel_kind_check;
ALTER TABLE pages ADD CONSTRAINT pages_channel_kind_check
  CHECK (channel_kind IN ('pancake','meta','zalo_oa','zalo','tiktok','shopee','threads','google'));

CREATE TABLE IF NOT EXISTS google_reviews (
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  review_id TEXT NOT NULL,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  stars SMALLINT NOT NULL CHECK (stars BETWEEN 0 AND 5),          -- 0 = Google không trả số sao
  review_updated_at TIMESTAMPTZ NOT NULL,
  has_reply BOOLEAN NOT NULL DEFAULT false,
  reply_at TIMESTAMPTZ,
  ai_draft TEXT,
  ai_draft_at TIMESTAMPTZ,
  -- Việc theo luật số sao cho đánh giá mới: pending = chờ worker xử lý; done/skipped/failed = đã xử lý; NULL = không áp luật (nhập lần đầu)
  rule_state TEXT CHECK (rule_state IS NULL OR rule_state IN ('pending','done','skipped','failed')),
  rule_action TEXT,
  rule_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (page_id, review_id)
);
CREATE INDEX IF NOT EXISTS google_reviews_conv_idx ON google_reviews (conversation_id);
CREATE INDEX IF NOT EXISTS google_reviews_rule_idx ON google_reviews (rule_state) WHERE rule_state = 'pending';

-- Gian Google: lần quét đủ hạn giữ dữ liệu gần nhất (bắt câu trả lời viết thẳng trên Google cho đánh giá cũ); các vòng giữa chỉ lấy đánh giá mới sửa.
ALTER TABLE page_review_sync ADD COLUMN IF NOT EXISTS full_scan_at TIMESTAMPTZ;
