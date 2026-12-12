// Danh sách sản phẩm của gian sàn (Shopee, TikTok Seller) để nhân viên tìm và chèn link gửi khách. App nguồn giữ token nên
// botHub hỏi GET /internal/bot/products (hợp đồng phụ lục 03/12/2026 (5)), lọc chặt rồi đệm trong bộ nhớ 5 phút theo (gian, từ khoá, trang).
// Ảnh không nạp thẳng từ CDN (CSP): trả địa chỉ nội bộ, route product-image tải qua fetchMedia. Không log tên sản phẩm, chỉ mã lỗi.
import type { Context } from 'hono';
import { z } from 'zod';
import { bridgeTarget } from '../channels/bridge/client.js';
import { bridgeHeaders } from '../channels/bridge/signature.js';
import { allowedMediaUrl, fetchMedia } from '../inbox/media.js';
import { bridgeSourceOf } from '../inbox/send.js';
import type { BridgeSource } from '../inbox/types.js';
import { loadConv } from './api/inbox.js';
import type { AppEnv } from './auth-middleware.js';
import { CARD_ID_RE, CARD_SOURCES, count, currency, money, str } from './bridge-card.js';
import { log } from './logger.js';
import { HttpError, idParam } from './util.js';

export const PRODUCTS_TTL_MS = 5 * 60_000;
export const PRODUCTS_TIMEOUT_MS = 8_000;
export const PRODUCTS_LIMIT = 20;
export const MAX_Q = 80;
/** Ảnh nhớ lâu hơn danh sách để ảnh của danh sách còn trong đệm luôn tải được */
const IMAGE_TTL_MS = 60 * 60_000;
const MAX_LIST_ENTRIES = 500;
const MAX_IMAGE_ENTRIES = 5000;
const MAX_PRODUCTS = 50;
const MAX_TITLE = 200;
const CURSOR_RE = /^[\x21-\x7e]{1,200}$/;
const MAX_SKUS = 30;
const MAX_SKU = 60;

/** SKU app nguồn trả: chuỗi ngắn không rỗng, bỏ trùng (không phân biệt hoa thường), tối đa MAX_SKUS mã. */
export function skuList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of v) {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!s || s.length > MAX_SKU || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
    if (out.length >= MAX_SKUS) break;
  }
  return out;
}

export interface Product {
  id: string;
  title: string;
  image: string | null;
  price_min: number | null;
  price_max: number | null;
  currency: string;
  stock: number | null;
  status: string | null;
  url: string | null;
  /** Mã SKU của sản phẩm và các phân loại (app nguồn bản mới mới trả, không có thì không có trường này); dùng dò sang sản phẩm cùng SKU ở Sapo */
  skus?: string[];
}
export interface ProductPage { products: Product[]; next_cursor: string | null }

// Link công khai khách mở được trên app sàn: chỉ tên miền của đúng sàn đó (gồm tên miền con)
const SHOPEE_HOST = /^(?:[a-z0-9-]+\.)*shopee\.(?:vn|com\.[a-z]{2})$/;
const TIKTOK_HOST = /^(?:[a-z0-9-]+\.)*(?:tiktok\.com|tiktokshop\.com)$/;

/** Link sản phẩm: https, cổng mặc định, không tài khoản, tên miền của sàn ứng với nguồn; sai thì null. */
export function productLink(source: BridgeSource, v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 500) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  const ok = source === 'shopee' ? SHOPEE_HOST.test(host) : source === 'tiktok_shop' ? TIKTOK_HOST.test(host) : false;
  return ok ? u.toString() : null;
}

