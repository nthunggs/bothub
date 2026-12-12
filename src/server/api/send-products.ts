// Hộp "Chọn sản phẩm gửi cho khách" ở ô soạn tin và thẻ xem trước link sản phẩm trong khung chat (Sapo).
// - GET /conversations/:id/products?q=: tìm sản phẩm trong danh mục Sapo đã đệm (không gọi Sapo mỗi lần gõ), kèm tồn của kho và link sản phẩm trên web
//   (https://<tên miền cửa hàng>/<alias>; null khi chưa đăng web hoặc không có tên miền). Cần quyền trả lời hội thoại, KHÔNG cần quyền tạo đơn.
//   Kho xem tồn: location_id nếu có (phải nằm trong kho được xem: Quản trị mọi kho, người khác kho được phân), không thì kho mặc định của người dùng, không thì kho của gian.
//   Kết quả gộp theo sản phẩm: mọi biến thể của tối đa 20 sản phẩm, kèm product_id, product_title, hit (biến thể khớp riêng từ khoá).
// - GET /conversations/:id/product-links?links=host/alias,...: tra nhiều link sản phẩm của cửa hàng một lần (ai thấy hội thoại đều tra được) để vẽ thẻ xem trước.
// Gian có bot chưa nối Sapo: 404 kèm lời rõ ràng. Chuỗi từ Sapo chỉ đi ra JSON, giao diện vẽ bằng React.
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { inboxRepo } from '../../inbox/repo.js';
import { cardsText, genericPayload, MAX_PRODUCT_CARDS, type ProductCard } from '../../inbox/product-cards.js';
import { sapoClientFor } from '../../inbox/order-bot/index.js';
import { bridgeSourceOf, sendErrorNote, sendToChannel } from '../../inbox/send.js';
import { audit } from '../audit.js';
import { one, query } from '../../db/index.js';
import { SapoError, sapoErrorText, type SapoClient, type SapoVariant } from '../../lib/sapo/client.js';
import type { AppEnv } from '../auth-middleware.js';
import { defaultLocation, orderAccess, viewableLocations } from '../sapo-order-access.js';
import { findProductGroups, productTitle, stockAtLocation } from '../product-search.js';
import { HttpError, idParam, parseBody, parseQuery } from '../util.js';
import { guard, loadConv } from './inbox.js';
import { pageOf } from './draft-orders.js';

export interface SendProductsDeps {
  fetchFn?: typeof fetch;
  /** Hàm gửi tin ra kênh (test truyền bản giả) */
  send?: typeof sendToChannel;
}

const listQuery = z.object({ q: z.string().trim().max(100).default(''), location_id: z.string().regex(/^\d{1,20}$/).optional() });
const NOT_SAPO_MSG = 'Gian này chưa nối Sapo, chưa chọn sản phẩm gửi khách được';
export const MARKETPLACE_MSG = 'Gian sàn chỉ gửi thẻ sản phẩm của sàn, không gửi sản phẩm của web vào chat sàn';
/** Hội thoại của sàn thương mại điện tử (Shopee, TikTok Shop, bình luận TikTok): mọi kênh Shopee, TikTok đều tính là sàn */
export const isMarketplace = (channelKind: string | null, platform: string): boolean => {
  const src = bridgeSourceOf(channelKind ?? '', platform);
  return channelKind === 'shopee' || channelKind === 'tiktok' || src === 'shopee' || src === 'tiktok_shop' || src === 'tiktok_comment';
};
const MAX_LINKS = 20;
const LINK_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\/[a-z0-9][a-z0-9._-]{0,199}$/;

async function sapoOfConversation(convId: number, fetchFn: typeof fetch | undefined): Promise<{ sapo: SapoClient; page: Awaited<ReturnType<typeof pageOf>> }> {
  const page = await pageOf(convId);
  const sapo = page.price_source === 'sapo' && page.price_config_enc ? sapoClientFor({ price_source: 'sapo', price_config_enc: page.price_config_enc }, fetchFn ?? fetch) : null;
  if (!sapo) throw new HttpError(404, NOT_SAPO_MSG);
  return { sapo, page };
}

/** Link sản phẩm trên web: cần tên miền cửa hàng, alias hợp lệ và sản phẩm đã đăng web */
export function productUrl(domain: string | null, v: Pick<SapoVariant, 'alias' | 'published'>): string | null {
  return domain && v.alias && v.published !== false ? `https://${domain}/${v.alias}` : null;
}

