-- Mô tả thẻ hội thoại (Cài đặt > Thẻ hội thoại): ghi chú ngắn khi nào dùng thẻ, hiện ở danh sách thẻ và khi rê chuột lên thẻ lúc gắn.
ALTER TABLE labels ADD COLUMN description TEXT CHECK (description IS NULL OR char_length(description) <= 200);
