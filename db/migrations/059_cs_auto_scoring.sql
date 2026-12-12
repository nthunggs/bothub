-- Chấm điểm CS tự động mỗi đêm (23:00 giờ Việt Nam): điểm chất lượng của từng hội thoại theo từng nhân viên theo ngày.
-- Điểm tuần, tháng lấy từ các dòng đã chấm; hội thoại đã chấm trong ngày thì không chấm lại (khoá chính). Cấu hình ở settings.cs_auto_scoring.
CREATE TABLE cs_auto_scores (
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  staff_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day DATE NOT NULL,                -- ngày nhân viên trả lời, giờ Việt Nam
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  score NUMERIC(5,1),               -- điểm hội thoại 0-100, null nếu không chấm được
  result JSONB NOT NULL,            -- SampleScore: điểm từng tiêu chí kèm câu trích
  cost_vnd NUMERIC(12,4) NOT NULL DEFAULT 0,
  scored_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, staff_user_id, day)
);
CREATE INDEX cs_auto_scores_staff_day_idx ON cs_auto_scores (staff_user_id, day);

-- Mỗi đêm một lượt: day là khoá nên lỗi hay khởi động lại cũng không chạy lại cùng ngày (không đốt tiền AI lặp).
CREATE TABLE cs_auto_runs (
  day DATE PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('all','sample')),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  eligible INT NOT NULL DEFAULT 0,  -- hội thoại đủ điều kiện (chưa chấm)
  planned INT NOT NULL DEFAULT 0,   -- số định chấm sau khi áp mức chấm và giới hạn đêm
  scored INT NOT NULL DEFAULT 0,
  ai_calls INT NOT NULL DEFAULT 0,
  ai_errors INT NOT NULL DEFAULT 0,
  tokens_in BIGINT NOT NULL DEFAULT 0,
  tokens_out BIGINT NOT NULL DEFAULT 0,
  cost_vnd NUMERIC(14,2) NOT NULL DEFAULT 0,
  stop_reason TEXT,                 -- het_han_muc | gioi_han_dem | ai_loi
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
