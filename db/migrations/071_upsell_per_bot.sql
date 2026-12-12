-- Up AOV theo từng bot: mỗi bot có nguồn riêng (Lark Base hoặc Google Sheets) và bộ gợi ý, CTKM riêng.
-- Chỉ thêm: bảng nguồn mới, cột bot_id; không xoá cột, bảng hay dòng nào. Các khoá settings.upsell_base và upsell_sync (nguồn dùng chung cũ) ngừng dùng, để nguyên;
-- cột upsell_promos.bot_ids ngừng dùng, để nguyên.

CREATE TABLE IF NOT EXISTS bot_upsell_sources (
  bot_id BIGINT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('lark_base', 'google_sheets')),
  url TEXT NOT NULL,                       -- link đã chuẩn hoá để hiện lại
  source_id TEXT NOT NULL,                 -- mã Base (Lark) hoặc mã bảng tính (Google)
  state JSONB NOT NULL DEFAULT '{}',       -- kết quả đồng bộ gần nhất (giờ, số dòng, dòng lỗi, mã băm)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE upsell_pairs ADD COLUMN IF NOT EXISTS bot_id BIGINT REFERENCES bots(id) ON DELETE CASCADE;
ALTER TABLE upsell_promos ADD COLUMN IF NOT EXISTS bot_id BIGINT REFERENCES bots(id) ON DELETE CASCADE;

-- Một cặp (sản phẩm trong đơn, sản phẩm gợi ý) chỉ được một lần trong MỖI bot (trước đây chỉ một lần trong toàn hệ thống)
ALTER TABLE upsell_pairs DROP CONSTRAINT IF EXISTS upsell_pairs_trigger_variant_id_suggest_variant_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS upsell_pairs_bot_pair_idx ON upsell_pairs (bot_id, trigger_variant_id, suggest_variant_id);
CREATE INDEX IF NOT EXISTS upsell_promos_bot_idx ON upsell_promos (bot_id);

-- Chuyển dữ liệu đang có sang một bot: bot phụ trách nhiều gian Facebook, Instagram, Zalo nhất.
-- Trạng thái đồng bộ giữ lại nhưng bỏ mã băm để lượt đồng bộ đầu tiên kiểm lại và ghi lại dữ liệu theo quy ước mới (cột Kênh trống = mọi gian của bot).
DO $$
DECLARE
  target BIGINT;
  link JSONB;
BEGIN
  SELECT b.id INTO target FROM bots b
    LEFT JOIN pages p ON p.bot_id = b.id AND p.platform IN ('facebook', 'instagram', 'zalo_oa', 'zalo_personal')
    GROUP BY b.id ORDER BY count(p.id) DESC, b.id LIMIT 1;
  IF target IS NULL THEN
    RETURN;
  END IF;
  UPDATE upsell_pairs SET bot_id = target WHERE bot_id IS NULL;
  UPDATE upsell_promos SET bot_id = target WHERE bot_id IS NULL;
  SELECT value INTO link FROM settings WHERE key = 'upsell_base';
  IF link IS NOT NULL AND jsonb_typeof(link) = 'object' AND link ->> 'url' IS NOT NULL AND link ->> 'appToken' IS NOT NULL THEN
    INSERT INTO bot_upsell_sources (bot_id, kind, url, source_id, state)
    SELECT target, 'lark_base', link ->> 'url', link ->> 'appToken',
           COALESCE((SELECT value - 'rawHash' - 'dataHash' - 'botColumn' FROM settings WHERE key = 'upsell_sync' AND jsonb_typeof(value) = 'object'), '{}'::jsonb)
    ON CONFLICT (bot_id) DO NOTHING;
  END IF;
END $$;
