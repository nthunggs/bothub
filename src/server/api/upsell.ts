// Thẻ gợi ý sau khi nhân viên duyệt đơn (upsell, cross-sell, CTKM đang chạy), ở cột phải màn hội thoại. Gắn dưới /api/pk/conversation.
// - Xem: ai thấy hội thoại thì thấy gợi ý (ngoài phạm vi gian là 404). Chỉ Facebook, Instagram, Zalo OA, Zalo cá nhân; sàn (Shopee, TikTok) không có.
// - Dữ liệu là của bot phụ trách gian (mỗi bot một nguồn Up AOV riêng); gian chưa gắn bot thì không có gợi ý. Đọc từ bảng đã đồng bộ về DB (không gọi Lark hay Google). Giá lấy từ danh mục Sapo đã đệm, tồn từ bản đồ tồn của kho đơn đã đệm: dùng chung bộ đệm
//   với màn tạo đơn, không thêm lượt gọi Sapo cho mỗi lần hiện. Bộ đệm chưa sẵn thì chờ tối đa vài giây rồi bỏ phần sản phẩm (CTKM vẫn hiện).
// - Không tự gửi gì cho khách: nút "Chèn lời mời" chỉ đưa chữ vào ô soạn tin ở trình duyệt; máy chủ chỉ ghi số lần hiện và bấm.
// - Lần bấm ("Chèn lời mời", "Thêm vào đơn") là căn cứ ghi nhận doanh số cho nhân viên, nên máy chủ tự tra mục được bấm trong bảng đã đồng bộ
//   (loại gợi ý lấy từ bảng, CTKM phải đang chạy); trình duyệt không tự khai loại hay danh sách sản phẩm của CTKM được.
// - Thẻ hiện cho đơn đã duyệt gần nhất trong 7 ngày (đơn bot dựng rồi nhân viên duyệt cũng vậy).
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query } from '../../db/index.js';
import { PLATFORM_CHANNEL, UPSELL_PLATFORMS } from '../../lib/upsell/columns.js';
import { recordUpsellEvent } from '../../lib/upsell/events.js';
import { pickSuggestions, vnToday, type PairRow, type ProductInfo, type PromoRow } from '../../lib/upsell/suggest.js';
import type { AppEnv } from '../auth-middleware.js';
import { stockViewFor } from '../order-stock.js';
import { storeOfConfig } from '../sapo-links.js';
import { HttpError, idParam, parseBody } from '../util.js';
import { canOrder, pageOf, sapoOfPage } from './draft-orders.js';
import { loadConv } from './inbox.js';

/** Đơn đã duyệt quá chừng này ngày thì thôi hiện thẻ */
export const CARD_DAYS = 7;
const CATALOG_WAIT_MS = 3000;
const STOCK_WAIT_MS = 2500;

export interface UpsellDeps {
  /** fetch dùng gọi Sapo (test truyền bản giả, không gọi mạng) */
  fetchFn?: typeof fetch;
  now?: () => number;
}

/** Chờ tối đa ms; hết giờ hoặc lỗi thì null (việc nền vẫn chạy tiếp, lần sau có sẵn) */
const within = async <T>(p: Promise<T>, ms: number): Promise<T | null> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p.catch(() => null), new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); })]);
  } finally {
    clearTimeout(timer);
  }
};

/** Bot phụ trách gian; null khi gian chưa gắn bot */
async function botOfPage(pageId: string | number): Promise<number | null> {
  const r = await one<{ bot_id: string | null }>('SELECT bot_id::text FROM pages WHERE id=$1', [pageId]);
  return r?.bot_id ? Number(r.bot_id) : null;
}

/** Không có gì để hiện: giao diện không vẽ thẻ */
const NONE = { order_id: null, items: [], promo: null };

const variantId = z.string().regex(/^\d{1,20}$/);
const eventBody = z.object({
  draft_order_id: z.number().int().positive(),
  kind: z.enum(['shown', 'insert', 'add']),
  /** shown: các sản phẩm đang được gợi ý trên thẻ */
  variant_ids: z.array(variantId).max(2).default([]),
  /** insert, add: sản phẩm gợi ý được bấm */
  variant_id: variantId.optional(),
  /** insert: tên CTKM được bấm */
  promo_name: z.string().trim().min(1).max(200).optional(),
});

