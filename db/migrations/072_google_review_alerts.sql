-- Theo dõi đánh giá Google ở mức "báo gấp" tới khi có câu trả lời công khai: báo lúc khách hạ sao, nhắc khi chưa ai nhận, báo lên khi quá hạn.
-- Chỉ thêm cột, không đổi dòng cũ: đánh giá đã có trước khi cài không bị nhắc bù (bad_since để trống).
ALTER TABLE google_reviews
  ADD COLUMN IF NOT EXISTS bad_since TIMESTAMPTZ,       -- lúc đánh giá bắt đầu cần xử lý (đánh giá mới ở mức báo gấp, hoặc lúc khách hạ sao); NULL = không theo dõi
  ADD COLUMN IF NOT EXISTS lowered_from SMALLINT,       -- số sao trước khi khách hạ; NULL = đánh giá mới
  ADD COLUMN IF NOT EXISTS bad_alerted_at TIMESTAMPTZ,  -- đã gửi tin báo đầu tiên
  ADD COLUMN IF NOT EXISTS remind_at TIMESTAMPTZ,       -- đã nhắc vì chưa ai nhận
  ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ;    -- đã báo quá hạn chưa trả lời công khai
CREATE INDEX IF NOT EXISTS google_reviews_bad_idx ON google_reviews (bad_since) WHERE bad_since IS NOT NULL;

-- Đã báo "không đọc được đánh giá của gian này"; đọc lại được thì báo một tin rồi xoá mốc
ALTER TABLE page_review_sync ADD COLUMN IF NOT EXISTS lost_alerted_at TIMESTAMPTZ;
