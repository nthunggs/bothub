-- CTKM theo từng bot: cột "Bot áp dụng" của bảng CTKM trên Lark Base (tuỳ chọn) đã được đổi sang mã bot lúc đồng bộ.
-- Trống = mọi bot phụ trách gian đúng kênh, cửa hàng đều dùng CTKM này để báo giá; có ghi thì chỉ các bot được ghi.
ALTER TABLE upsell_promos ADD COLUMN IF NOT EXISTS bot_ids INTEGER[] NOT NULL DEFAULT '{}';
