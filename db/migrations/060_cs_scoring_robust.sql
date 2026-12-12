-- Chấm điểm CS bền hơn: mẫu đã chấm được lưu ngay để chạy tiếp sau khi worker khởi động lại hoặc AI lỗi, lượt thiếu mẫu hiện rõ.
-- Chỉ thêm cột và bảng mới; lượt cũ giữ nguyên (missing_samples = 0).
ALTER TABLE cs_score_runs
  ADD COLUMN missing_samples INT NOT NULL DEFAULT 0,   -- số mẫu còn chưa chấm được vì AI lỗi khi lượt kết thúc
  ADD COLUMN fail_summary JSONB,                       -- {total, reasons:[{code, reason, n}], example}; không chứa nội dung hội thoại
  ADD COLUMN resume_count INT NOT NULL DEFAULT 0;      -- số lần worker khởi động lại giữa chừng và chạy tiếp

-- Điểm từng mẫu của lượt chấm tay, theo kỳ: lượt chạy tiếp, chấm lại cùng kỳ dùng lại, không trả tiền AI hai lần.
-- fp = độ dài bản hội thoại đã chấm; hội thoại đổi (có tin mới trong kỳ) thì chấm lại.
CREATE TABLE cs_run_samples (
  period_from DATE NOT NULL,
  period_to DATE NOT NULL,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  staff_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fp INT NOT NULL,
  result JSONB NOT NULL,
  cost_vnd NUMERIC(12,4) NOT NULL DEFAULT 0,
  scored_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (period_from, period_to, conversation_id, staff_user_id)
);
CREATE INDEX cs_run_samples_scored_idx ON cs_run_samples (scored_at);

-- Lượt đêm: paused = dừng giữa chừng (cổng AI lỗi, worker khởi động lại, còn hội thoại chưa chấm), sẽ chạy tiếp ở lần khởi động sau hoặc đêm sau.
ALTER TABLE cs_auto_runs DROP CONSTRAINT IF EXISTS cs_auto_runs_status_check;
ALTER TABLE cs_auto_runs ADD CONSTRAINT cs_auto_runs_status_check CHECK (status IN ('running','paused','done','failed'));
ALTER TABLE cs_auto_runs
  ADD COLUMN resume_count INT NOT NULL DEFAULT 0,
  ADD COLUMN fail_summary JSONB;
