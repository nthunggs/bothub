-- Up AOV: tính cả sản phẩm nhân viên thêm thẳng vào đơn trên Sapo, và upsell chỉ tính phần chênh so với sản phẩm khách đã đặt.
-- Chỉ thêm cột.

-- Sản phẩm trong đơn ứng với gợi ý được bấm (dòng điều kiện của cặp gợi ý): upsell trừ tiền hàng của sản phẩm này để ra phần chênh
ALTER TABLE upsell_events ADD COLUMN IF NOT EXISTS trigger_variant_id TEXT;

-- Nguồn của dòng doanh số: order = dòng hàng của một đơn mới duyệt trong botHub; sapo_edit = sản phẩm được thêm vào chính đơn đã tạo, sửa trên Sapo
-- (botHub thấy khi đọc lại đơn Sapo; trong lúc còn theo dõi, khách bỏ sản phẩm thì dòng bị gỡ)
ALTER TABLE upsell_wins ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'order' CHECK (source IN ('order', 'sapo_edit'));
-- Tiền hàng của sản phẩm cũ đã trừ ra (chỉ upsell); amount_vnd là phần còn lại được ghi nhận
ALTER TABLE upsell_wins ADD COLUMN IF NOT EXISTS base_vnd BIGINT NOT NULL DEFAULT 0 CHECK (base_vnd >= 0);
