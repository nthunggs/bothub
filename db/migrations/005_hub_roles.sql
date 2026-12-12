-- Đăng nhập qua hub, vai trò và phạm vi theo gian.
-- Người dùng gắn với tài khoản hub qua hub_user_id; mật khẩu chỉ còn cho tài khoản cứu hộ (allow_password).
ALTER TABLE users ADD COLUMN hub_user_id TEXT UNIQUE;
ALTER TABLE users ADD COLUMN allow_password BOOLEAN NOT NULL DEFAULT false;

-- role: admin Quản trị | manager Quản lý | lead Trưởng nhóm CS | agent Chăm sóc khách | reviewer (cũ, xem như lead trên mọi gian)
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','manager','lead','agent','reviewer'));

-- Tài khoản mật khẩu của Quản trị đang dùng giữ làm tài khoản cứu hộ
UPDATE users SET allow_password = true WHERE role = 'admin' AND active AND password_hash IS NOT NULL;

-- Phạm vi lấy từ vé hub, thay mới sau mỗi lần đăng nhập: mỗi dòng một vai, all_pages = mọi gian, hoặc danh sách ký hiệu gian
CREATE TABLE user_scopes (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin','manager','lead','agent')),
  all_pages BOOLEAN NOT NULL DEFAULT false,
  page_codes TEXT[] NOT NULL DEFAULT '{}'
);
CREATE INDEX user_scopes_user_idx ON user_scopes (user_id);

-- Ký hiệu gian (vd SP·GVN), trùng ký hiệu ở hub; Quản trị đặt một lần
ALTER TABLE pages ADD COLUMN code TEXT UNIQUE;

-- Mã vé hub đã dùng (mỗi vé một lần), dọn khi hết hạn
CREATE TABLE used_tickets (
  jti TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX used_tickets_expires_idx ON used_tickets (expires_at);