/** Lọc thân cầu nối trả: chỉ các trường hợp đồng, cắt độ dài, bỏ dòng thiếu mã hoặc tên, bỏ trùng mã. Thân sai thì null. */
export function sanitizeProducts(source: BridgeSource, body: unknown): ProductPage | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (b.ok !== true || !Array.isArray(b.products)) return null;
  const products: Product[] = [];
  const seen = new Set<string>();
  for (const raw of b.products.slice(0, MAX_PRODUCTS)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === 'string' || typeof r.id === 'number' ? String(r.id) : '';
    const title = str(r.title, MAX_TITLE);
    if (!CARD_ID_RE.test(id) || !title || seen.has(id)) continue;
    seen.add(id);
    const min = money(r.price_min);
    const max = money(r.price_max);
    const skus = skuList(r.skus);
    products.push({
      id, title, image: allowedMediaUrl(r.image)?.toString() ?? null,
      price_min: min ?? max, price_max: max ?? min, currency: currency(r.currency),
      stock: count(r.stock, 1e9), status: str(r.status, 40), url: productLink(source, r.url), ...(skus.length ? { skus } : {}),
    });
  }
  const next = typeof b.next_cursor === 'string' && CURSOR_RE.test(b.next_cursor) ? b.next_cursor : null;
  return { products, next_cursor: next };
}

export interface ProductsKey { source: BridgeSource; account: string; q: string; cursor: string | null }
export type ProductsResult =
  | { ok: true; supported: true; page: ProductPage }
  | { ok: true; supported: false; reason: 'not_configured' | 'not_implemented' }
  | { ok: false; error: string };

type CacheEntry = { at: number; value: ProductsResult };
const listCache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<ProductsResult>>();
const images = new Map<string, { at: number; url: string }>();

const listKey = (k: ProductsKey): string => `${k.source}|${k.account}|${k.q.toLowerCase()}|${k.cursor ?? ''}`;
const imageKey = (source: BridgeSource, account: string, id: string): string => `${source}|${account}|${id}`;

/** Map giữ thứ tự thêm: quá giới hạn thì bỏ dòng cũ nhất. */
function capped<V>(m: Map<string, V>, key: string, v: V, max: number): void {
  m.delete(key);
  m.set(key, v);
  while (m.size > max) m.delete(m.keys().next().value as string);
}

async function callBridge(k: ProductsKey, fetchFn: typeof fetch): Promise<ProductsResult> {
  const { base, secret } = bridgeTarget(k.source);
  if (!base || !secret) return { ok: true, supported: false, reason: 'not_configured' };
  const url = new URL('/internal/bot/products', base);
  const params = new URLSearchParams({ source: k.source, account: k.account, limit: String(PRODUCTS_LIMIT) });
  if (k.q) params.set('q', k.q);
  if (k.cursor) params.set('cursor', k.cursor);
  url.search = params.toString();
  try {
    // Hợp đồng: GET ký trên chuỗi rỗng thay thân
    const res = await fetchFn(url, { headers: bridgeHeaders(secret, ''), signal: AbortSignal.timeout(PRODUCTS_TIMEOUT_MS), redirect: 'error' });
    // App nguồn chưa có lệnh này (route lạ trả 404)
    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: true, supported: false, reason: 'not_implemented' };
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') return { ok: false, error: `http_${res.status}` };
    if (body.ok !== true) {
      const error = typeof body.error === 'string' && /^[a-z_]{1,40}$/.test(body.error) ? body.error : `http_${res.status}`;
      return error === 'unsupported' || error === 'not_supported' ? { ok: true, supported: false, reason: 'not_implemented' } : { ok: false, error };
    }
    const page = sanitizeProducts(k.source, body);
    return page ? { ok: true, supported: true, page } : { ok: false, error: 'invalid_body' };
  } catch {
    return { ok: false, error: 'network' };
  }
}

export interface ProductsDeps { fetchFn?: typeof fetch; now?: () => number }

