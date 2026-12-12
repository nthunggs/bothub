// Thẻ sản phẩm, đơn hàng của sàn (Shopee, TikTok Shop) hiện trong hội thoại. Sàn chỉ gửi mã; app nguồn giữ token nên botHub hỏi
// GET /internal/bot/card (hợp đồng phụ lục 03/12/2026 mục 2), lọc chặt rồi đệm (sản phẩm 6 giờ, đơn 10 phút, cầu nối lỗi thì dùng bản cũ).
// Ảnh không nạp thẳng từ CDN (CSP): trả địa chỉ nội bộ rồi route card-image tải qua fetchMedia. Không log nội dung thẻ.
import type { Context } from 'hono';
import { z } from 'zod';
import { bridgeTarget } from '../channels/bridge/client.js';
import { bridgeHeaders } from '../channels/bridge/signature.js';
import { one, query } from '../db/index.js';
import { allowedMediaUrl, fetchMedia } from '../inbox/media.js';
import { bridgeSourceOf } from '../inbox/send.js';
import type { BridgeSource } from '../inbox/types.js';
import { loadConv } from './api/inbox.js';
import type { AppEnv } from './auth-middleware.js';
import { log } from './logger.js';
import { HttpError, idParam } from './util.js';

export type CardKind = 'item' | 'order';
export const CARD_SOURCES: BridgeSource[] = ['shopee', 'tiktok_shop'];
export const CARD_TTL_MS: Record<CardKind, number> = { item: 6 * 3600_000, order: 10 * 60_000 };
/** Cầu nối vừa lỗi trong khoảng này thì không gọi lại (tránh dồn yêu cầu vào app đang lỗi). */
export const ERROR_BACKOFF_MS = 60_000;
export const BRIDGE_TIMEOUT_MS = 10_000;
const MAX_TEXT = 200;
const MAX_ITEMS = 5;
export const CARD_ID_RE = /^[0-9A-Za-z]{1,40}$/;

export interface ItemCard {
  kind: 'item';
  id: string;
  title: string;
  image: string | null;
  price_min: number | null;
  price_max: number | null;
  currency: string;
  url: string | null;
  stock: number | null;
  status: string | null;
}
export interface OrderLine { name: string; image: string | null; qty: number; price: number | null }
export interface OrderCard {
  kind: 'order';
  id: string;
  status: string | null;
  status_label: string | null;
  total: number | null;
  currency: string;
  created_at: number | null;
  items: OrderLine[];
}
export type Card = ItemCard | OrderCard;
export type PublicItemCard = Omit<ItemCard, 'image'> & { image: string | null };
export type PublicOrderCard = Omit<OrderCard, 'items'> & { items: OrderLine[] };

export const str = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};
export const money = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e12 ? v : null);
export const count = (v: unknown, max: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : null);
const image = (v: unknown): string | null => allowedMediaUrl(v)?.toString() ?? null;
export const currency = (v: unknown): string => (typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? v : 'VND');
/** Liên kết mở trên sàn: chỉ https, không tài khoản kèm theo. */
function link(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 500) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Lọc thân `card` cầu nối trả: chỉ giữ đúng các trường hợp đồng, cắt độ dài, bỏ ảnh ngoài CDN cho phép. Sai loại, sai mã hoặc thiếu phần chính thì null. */
export function sanitizeCard(kind: CardKind, id: string, raw: unknown): Card | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.kind !== kind || String(r.id ?? '') !== id) return null;
  if (kind === 'item') {
    const title = str(r.title, MAX_TEXT);
    if (!title) return null;
    const min = money(r.price_min);
    const max = money(r.price_max);
    return {
      kind, id, title, image: image(r.image),
      price_min: min ?? max, price_max: max ?? min,
      currency: currency(r.currency), url: link(r.url), stock: count(r.stock, 1e9), status: str(r.status, 40),
    };
  }
  const rows = Array.isArray(r.items) ? r.items.slice(0, MAX_ITEMS) : [];
  const items: OrderLine[] = [];
  for (const it of rows) {
    if (!it || typeof it !== 'object') continue;
    const o = it as Record<string, unknown>;
    const name = str(o.name, MAX_TEXT);
    if (name) items.push({ name, image: image(o.image), qty: count(o.qty, 99999) ?? 1, price: money(o.price) });
  }
  const status = str(r.status, 40);
  const createdAt = typeof r.created_at === 'number' && Number.isInteger(r.created_at) && r.created_at > 0 && r.created_at < 1e11 ? r.created_at : null;
  return { kind, id, status, status_label: str(r.status_label, 60) ?? status, total: money(r.total), currency: currency(r.currency), created_at: createdAt, items };
}

