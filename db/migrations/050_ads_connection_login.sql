-- Kết nối quảng cáo bằng nút đăng nhập (thay cho dán mã truy cập), và thêm nền tảng TikTok qua MCP quảng cáo của TikTok.
--  - auth_kind: 'token' mã dán tay; 'meta_login' đăng nhập Meta qua app Meta của botHub; 'mcp_oauth' đăng nhập OAuth của chính máy chủ MCP (TikTok).
--  - token_set_at để nhắc đăng nhập lại trước khi mã dài hạn của Meta (khoảng 60 ngày) hết hạn.
--  - refresh_token_enc, token_expires_at, oauth_client_id cho máy chủ MCP cấp mã ngắn hạn kèm mã làm mới.
--  - ads_oauth_states: mỗi lượt bấm đăng nhập một dòng, dùng một lần, giữ mã PKCE ở máy chủ.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới. Chỉ thêm cột, bảng và nới điều kiện; mã cũ không đụng tới.
ALTER TABLE ads_connections ADD COLUMN IF NOT EXISTS auth_kind TEXT NOT NULL DEFAULT 'token' CHECK (auth_kind IN ('token','meta_login','mcp_oauth'));
ALTER TABLE ads_connections ADD COLUMN IF NOT EXISTS token_set_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE ads_connections ADD COLUMN IF NOT EXISTS refresh_token_enc TEXT;
ALTER TABLE ads_connections ADD COLUMN IF NOT EXISTS token_expires_at TIMESTAMPTZ;
ALTER TABLE ads_connections ADD COLUMN IF NOT EXISTS oauth_client_id TEXT;
ALTER TABLE ads_connections DROP CONSTRAINT IF EXISTS ads_connections_platform_check;
ALTER TABLE ads_connections ADD CONSTRAINT ads_connections_platform_check CHECK (platform IN ('meta','tiktok'));

CREATE TABLE IF NOT EXISTS ads_oauth_states (
  state TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  server_url TEXT NOT NULL,
  client_id TEXT NOT NULL,
  verifier TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  connection_id BIGINT REFERENCES ads_connections(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
