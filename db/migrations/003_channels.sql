-- Kênh nhận tin: page nhận sự kiện qua đường nào (Pancake webhook hay app riêng của từng nền tảng).
-- Nháp, thẻ, ghi chú và gửi tin vẫn đi qua API Pancake; kênh chỉ thay đường nhận tin.
ALTER TABLE pages ADD COLUMN channel_kind TEXT NOT NULL DEFAULT 'pancake'
  CHECK (channel_kind IN ('pancake','meta','zalo_oa','tiktok','shopee','threads'));
-- Id của page trên nền tảng (Facebook page id, Instagram business account id...)
ALTER TABLE pages ADD COLUMN external_id TEXT;
CREATE UNIQUE INDEX pages_external_id_uq ON pages (external_id) WHERE external_id IS NOT NULL;

-- Token của app riêng từng kênh, mã hoá. Mỗi tài khoản một dòng.
CREATE TABLE channel_credentials (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL,                       -- meta | zalo_oa | tiktok | shopee | threads
  account_id TEXT NOT NULL,                 -- id page / tài khoản trên nền tảng
  token_enc TEXT NOT NULL,
  expires_at TIMESTAMPTZ,                   -- NULL = không hết hạn (page token Meta)
  refresh_expires_at TIMESTAMPTZ,
  info JSONB,                               -- tên page, id Instagram kèm theo...
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, account_id)
);

-- Nhớ hội thoại Pancake ứng với người nhắn trên nền tảng, đỡ phải dò danh sách mỗi lần
CREATE TABLE channel_conv_map (
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  external_key TEXT NOT NULL,               -- inbox:<psid> | comment:<post_id>:<người comment>
  conversation_id TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (page_id, external_key)
);
