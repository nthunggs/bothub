-- Nhân viên tạo đơn Sapo ngay trong hội thoại, phân quyền theo người và theo kho (duyệt 05/12/2026).
-- Khoá API Sapo là một khoá chung nên quyền theo người và theo kho do botHub giữ: mỗi người dùng gắn một tài khoản Sapo
-- (sapo_user_id) và được tạo đơn ở một số kho (user_sapo_locations). Chỉ thêm cột, thêm bảng; không đổi gì cũ.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới (deploy/DEPLOY.md). Mã cũ chạy được trên DB đã có 033.

-- Tài khoản Sapo đã gắn. sapo_can_create_orders lấy theo quyền create_orders (hoặc full) của tài khoản Sapo, tắt tài khoản thì mất quyền;
-- đồng bộ khi Quản trị mở màn Nhân viên, khi gắn tài khoản và mỗi ngày một lần ở worker (sapo_synced_at).
ALTER TABLE users ADD COLUMN IF NOT EXISTS sapo_user_id BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS sapo_user_name TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS sapo_can_create_orders BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS sapo_synced_at TIMESTAMPTZ;
-- Một tài khoản Sapo chỉ gắn cho một người (đơn mang tên đúng một nhân viên)
CREATE UNIQUE INDEX IF NOT EXISTS users_sapo_user_id_uniq ON users (sapo_user_id) WHERE sapo_user_id IS NOT NULL;

-- Kho (location_id của Sapo) mỗi người được tạo đơn
CREATE TABLE IF NOT EXISTS user_sapo_locations (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  location_id BIGINT NOT NULL,
  PRIMARY KEY (user_id, location_id)
);

-- Đơn nháp: kho của đơn do nhân viên chọn (trống với đơn bot dựng cho tới lúc nhân viên chọn hoặc duyệt), người tạo,
-- nguồn: bot dựng từ giỏ hay nhân viên tự tạo ('staff', có thể chưa có dòng hàng cho tới lúc duyệt).
ALTER TABLE draft_orders ADD COLUMN IF NOT EXISTS location_id BIGINT;
ALTER TABLE draft_orders ADD COLUMN IF NOT EXISTS created_by BIGINT REFERENCES users(id);
ALTER TABLE draft_orders ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'bot' CHECK (source IN ('bot','staff'));
