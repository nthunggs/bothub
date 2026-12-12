-- Xin đánh giá Google: nhân viên bấm một nút đưa link đánh giá của cơ sở vào ô soạn; tin chứa link gửi đi thì ghi một lượt xin.
-- Đánh giá mới về thì ghép với lượt xin (tên khách, hoặc lời đánh giá nhắc tên nhân viên) để tính điểm riêng "Đánh giá Google".
--  - google_store_locations: nối kho Sapo với cửa hàng (gian Google). Cơ sở của nhân viên = Kho chính của họ (Cài đặt › Nhân viên), link đánh giá lấy theo cửa hàng nối với kho đó.
--  - pages.review_url_override: link viết đánh giá nhập tay cho gian Google khi Google không trả newReviewUri.
--  - google_reviews.review_created_at: giờ khách viết đánh giá (khác giờ sửa), để tính theo kỳ.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới. Chỉ thêm cột và bảng; mã cũ không đụng tới.
CREATE TABLE IF NOT EXISTS google_store_locations (
  sapo_location_id BIGINT PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE pages ADD COLUMN IF NOT EXISTS review_url_override TEXT;
ALTER TABLE google_reviews ADD COLUMN IF NOT EXISTS review_created_at TIMESTAMPTZ;
UPDATE google_reviews SET review_created_at = review_updated_at WHERE review_created_at IS NULL;

CREATE TABLE IF NOT EXISTS google_review_requests (
  id BIGSERIAL PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,           -- cơ sở (gian Google) của link đã gửi
  staff_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  conversation_id BIGINT REFERENCES conversations(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL DEFAULT '',                                    -- tên hiển thị của khách lúc xin
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  matched_review_id TEXT                                                     -- đánh giá đã ghép với lượt xin này (mỗi lượt ghép một đánh giá)
);
CREATE INDEX IF NOT EXISTS google_review_requests_page_idx ON google_review_requests (page_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS google_review_requests_staff_idx ON google_review_requests (staff_user_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS google_review_requests_conv_idx ON google_review_requests (conversation_id, page_id, sent_at DESC);

CREATE TABLE IF NOT EXISTS google_review_attributions (
  page_id BIGINT NOT NULL,
  review_id TEXT NOT NULL,
  staff_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,              -- NULL + method 'manual' = Quản trị đã gỡ, không thuộc ai
  request_id BIGINT REFERENCES google_review_requests(id) ON DELETE SET NULL,
  method TEXT NOT NULL CHECK (method IN ('customer_name','staff_mention','manual')),
  set_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (page_id, review_id),
  FOREIGN KEY (page_id, review_id) REFERENCES google_reviews(page_id, review_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS google_review_attr_staff_idx ON google_review_attributions (staff_user_id);