/** Lấy một trang sản phẩm: còn hạn đệm thì không gọi cầu nối; cùng khoá gọi cùng lúc chỉ một lượt; lỗi không đệm. */
export function getProducts(k: ProductsKey, deps: ProductsDeps = {}): Promise<ProductsResult> {
  const now = deps.now ?? Date.now;
  const key = listKey(k);
  const hit = listCache.get(key);
  if (hit && now() - hit.at < PRODUCTS_TTL_MS) return Promise.resolve(hit.value);
  const running = inflight.get(key);
  if (running) return running;
  const p = callBridge(k, deps.fetchFn ?? fetch)
    .then((value) => {
      if (value.ok) {
        const at = now();
        capped(listCache, key, { at, value }, MAX_LIST_ENTRIES);
        if (value.supported) {
          for (const pr of value.page.products) if (pr.image) capped(images, imageKey(k.source, k.account, pr.id), { at, url: pr.image }, MAX_IMAGE_ENTRIES);
        }
      } else {
        log.warn({ source: k.source, error: value.error }, 'Cầu nối không trả được danh sách sản phẩm');
      }
      return value;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Cho test */
export function clearProductsCache(): void {
  listCache.clear();
  inflight.clear();
  images.clear();
}

export const productImageUrl = (convId: number, id: string): string =>
  `/api/pk/conversation/conversations/${convId}/product-image?id=${encodeURIComponent(id)}`;

export interface ProductsHandlerDeps extends ProductsDeps { loadConv?: typeof loadConv }

const listQuery = z.object({
  q: z.string().max(MAX_Q).optional().transform((v) => (v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()),
  cursor: z.string().regex(CURSOR_RE).optional(),
});
const imageQuery = z.object({ id: z.string().regex(CARD_ID_RE) });

/** Kiểm quyền xem hội thoại (ngoài phạm vi gian là 404) và chỉ nhận gian Shopee, TikTok Seller. */
async function resolveShop(c: Context<AppEnv>, deps: ProductsHandlerDeps): Promise<{ convId: number; source: BridgeSource; account: string }> {
  const convId = idParam(c);
  const conv = await (deps.loadConv ?? loadConv)(convId, c.get('user'));
  const source = bridgeSourceOf(conv.channel_kind, conv.platform);
  if (!source || !CARD_SOURCES.includes(source) || !conv.account) throw new HttpError(404, 'Gian này không có danh sách sản phẩm (chỉ Shopee, TikTok Seller)');
  return { convId, source, account: conv.account };
}

export function productsHandler(deps: ProductsHandlerDeps = {}) {
  return async (c: Context<AppEnv>): Promise<Response> => {
    const q = listQuery.safeParse(c.req.query());
    if (!q.success) throw new HttpError(400, q.error.issues[0]?.path[0] === 'q' ? `Từ khoá tối đa ${MAX_Q} ký tự` : 'Tham số không hợp lệ');
    const { convId, source, account } = await resolveShop(c, deps);
    const r = await getProducts({ source, account, q: q.data.q, cursor: q.data.cursor ?? null }, deps);
    if (!r.ok) throw new HttpError(502, 'Chưa lấy được danh sách sản phẩm từ app nguồn, thử lại sau');
    c.header('Cache-Control', 'private, no-store');
    if (!r.supported) return c.json({ supported: false, reason: r.reason, products: [], next_cursor: null });
    return c.json({
      supported: true,
      products: r.page.products.map((p) => ({ ...p, image: p.image ? productImageUrl(convId, p.id) : null })),
      next_cursor: r.page.next_cursor,
    });
  };
}

/** Ảnh sản phẩm đã có trong danh sách vừa lấy; không gọi cầu nối. */
export function productImageHandler(deps: ProductsHandlerDeps = {}) {
  return async (c: Context<AppEnv>): Promise<Response> => {
    const q = imageQuery.safeParse(c.req.query());
    if (!q.success) throw new HttpError(400, 'Tham số không hợp lệ');
    const { source, account } = await resolveShop(c, deps);
    const now = (deps.now ?? Date.now)();
    const hit = images.get(imageKey(source, account, q.data.id));
    if (!hit || now - hit.at >= IMAGE_TTL_MS) throw new HttpError(404, 'Không có ảnh');
    const r = await fetchMedia(hit.url, deps.fetchFn);
    if (!r.ok) throw new HttpError(404, 'Không tải được ảnh');
    return new Response(new Uint8Array(r.body), {
      headers: {
        'Content-Type': r.contentType,
        'Content-Length': String(r.body.length),
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  };
}
