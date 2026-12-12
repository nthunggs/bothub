-- Bot CS: lược đồ ban đầu. Mỗi bảng ghi chú ngắn bằng tiếng Việt.

CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Người dùng trang quản trị. role: admin (Quản trị) | reviewer (Duyệt)
CREATE TABLE users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','reviewer')),
  password_hash TEXT,            -- scrypt; NULL nếu chỉ đăng nhập Lark
  lark_open_id TEXT UNIQUE,      -- gắn lần đầu đăng nhập Lark
  lark_email TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  failed_logins INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,           -- random 32 byte base64url
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

-- Một bot = một thương hiệu: sổ tay riêng, nguồn giá riêng.
CREATE TABLE bots (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,                       -- "Bot Gymplaza"
  brand TEXT NOT NULL,                      -- "Gymplaza"
  price_source TEXT NOT NULL DEFAULT 'none' CHECK (price_source IN ('none','sapo','poscake')),
  price_config_enc TEXT,                    -- JSON mã hoá: {store, apiKey, apiPassword} | {shopId, apiKey}
  price_last_check_at TIMESTAMPTZ,
  price_last_check_ok BOOLEAN,
  price_last_check_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Page đã nối từ Pancake. mode_*: off | draft | auto
CREATE TABLE pages (
  id BIGSERIAL PRIMARY KEY,
  pancake_page_id TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  platform TEXT NOT NULL,                   -- facebook | instagram | tiktok | zalo_oa | threads | whatsapp | other
  bot_id BIGINT REFERENCES bots(id) ON DELETE SET NULL,
  page_token_enc TEXT NOT NULL,             -- token page Pancake, mã hoá
  enabled BOOLEAN NOT NULL DEFAULT false,   -- công tắc bot của page
  follow_global BOOLEAN NOT NULL DEFAULT true, -- theo công tắc tổng
  mode_inbox TEXT NOT NULL DEFAULT 'off' CHECK (mode_inbox IN ('off','draft','auto')),
  mode_comment TEXT NOT NULL DEFAULT 'off' CHECK (mode_comment IN ('off','draft','auto')),
  mode_private_reply TEXT NOT NULL DEFAULT 'off' CHECK (mode_private_reply IN ('off','draft','auto')),
  pilot BOOLEAN NOT NULL DEFAULT false,
  last_event_at TIMESTAMPTZ,
  connect_status TEXT,                      -- connected | disconnected (từ webhook connect_status)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Cài đặt toàn cục, mỗi khoá một dòng (global_paused, handoff_tag, retention_days, ai_budget_vnd...)
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Kết nối AI theo thứ tự dự phòng
CREATE TABLE ai_providers (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,                       -- "Claude API", "9router", "OpenAI API"...
  kind TEXT NOT NULL CHECK (kind IN ('anthropic','openai_compatible')),
  base_url TEXT,                            -- cho openai_compatible
  model TEXT NOT NULL,
  api_key_enc TEXT,
  position INT NOT NULL DEFAULT 100,
  enabled BOOLEAN NOT NULL DEFAULT false,   -- chỉ bật được khi eval đạt
  eval_score NUMERIC,
  eval_price_errors INT,
  eval_at TIMESTAMPTZ,
  monthly_budget_vnd BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Hàng chờ sự kiện webhook (bỏ trùng theo dedupe_key)
CREATE TABLE events (
  id BIGSERIAL PRIMARY KEY,
  dedupe_key TEXT UNIQUE NOT NULL,
  pancake_page_id TEXT NOT NULL,
  event_type TEXT NOT NULL,                 -- messaging | conversation | post | connect_status | subscription
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','done','failed','skipped')),
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);
CREATE INDEX events_status_idx ON events (status, received_at);

-- Mỗi lượt bot xử lý một tin khách
CREATE TABLE turns (
  id BIGSERIAL PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  bot_id BIGINT REFERENCES bots(id) ON DELETE SET NULL,
  conversation_id TEXT NOT NULL,
  message_id TEXT,
  source TEXT NOT NULL CHECK (source IN ('inbox','comment','private_reply')),
  customer_name TEXT,
  customer_message TEXT NOT NULL,
  context_messages JSONB,                   -- 5–10 tin gần nhất
  route TEXT NOT NULL,                      -- template | ai | handoff | skipped | blocked
  template_id BIGINT,
  ai_provider_id BIGINT REFERENCES ai_providers(id) ON DELETE SET NULL,
  ai_raw JSONB,                             -- phản hồi JSON của AI
  draft_text TEXT,
  tools_used JSONB,
  guard_result JSONB,                       -- {ok, reasons[]}
  confidence TEXT,                          -- high | medium | low
  outcome TEXT NOT NULL,                    -- drafted | sent | handoff | blocked | skipped | error
  outcome_reason TEXT,
  staff_final_text TEXT,                    -- câu nhân viên gửi thật (học)
  staff_action TEXT,                        -- verbatim | edited | discarded | null
  platform_rule_note TEXT,                  -- "còn 3 giờ trong cửa sổ 24 giờ"
  input_tokens INT, output_tokens INT, cache_read_tokens INT,
  cost_vnd NUMERIC(12,2),
  latency_ms INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX turns_page_created_idx ON turns (page_id, created_at DESC);
CREATE INDEX turns_conv_idx ON turns (conversation_id, created_at DESC);

-- Sổ tay: mỗi dòng có phiên bản, theo bot
CREATE TABLE kb_items (
  id BIGSERIAL PRIMARY KEY,
  bot_id BIGINT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  section TEXT NOT NULL CHECK (section IN ('mission','template','policy','product','banned','handoff_rule','tone')),
  title TEXT NOT NULL,                      -- câu hỏi mẫu / tên chính sách / tên sản phẩm / luật
  body TEXT NOT NULL,                       -- câu trả lời / nội dung
  keywords TEXT[] NOT NULL DEFAULT '{}',    -- cho so khớp câu mẫu
  source_note TEXT,                         -- nguồn (bản công bố, web, tài liệu bàn giao)
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  version INT NOT NULL DEFAULT 1,
  updated_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX kb_items_bot_section_idx ON kb_items (bot_id, section, status);

CREATE TABLE kb_item_history (
  id BIGSERIAL PRIMARY KEY,
  item_id BIGINT NOT NULL REFERENCES kb_items(id) ON DELETE CASCADE,
  version INT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  changed_by BIGINT REFERENCES users(id),
  change_note TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Đề xuất chờ duyệt (từ học hằng tuần hoặc từ màn Hội thoại)
CREATE TABLE kb_suggestions (
  id BIGSERIAL PRIMARY KEY,
  bot_id BIGINT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  section TEXT NOT NULL,
  item_id BIGINT REFERENCES kb_items(id) ON DELETE SET NULL, -- NULL = dòng mới
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  rationale TEXT,                           -- "từ 6 lượt nhân viên sửa, 13–22/11"
  source_turn_ids BIGINT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by BIGINT REFERENCES users(id),
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Nhật ký thao tác: ai đổi gì lúc nào
CREATE TABLE audit_log (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  before JSONB,
  after JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_created_idx ON audit_log (created_at DESC);

-- Chi phí AI theo ngày và provider
CREATE TABLE usage_daily (
  day DATE NOT NULL,
  ai_provider_id BIGINT NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
  turns INT NOT NULL DEFAULT 0,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cache_read_tokens BIGINT NOT NULL DEFAULT 0,
  cost_vnd NUMERIC(14,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (day, ai_provider_id)
);

-- Theo dõi nhắn riêng theo comment (mỗi comment 1 lần, trong 7 ngày)
CREATE TABLE private_replies (
  comment_id TEXT PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO settings (key, value) VALUES
  ('global_paused', 'false'),
  ('handoff_tag', '"Nhân viên đang xử lý"'),
  ('draft_tag', '"Bot đã soạn"'),
  ('unanswered_tag', '"Bot không trả lời được"'),
  ('retention_days', '90'),
  ('ai_budget_vnd', '300000'),
  ('context_messages', '8');
