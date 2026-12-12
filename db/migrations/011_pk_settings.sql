-- Cài đặt theo gian kiểu Pancake: tuỳ chọn, thẻ có thứ tự và ngưng dùng, mẫu trả lời có chủ đề, cấu hình xoay vòng.
-- Chỉ thêm bảng và cột có mặc định; thẻ và mẫu khởi đầu gieo theo kiểu "thêm nếu chưa có tên".

-- Tuỳ chọn theo gian: mỗi (gian, khoá) một dòng, value là JSON đã kiểm ở máy chủ
CREATE TABLE page_settings (
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value JSONB NOT NULL,
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (page_id, key)
);

-- Thẻ hội thoại: màu tự chọn (hex), thứ tự kéo thả, ngưng sử dụng (không xoá, hội thoại cũ vẫn giữ thẻ)
ALTER TABLE labels ADD COLUMN color TEXT CHECK (color IS NULL OR color ~ '^#[0-9a-fA-F]{6}$');
ALTER TABLE labels ADD COLUMN position INT NOT NULL DEFAULT 0;
ALTER TABLE labels ADD COLUMN archived_at TIMESTAMPTZ;

-- Chủ đề của mẫu trả lời nhanh
CREATE TABLE quick_reply_topics (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  name_key TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '#1677ff' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  position INT NOT NULL DEFAULT 0,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Mẫu: chủ đề, các khối nội dung (body = các khối nối bằng xuống dòng, API cũ chỉ đọc body), nhóm gian dùng mẫu (rỗng = mọi gian)
-- Mã nhóm: shopee, tiktok, facebook, instagram, zalo_oa, zalo_personal
ALTER TABLE quick_replies ADD COLUMN topic_id BIGINT REFERENCES quick_reply_topics(id) ON DELETE SET NULL;
ALTER TABLE quick_replies ADD COLUMN blocks JSONB;
ALTER TABLE quick_replies ADD COLUMN page_groups TEXT[] NOT NULL DEFAULT '{}';
CREATE INDEX quick_replies_topic_idx ON quick_replies (topic_id);

-- Cấu hình chia hội thoại (chỉ lưu; máy chia tự động làm đợt sau). mode: off | self | group | custom
-- config: JSON đã kiểm ở máy chủ (cách chia, xáo trộn, số tài khoản chính, phân công thêm, giới hạn chờ đọc, thời gian phân công, quyền xem)
CREATE TABLE assign_rules (
  page_id BIGINT PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('off','self','group','custom')),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Danh sách tài khoản của chế độ "Tuỳ chọn tài khoản": tỉ lệ (số lượt mỗi vòng), nhận tin nhắn, nhận bình luận
CREATE TABLE assign_staff (
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  weight INT NOT NULL DEFAULT 1 CHECK (weight BETWEEN 1 AND 100),
  for_messages BOOLEAN NOT NULL DEFAULT true,
  for_comments BOOLEAN NOT NULL DEFAULT true,
  position INT NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, user_id)
);

-- Nhóm của chế độ "Phân công theo nhóm"
CREATE TABLE assign_groups (
  id BIGSERIAL PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  weight INT NOT NULL DEFAULT 1 CHECK (weight BETWEEN 1 AND 100),
  position INT NOT NULL DEFAULT 0
);
CREATE INDEX assign_groups_page_idx ON assign_groups (page_id, position);

CREATE TABLE assign_group_members (
  group_id BIGINT NOT NULL REFERENCES assign_groups(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, user_id)
);

-- Chia ca: weekdays 0 = Thứ Hai … 6 = Chủ nhật; giờ dạng phút trong ngày; members: [{user_id, weight, status}]
CREATE TABLE staff_shifts (
  id BIGSERIAL PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  weekdays SMALLINT[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}',
  start_min INT NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min INT NOT NULL CHECK (end_min BETWEEN 1 AND 1440),
  split_mode TEXT NOT NULL DEFAULT 'even' CHECK (split_mode IN ('even','online_only','prefer_online')),
  members JSONB NOT NULL DEFAULT '[]'::jsonb,
  position INT NOT NULL DEFAULT 0,
  CHECK (end_min > start_min)
);
CREATE INDEX staff_shifts_page_idx ON staff_shifts (page_id, position);

-- Trạng thái nhận hội thoại: available (đang nhận), away (tạm vắng, tự đổi), lock (khoá nhận, trưởng nhóm trở lên đặt)
CREATE TABLE staff_status (
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('available','away','lock')),
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (page_id, user_id)
);

-- Bộ thẻ khởi đầu (thêm nếu chưa có tên; tên so theo khoá chữ thường đã viết sẵn vì DB dùng locale C)
INSERT INTO labels (name, name_key, tone, color, position) VALUES
  ('Kiểm hàng',    'kiểm hàng',    2, '#1677ff', 1),
  ('Câu hỏi',      'câu hỏi',      2, '#13c2c2', 2),
  ('Mua hàng',     'mua hàng',     0, '#52c41a', 3),
  ('Đã gửi',       'đã gửi',       4, '#722ed1', 4),
  ('Hết hàng',     'hết hàng',     1, '#fa8c16', 5),
  ('Trả hàng',     'trả hàng',     3, '#f5222d', 6),
  ('Khiếu nại',    'khiếu nại',    3, '#cf1322', 7),
  ('Hẹn nhắn lại', 'hẹn nhắn lại', 1, '#faad14', 8),
  ('Mua sỉ',       'mua sỉ',       4, '#eb2f96', 9)
ON CONFLICT (name_key) DO NOTHING;

-- Mẫu khởi đầu có lời nguyên văn trong quy trình đã duyệt (thêm nếu chưa có ký tự tắt)
INSERT INTO quick_replies (shortcut, body, page_groups) VALUES
  ('hethang',    'Dạ món này bên em đang tạm hết ạ. #{FULL_NAME} cho em biết mình cần dùng cho mục tiêu gì, em gợi ý món cùng công dụng đang có sẵn nhé.', '{}'),
  ('kiemdon',    'Dạ #{FULL_NAME} gửi giúp em mã đơn hàng, em kiểm và báo lại mình ngay ạ.', '{shopee,tiktok}'),
  ('kiemdonsdt', 'Dạ #{FULL_NAME} cho em xin số điện thoại đặt hàng, em kiểm đơn và báo lại mình ngay ạ.', '{facebook,instagram,zalo_oa}'),
  ('chotdon',    'Dạ em lên đơn cho mình ạ. #{FULL_NAME} gửi giúp em tên người nhận, số điện thoại và địa chỉ nhé.', '{facebook,instagram,zalo_oa}'),
  ('dathang',    'Dạ mình bấm thêm vào giỏ hàng rồi đặt giúp em ạ. Cần em tư vấn thêm vị hay cách dùng thì mình nhắn em nhé.', '{shopee,tiktok}'),
  ('henlai',     'Dạ em kiểm lại rồi báo #{FULL_NAME} trước … giờ hôm nay ạ.', '{}'),
  ('khieunai',   'Dạ em xin lỗi vì trải nghiệm chưa tốt ạ. #{FULL_NAME} gửi giúp em mã đơn và ảnh sản phẩm, em kiểm và báo hướng xử lý cho mình trong hôm nay.', '{}')
ON CONFLICT (shortcut) DO NOTHING;
