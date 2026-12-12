-- Bot tư vấn và tạo đơn (thử ở một gian). Chỉ thêm, không đổi gì cũ: gian nào chưa bật order_bot chạy y như trước.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới (mã mới đọc pages.order_bot, ghi turns.tool_calls). Mã cũ chạy được trên DB đã có 029.
-- order_bot: Quản trị bật cho từng gian, mặc định tắt. Khi bật, bot dùng công cụ (tìm sản phẩm, giỏ, đơn nháp) và luôn chỉ soạn nháp.
ALTER TABLE pages ADD COLUMN IF NOT EXISTS order_bot BOOLEAN NOT NULL DEFAULT false;
-- Kho Sapo (location_id) của đơn bot tạo ở gian này; Quản trị chọn. Trống thì nút Duyệt từ chối ("Chưa chọn kho Sapo cho gian này").
ALTER TABLE pages ADD COLUMN IF NOT EXISTS sapo_location_id BIGINT CHECK (sapo_location_id IS NULL OR sapo_location_id > 0);

-- Số lần gọi công cụ trong lượt (đếm chi phí cùng token, cost_vnd). Lượt cũ để trống.
ALTER TABLE turns ADD COLUMN IF NOT EXISTS tool_calls INT;

-- Nguồn gốc mã sản phẩm: mã nào công cụ đã trả trong hội thoại này. Giỏ và đơn nháp chỉ nhận mã có ở đây (bot không bịa mã).
-- source: sapo (biến thể Sapo, mã = variant id) | bridge (sản phẩm sàn qua cầu nối). Mỗi hội thoại giữ tối đa 200 dòng mới nhất.
CREATE TABLE IF NOT EXISTS bot_seen_products (
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('sapo','bridge')),
  item_id TEXT NOT NULL CHECK (char_length(item_id) BETWEEN 1 AND 40),
  product_id TEXT,
  title TEXT NOT NULL,
  sku TEXT,
  price_vnd BIGINT,
  stock INT,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, source, item_id)
);
CREATE INDEX IF NOT EXISTS bot_seen_products_seen_idx ON bot_seen_products (seen_at);

-- Giỏ nháp của bot theo hội thoại (chỉ biến thể Sapo). Giá là giá công cụ trả lúc thêm; lúc duyệt máy chủ đọc lại Sapo.
CREATE TABLE IF NOT EXISTS bot_cart_items (
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  variant_id TEXT NOT NULL CHECK (char_length(variant_id) BETWEEN 1 AND 40),
  product_id TEXT,
  sku TEXT,
  title TEXT NOT NULL,
  price_vnd BIGINT NOT NULL CHECK (price_vnd >= 0),
  qty INT NOT NULL CHECK (qty BETWEEN 1 AND 99),
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, variant_id)
);

-- Đơn nháp: bot dựng từ giỏ, nhân viên sửa và bấm Duyệt thì máy chủ tạo đơn trên Sapo. Mỗi hội thoại có tối đa một đơn đang nháp.
-- approve_started_at: khoá lúc đang tạo đơn trên Sapo (bấm đúp không tạo hai đơn). Lỗi chắc chắn (Sapo từ chối) thì nhả khoá, giữ nháp;
-- không rõ Sapo đã tạo chưa (mất mạng, Sapo lỗi 5xx) thì status = failed, nhân viên kiểm trên Sapo, không tự thử lại.
CREATE TABLE IF NOT EXISTS draft_orders (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','cancelled','failed')),
  customer_name TEXT CHECK (customer_name IS NULL OR char_length(customer_name) <= 100),
  customer_phone TEXT CHECK (customer_phone IS NULL OR customer_phone ~ '^0[0-9]{9}$'),
  address TEXT CHECK (address IS NULL OR char_length(address) <= 300),
  note TEXT CHECK (note IS NULL OR char_length(note) <= 300),
  idempotency_key TEXT NOT NULL UNIQUE,
  approve_started_at TIMESTAMPTZ,
  approving_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  sapo_order_id TEXT,
  sapo_order_name TEXT,
  approved_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  cancelled_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  cancelled_at TIMESTAMPTZ,
  last_error TEXT,
  -- Nhân viên đã sửa đơn nháp: bot không ghi đè nữa, chỉ gắn "Cần kiểm"
  staff_edited_at TIMESTAMPTZ,
  -- Tổng tiền Sapo tính cho đơn vừa tạo (so với tổng nháp; khác thì cột phải báo kiểm)
  sapo_total_vnd BIGINT,
  -- Đơn "không rõ kết quả" (hoặc huỷ khi đang tạo): nhân viên đã kiểm Sapo, không có đơn trùng. Chưa kiểm thì chặn duyệt đơn khác của hội thoại
  sapo_checked_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  sapo_checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS draft_orders_one_open ON draft_orders (conversation_id) WHERE status = 'draft';
CREATE INDEX IF NOT EXISTS draft_orders_conv_idx ON draft_orders (conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS draft_order_lines (
  draft_order_id BIGINT NOT NULL REFERENCES draft_orders(id) ON DELETE CASCADE,
  variant_id TEXT NOT NULL CHECK (char_length(variant_id) BETWEEN 1 AND 40),
  product_id TEXT,
  sku TEXT,
  title TEXT NOT NULL,
  price_vnd BIGINT NOT NULL CHECK (price_vnd >= 0),
  qty INT NOT NULL CHECK (qty BETWEEN 1 AND 99),
  PRIMARY KEY (draft_order_id, variant_id)
);
