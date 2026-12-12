-- Hội thoại có số điện thoại mà chưa có địa chỉ: worker tra khách trên Sapo theo số, có hồ sơ thì ghi địa chỉ mặc định vào customer_address
-- (duyệt 07/12/2026). Mỗi hội thoại chỉ tra một lần; cột này ghi lúc đã tra để không hỏi Sapo lặp lại.
-- Không để dấu ở conversations.meta vì meta bị thay mỗi khi có tin mới.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới. Chỉ thêm một cột cho phép trống; mã cũ không đụng tới cột mới.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS sapo_addr_checked_at TIMESTAMPTZ;