export function sendProductsHandler(deps: SendProductsDeps = {}) {
  return async (c: Context<AppEnv>): Promise<Response> => {
    const convId = idParam(c);
    const q = parseQuery(c, listQuery);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    const { sapo, page } = await sapoOfConversation(convId, deps.fetchFn);
    const access = await orderAccess(user);
    // Kho xem tồn: mặc định như trước (kho của gian nếu được phép, không thì kho chính); nhân viên chọn kho khác thì kho đó phải nằm trong kho được xem
    const locations = await viewableLocations(user.role, access, sapo, page.sapo_location_id);
    if (q.location_id && !locations.some((l) => l.id === q.location_id)) throw new HttpError(403, 'Bạn không được xem tồn ở kho này.', { code: 'location_denied' });
    const locationId = q.location_id ?? (access.locations.length ? defaultLocation(access, page.sapo_location_id) : page.sapo_location_id);
    c.header('Cache-Control', 'private, no-store');
    try {
      const [found, domain] = await Promise.all([findProductGroups(sapo, page.price_config_enc!, locationId, q.q), sapo.storeDomain()]);
      return c.json({
        stock_ready: found.stock_ready,
        location_set: locationId !== null,
        location_id: locationId,
        locations,
        products: found.items.map((v) => {
          const url = productUrl(domain, v);
          return {
            id: v.variant_id, title: v.title, sku: v.sku, variant: v.variant ?? null, price_vnd: v.price_vnd, image_url: v.image_url ?? null,
            stock_at_location: stockAtLocation(v, found.stock), url,
            product_id: v.product_id ?? v.variant_id, product_title: productTitle(v), hit: found.hits.has(v.variant_id),
          };
        }),
      });
    } catch (e) {
      throw new HttpError(502, e instanceof SapoError ? sapoErrorText(e, false) : 'Không tìm được sản phẩm trên Sapo');
    }
  };
}


export function productLinksHandler(deps: SendProductsDeps = {}) {
  return async (c: Context<AppEnv>): Promise<Response> => {
    const convId = idParam(c);
    const q = parseQuery(c, z.object({ links: z.string().max(4000).default('') }));
    await loadConv(convId, c.get('user'));
    c.header('Cache-Control', 'private, no-store');
    const links = [...new Set(q.links.split(',').map((x) => x.trim().toLowerCase()).filter((x) => LINK_RE.test(x)))].slice(0, MAX_LINKS);
    const page = await pageOf(convId);
    if (!links.length || page.price_source !== 'sapo' || !page.price_config_enc) return c.json({ items: {} });
    const sapo = sapoClientFor({ price_source: 'sapo', price_config_enc: page.price_config_enc }, deps.fetchFn ?? fetch);
    if (!sapo) return c.json({ items: {} });
    try {
      const [domain, catalog] = await Promise.all([sapo.storeDomain(), sapo.listCatalog()]);
      const items: Record<string, { title: string; price_vnd: number; image_url: string | null; url: string }> = {};
      if (domain) {
        const want = new Map(links.filter((l) => l.startsWith(`${domain}/`)).map((l) => [l.slice(domain.length + 1), l]));
        for (const v of catalog) {
          const key = v.alias ? want.get(v.alias) : undefined;
          if (!key || !v.alias) continue;
          const cur = items[key];
          // Nhiều biến thể: lấy giá thấp nhất, ảnh và tên của biến thể đầu
          if (!cur) items[key] = { title: productTitle(v), price_vnd: v.price_vnd, image_url: v.image_url ?? null, url: `https://${domain}/${v.alias}` };
          else if (v.price_vnd < cur.price_vnd) cur.price_vnd = v.price_vnd;
        }
      }
      return c.json({ items });
    } catch {
      // Thẻ xem trước là phần phụ: Sapo trục trặc thì giao diện vẫn hiện link thường
      return c.json({ items: {} });
    }
  };
}

const sendSchema = z.object({
  variant_ids: z.array(z.string().regex(/^\d{1,20}$/, 'Mã sản phẩm không hợp lệ')).min(1, 'Chọn ít nhất một sản phẩm').max(MAX_PRODUCT_CARDS, `Một lần gửi tối đa ${MAX_PRODUCT_CARDS} sản phẩm`),
  /** Khoá do trình duyệt sinh một lần cho mỗi lần mở hộp: bấm đúp không gửi hai lần */
  idempotency_key: z.string().regex(/^[A-Za-z0-9._:-]{8,64}$/, 'Thiếu khoá chống gửi trùng'),
});

/**
 * Gửi thẳng thẻ sản phẩm vào chat (nút "Chèn sản phẩm" của hộp chọn sản phẩm), đúng đường gửi của nhân viên: nhận hội thoại, ghi tin trước, sendToChannel,
 * đánh dấu kết quả, nhật ký chỉ có mã và số món. Tên, giá, ảnh, link do máy chủ tra từ danh mục Sapo (không tin dữ liệu của trình duyệt).
 * Messenger, Instagram: mẫu generic; kênh khác: tin chữ; hội thoại bình luận: từ chối (tin gửi vào sẽ thành bình luận công khai).
 */
