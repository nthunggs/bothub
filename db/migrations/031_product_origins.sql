-- Nguồn gốc sản phẩm theo bot (chốt 04/12/2026): Quản trị tải file đánh dấu sản phẩm xách tay hay chính ngạch có tem phụ,
-- bot trả lời câu hỏi tem phụ theo danh sách này. Chỉ thêm bảng mới; tải lại file là thay toàn bộ danh sách của bot.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới (deploy/DEPLOY.md).
CREATE TABLE IF NOT EXISTS product_origins (
  id BIGSERIAL PRIMARY KEY,
  bot_id BIGINT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  sku TEXT,
  name TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('xach_tay', 'tem_phu')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (sku IS NOT NULL OR name IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS product_origins_bot_idx ON product_origins (bot_id);
