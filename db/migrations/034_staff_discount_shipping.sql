-- Nhân viên giảm giá và ghi phí giao hàng khi tạo đơn Sapo từ botHub (duyệt 05/12/2026).
-- Quyền giảm giá lấy theo quyền apply_discounts (hoặc full) của tài khoản Sapo đã gắn, đồng bộ cùng quyền tạo đơn.
-- Chỉ thêm cột, mặc định không giảm, không phí: đơn bot dựng và mã cũ chạy như trước.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới (deploy/DEPLOY.md).
ALTER TABLE users ADD COLUMN IF NOT EXISTS sapo_can_discount BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE draft_orders ADD COLUMN IF NOT EXISTS discount_vnd INT NOT NULL DEFAULT 0 CHECK (discount_vnd >= 0);
ALTER TABLE draft_orders ADD COLUMN IF NOT EXISTS shipping_fee_vnd INT NOT NULL DEFAULT 0 CHECK (shipping_fee_vnd >= 0);
