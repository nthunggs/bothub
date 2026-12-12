-- Auto inbox theo từng bài viết: khách bình luận dưới bài được bật thì gian tự nhắn riêng (và tuỳ ô tích: thích, trả lời công khai, ẩn).
-- Chỉ thêm bảng, cột; không xoá, không đổi dòng cũ. Mọi bài mặc định tắt: không có bản ghi hoặc enabled = false thì không bao giờ chạy.
-- Bảng comment_rules (luật nhiều tầng theo từ khoá) giữ nguyên cho màn cũ; Auto inbox dùng bảng riêng vì cần đúng một bản ghi mỗi bài,
-- danh sách mẫu câu, ảnh, các ô thích/trả lời và không dùng biến kiểu cũ {ten}, {gian}.
CREATE TABLE IF NOT EXISTS post_auto_inbox (
  id BIGSERIAL PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  post_ref TEXT NOT NULL CHECK (char_length(post_ref) BETWEEN 1 AND 200),  -- mã bài như ở màn Bài viết (post_id trong meta của hội thoại bình luận)
  enabled BOOLEAN NOT NULL DEFAULT false,
  enabled_at TIMESTAMPTZ,                          -- lần bật gần nhất: bình luận có trước mốc này không bao giờ được nhắn
  use_shared_dm BOOLEAN NOT NULL DEFAULT true,     -- true = dùng mẫu tin nhắn riêng chung của gian; false = dm_templates và ảnh riêng của bài
  dm_templates TEXT[] NOT NULL DEFAULT '{}',       -- 1–10 mẫu khi use_shared_dm = false
  match_all BOOLEAN NOT NULL DEFAULT true,         -- true = mọi bình luận; false = chỉ bình luận chứa từ khoá
  keywords TEXT[] NOT NULL DEFAULT '{}',
  match_accents BOOLEAN NOT NULL DEFAULT false,
  once_per_customer BOOLEAN NOT NULL DEFAULT true, -- mỗi khách một lần mỗi bài
  hide_comment BOOLEAN NOT NULL DEFAULT false,     -- ẩn bình luận sau khi nhắn riêng
  auto_like BOOLEAN NOT NULL DEFAULT false,        -- thích bình luận sau khi nhắn riêng (chỉ Facebook)
  auto_reply BOOLEAN NOT NULL DEFAULT false,       -- trả lời công khai sau khi nhắn riêng
  reply_templates TEXT[] NOT NULL DEFAULT '{}',    -- rỗng = ngẫu nhiên cả bộ mẫu của gian; có mẫu = chỉ bốc trong danh sách này
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (page_id, post_ref)
);
CREATE INDEX IF NOT EXISTS post_auto_inbox_enabled_idx ON post_auto_inbox (page_id) WHERE enabled;

-- Ảnh đính kèm tin nhắn riêng: một ảnh cho Mẫu chung của gian (post_ref NULL) hoặc một ảnh riêng cho một bài.
-- Tệp là tài nguyên của mẫu (như tệp gắn vào mẫu trả lời nhanh): giữ tới khi mẫu đổi ảnh hoặc gỡ ảnh, gian bị xoá thì đi theo;
-- việc dọn tệp mồ côi coi dòng ở đây là tệp còn dùng.
CREATE TABLE IF NOT EXISTS auto_inbox_files (
  id UUID PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  post_ref TEXT,
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS auto_inbox_files_scope_idx ON auto_inbox_files (page_id, COALESCE(post_ref, ''));

-- Nhật ký từng lần chạy: việc thuộc Auto inbox nào, kết quả thích bình luận, mốc dồn sang hôm sau khi quá trần ngày.
ALTER TABLE comment_rule_actions ADD COLUMN IF NOT EXISTS auto_inbox_id BIGINT REFERENCES post_auto_inbox(id) ON DELETE SET NULL;
ALTER TABLE comment_rule_actions ADD COLUMN IF NOT EXISTS like_status TEXT CHECK (like_status IN ('sent', 'failed', 'skipped'));
ALTER TABLE comment_rule_actions ADD COLUMN IF NOT EXISTS deferred_at TIMESTAMPTZ;  -- lần đầu bị dồn sang hôm sau (quá trần ngày)
CREATE INDEX IF NOT EXISTS comment_rule_actions_auto_idx ON comment_rule_actions (auto_inbox_id, status) WHERE auto_inbox_id IS NOT NULL;
