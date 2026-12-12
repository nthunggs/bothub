-- Gợi ý bán thêm và CTKM sau khi duyệt đơn. Dữ liệu gợi ý do người phụ trách điền trên Lark Base, botHub đồng bộ về hai bảng dưới đây
-- (chỉ dòng hợp lệ; thay cả bộ trong một giao dịch nên đọc không bao giờ thấy nửa cũ nửa mới). Link Base và kết quả đồng bộ gần nhất nằm trong bảng settings.
-- Chỉ thêm bảng mới.

CREATE TABLE upsell_pairs (
  id BIGSERIAL PRIMARY KEY,
  trigger_variant_id TEXT NOT NULL,                                 -- sản phẩm trong đơn (mã biến thể Sapo đã quy từ mã SKU hoặc mã biến thể ghi trên Base)
  suggest_variant_id TEXT NOT NULL,                                 -- sản phẩm gợi ý
  kind TEXT NOT NULL CHECK (kind IN ('upsell', 'cross_sell')),
  pitch TEXT NOT NULL CHECK (char_length(pitch) BETWEEN 1 AND 500), -- câu mời soạn sẵn
  priority INT NOT NULL DEFAULT 99 CHECK (priority >= 1),           -- số nhỏ hiện trước
  enabled BOOLEAN NOT NULL,
  UNIQUE (trigger_variant_id, suggest_variant_id)
);
CREATE INDEX upsell_pairs_trigger_idx ON upsell_pairs (trigger_variant_id);

CREATE TABLE upsell_promos (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  pitch TEXT NOT NULL CHECK (char_length(pitch) BETWEEN 1 AND 500),
  offer TEXT NOT NULL DEFAULT '' CHECK (char_length(offer) <= 300),
  variant_ids TEXT[] NOT NULL DEFAULT '{}',                         -- trống = mọi sản phẩm
  date_from DATE NOT NULL,                                          -- tính cả hai đầu, theo ngày giờ Việt Nam
  date_to DATE NOT NULL CHECK (date_to >= date_from),
  channels TEXT[] NOT NULL,                                         -- facebook | instagram | zalo (gồm Zalo OA và Zalo cá nhân)
  stores TEXT[] NOT NULL DEFAULT '{}',                              -- tên cửa hàng Sapo hoặc tên gian đã chuẩn hoá; trống = tất cả
  enabled BOOLEAN NOT NULL
);

-- Mỗi lần thẻ gợi ý hiện (một dòng cho mỗi đơn đã duyệt, tính cho người mở thẻ đầu tiên), mỗi lần nhân viên bấm "Chèn lời mời" (insert)
-- và mỗi lần bấm "Thêm vào đơn" (add). Hai loại sau ghi kèm mục đã bấm (upsell, cross_sell, promo) để tính doanh số cho đúng người.
-- Xoá hội thoại hay đơn thì dòng giữ lại nhưng mất liên kết (số lần hiện và bấm vẫn đếm được).
CREATE TABLE upsell_events (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind TEXT NOT NULL CHECK (kind IN ('shown', 'insert', 'add')),
  item TEXT CHECK (item IN ('upsell', 'cross_sell', 'promo')),       -- mục nhân viên bấm; dòng "shown" để trống
  promo_name TEXT CHECK (promo_name IS NULL OR char_length(promo_name) <= 200),
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  conversation_id BIGINT REFERENCES conversations(id) ON DELETE SET NULL,
  draft_order_id BIGINT REFERENCES draft_orders(id) ON DELETE SET NULL, -- đơn đã duyệt mà thẻ gợi ý đang hiện cho
  -- shown: các sản phẩm đang được gợi ý; insert, add của sản phẩm: đúng sản phẩm đó; của CTKM: sản phẩm áp dụng lúc bấm (trống = mọi sản phẩm)
  variant_ids TEXT[] NOT NULL,
  CHECK ((kind = 'shown') = (item IS NULL))
);
CREATE INDEX upsell_events_at_idx ON upsell_events (at);
CREATE INDEX upsell_events_conv_idx ON upsell_events (conversation_id);
-- Một đơn chỉ đếm một lần "hiện thẻ", dù mở lại hội thoại nhiều lần hay nhiều người cùng mở
CREATE UNIQUE INDEX upsell_events_shown_once ON upsell_events (draft_order_id) WHERE kind = 'shown' AND draft_order_id IS NOT NULL;

-- Doanh số ghi nhận cho nhân viên: mỗi dòng là một dòng hàng của một đơn duyệt SAU khi nhân viên bấm chèn lời mời (hoặc thêm vào đơn)
-- cho đúng sản phẩm hay CTKM đó, cùng hội thoại, trong 7 ngày. Mỗi dòng hàng chỉ tính một lần, cho lần bấm gần nhất trước đơn
-- (gợi ý sản phẩm được ưu tiên hơn CTKM). Ghi một lần rồi giữ nguyên để đối chiếu hoa hồng: xoá hội thoại hay đơn thì dòng vẫn còn.
CREATE TABLE upsell_wins (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL,                                          -- lúc đơn được duyệt (ngày ghi nhận doanh số)
  page_id BIGINT NOT NULL,
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,           -- nhân viên đã bấm
  item TEXT NOT NULL CHECK (item IN ('upsell', 'cross_sell', 'promo')),
  promo_name TEXT,
  conversation_id BIGINT REFERENCES conversations(id) ON DELETE SET NULL,
  draft_order_id BIGINT REFERENCES draft_orders(id) ON DELETE SET NULL,
  sapo_order_id TEXT,
  sapo_order_name TEXT,
  variant_id TEXT NOT NULL,
  title TEXT NOT NULL,
  qty INT NOT NULL CHECK (qty >= 1),
  amount_vnd BIGINT NOT NULL CHECK (amount_vnd >= 0),               -- tiền hàng của dòng sau giảm giá dòng và phần giảm giá cả đơn chia theo tỉ lệ
  event_at TIMESTAMPTZ NOT NULL,                                    -- lúc nhân viên bấm
  UNIQUE (draft_order_id, variant_id)
);
CREATE INDEX upsell_wins_at_idx ON upsell_wins (at);

-- Số lần hiện và bấm gộp theo ngày (giờ Việt Nam) cho các dòng sự kiện đã quá 90 ngày; sự kiện gốc bị xoá sau khi gộp.
CREATE TABLE upsell_daily (
  day DATE NOT NULL,
  page_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL DEFAULT 0,                                -- 0 = không rõ (người đã xoá)
  shown INT NOT NULL DEFAULT 0,
  inserted INT NOT NULL DEFAULT 0,
  PRIMARY KEY (day, page_id, user_id)
);
