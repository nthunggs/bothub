-- Sổ tay thêm mục "Bình luận": cách bot xử lý bình luận công khai dưới bài đăng (loại nào trả lời, đáp vui, chuyển nhân viên, bỏ qua)
-- và giọng khi đáp bình luận vui. Trước đây phần phân loại nằm cứng trong mã; giờ mỗi bot tự sửa trong sổ tay.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới. Chỉ nới danh sách mục; dữ liệu đang có không đổi.
ALTER TABLE kb_items DROP CONSTRAINT kb_items_section_check;
ALTER TABLE kb_items ADD CONSTRAINT kb_items_section_check CHECK (section IN ('admin','mission','template','policy','product','banned','handoff_rule','tone','comment'));
