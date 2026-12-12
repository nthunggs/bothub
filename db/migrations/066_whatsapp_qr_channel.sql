-- Kênh WhatsApp thiết bị liên kết (quét mã QR, không chính thức): gian có channel_kind 'whatsapp_qr', platform 'whatsapp_qr'.
-- external_id = tài khoản của cầu nối ('wa_<số điện thoại>'). Phiên đăng nhập nằm ở dịch vụ cầu nối (mã hoá), không nằm trong DB này.
ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_channel_kind_check;
ALTER TABLE pages ADD CONSTRAINT pages_channel_kind_check
  CHECK (channel_kind IN ('pancake','meta','zalo_oa','zalo','tiktok','shopee','threads','google','whatsapp_qr'));
