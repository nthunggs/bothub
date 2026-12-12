-- Kết nối dữ liệu sửa trong Cài đặt (Sapo API, quảng cáo Meta qua MCP), chỉ số quảng cáo theo ngày, doanh thu mọi kênh theo ngày,
-- và lý do hội thoại từ quảng cáo không chốt. Nuôi màn Dashboard Ads.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới (deploy/DEPLOY.md). Chỉ thêm bảng; mã cũ không đụng tới.

-- Kết nối Sapo API điền trong giao diện. Bot có nguồn giá Sapo vẫn giữ bản cấu hình riêng (bots.price_config_enc);
-- sửa một kết nối thì các bot cùng cửa hàng được ghi theo, nên mọi chỗ đang đọc cấu hình của bot không phải đổi.
CREATE TABLE IF NOT EXISTS sapo_connections (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  store TEXT NOT NULL UNIQUE,            -- tên miền con của mysapo.net, đã chuẩn hoá
  config_enc TEXT NOT NULL,              -- { store, apiKey, apiPassword } đã mã hoá
  last_check_at TIMESTAMPTZ,
  last_check_ok BOOLEAN,
  last_check_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Một kết nối = một máy chủ MCP quảng cáo + một mã truy cập (một lần đăng nhập Meta). Có thể có nhiều kết nối.
CREATE TABLE IF NOT EXISTS ads_connections (
  id BIGSERIAL PRIMARY KEY,
  platform TEXT NOT NULL DEFAULT 'meta' CHECK (platform IN ('meta')),
  label TEXT NOT NULL,
  server_url TEXT NOT NULL,
  token_enc TEXT NOT NULL,
  last_check_at TIMESTAMPTZ,
  last_check_ok BOOLEAN,
  last_check_note TEXT,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Tài khoản quảng cáo mà kết nối nhìn thấy; chỉ tài khoản enabled mới được đồng bộ chỉ số.
CREATE TABLE IF NOT EXISTS ads_accounts (
  id BIGSERIAL PRIMARY KEY,
  connection_id BIGINT NOT NULL REFERENCES ads_connections(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  business_name TEXT,
  currency TEXT,
  status TEXT,
  queryable BOOLEAN NOT NULL DEFAULT true,
  note TEXT,                             -- vì sao không đọc được (Meta trả)
  enabled BOOLEAN NOT NULL DEFAULT false,
  last_sync_at TIMESTAMPTZ,
  last_sync_ok BOOLEAN,
  last_sync_note TEXT,
  UNIQUE (connection_id, external_id)
);

-- Thông tin vắn tắt của từng quảng cáo: tên, chiến dịch, bài đăng, tiêu đề, ảnh nhỏ.
CREATE TABLE IF NOT EXISTS ad_entities (
  ad_id TEXT PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES ads_accounts(id) ON DELETE CASCADE,
  name TEXT,
  campaign_name TEXT,
  adset_name TEXT,
  creative_id TEXT,
  effective_status TEXT,
  creative_name TEXT,
  title TEXT,
  body TEXT,
  thumbnail_url TEXT,
  post_id TEXT,                          -- <mã trang>_<mã bài> (effective_object_story_id)
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ad_entities_account_idx ON ad_entities (account_id);

-- Chỉ số theo ngày của từng quảng cáo (ngày theo múi giờ của tài khoản quảng cáo). Đọc lại thì ghi đè.
CREATE TABLE IF NOT EXISTS ad_insights_daily (
  ad_id TEXT NOT NULL,
  day DATE NOT NULL,
  account_id BIGINT NOT NULL REFERENCES ads_accounts(id) ON DELETE CASCADE,
  spend NUMERIC(16,2) NOT NULL DEFAULT 0,
  currency TEXT,
  impressions BIGINT NOT NULL DEFAULT 0,
  clicks BIGINT NOT NULL DEFAULT 0,
  messaging_started INT NOT NULL DEFAULT 0,   -- hội thoại bắt đầu theo Meta
  purchases NUMERIC(12,2) NOT NULL DEFAULT 0, -- đơn theo Meta báo
  purchase_value NUMERIC(16,2) NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ad_id, day)
);
CREATE INDEX IF NOT EXISTS ad_insights_daily_day_idx ON ad_insights_daily (day, account_id);

-- Doanh thu và số đơn Sapo theo ngày tạo đơn (giờ Việt Nam), theo nguồn đơn, mọi kênh. Không lưu thông tin khách.
CREATE TABLE IF NOT EXISTS sapo_daily_sales (
  store TEXT NOT NULL,
  day DATE NOT NULL,
  source TEXT NOT NULL,                  -- nguồn đơn Sapo ghi (source_name), '' khi không có
  orders INT NOT NULL DEFAULT 0,         -- đơn không huỷ
  revenue_vnd BIGINT NOT NULL DEFAULT 0, -- tổng tiền đơn không huỷ
  cancelled_orders INT NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (store, day, source)
);

-- Lý do một hội thoại từ quảng cáo không ra đơn: AI chấm mỗi ngày một lượt, nhân viên sửa được. Ghi chú không chứa tên, số điện thoại, địa chỉ.
CREATE TABLE IF NOT EXISTS conversation_close_reasons (
  conversation_id BIGINT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  ad_id TEXT,
  reason_key TEXT NOT NULL,
  note TEXT,
  decided_by TEXT NOT NULL CHECK (decided_by IN ('ai','staff')),
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversation_close_reasons_ad_idx ON conversation_close_reasons (ad_id);
