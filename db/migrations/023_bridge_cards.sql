-- Đệm thẻ sản phẩm, đơn hàng do app sàn (shopee-agent, tts-agent) trả qua GET /internal/bot/card. Chỉ thêm bảng mới.
-- data là thẻ đã lọc đúng các trường hợp đồng (đơn hàng không có tên, số điện thoại, địa chỉ người mua).
-- Hạn đệm xử lý ở mã: sản phẩm 6 giờ, đơn 10 phút; cầu nối lỗi thì dùng bản cũ nếu còn. Mỗi (nguồn, gian, loại, mã) một dòng, ghi đè khi làm mới.
CREATE TABLE IF NOT EXISTS bridge_cards (
  source TEXT NOT NULL,                 -- shopee | tiktok_shop
  account TEXT NOT NULL,                -- bí danh gian ở app nguồn (pages.external_id)
  kind TEXT NOT NULL CHECK (kind IN ('item', 'order')),
  card_id TEXT NOT NULL,
  data JSONB,                           -- null khi chưa từng lấy được
  fetched_at TIMESTAMPTZ,               -- lần lấy thành công gần nhất
  last_error TEXT,                      -- mã lỗi của lần gọi lỗi gần nhất (không chứa nội dung thẻ)
  error_at TIMESTAMPTZ,                 -- giờ lần lỗi đó; dùng để không gọi lại cầu nối liên tục khi nó đang lỗi
  PRIMARY KEY (source, account, kind, card_id)
);
