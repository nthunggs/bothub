-- Đơn Sapo của khách hội thoại botHub, đồng bộ từ ĐƠN MỚI trên Sapo mỗi 15 phút (duyệt 05/12/2026): hiện giỏ hàng ở danh sách hội thoại
-- và nuôi khối "Lịch sử mua" mà không gọi Sapo mỗi lần mở hội thoại. Không đồng bộ bảng khách của Sapo (hàng trăm nghìn khách).
-- Chỉ lưu đơn khớp với một hội thoại (theo thẻ PSID của Sapo Social hoặc số điện thoại): KHÔNG có tên, số điện thoại, địa chỉ trong bảng này.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới (deploy/DEPLOY.md). Chỉ thêm bảng; mã cũ không đụng tới.
CREATE TABLE IF NOT EXISTS conversation_sapo_orders (
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sapo_order_id BIGINT NOT NULL,
  name TEXT NOT NULL,
  created_on TIMESTAMPTZ NOT NULL,
  total_vnd BIGINT NOT NULL DEFAULT 0,
  -- open | closed | cancelled (theo danh sách Sapo trả); cancelled = true khi đơn đã huỷ
  status TEXT NOT NULL,
  cancelled BOOLEAN NOT NULL DEFAULT false,
  financial_status TEXT,
  fulfillment_status TEXT,
  location_id BIGINT,
  -- [{ "title": "...", "qty": 2 }], tối đa 20 dòng
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  matched_by TEXT NOT NULL CHECK (matched_by IN ('psid','phone')),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, sapo_order_id)
);
CREATE INDEX IF NOT EXISTS conversation_sapo_orders_conv_idx ON conversation_sapo_orders (conversation_id, created_on DESC);
CREATE INDEX IF NOT EXISTS conversation_sapo_orders_order_idx ON conversation_sapo_orders (sapo_order_id);
CREATE INDEX IF NOT EXISTS conversation_sapo_orders_created_idx ON conversation_sapo_orders (created_on);

-- Mốc đồng bộ theo cửa hàng Sapo: lần chạy thành công gần nhất (đơn tạo từ mốc này trừ 30 phút chồng lấn được đọc lại),
-- và danh sách kho (mã → tên) để khối lịch sử mua hiện tên kho mà không gọi Sapo.
CREATE TABLE IF NOT EXISTS sapo_order_sync (
  store TEXT PRIMARY KEY,
  watermark TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  locations JSONB,
  locations_at TIMESTAMPTZ
);
