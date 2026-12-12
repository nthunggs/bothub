-- Nhân viên đăng nhập bot bằng Lark như trước P1 (02/12/2026 22:52), Quản trị phân quyền ngay trong bot.
-- source: 'hub' = phạm vi do vé hub cấp (thay mỗi lần vào từ hub), 'bot' = Quản trị cấp ở mục Phân quyền của bot.
ALTER TABLE user_scopes ADD COLUMN source TEXT NOT NULL DEFAULT 'hub' CHECK (source IN ('hub','bot'));
CREATE INDEX IF NOT EXISTS users_lark_open_id_idx ON users (lark_open_id) WHERE lark_open_id IS NOT NULL;
