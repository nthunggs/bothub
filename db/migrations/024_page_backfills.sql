-- Việc kéo lịch sử hội thoại của một gian cầu nối khi mới thêm gian (hoặc Quản trị bấm "Kéo lịch sử"). Chỉ thêm bảng mới.
-- Worker nhận từng việc 'queued', hỏi cầu nối danh sách hội thoại rồi lịch sử từng hội thoại, ghi vào hàng chờ như tin bình thường
-- (đánh dấu meta.backfill để bot không soạn, không tính chưa đọc). Mỗi gian tối đa một việc đang chờ hoặc đang chạy.
CREATE TABLE IF NOT EXISTS page_backfills (
  id BIGSERIAL PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  days INT NOT NULL CHECK (days BETWEEN 1 AND 30),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  conversations INT NOT NULL DEFAULT 0,          -- số hội thoại cầu nối trả về
  messages INT NOT NULL DEFAULT 0,               -- số tin đã đưa vào hàng chờ (tin đã có thì hàng chờ tự bỏ trùng)
  failed_conversations INT NOT NULL DEFAULT 0,   -- số hội thoại hỏi lịch sử bị lỗi
  error TEXT,                                    -- lý do thất bại hoặc ghi chú (tiếng Việt, không chứa nội dung chat)
  requested_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS page_backfills_active_idx ON page_backfills (page_id) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS page_backfills_page_idx ON page_backfills (page_id, id DESC);
