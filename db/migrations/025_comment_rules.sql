-- Bình luận → nhắn riêng (Facebook, Instagram): luật theo gian và nhật ký từng lần chạy. Chỉ thêm bảng mới.
-- Bình luận khách mới (webhook trực tiếp, không phải tin kéo lịch sử) khớp luật bật đầu tiên theo thứ tự thì xếp một việc vào
-- comment_rule_actions; worker gửi nhắn riêng qua Meta (POST /{page}/messages, recipient.comment_id), trả lời công khai nếu có,
-- ẩn bình luận nếu bật. Mỗi (gian, bình luận) tối đa một việc nên bình luận không bao giờ được trả lời hai lần.
-- Bảng private_replies cũ (luồng Pancake) chỉ có mã bình luận và giờ gửi, bị dọn sau 30 ngày, nên không đủ để ghi luật, trạng thái, lỗi;
-- worker vẫn ghi thêm vào private_replies để hai luồng không cùng nhắn riêng một bình luận.
CREATE TABLE IF NOT EXISTS comment_rules (
  id BIGSERIAL PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  position INT NOT NULL DEFAULT 0,                 -- thứ tự ưu tiên trong gian (nhỏ chạy trước)
  match_all BOOLEAN NOT NULL DEFAULT false,        -- true = mọi bình luận (bỏ qua từ khoá)
  keywords TEXT[] NOT NULL DEFAULT '{}',           -- khớp nguyên từ, không phân biệt hoa thường và dấu
  post_ids TEXT[] NOT NULL DEFAULT '{}',           -- rỗng = mọi bài viết
  dm_text TEXT NOT NULL,                           -- tin nhắn riêng, có biến {ten} {gian}
  public_reply TEXT,                               -- trả lời công khai dưới bình luận; null = không trả lời
  hide_comment BOOLEAN NOT NULL DEFAULT false,     -- ẩn bình luận sau khi nhắn riêng
  once_per_post BOOLEAN NOT NULL DEFAULT true,     -- chỉ nhắn 1 lần cho mỗi khách trên mỗi bài viết (bình luận sau: bot xử lý như thường)
  match_accents BOOLEAN NOT NULL DEFAULT false,    -- true = khớp đúng dấu ("giá" không khớp "giả", "già")
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS comment_rules_page_idx ON comment_rules (page_id, position, id);

CREATE TABLE IF NOT EXISTS comment_rule_actions (
  id BIGSERIAL PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  rule_id BIGINT REFERENCES comment_rules(id) ON DELETE SET NULL,
  conversation_id BIGINT REFERENCES conversations(id) ON DELETE SET NULL,
  comment_id TEXT NOT NULL,
  comment_at TIMESTAMPTZ NOT NULL,                 -- giờ khách bình luận (Meta chỉ cho nhắn riêng trong 7 ngày)
  thread_id TEXT,                                  -- bình luận cấp 1 của luồng (Instagram chỉ trả lời được bình luận cấp 1)
  customer_id TEXT,                                -- mã người bình luận trên nền tảng
  post_id TEXT,                                    -- bài viết chứa bình luận
  customer_name TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'sent', 'failed', 'skipped')),
  private_status TEXT CHECK (private_status IN ('sent', 'failed', 'unknown')),
  public_status TEXT CHECK (public_status IN ('sent', 'failed', 'unknown', 'skipped')),
  hide_status TEXT CHECK (hide_status IN ('sent', 'failed', 'skipped')),
  error TEXT,                                      -- lý do lỗi hoặc bỏ qua (tiếng Việt, không chứa nội dung bình luận); 'da_nhan_tren_bai' = khách đã được nhắn trên bài này
  attempts INT NOT NULL DEFAULT 0,
  not_before TIMESTAMPTZ NOT NULL DEFAULT now(),   -- lỗi tạm thì hẹn lại, tối đa 3 lần (không thử lại dồn dập)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  UNIQUE (page_id, comment_id)
);
CREATE INDEX IF NOT EXISTS comment_rule_actions_queue_idx ON comment_rule_actions (not_before, id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS comment_rule_actions_rule_idx ON comment_rule_actions (rule_id, status);
CREATE INDEX IF NOT EXISTS comment_rule_actions_page_idx ON comment_rule_actions (page_id, started_at DESC);
CREATE INDEX IF NOT EXISTS comment_rule_actions_customer_post_idx ON comment_rule_actions (page_id, customer_id, post_id);
