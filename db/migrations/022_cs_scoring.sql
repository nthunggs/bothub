-- Chấm điểm nhân sự trực chat page (ngưỡng duyệt 01/12/2026). Chỉ thêm bảng mới.
-- Mỗi lần bấm "Chấm điểm kỳ này" là một dòng cs_score_runs (xếp hàng, worker chạy nền, có tiến độ); kết quả theo người ở cs_scores.
-- Không có lịch tự động: chỉ chạy khi người có quyền bấm. Điểm không tự nối vào lương, thưởng.
CREATE TABLE cs_score_runs (
  id BIGSERIAL PRIMARY KEY,
  requested_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  page_ids BIGINT[] NOT NULL,
  period_from DATE NOT NULL,          -- ngày đầu của kỳ, giờ Việt Nam
  period_to DATE NOT NULL,            -- ngày cuối của kỳ, tính cả ngày này
  sample_per_staff INT NOT NULL DEFAULT 8 CHECK (sample_per_staff BETWEEN 1 AND 8),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  progress_done INT NOT NULL DEFAULT 0,
  progress_total INT NOT NULL DEFAULT 0,
  est_tokens INT NOT NULL DEFAULT 0,  -- ước tính lúc bấm
  tokens_in BIGINT NOT NULL DEFAULT 0,
  tokens_out BIGINT NOT NULL DEFAULT 0,
  cost_vnd NUMERIC(14,2) NOT NULL DEFAULT 0,
  ai_calls INT NOT NULL DEFAULT 0,
  ai_errors INT NOT NULL DEFAULT 0,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,   -- ngưỡng đã dùng cho lần chạy này
  summary JSONB,                               -- số liệu cả nhóm: theo giờ, khách chưa được trả lời
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  CHECK (period_to >= period_from)
);
CREATE INDEX cs_score_runs_created_idx ON cs_score_runs (created_at DESC);
CREATE INDEX cs_score_runs_queue_idx ON cs_score_runs (id) WHERE status IN ('queued','running');

CREATE TABLE cs_scores (
  id BIGSERIAL PRIMARY KEY,
  run_id BIGINT NOT NULL REFERENCES cs_score_runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('staff','bot','platform')),   -- bot = tin của bot; platform = trả lời thẳng trên app sàn (không biết ai)
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,          -- null với bot và platform, hoặc khi người đã bị xoá
  label TEXT NOT NULL,                                             -- tên hiện lúc chấm (tên Lark), hoặc "Bot", "Trả lời trên sàn"
  turns INT NOT NULL DEFAULT 0,                                    -- số lượt trả lời
  speed_score NUMERIC(5,1),
  quality_score NUMERIC(5,1),
  revenue_score NUMERIC(5,1),                                      -- để trống tới khi Quản trị đặt mục tiêu doanh thu ngày và có nguồn đơn
  total_score NUMERIC(5,1),                                        -- null với bot, platform
  sample_count INT NOT NULL DEFAULT 0,
  ranked BOOLEAN NOT NULL DEFAULT false,                           -- false khi dưới 20 lượt hoặc dưới 5 mẫu: nêu số, không xếp hạng
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,                       -- số đo, theo ngày, theo giờ, từng hội thoại mẫu kèm điểm và câu trích
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX cs_scores_run_idx ON cs_scores (run_id);
CREATE UNIQUE INDEX cs_scores_run_user_uq ON cs_scores (run_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX cs_scores_run_kind_uq ON cs_scores (run_id, kind) WHERE kind <> 'staff';
-- Mỗi lúc chỉ một lượt xếp hàng hoặc đang chạy (hai người bấm cùng lúc thì lượt sau bị từ chối)
CREATE UNIQUE INDEX cs_score_runs_one_active_uq ON cs_score_runs ((true)) WHERE status IN ('queued','running');
