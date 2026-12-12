// Sản phẩm gắn vào mẫu trả lời nhanh (tối đa 3): tìm ở Cài đặt, lưu, và tra lại lúc nhân viên dùng mẫu trong hội thoại.
// Mẫu chỉ lưu mã biến thể, tên và cửa hàng Sapo; giá, ảnh, link do đường gửi thẻ sản phẩm có sẵn tra lúc gửi.
// Mẫu gắn sản phẩm của cửa hàng nào thì chỉ gửi ở gian nối cùng cửa hàng đó.
import type { Context } from 'hono';
import { z } from 'zod';
import { one, query, withTx } from '../db/index.js';
import { decrypt } from '../lib/crypto.js';
import { normalizeSapoStore } from '../lib/price-sources/sapo-source.js';
import { SapoError, sapoErrorText, type SapoClient } from '../lib/sapo/client.js';
import { sapoClientFor } from '../inbox/order-bot/index.js';
import type { AppEnv } from './auth-middleware.js';
import { isMarketplace } from './api/send-products.js';
import { guard, loadConv } from './api/inbox.js';
import { findVariants } from './product-search.js';
import { HttpError, idParam, parseQuery } from './util.js';

export const MAX_QUICK_REPLY_PRODUCTS = 3;

/** Hàm gọi mạng tới Sapo (bài kiểm thay bằng bản giả); để trống thì dùng fetch thật */
export const quickReplySapoFetch: { fn: typeof fetch | undefined } = { fn: undefined };

export interface QuickReplyProduct {
  variant_id: string;
  title: string;
  store: string;
}

/** Sản phẩm gắn sẵn của mẫu (bí danh bảng quick_replies là q), theo thứ tự gửi: [{ variant_id, title, store }] */
export const QUICK_REPLY_PRODUCTS_SQL = `COALESCE((SELECT jsonb_agg(jsonb_build_object('variant_id', p.product_ref->>'variant_id', 'title', p.product_ref->>'title', 'store', p.store) ORDER BY p.position)
  FROM quick_reply_products p WHERE p.quick_reply_id = q.id), '[]'::jsonb)`;

export const quickReplyProductsInput = z.array(z.object({ variant_id: z.string().regex(/^\d{1,20}$/, 'Mã sản phẩm không hợp lệ') }))
  .max(MAX_QUICK_REPLY_PRODUCTS, `Mỗi mẫu gắn tối đa ${MAX_QUICK_REPLY_PRODUCTS} sản phẩm`)
  .refine((a) => new Set(a.map((x) => x.variant_id)).size === a.length, 'Sản phẩm bị chọn trùng');

interface Connection {
  sapo: SapoClient | null;
  store: string | null;
  enc: string | null;
}

/** Tên cửa hàng Sapo trong cấu hình đã mã hoá của bot; null khi không đọc được */
export function storeOfConfig(enc: string | null): string | null {
  if (!enc) return null;
  try {
    return normalizeSapoStore((JSON.parse(decrypt(enc)) as { store?: unknown }).store);
  } catch {
    return null;
  }
}

function connect(source: string | null, enc: string | null): Connection {
  const sapo = source === 'sapo' && enc ? sapoClientFor({ price_source: 'sapo', price_config_enc: enc }, quickReplySapoFetch.fn ?? fetch) : null;
  return { sapo, store: sapo ? storeOfConfig(enc) : null, enc };
}

const sapoFail = (e: unknown): HttpError => new HttpError(502, e instanceof SapoError ? sapoErrorText(e, false) : 'Không đọc được danh mục Sapo');

interface PageRow {
  channel_kind: string;
  platform: string;
  price_source: string | null;
  price_config_enc: string | null;
  sapo_location_id: string | null;
}
const pageRow = (pageId: number): Promise<PageRow | null> => one<PageRow>(
  'SELECT p.channel_kind, p.platform, b.price_source, b.price_config_enc, p.sapo_location_id::text AS sapo_location_id FROM pages p LEFT JOIN bots b ON b.id = p.bot_id WHERE p.id=$1',
  [pageId],
);

/** Lý do gian không gắn hay gửi được sản phẩm của mẫu; null khi được */
function pageBlock(p: PageRow, conn: Connection): string | null {
  if (isMarketplace(p.channel_kind, p.platform)) return 'Gian sàn chỉ gửi thẻ sản phẩm của sàn, không gắn sản phẩm của cửa hàng vào mẫu';
  if (!conn.sapo || !conn.store) return 'Gian này chưa nối cửa hàng, chưa gắn sản phẩm được';
  return null;
}

export interface FoundProduct {
  variant_id: string;
  title: string;
  sku: string | null;
  price_vnd: number;
  image_url: string | null;
}

/**
 * Tìm sản phẩm của cửa hàng nối với gian (ô tìm trong hộp soạn mẫu). Gian chưa nối cửa hàng: `store` null kèm lý do.
 * q null: chỉ cho biết gian nối cửa hàng nào, không đọc danh mục.
 */
export async function searchForPage(pageId: number, q: string | null): Promise<{ store: string | null; reason: string | null; stock_ready: boolean; products: FoundProduct[] }> {
  const p = await pageRow(pageId);
  if (!p) throw new HttpError(404, 'Không thấy gian này');
  const conn = connect(p.price_source, p.price_config_enc);
  const reason = pageBlock(p, conn);
  if (reason) return { store: null, reason, stock_ready: true, products: [] };
  if (q === null) return { store: conn.store, reason: null, stock_ready: true, products: [] };
  try {
    const found = await findVariants(conn.sapo!, conn.enc!, p.sapo_location_id, q);
    return {
      store: conn.store, reason: null, stock_ready: found.stock_ready,
      // Mẫu trả lời gửi thẻ có link web cho khách: chỉ sản phẩm đang hiện trên web (danh mục còn giữ hàng chỉ bán ở cửa hàng)
      products: found.items.filter((v) => v.published !== false).map((v) => ({ variant_id: v.variant_id, title: v.title, sku: v.sku, price_vnd: v.price_vnd, image_url: v.image_url ?? null })),
    };
  } catch (e) {
    throw sapoFail(e);
  }
}

