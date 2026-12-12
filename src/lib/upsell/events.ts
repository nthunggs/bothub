// Số liệu của thẻ gợi ý sau khi duyệt đơn:
// - Sự kiện (upsell_events): thẻ hiện, nhân viên bấm "Chèn lời mời", nhân viên bấm "Thêm vào đơn". Cũ hơn 90 ngày thì gộp thành số theo ngày.
// - Doanh số ghi nhận (upsell_wins), hai nguồn:
//   (1) đơn mới: dòng hàng của đơn duyệt SAU lần bấm, cùng hội thoại, trong 7 ngày, có đúng sản phẩm đã mời (hoặc thuộc CTKM đã giới thiệu);
//   (2) sửa đơn trên Sapo: sản phẩm được thêm vào chính đơn mà thẻ gợi ý hiện cho, thấy qua bản đơn Sapo đã đồng bộ (conversation_sapo_orders),
//       không gọi thêm Sapo. Trong lúc đơn còn được theo dõi, khách bỏ sản phẩm thì dòng bị gỡ, đổi số lượng thì tiền được cập nhật.
//   Upsell chỉ tính phần chênh: tiền hàng của sản phẩm mới trừ tiền hàng của sản phẩm khách đã đặt (dòng điều kiện của gợi ý trong đơn đó).
//   Dòng của đơn mới ghi một lần rồi giữ nguyên để đối chiếu hoa hồng.
import { query } from '../../db/index.js';

export const KEEP_EVENT_DAYS = 90;
export const ATTRIBUTION_DAYS = 7;
/** Mỗi lượt chốt doanh số nhìn lại các đơn duyệt trong chừng này ngày (đủ rộng để lượt trước lỡ chạy vẫn không sót) */
export const SETTLE_LOOKBACK_DAYS = 8;
const VN_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

export type UpsellItemKind = 'upsell' | 'cross_sell' | 'promo';

export interface EventInput {
  kind: 'shown' | 'insert' | 'add';
  /** Mục nhân viên bấm; sự kiện "shown" không có */
  item?: UpsellItemKind | null;
  promoName?: string | null;
  /** Sản phẩm trong đơn ứng với gợi ý được bấm (để tính phần chênh của upsell) */
  triggerVariantId?: string | null;
  pageId: number;
  userId: number;
  conversationId: number;
  draftOrderId: number;
  variantIds: string[];
}

