// Nguồn giá Sapo: GET https://{store}.mysapo.net/admin/products.json (Basic apiKey:apiPassword). Chỉ đọc.
import type { PriceLookupItem } from '../../shared/types.js';
import { filterItems, searchItems, FETCH_TIMEOUT_MS, type PriceQuery, type PriceSource } from './common.js';

export interface SapoConfig {
  store: string;
  apiKey: string;
  apiPassword: string;
}

/**
 * Tên cửa hàng Sapo từ ô cấu hình: nhận tên trần ("gymplaza") hoặc địa chỉ đầy đủ ("https://gymplaza.mysapo.net/").
 * Chỉ nhận tên miền con của mysapo.net (chặn đổi host); sai thì null.
 */
export function normalizeSapoStore(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (/^[a-z0-9-]{1,63}$/.test(s)) return s;
  let host: string;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password || u.port || (u.pathname !== '/' && u.pathname !== '/admin' && u.pathname !== '/admin/') || u.search || u.hash) return null;
    host = u.hostname;
  } catch {
    return null;
  }
  const m = host.match(/^([a-z0-9-]{1,63})\.mysapo\.net$/);
  return m ? m[1]! : null;
}

/** Tên sản phẩm Sapo: API trả ở trường `name` (đã thử 04/12/2026); `title` giữ để đọc dữ liệu kiểu Shopify cũ. */
export function sapoProductName(p: { name?: unknown; title?: unknown }): string {
  const n = typeof p.name === 'string' && p.name.trim() ? p.name : p.title;
  return typeof n === 'string' ? n.trim() : '';
}

/** Mô tả sản phẩm Sapo: `content` (HTML) hoặc `summary`; `body_html` là tên trường kiểu Shopify. */
export function sapoProductDescription(p: { content?: unknown; summary?: unknown; body_html?: unknown }): string {
  for (const k of [p.content, p.body_html, p.summary]) if (typeof k === 'string' && k.trim()) return k;
  return '';
}

interface SapoVariant {
  id?: number | string | null;
  sku?: string | null;
  title?: string | null;
  price?: number | string | null;
  inventory_quantity?: number | null;
}
interface SapoProduct {
  name?: string | null;
  title?: string | null;
  variants?: SapoVariant[];
}

async function fetchProducts(cfg: SapoConfig, query: string): Promise<PriceLookupItem[]> {
  // Tên cửa hàng chỉ gồm chữ, số, gạch ngang (nhận cả địa chỉ đầy đủ đã lưu trước đây): chặn đổi host
  const store = normalizeSapoStore(cfg.store);
  if (!store) throw new Error('Tên cửa hàng Sapo không hợp lệ');
  const url = new URL(`https://${store}.mysapo.net/admin/products.json`);
  url.searchParams.set('limit', '250');
  if (query) url.searchParams.set('query', query);
  const auth = Buffer.from(`${cfg.apiKey}:${cfg.apiPassword}`).toString('base64');
  let res: Response;
  try {
    res = await fetch(url, { headers: { Authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'error' });
  } catch {
    throw new Error('Sapo lỗi mạng hoặc quá thời gian chờ');
  }
  if (!res.ok) throw new Error(`Sapo trả HTTP ${res.status}`);
  const body = (await res.json()) as { products?: SapoProduct[] };
  const items: PriceLookupItem[] = [];
  for (const p of body.products ?? []) {
    for (const v of p.variants ?? []) {
      const price = Number(v.price);
      if (!Number.isFinite(price)) continue;
      const vt = (v.title ?? '').trim();
      const base = sapoProductName(p);
      const name = vt && !/^default title$/i.test(vt) ? `${base} - ${vt}` : base;
      items.push({ sku: String(v.sku ?? ''), name: name.trim(), price_vnd: Math.round(price), stock: typeof v.inventory_quantity === 'number' ? v.inventory_quantity : null, ...(v.id !== undefined && v.id !== null && String(v.id) ? { variant_id: String(v.id) } : {}) });
    }
  }
  return items;
}

export function createSapoSource(getConfig: () => SapoConfig, cacheKey: string): PriceSource {
  return {
    async lookup(q: PriceQuery) {
      const query = (q.sku || q.name || '').trim();
      return filterItems(await searchItems((s) => fetchProducts(getConfig(), s), cacheKey, query), q);
    },
    async ping() {
      try {
        const items = await fetchProducts(getConfig(), '');
        return { ok: true, note: `Sapo đọc được ${items.length} biến thể`, count: items.length };
      } catch (e) {
        return { ok: false, note: (e as Error).message };
      }
    },
  };
}
