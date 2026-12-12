-- Chỉ mục đơn của Sapo Social trong 12 tháng gần nhất, để nhận ra khách cũ ngay khi khách nhắn vào botHub lần đầu
-- (duyệt 07/12/2026). Đơn Sapo Social mang hai thẻ: page_id_<mã Page> và channel_user_id_<mã khách theo Page>;
-- hội thoại botHub có đúng hai mã đó (pages.external_id, conversations.customer_external_id) nên nối được mà không cần số điện thoại.
--
-- Cách sắp xếp dữ liệu đơn Sapo trong botHub:
--   sapo_social_orders        mỗi đơn Sapo Social một dòng, dù khách đã nhắn botHub hay chưa (bảng này). Giữ 12 tháng.
--   conversation_sapo_orders  đơn đã nối với một hội thoại (theo mã khách hoặc số điện thoại): nuôi giỏ hàng, số đơn, lịch sử mua.
--   sapo_order_sync           mốc đồng bộ của từng cửa hàng: đơn mới (watermark) và đơn cũ đã kéo lùi tới đâu (history_from).
-- Không bảng nào lưu tên, số điện thoại, địa chỉ của khách. Số điện thoại chỉ điền vào hội thoại đã nối, đọc từ Sapo lúc nối.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới. Chỉ thêm bảng và cột; mã cũ không đụng tới.
CREATE TABLE IF NOT EXISTS sapo_social_orders (
  store TEXT NOT NULL,
  sapo_order_id BIGINT NOT NULL,
  -- Mã Page và mã khách theo Page lấy từ thẻ đơn (khớp pages.external_id và conversations.customer_external_id)
  page_external_id TEXT NOT NULL,
  psid TEXT NOT NULL,
  name TEXT NOT NULL,
  created_on TIMESTAMPTZ NOT NULL,
  total_vnd BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  cancelled BOOLEAN NOT NULL DEFAULT false,
  financial_status TEXT,
  fulfillment_status TEXT,
  location_id BIGINT,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (store, sapo_order_id)
);
CREATE INDEX IF NOT EXISTS sapo_social_orders_customer_idx ON sapo_social_orders (page_external_id, psid);
CREATE INDEX IF NOT EXISTS sapo_social_orders_created_idx ON sapo_social_orders (created_on);

-- Đơn cũ đã kéo lùi tới thời điểm này (kéo từ hiện tại lùi dần về 12 tháng trước, mỗi đêm một phần). NULL = chưa kéo.
ALTER TABLE sapo_order_sync ADD COLUMN IF NOT EXISTS history_from TIMESTAMPTZ;