export function productCardsRoutes(deps: SendProductsDeps = {}): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const send = deps.send ?? sendToChannel;
  r.post('/conversations/:id/products/send', async (c) => {
    const convId = idParam(c);
    const body = await parseBody(c, sendSchema);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    if (conv.channel_kind === 'meta' && conv.external_id.startsWith('c:')) throw new HttpError(409, 'Hội thoại bình luận: nhắn riêng cho khách rồi gửi sản phẩm', { code: 'comment_conversation' });
    // Gian sàn (Shopee, TikTok): tuyệt đối không gửi tên, giá, link web của cửa hàng vào chat của sàn (sàn cấm dẫn khách ra ngoài, phạt gian hàng).
    // Gian sàn chỉ gửi thẻ sản phẩm của chính sàn qua cầu nối (ô chọn sản phẩm của sàn), không đi đường này.
    if (isMarketplace(conv.channel_kind, conv.platform)) throw new HttpError(409, MARKETPLACE_MSG, { code: 'marketplace_channel' });
    const { sapo } = await sapoOfConversation(convId, deps.fetchFn);
    const ids = [...new Set(body.variant_ids)];
    let cards: ProductCard[];
    try {
      const [catalog, domain] = await Promise.all([sapo.listCatalog(), sapo.storeDomain()]);
      const by = new Map(catalog.map((v) => [v.variant_id, v]));
      const found = ids.map((id) => by.get(id));
      if (found.some((v) => !v)) throw new HttpError(400, 'Có sản phẩm không còn trong danh mục Sapo, mở lại hộp chọn rồi chọn lại', { code: 'unknown_product' });
      cards = found.map((v) => ({ title: productTitle(v!), variant: v!.variant ?? null, price_vnd: v!.price_vnd, image_url: v!.image_url ?? null, url: productUrl(domain, v!) }));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, e instanceof SapoError ? sapoErrorText(e, false) : 'Không đọc được danh mục Sapo');
    }
    // Hội thoại đang do người khác giữ: không gửi đè
    if (!(await inboxRepo.claimForReply(convId, user.id, true))) throw new HttpError(409, 'Hội thoại đang do người khác giữ, nhờ họ gửi hoặc nhận lại hội thoại', { code: 'held' });
    const template = conv.channel_kind === 'meta' && (conv.platform === 'facebook' || conv.platform === 'instagram') && conv.external_id.startsWith('m:');
    const text = template ? '' : cardsText(cards);
    const key = `productcards:${body.idempotency_key}`;
    const msgId = await inboxRepo.insertOutgoing(convId, 'staff', text, key, user.id, [], { message_type: 'product_cards', product_cards: cards });
    if (msgId === null) throw new HttpError(409, 'Thẻ sản phẩm này đã gửi', { code: 'duplicate' });
    const lastCustomer = await one<{ external_id: string | null }>("SELECT external_id FROM messages WHERE conversation_id=$1 AND sender='customer' ORDER BY at DESC LIMIT 1", [convId]);
    const res = await send({
      channel: conv.channel_kind, platform: conv.platform, account: conv.account, conversationExternalId: conv.external_id, replyToMessageId: lastCustomer?.external_id ?? null,
      text, idempotencyKey: key, sentBy: 'staff', ...(template ? { metaTemplate: genericPayload(cards) } : {}),
    });
    if (res.ok) await inboxRepo.markOutgoing(msgId, 'sent', res.messageId, null, res.extraIds ?? []);
    else {
      await inboxRepo.markOutgoing(msgId, res.unknownOutcome ? 'unknown' : 'failed', null, res.error);
      if (res.unknownOutcome) await inboxRepo.flagCheck(convId, sendErrorNote(res.error));
    }
    if (res.ok) {
      await inboxRepo.markRead(convId, user.id);
      if (conv.draft_turn_id) await query("UPDATE turns SET staff_action='discarded' WHERE id=$1 AND staff_action IS NULL", [conv.draft_turn_id]);
    }
    await audit(user.id, 'PRODUCT_CARDS_SEND', 'conversation', convId, undefined, { conversation_id: convId, count: cards.length, ok: res.ok, ...(res.ok ? {} : { error: res.error }) });
    if (!res.ok) throw new HttpError(res.unknownOutcome ? 409 : 502, sendErrorNote(res.error));
    c.header('Cache-Control', 'private, no-store');
    return c.json({ ok: true, sent: cards.length });
  });
  return r;
}
