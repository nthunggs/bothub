-- Sản phẩm gắn vào mẫu trả lời nhanh (Cài đặt > Hỗ trợ trả lời): tối đa 3 sản phẩm mỗi mẫu, theo thứ tự gửi.
-- Chỉ lưu mã biến thể và tên để hiện ở Cài đặt; giá, ảnh, link lấy từ danh mục lúc gửi.
-- `store` là tên cửa hàng Sapo của gian lúc gắn: mẫu chỉ gửi sản phẩm ở gian cùng cửa hàng.
CREATE TABLE IF NOT EXISTS quick_reply_products (
  quick_reply_id BIGINT NOT NULL REFERENCES quick_replies(id) ON DELETE CASCADE,
  position SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 3),
  store TEXT NOT NULL,
  product_ref JSONB NOT NULL,
  PRIMARY KEY (quick_reply_id, position)
);