// ---- Chi tiết đơn (bấm vào thẻ đơn): người nhận đã che, vận chuyển, hành trình giao ----
export interface OrderPackage { carrier: string | null; service: string | null; tracking_number: string | null; status_label: string | null }
export interface OrderDetail {
  /** Cầu nối che sẵn (tên giữ ký tự đầu cuối, số chỉ còn 2 số cuối, địa chỉ từ phường/xã trở lên); botHub không nhận bản đầy đủ */
  recipient: { name: string | null; phone: string | null; address: string | null } | null;
  payment_method: string | null;
  buyer_note: string | null;
  paid_at: number | null;
  ship_by: number | null;
  packages: OrderPackage[];
  /** Mốc hành trình giao, mới nhất trước */
  timeline: { at: number; label: string }[];
}
const MAX_PACKAGES = 5;
const MAX_TIMELINE = 30;
const unix = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 1e11 ? v : null);
/** Giá trị người nhận chỉ được nhận khi đã che (có dấu *): cầu nối lỡ gửi bản đầy đủ thì botHub bỏ, không lưu, không hiện. */
const masked = (v: unknown, max: number): string | null => {
  const t = str(v, max);
  return t && t.includes('*') ? t : null;
};

/** Lọc `card.detail` cầu nối trả: chỉ giữ trường hợp đồng, cắt độ dài, bỏ dữ liệu người nhận chưa che. Không có detail (cầu nối cũ) thì null. */
export function sanitizeOrderDetail(raw: unknown): OrderDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const rec = r.recipient && typeof r.recipient === 'object' && !Array.isArray(r.recipient) ? (r.recipient as Record<string, unknown>) : null;
  const recipient = rec ? { name: masked(rec.name, 80), phone: masked(rec.phone, 30), address: masked(rec.address, 300) } : null;
  const packages: OrderPackage[] = [];
  for (const p of Array.isArray(r.packages) ? r.packages.slice(0, MAX_PACKAGES) : []) {
    if (!p || typeof p !== 'object') continue;
    const o = p as Record<string, unknown>;
    packages.push({ carrier: str(o.carrier, 80), service: str(o.service, 80), tracking_number: str(o.tracking_number, 60), status_label: str(o.status_label, 80) });
  }
  const timeline: OrderDetail['timeline'] = [];
  for (const t of Array.isArray(r.timeline) ? r.timeline.slice(0, MAX_TIMELINE) : []) {
    if (!t || typeof t !== 'object') continue;
    const o = t as Record<string, unknown>;
    const at = unix(o.at);
    const label = str(o.label, MAX_TEXT);
    if (at && label) timeline.push({ at, label });
  }
  timeline.sort((a, b) => b.at - a.at);
  return {
    recipient: recipient && (recipient.name || recipient.phone || recipient.address) ? recipient : null,
    payment_method: str(r.payment_method, 60), buyer_note: str(r.buyer_note, 300), paid_at: unix(r.paid_at), ship_by: unix(r.ship_by),
    packages, timeline,
  };
}

/** Địa chỉ nội bộ của ảnh thứ i (0 = ảnh chính của sản phẩm, hoặc dòng hàng thứ i của đơn). */
export const cardImageUrl = (convId: number, kind: CardKind, id: string, i: number): string =>
  `/api/pk/conversation/conversations/${convId}/card-image?kind=${kind}&id=${encodeURIComponent(id)}&i=${i}`;