/** Đối chiếu các mã người dùng chọn với danh mục của gian: tên lấy từ danh mục, không tin trình duyệt. Danh sách rỗng thì không cần gọi Sapo. */
export async function productRefsForPage(pageId: number, ids: string[]): Promise<{ store: string; refs: { variant_id: string; title: string }[] } | null> {
  if (ids.length === 0) return null;
  const p = await pageRow(pageId);
  if (!p) throw new HttpError(404, 'Không thấy gian này');
  const conn = connect(p.price_source, p.price_config_enc);
  const reason = pageBlock(p, conn);
  if (reason) throw new HttpError(409, reason);
  let catalog;
  try {
    catalog = await conn.sapo!.listCatalog();
  } catch (e) {
    throw sapoFail(e);
  }
  const by = new Map(catalog.map((v) => [v.variant_id, v]));
  const refs = ids.map((id) => {
    const v = by.get(id);
    if (!v) throw new HttpError(400, 'Có sản phẩm không còn trong danh mục, tìm lại rồi chọn lại');
    return { variant_id: id, title: v.title };
  });
  return { store: conn.store!, refs };
}

/** Thay toàn bộ sản phẩm của mẫu bằng danh sách mới (rỗng = gỡ hết) trong một giao dịch */
export async function replaceQuickReplyProducts(replyId: number, next: { store: string; refs: { variant_id: string; title: string }[] } | null): Promise<void> {
  await withTx(async (cx) => {
    await cx.query('DELETE FROM quick_reply_products WHERE quick_reply_id=$1', [replyId]);
    for (const [i, ref] of (next?.refs ?? []).entries()) {
      await cx.query('INSERT INTO quick_reply_products (quick_reply_id, position, store, product_ref) VALUES ($1,$2,$3,$4)', [replyId, i + 1, next!.store, JSON.stringify(ref)]);
    }
  });
}

/**
 * GET /quick-replies/:id/products?conversation_id=: sản phẩm của mẫu gửi được vào hội thoại này.
 * Trả `variant_ids` (đúng thứ tự mẫu) để khung chat gửi bằng đường gửi thẻ sản phẩm có sẵn; `skipped` là tên sản phẩm bị bỏ
 * (không còn trong danh mục hoặc đã ẩn trên web); `blocked` là lý do cả nhóm không gửi được (kênh sàn, bình luận, khác cửa hàng, Sapo lỗi).
 * Phần chữ của mẫu luôn gửi được: lỗi ở đây không chặn tin chữ.
 */
export async function quickReplyProductsForConversation(c: Context<AppEnv>): Promise<Response> {
  const replyId = idParam(c);
  const { conversation_id: convId } = parseQuery(c, z.object({ conversation_id: z.coerce.number().int().positive() }));
  const user = c.get('user');
  const conv = await loadConv(convId, user);
  guard(conv, user, 'reply');
  c.header('Cache-Control', 'private, no-store');
  const rows = await query<{ store: string; product_ref: { variant_id: string; title: string } }>('SELECT store, product_ref FROM quick_reply_products WHERE quick_reply_id=$1 ORDER BY position', [replyId]);
  const titles = rows.map((r) => r.product_ref.title);
  const none = (blocked: string): Response => c.json({ variant_ids: [] as string[], skipped: titles, blocked });
  if (rows.length === 0) return c.json({ variant_ids: [], skipped: [], blocked: null });
  if (conv.channel_kind === 'meta' && conv.external_id.startsWith('c:')) return none('Hội thoại bình luận: nhắn riêng cho khách rồi gửi sản phẩm');
  if (isMarketplace(conv.channel_kind, conv.platform)) return none('Gian sàn chỉ gửi thẻ sản phẩm của sàn, không gửi sản phẩm của cửa hàng vào chat sàn');
  const p = await one<{ price_source: string | null; price_config_enc: string | null }>(
    'SELECT b.price_source, b.price_config_enc FROM conversations c JOIN pages p ON p.id = c.page_id LEFT JOIN bots b ON b.id = p.bot_id WHERE c.id=$1',
    [convId],
  );
  const conn = connect(p?.price_source ?? null, p?.price_config_enc ?? null);
  if (!conn.sapo || !conn.store) return none('Gian này chưa nối cửa hàng nên chưa gửi được sản phẩm của mẫu');
  if (rows.some((r) => r.store !== conn.store)) return none('Sản phẩm của mẫu thuộc cửa hàng khác với gian này nên chưa gửi');
  let catalog;
  try {
    catalog = await conn.sapo.listCatalog();
  } catch (e) {
    return none(`${sapoFail(e).message}, chưa gửi được sản phẩm của mẫu`);
  }
  const by = new Map(catalog.map((v) => [v.variant_id, v]));
  const variantIds: string[] = [];
  const skipped: string[] = [];
  for (const r of rows) {
    const v = by.get(r.product_ref.variant_id);
    if (v && v.published !== false) variantIds.push(r.product_ref.variant_id);
    else skipped.push(r.product_ref.title);
  }
  return c.json({ variant_ids: variantIds, skipped, blocked: null });
}
