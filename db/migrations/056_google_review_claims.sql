-- Đánh giá Google: nhập lần đầu có mốc rõ ràng, luật số sao giành từng đánh giá trước khi xử lý.
-- (Chống hai tiến trình cùng đồng bộ một gian dùng khoá advisory của Postgres, không cần cột.)
--  - page_review_sync.initial_done_at: mốc nhập lần đầu xong của gian Google. NULL = lần đồng bộ sau vẫn là nhập lần đầu (đánh giá về như lịch sử),
--    kể cả khi lần trước lưu được một phần rồi lỗi. Gian đã đồng bộ thành công trước bản này coi như đã nhập lần đầu.
--  - google_reviews.rule_state thêm 'running': luật số sao đã giành đánh giá này, lượt khác không xử lý lại.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới. Chỉ thêm cột và nới điều kiện.
ALTER TABLE page_review_sync ADD COLUMN IF NOT EXISTS initial_done_at TIMESTAMPTZ;
UPDATE page_review_sync s SET initial_done_at = s.succeeded_at
  FROM pages p WHERE p.id = s.page_id AND p.channel_kind = 'google' AND s.succeeded_at IS NOT NULL AND s.initial_done_at IS NULL;

ALTER TABLE google_reviews DROP CONSTRAINT IF EXISTS google_reviews_rule_state_check;
ALTER TABLE google_reviews ADD CONSTRAINT google_reviews_rule_state_check
  CHECK (rule_state IS NULL OR rule_state IN ('pending','running','done','skipped','failed'));