/** Thẻ gửi cho trình duyệt: ảnh gốc thay bằng địa chỉ nội bộ (ảnh không hợp lệ thành null). */
export function toPublicCard(convId: number, c: Card): PublicItemCard | PublicOrderCard {
  if (c.kind === 'item') return { ...c, image: c.image ? cardImageUrl(convId, 'item', c.id, 0) : null };
  return { ...c, items: c.items.map((it, i) => ({ ...it, image: it.image ? cardImageUrl(convId, 'order', c.id, i) : null })) };
}

export interface CardKey { source: BridgeSource; account: string; kind: CardKind; id: string }
export interface CardEntry { data: Card | null; ageMs: number | null; errorAgeMs: number | null }
export interface CardStore {
  get(k: CardKey): Promise<CardEntry | null>;
  put(k: CardKey, card: Card): Promise<void>;
  putError(k: CardKey, error: string): Promise<void>;
}

export const dbCardStore: CardStore = {
  async get(k) {
    const r = await one<{ data: Card | null; age_ms: string | null; error_age_ms: string | null }>(
      `SELECT data, extract(epoch FROM now() - fetched_at) * 1000 AS age_ms, extract(epoch FROM now() - error_at) * 1000 AS error_age_ms
       FROM bridge_cards WHERE source=$1 AND account=$2 AND kind=$3 AND card_id=$4`,
      [k.source, k.account, k.kind, k.id],
    );
    return r ? { data: r.data, ageMs: r.age_ms === null ? null : Number(r.age_ms), errorAgeMs: r.error_age_ms === null ? null : Number(r.error_age_ms) } : null;
  },
  async put(k, card) {
    await query(
      `INSERT INTO bridge_cards (source, account, kind, card_id, data, fetched_at, last_error, error_at) VALUES ($1,$2,$3,$4,$5::jsonb, now(), NULL, NULL)
       ON CONFLICT (source, account, kind, card_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now(), last_error = NULL, error_at = NULL`,
      [k.source, k.account, k.kind, k.id, JSON.stringify(card)],
    );
  },
  async putError(k, error) {
    await query(
      `INSERT INTO bridge_cards (source, account, kind, card_id, last_error, error_at) VALUES ($1,$2,$3,$4,$5, now())
       ON CONFLICT (source, account, kind, card_id) DO UPDATE SET last_error = EXCLUDED.last_error, error_at = now()`,
      [k.source, k.account, k.kind, k.id, error.slice(0, 60)],
    );
  },
};

export type CardResult = { ok: true; card: Card; stale: boolean } | { ok: false; status: 404 | 502; error: string };

async function callBridge(k: CardKey, fetchFn: typeof fetch, withDetail = false): Promise<{ ok: true; card: Card; detail: OrderDetail | null } | { ok: false; error: string }> {
  const { base, secret } = bridgeTarget(k.source);
  if (!base || !secret) return { ok: false, error: 'bridge_not_configured' };
  const url = new URL('/internal/bot/card', base);
  url.search = new URLSearchParams({ source: k.source, account: k.account, kind: k.kind, id: k.id, ...(withDetail ? { detail: '1' } : {}) }).toString();
  try {
    // Hợp đồng: GET ký trên chuỗi rỗng thay thân
    const res = await fetchFn(url, { headers: bridgeHeaders(secret, ''), signal: AbortSignal.timeout(BRIDGE_TIMEOUT_MS), redirect: 'error' });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') return { ok: false, error: `http_${res.status}` };
    if (body.ok !== true) return { ok: false, error: typeof body.error === 'string' && /^[a-z_]{1,40}$/.test(body.error) ? body.error : `http_${res.status}` };
    const card = sanitizeCard(k.kind, k.id, body.card);
    return card ? { ok: true, card, detail: withDetail ? sanitizeOrderDetail((body.card as Record<string, unknown>).detail) : null } : { ok: false, error: 'invalid_card' };
  } catch {
    return { ok: false, error: 'network' };
  }
}

const inflight = new Map<string, Promise<CardResult>>();

export interface CardDeps { fetchFn?: typeof fetch; store?: CardStore }