/** Lưu một sự kiện. Thẻ hiện chỉ đếm một lần cho mỗi đơn (người mở đầu tiên); trả true nếu là dòng mới. */
export async function recordUpsellEvent(e: EventInput): Promise<boolean> {
  const rows = await query(
    `INSERT INTO upsell_events (kind, item, promo_name, trigger_variant_id, page_id, user_id, conversation_id, draft_order_id, variant_ids)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
    [e.kind, e.kind === 'shown' ? null : (e.item ?? null), e.item === 'promo' ? (e.promoName ?? null) : null,
      e.kind !== 'shown' && e.item !== 'promo' ? (e.triggerVariantId ?? null) : null, e.pageId, e.userId, e.conversationId, e.draftOrderId, e.variantIds],
  );
  return rows.length > 0;
}

/** Lần bấm khớp một dòng hàng (bí danh dòng là x, sự kiện là e): đúng sản phẩm đã mời, hoặc sản phẩm thuộc CTKM đã giới thiệu (CTKM không ghi sản phẩm = mọi sản phẩm) */
const EVENT_MATCH = `e.kind IN ('insert', 'add') AND e.user_id IS NOT NULL AND e.conversation_id = x.conversation_id
         AND CASE WHEN e.item = 'promo' THEN cardinality(e.variant_ids) = 0 OR x.variant_id = ANY(e.variant_ids) ELSE x.variant_id = ANY(e.variant_ids) END`;
/** Gợi ý sản phẩm được ưu tiên hơn CTKM, rồi tới lần bấm gần nhất */
const EVENT_PICK = `ORDER BY (e.item = 'promo'), e.at DESC, e.id DESC LIMIT 1`;
/** Tiền hàng của sản phẩm khách đã đặt mà gợi ý upsell thay thế (dòng điều kiện trong đơn thẻ hiện cho); gợi ý khác thì 0 */
const UPSELL_BASE = `CASE WHEN ev.item = 'upsell' THEN COALESCE((SELECT (b.price_vnd - b.discount_vnd) * b.qty FROM draft_order_lines b
         WHERE b.draft_order_id = ev.draft_order_id AND b.variant_id = ev.trigger_variant_id), 0) ELSE 0 END`;

/**
 * Chốt doanh số cho các đơn mới duyệt: mỗi dòng hàng tìm lần bấm gần nhất trước lúc duyệt (cùng hội thoại, trong 7 ngày, không phải
 * lần bấm trên thẻ của chính đơn đó) có đúng sản phẩm; gợi ý sản phẩm được ưu tiên hơn CTKM. Tiền của dòng = (giá − giảm giá dòng) × số lượng,
 * trừ phần giảm giá cả đơn chia theo tỉ lệ; không tính phí giao hàng; upsell trừ thêm tiền hàng của sản phẩm khách đã đặt.
 * Mỗi dòng hàng chỉ ghi một lần nên chạy lại không đếm trùng. Trả số dòng mới ghi.
 */
export async function settleUpsellWins(nowMs: number = Date.now()): Promise<number> {
  const rows = await query(
    `WITH lines AS (
       SELECT o.id AS order_id, o.conversation_id, o.page_id, o.approved_at, o.sapo_order_id, o.sapo_order_name, o.discount_vnd AS order_discount,
              l.variant_id, l.title, l.qty, (l.price_vnd - l.discount_vnd) * l.qty AS net,
              sum((l.price_vnd - l.discount_vnd) * l.qty) OVER (PARTITION BY o.id) AS order_net
       FROM draft_orders o JOIN draft_order_lines l ON l.draft_order_id = o.id
       WHERE o.status = 'approved' AND o.approved_at > $1::timestamptz - interval '${SETTLE_LOOKBACK_DAYS} days'
     ), hit AS (
       SELECT x.*, ev.user_id, ev.item, ev.promo_name, ev.at AS event_at, ${UPSELL_BASE} AS base,
              GREATEST(0, x.net - CASE WHEN x.order_net > 0 THEN round(x.order_discount::numeric * x.net / x.order_net) ELSE 0 END)::bigint AS paid
       FROM lines x
       CROSS JOIN LATERAL (
         SELECT e.user_id, e.item, e.promo_name, e.at, e.draft_order_id, e.trigger_variant_id FROM upsell_events e
         WHERE ${EVENT_MATCH} AND e.draft_order_id IS DISTINCT FROM x.order_id
           AND e.at < x.approved_at AND e.at >= x.approved_at - interval '${ATTRIBUTION_DAYS} days'
         ${EVENT_PICK}
       ) ev
     )
     INSERT INTO upsell_wins (at, page_id, user_id, item, promo_name, conversation_id, draft_order_id, sapo_order_id, sapo_order_name, variant_id, title, qty, amount_vnd, base_vnd, event_at, source)
     SELECT approved_at, page_id, user_id, item, promo_name, conversation_id, order_id, sapo_order_id, sapo_order_name, variant_id, title, qty,
            GREATEST(0, paid - base), LEAST(paid, base), event_at, 'order'
     FROM hit
     ON CONFLICT (draft_order_id, variant_id) DO NOTHING
     RETURNING 1`,
    [new Date(nowMs)],
  );
  return rows.length;
}

/**
 * Sản phẩm thêm thẳng vào đơn trên Sapo: so dòng hàng hiện còn của bản đơn Sapo đã đồng bộ với dòng hàng lúc botHub tạo đơn. Sản phẩm có trên Sapo
 * mà không có lúc tạo là sản phẩm thêm sau; nó được tính cho lần bấm gần nhất trên thẻ của chính đơn đó (sau lúc duyệt, trong 7 ngày, trước lần
 * đọc đơn Sapo đó). Chỉ xét đơn duyệt trong 8 ngày gần đây và bản đơn Sapo đã có mã sản phẩm ở dòng hàng; đơn đã huỷ thì gỡ.
 * Chạy lại thì cập nhật số lượng, tiền và gỡ dòng không còn trên đơn. Trả số dòng ghi hoặc cập nhật.
 */
export async function settleSapoEdits(nowMs: number = Date.now()): Promise<number> {
  const rows = await query(
    `WITH orders AS (
       SELECT o.id AS order_id, o.conversation_id, o.page_id, o.approved_at, o.sapo_order_id, o.sapo_order_name, s.items, s.synced_at, s.cancelled
       FROM draft_orders o JOIN conversation_sapo_orders s ON s.conversation_id = o.conversation_id AND s.sapo_order_id::text = o.sapo_order_id
       WHERE o.status = 'approved' AND o.approved_at > $1::timestamptz - interval '${SETTLE_LOOKBACK_DAYS} days'
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.items) i WHERE i ? 'variant_id')
     ), added AS (
       SELECT x.order_id, x.conversation_id, x.page_id, x.approved_at, x.sapo_order_id, x.sapo_order_name, x.synced_at,
              i->>'variant_id' AS variant_id, min(i->>'title') AS title, sum((i->>'live_qty')::int)::int AS qty, sum((i->>'net_vnd')::bigint)::bigint AS paid
       FROM orders x CROSS JOIN LATERAL jsonb_array_elements(x.items) i
       WHERE NOT x.cancelled AND i ? 'variant_id' AND (i->>'live_qty')::int > 0
         AND NOT EXISTS (SELECT 1 FROM draft_order_lines l WHERE l.draft_order_id = x.order_id AND l.variant_id = i->>'variant_id')
       GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
     ), gone AS (
       DELETE FROM upsell_wins w USING orders o
       WHERE w.source = 'sapo_edit' AND w.draft_order_id = o.order_id
         AND NOT EXISTS (SELECT 1 FROM added a WHERE a.order_id = w.draft_order_id AND a.variant_id = w.variant_id)
       RETURNING 1
     ), hit AS (
       SELECT x.*, ev.user_id, ev.item, ev.promo_name, ev.at AS event_at, ${UPSELL_BASE} AS base
       FROM added x
       CROSS JOIN LATERAL (
         SELECT e.user_id, e.item, e.promo_name, e.at, e.draft_order_id, e.trigger_variant_id FROM upsell_events e
         WHERE ${EVENT_MATCH} AND e.draft_order_id = x.order_id
           AND e.at >= x.approved_at AND e.at < x.approved_at + interval '${ATTRIBUTION_DAYS} days' AND e.at <= x.synced_at
         ${EVENT_PICK}
       ) ev
     )
     INSERT INTO upsell_wins (at, page_id, user_id, item, promo_name, conversation_id, draft_order_id, sapo_order_id, sapo_order_name, variant_id, title, qty, amount_vnd, base_vnd, event_at, source)
     SELECT approved_at, page_id, user_id, item, promo_name, conversation_id, order_id, sapo_order_id, sapo_order_name, variant_id, title, qty,
            GREATEST(0, paid - base), LEAST(paid, base), event_at, 'sapo_edit'
     FROM hit
     ON CONFLICT (draft_order_id, variant_id) DO UPDATE SET qty = EXCLUDED.qty, amount_vnd = EXCLUDED.amount_vnd, base_vnd = EXCLUDED.base_vnd, title = EXCLUDED.title
       WHERE upsell_wins.source = 'sapo_edit' AND (upsell_wins.qty, upsell_wins.amount_vnd, upsell_wins.base_vnd) IS DISTINCT FROM (EXCLUDED.qty, EXCLUDED.amount_vnd, EXCLUDED.base_vnd)
     RETURNING 1`,
    [new Date(nowMs)],
  );
  return rows.length;
}

/** Chốt cả hai nguồn doanh số (đơn mới và sản phẩm thêm trên Sapo); chỉ chạy trong DB, không gọi ra ngoài */
export async function settleUpsell(nowMs: number = Date.now()): Promise<number> {
  return (await settleUpsellWins(nowMs)) + (await settleSapoEdits(nowMs));
}

/** Nửa đêm giờ Việt Nam của ngày chứa mốc t (ms UTC) */
const vnDayStart = (t: number): number => Math.floor((t + VN_OFFSET_MS) / DAY_MS) * DAY_MS - VN_OFFSET_MS;

/**
 * Gộp sự kiện cũ hơn 90 ngày (tính tròn ngày giờ Việt Nam) vào upsell_daily rồi xoá sự kiện gốc, trong một câu lệnh.
 * Doanh số đã chốt nằm ở upsell_wins nên không mất theo. Chạy lại không đếm trùng. Trả số sự kiện đã gộp.
 */
export async function rollupUpsellEvents(nowMs: number = Date.now()): Promise<number> {
  const cutoff = new Date(vnDayStart(nowMs - KEEP_EVENT_DAYS * DAY_MS));
  const rows = await query<{ n: number }>(
    `WITH old AS (DELETE FROM upsell_events e WHERE e.at < $1 RETURNING e.*),
     agg AS (
       SELECT (e.at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day, e.page_id, COALESCE(e.user_id, 0) AS user_id,
              count(*) FILTER (WHERE e.kind = 'shown')::int AS shown,
              count(*) FILTER (WHERE e.kind = 'insert')::int AS inserted
       FROM old e GROUP BY 1, 2, 3
     ), put AS (
       INSERT INTO upsell_daily (day, page_id, user_id, shown, inserted)
       SELECT day, page_id, user_id, shown, inserted FROM agg WHERE shown > 0 OR inserted > 0
       ON CONFLICT (day, page_id, user_id) DO UPDATE
         SET shown = upsell_daily.shown + EXCLUDED.shown, inserted = upsell_daily.inserted + EXCLUDED.inserted
       RETURNING 1
     )
     SELECT (SELECT count(*) FROM old)::int AS n`,
    [cutoff],
  );
  return rows[0]?.n ?? 0;
}
