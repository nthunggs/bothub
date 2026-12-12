-- Gian Zalo (OA và nick cá nhân) đi qua cầu nối zalo-agent: kênh 'zalo', khác 'zalo_oa' (nối thẳng Zalo OA, chưa dùng).
ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_channel_kind_check;
ALTER TABLE pages ADD CONSTRAINT pages_channel_kind_check
  CHECK (channel_kind IN ('pancake','meta','zalo_oa','zalo','tiktok','shopee','threads'));