export function upsellRoutes(deps: UpsellDeps = {}): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const nowMs = (): number => (deps.now ?? Date.now)();

  r.get('/conversations/:id/upsell', async (c) => {
    const convId = idParam(c);
    const conv = await loadConv(convId, c.get('user'));
    c.header('Cache-Control', 'private, no-store');
    if (!UPSELL_PLATFORMS.has(conv.platform)) return c.json(NONE);
    const botId = await botOfPage(conv.page_id);
    if (botId === null) return c.json(NONE);
    const order = await one<{ id: string; location_id: string | null }>(
      `SELECT id::text AS id, location_id::text AS location_id FROM draft_orders
       WHERE conversation_id=$1 AND status='approved' AND approved_at > now() - interval '${CARD_DAYS} days' ORDER BY approved_at DESC, id DESC LIMIT 1`,
      [convId],
    );
    if (!order) return c.json(NONE);
    // Dòng hàng của đơn vừa duyệt (điều kiện gợi ý) và của mọi đơn gần đây hoặc đơn đang soạn của hội thoại (không gợi ý lại)
    const lines = await query<{ draft_id: string; variant_id: string }>(
      `SELECT d.id::text AS draft_id, l.variant_id FROM draft_order_lines l JOIN draft_orders d ON d.id = l.draft_order_id
       WHERE d.conversation_id=$1 AND (d.id=$2 OR d.status='draft' OR (d.status='approved' AND d.approved_at > now() - interval '${CARD_DAYS} days'))`,
      [convId, order.id],
    );
    const triggerIds = [...new Set(lines.filter((l) => l.draft_id === order.id).map((l) => l.variant_id))];
    const inOrder = new Set(lines.map((l) => l.variant_id));
    const now = nowMs();
    const pairs = triggerIds.length
      ? await query<PairRow>('SELECT trigger_variant_id, suggest_variant_id, kind, pitch, priority, enabled FROM upsell_pairs WHERE bot_id=$1 AND trigger_variant_id = ANY($2::text[])', [botId, triggerIds])
      : [];
    const promos = await query<PromoRow>(
      `SELECT id::int AS id, name, pitch, offer, variant_ids, date_from::text AS date_from, date_to::text AS date_to, channels, stores, enabled
       FROM upsell_promos WHERE bot_id=$1 AND enabled AND date_to >= $2::date`,
      [botId, vnToday(now)],
    );
    const live = pairs.filter((p) => p.enabled && !inOrder.has(p.suggest_variant_id));
    if (!live.length && !promos.length) return c.json(NONE);

    const page = await pageOf(convId);
    const products = new Map<string, ProductInfo>();
    let stock: Map<string, number> | null = null;
    if (live.length && canOrder(page)) {
      const sapo = sapoOfPage(page, deps.fetchFn ?? fetch);
      const wanted = new Set(live.map((p) => p.suggest_variant_id));
      const catalog = await within(sapo.listCatalog(), CATALOG_WAIT_MS);
      for (const v of catalog ?? []) if (wanted.has(v.variant_id)) products.set(v.variant_id, { title: v.title, price_vnd: v.price_vnd, untracked: v.stock === null, image_url: v.image_url ?? null });
      if (order.location_id && [...products.values()].some((p) => !p.untracked)) {
        let view = stockViewFor(page.price_config_enc!, sapo, order.location_id);
        if (!view.map && view.loading) {
          await within(view.loading, STOCK_WAIT_MS);
          view = stockViewFor(page.price_config_enc!, sapo, order.location_id);
        }
        stock = view.map;
      }
    }
    const picked = pickSuggestions({
      platform: conv.platform, orderVariantIds: inOrder, triggerIds, pairs, promos, products, stock,
      storeNames: [page.name, storeOfConfig(page.price_config_enc) ?? ''].filter(Boolean), nowMs: now,
    });
    if (!picked.items.length && !picked.promo) return c.json(NONE);
    return c.json({ order_id: Number(order.id), channel: PLATFORM_CHANNEL[conv.platform] ?? null, ...picked });
  });

  /**
   * Ghi một lần thẻ hiện ("shown", mỗi đơn một lần), một lần bấm "Chèn lời mời" ("insert") hoặc "Thêm vào đơn" ("add").
   * insert và add phải chỉ đúng một mục đang có: sản phẩm gợi ý của một dòng đang bật ứng với hàng trong đơn, hoặc một CTKM đang bật còn hạn.
   */
  r.post('/conversations/:id/upsell/events', async (c) => {
    const convId = idParam(c);
    const body = await parseBody(c, eventBody);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    if (!UPSELL_PLATFORMS.has(conv.platform)) throw new HttpError(400, 'Kênh này không có gợi ý sau duyệt đơn');
    const botId = await botOfPage(conv.page_id);
    if (botId === null) throw new HttpError(400, 'Gian này chưa gắn bot nên không có gợi ý sau duyệt đơn');
    const order = await one<{ id: string }>("SELECT id FROM draft_orders WHERE id=$1 AND conversation_id=$2 AND status='approved'", [body.draft_order_id, convId]);
    if (!order) throw new HttpError(404, 'Không thấy đơn đã duyệt này');
    const base = { kind: body.kind, pageId: Number(conv.page_id), userId: user.id, conversationId: convId, draftOrderId: body.draft_order_id };
    if (body.kind === 'shown') return c.json({ ok: true, recorded: await recordUpsellEvent({ ...base, variantIds: body.variant_ids }) });
    if (body.variant_id) {
      const pair = await one<{ kind: 'upsell' | 'cross_sell'; trigger_variant_id: string }>(
        `SELECT p.kind, p.trigger_variant_id FROM upsell_pairs p WHERE p.bot_id=$3 AND p.enabled AND p.suggest_variant_id=$1
           AND p.trigger_variant_id IN (SELECT variant_id FROM draft_order_lines WHERE draft_order_id=$2)
         ORDER BY p.priority, p.id LIMIT 1`,
        [body.variant_id, body.draft_order_id, botId],
      );
      if (!pair) throw new HttpError(404, 'Gợi ý này không còn trong danh sách');
      return c.json({ ok: true, recorded: await recordUpsellEvent({ ...base, item: pair.kind, triggerVariantId: pair.trigger_variant_id, variantIds: [body.variant_id] }) });
    }
    if (body.promo_name && body.kind === 'insert') {
      const promo = await one<{ name: string; variant_ids: string[] }>(
        'SELECT name, variant_ids FROM upsell_promos WHERE bot_id=$3 AND enabled AND name=$1 AND date_from <= $2::date AND date_to >= $2::date ORDER BY id LIMIT 1',
        [body.promo_name, vnToday(nowMs()), botId],
      );
      if (!promo) throw new HttpError(404, 'Chương trình này không còn chạy');
      return c.json({ ok: true, recorded: await recordUpsellEvent({ ...base, item: 'promo', promoName: promo.name, variantIds: promo.variant_ids }) });
    }
    throw new HttpError(400, 'Thiếu mục được bấm');
  });

  return r;
}
