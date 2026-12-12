-- Bảng điều khiển: ghim, ẩn gian và nhóm gộp trang, lưu riêng từng người dùng.
CREATE TABLE user_page_prefs (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  pinned BOOLEAN NOT NULL DEFAULT false,
  hidden BOOLEAN NOT NULL DEFAULT false,
  color TEXT CHECK (color IS NULL OR color ~ '^#[0-9a-fA-F]{6}$'),  -- màu gian ở chế độ gộp trang
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, page_id)
);

-- Nhóm gộp trang do người dùng lưu (tab cạnh "Mặc định"); page_ids là id gian
CREATE TABLE user_page_groups (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  page_ids BIGINT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);
