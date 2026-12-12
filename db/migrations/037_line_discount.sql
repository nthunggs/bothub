-- Giảm giá từng dòng của đơn nháp (ô sửa giá như Sapo Social, chỉ áp cho đơn đang tạo, không đổi giá bán của sản phẩm trên Sapo).
-- discount_vnd: số tiền giảm trên MỖI đơn vị (0 đến giá gốc của dòng); discount_reason: lý do nhân viên ghi. Chỉ thêm cột, mặc định không giảm.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới (deploy/DEPLOY.md).
ALTER TABLE draft_order_lines ADD COLUMN IF NOT EXISTS discount_vnd BIGINT NOT NULL DEFAULT 0 CHECK (discount_vnd >= 0);
ALTER TABLE draft_order_lines ADD COLUMN IF NOT EXISTS discount_reason TEXT CHECK (discount_reason IS NULL OR char_length(discount_reason) <= 200);

-- Số điện thoại của hội thoại điền tự động từ đơn Sapo (khách cũ nhắn từ Sapo Social, hoặc số nhân viên nhập khi tạo đơn): đánh dấu nguồn để lần quét tin nhắn
-- (không thấy số trong tin) không xoá mất số này. Số do quét tin nhắn tìm ra thì ghi đè và bỏ dấu.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS customer_phone_source TEXT CHECK (customer_phone_source IS NULL OR customer_phone_source = 'sapo');
