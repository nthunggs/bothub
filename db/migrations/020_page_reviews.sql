-- Đánh giá (recommendation) của page Facebook, đồng bộ từ Graph /{page-id}/ratings cho tab Đánh giá của Thống kê.
CREATE TABLE page_reviews (
  id BIGSERIAL PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  -- Graph không trả mã riêng cho mỗi đánh giá: đây là dấu vân (người đánh giá, giờ, nội dung) để đồng bộ lại không nhân đôi
  external_id TEXT NOT NULL,
  rating SMALLINT CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  recommendation_type TEXT CHECK (recommendation_type IS NULL OR recommendation_type IN ('positive', 'negative')),
  review_text TEXT,
  reviewer_name TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (page_id, external_id)
);
CREATE INDEX page_reviews_page_time_idx ON page_reviews (page_id, created_at DESC);

-- Lần đồng bộ gần nhất của mỗi page: để biết lỗi quyền, hạn nhịp 6 giờ và chặn bấm làm mới dồn dập.
CREATE TABLE page_review_sync (
  page_id BIGINT PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('ok', 'no_token', 'no_permission', 'error')),
  detail TEXT,
  fetched INT NOT NULL DEFAULT 0,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  succeeded_at TIMESTAMPTZ
);
