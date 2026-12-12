-- Sổ tay thêm mục "Quản trị": quy định của Quản trị, bot đọc trước và ưu tiên hơn các mục khác. Chỉ Quản trị thêm, sửa.
ALTER TABLE kb_items DROP CONSTRAINT kb_items_section_check;
ALTER TABLE kb_items ADD CONSTRAINT kb_items_section_check CHECK (section IN ('admin','mission','template','policy','product','banned','handoff_rule','tone'));