/** Lấy thẻ: còn hạn đệm thì không gọi cầu nối; hết hạn thì gọi (cùng mã gọi cùng lúc chỉ một lượt); lỗi thì dùng bản cũ nếu có. */
export function getCard(k: CardKey, deps: CardDeps = {}): Promise<CardResult> {
  const key = `${k.source}|${k.account}|${k.kind}|${k.id}`;
  const running = inflight.get(key);
  if (running) return running;
  const p = load(k, deps.fetchFn ?? fetch, deps.store ?? dbCardStore).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function load(k: CardKey, fetchFn: typeof fetch, store: CardStore): Promise<CardResult> {
  const cached = await store.get(k);
  if (cached?.data && cached.ageMs !== null && cached.ageMs < CARD_TTL_MS[k.kind]) return { ok: true, card: cached.data, stale: false };
  const stale = (error: string): CardResult => (cached?.data ? { ok: true, card: cached.data, stale: true } : { ok: false, status: error === 'not_found' ? 404 : 502, error });
  if (cached && cached.errorAgeMs !== null && cached.errorAgeMs < ERROR_BACKOFF_MS) return stale('upstream_unavailable');
  const r = await callBridge(k, fetchFn);
  if (r.ok) {
    await store.put(k, r.card).catch((e: unknown) => log.warn({ err: (e as Error).name }, 'Không ghi được đệm thẻ sàn'));
    return { ok: true, card: r.card, stale: false };
  }
  log.warn({ source: k.source, kind: k.kind, error: r.error }, 'Cầu nối không trả được thẻ sàn');
  await store.putError(k, r.error).catch(() => undefined);
  return stale(r.error);
}

// Chi tiết đơn chỉ đệm trong bộ nhớ máy chủ (10 phút), không ghi DB: có dữ liệu người nhận (đã che) và đổi theo hành trình giao.
const DETAIL_CACHE_MAX = 300;
const detailCache = new Map<string, { at: number; card: Card; detail: OrderDetail | null }>();
const detailErrors = new Map<string, number>();
const detailInflight = new Map<string, Promise<OrderDetailResult>>();
export const clearOrderDetailCache = (): void => { detailCache.clear(); detailErrors.clear(); };
export type OrderDetailResult = { ok: true; card: Card; detail: OrderDetail | null } | { ok: false; status: 404 | 502; error: string };

/** Thẻ đơn kèm chi tiết. `detail` null = cầu nối của sàn chưa trả chi tiết (bản cũ). */
export function getOrderDetail(k: CardKey, deps: CardDeps = {}, now: () => number = Date.now): Promise<OrderDetailResult> {
  const key = `${k.source}|${k.account}|${k.id}`;
  const hit = detailCache.get(key);
  if (hit && now() - hit.at < CARD_TTL_MS.order) return Promise.resolve({ ok: true, card: hit.card, detail: hit.detail });
  const failedAt = detailErrors.get(key);
  if (failedAt !== undefined && now() - failedAt < ERROR_BACKOFF_MS) return Promise.resolve(hit ? { ok: true, card: hit.card, detail: hit.detail } : { ok: false, status: 502, error: 'upstream_unavailable' });
  const running = detailInflight.get(key);
  if (running) return running;
  const p = (async (): Promise<OrderDetailResult> => {
    const r = await callBridge({ ...k, kind: 'order' }, deps.fetchFn ?? fetch, true);
    if (!r.ok) {
      detailErrors.set(key, now());
      log.warn({ source: k.source, error: r.error }, 'Cầu nối không trả được chi tiết đơn');
      return hit ? { ok: true, card: hit.card, detail: hit.detail } : { ok: false, status: r.error === 'not_found' ? 404 : 502, error: r.error };
    }
    detailErrors.delete(key);
    if (detailCache.size >= DETAIL_CACHE_MAX) detailCache.clear();
    detailCache.set(key, { at: now(), card: r.card, detail: r.detail });
    // Ghi thẻ vào đệm DB để route ảnh của thẻ dùng chung (ảnh dòng hàng)
    await (deps.store ?? dbCardStore).put({ ...k, kind: 'order' }, r.card).catch(() => undefined);
    return { ok: true, card: r.card, detail: r.detail };
  })().finally(() => detailInflight.delete(key));
  detailInflight.set(key, p);
  return p;
}

export interface CardHandlerDeps extends CardDeps { loadConv?: typeof loadConv }

const cardQuery = z.object({ kind: z.enum(['item', 'order']), id: z.string().regex(CARD_ID_RE) });
const cardDetailQuery = cardQuery.extend({ detail: z.literal('1').optional() });
const imageQuery = cardQuery.extend({ i: z.coerce.number().int().min(0).max(MAX_ITEMS - 1) });

/** Kiểm quyền xem hội thoại (cùng luật đọc tin: ngoài phạm vi gian là 404) và chỉ nhận gian sàn có cầu nối thẻ. */
async function resolveKey(c: Context<AppEnv>, deps: CardHandlerDeps, q: { kind: CardKind; id: string }): Promise<{ convId: number; key: CardKey }> {
  const convId = idParam(c);
  const conv = await (deps.loadConv ?? loadConv)(convId, c.get('user'));
  const source = bridgeSourceOf(conv.channel_kind, conv.platform);
  if (!source || !CARD_SOURCES.includes(source) || !conv.account) throw new HttpError(404, 'Không có thẻ');
  return { convId, key: { source, account: conv.account, kind: q.kind, id: q.id } };
}

export function cardHandler(deps: CardHandlerDeps = {}) {
  return async (c: Context<AppEnv>): Promise<Response> => {
    const q = cardDetailQuery.safeParse(c.req.query());
    if (!q.success) throw new HttpError(400, 'Tham số không hợp lệ');
    const { convId, key } = await resolveKey(c, deps, q.data);
    c.header('Cache-Control', 'private, no-store');
    // Bấm vào thẻ đơn: thẻ kèm chi tiết (người nhận đã che, vận chuyển, hành trình)
    if (q.data.detail && key.kind === 'order') {
      const d = await getOrderDetail(key, deps);
      if (!d.ok) throw new HttpError(d.status, 'Không lấy được chi tiết đơn');
      return c.json({ card: toPublicCard(convId, d.card), detail: d.detail });
    }
    const r = await getCard(key, deps);
    if (!r.ok) throw new HttpError(r.status, 'Không lấy được thẻ');
    return c.json({ card: toPublicCard(convId, r.card) });
  };
}

/** Ảnh của thẻ đã đệm; không gọi cầu nối (thẻ phải được lấy trước qua route card). */
export function cardImageHandler(deps: CardHandlerDeps & { store?: CardStore } = {}) {
  return async (c: Context<AppEnv>): Promise<Response> => {
    const q = imageQuery.safeParse(c.req.query());
    if (!q.success) throw new HttpError(400, 'Tham số không hợp lệ');
    const { key } = await resolveKey(c, deps, q.data);
    const entry = await (deps.store ?? dbCardStore).get(key);
    const card = entry?.data;
    const raw = card?.kind === 'item' ? (q.data.i === 0 ? card.image : null) : card?.items[q.data.i]?.image;
    if (!raw) throw new HttpError(404, 'Không có ảnh');
    const r = await fetchMedia(raw, deps.fetchFn);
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

/** Các đơn của sàn đã xuất hiện trong hội thoại (thẻ đơn khách hoặc nhân viên gửi, tin có gắn mã đơn), mới nhất trước. */
export function platformOrdersHandler(deps: CardHandlerDeps = {}) {
  return async (c: Context<AppEnv>): Promise<Response> => {
    const convId = idParam(c);
    const conv = await (deps.loadConv ?? loadConv)(convId, c.get('user'));
    const source = bridgeSourceOf(conv.channel_kind, conv.platform);
    if (!source || !CARD_SOURCES.includes(source)) throw new HttpError(404, 'Gian này không có đơn của sàn');
    const orders = await query<{ id: string; at: string }>(
      `SELECT meta->>'order_id' AS id, max(at) AS at FROM messages
       WHERE conversation_id=$1 AND meta ? 'order_id' AND meta->>'order_id' ~ '^[0-9A-Za-z]{1,40}$'
       GROUP BY 1 ORDER BY max(at) DESC LIMIT 20`,
      [convId],
    );
    c.header('Cache-Control', 'private, no-store');
    return c.json({ orders });
  };
}
