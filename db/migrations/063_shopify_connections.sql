-- Kết nối cửa hàng Shopify điền ở trang Kết nối → Shopify (chỉ Quản trị). botHub chỉ đọc mô tả sản phẩm theo SKU để tư vấn
-- (Cài đặt bot → Thành phần và hướng dẫn sử dụng chọn cửa hàng nào làm nguồn). Không lưu sản phẩm, không lưu ảnh.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới. Chỉ thêm bảng; mã cũ không đụng tới.
CREATE TABLE IF NOT EXISTS shopify_connections (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT NOT NULL UNIQUE,           -- <tên cửa hàng>.myshopify.com, đã chuẩn hoá
  config_enc TEXT NOT NULL,              -- đã mã hoá: { kind:'client', clientId, clientSecret } (app Dev Dashboard) hoặc { kind:'token', token } (app cũ)
  last_check_at TIMESTAMPTZ,
  last_check_ok BOOLEAN,
  last_check_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
