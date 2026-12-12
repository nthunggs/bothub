// Phần dùng chung của các nguồn giá: kiểu, cache 5 phút, lọc kết quả.
import type { PriceLookupItem } from '../../shared/types.js';
import { normalizeVi, tokenize } from '../text.js';

export interface PriceQuery {
  name?: string;
  flavor?: string;
  size?: string;
  sku?: string;
}

export interface PriceSource {
  lookup(q: PriceQuery): Promise<PriceLookupItem[]>;
  ping(): Promise<{ ok: boolean; note: string; count?: number }>;
}

export const FETCH_TIMEOUT_MS = 10_000;
const CACHE_TTL_MS = 5 * 60_000;

/** Cache trong bộ nhớ 5 phút. Khoá gồm id bot + câu truy vấn. */
const cache = new Map<string, { at: number; items: PriceLookupItem[] }>();
export function cached(key: string, now = Date.now()): PriceLookupItem[] | null {
  const hit = cache.get(key);
  return hit && now - hit.at < CACHE_TTL_MS ? hit.items : null;
}
export function putCache(key: string, items: PriceLookupItem[], now = Date.now()): void {
  if (cache.size > 500) cache.clear();
  cache.set(key, { at: now, items });
}
export function clearPriceCache(): void {
  cache.clear();
}

/** Khi cả cụm tên không ra gì, tìm lại theo tối đa chừng này từ (từ dài trước, vì thường là tên hãng hay tên dòng sản phẩm) */
const FALLBACK_TOKENS = 3;

/**
 * Tải danh sách theo câu tìm, có đệm. Ô tìm của nguồn (Sapo, POSCake) khớp theo cụm chữ liền nhau đúng thứ tự: khách gõ "Creatine Ostrovit"
 * thì không ra "Ostrovit Creatine Monohydrate", và "không thấy" dễ bị hiểu nhầm thành "hết hàng". Cả cụm không ra gì mà tên có từ hai từ
 * trở lên thì tìm theo từng từ rồi chỉ giữ món có đủ mọi từ khách gõ.
 */
export async function searchItems(fetchItems: (query: string) => Promise<PriceLookupItem[]>, cacheKey: string, query: string): Promise<PriceLookupItem[]> {
  const load = async (q: string): Promise<PriceLookupItem[]> => {
    const key = `${cacheKey}:${q.toLowerCase()}`;
    const hit = cached(key);
    if (hit) return hit;
    const items = await fetchItems(q);
    putCache(key, items);
    return items;
  };
  const whole = await load(query);
  const toks = [...new Set(tokenize(query))];
  if (whole.length || toks.length < 2) return whole;
  const byLength = toks.filter((t) => t.length >= 3).sort((a, b) => b.length - a.length).slice(0, FALLBACK_TOKENS);
  for (const t of byLength) {
    const hits = (await load(t)).filter((i) => {
      const hay = normalizeVi(i.name);
      return toks.every((k) => hay.includes(k));
    });
    if (hits.length) return hits;
  }
  return whole;
}

/**
 * Lọc theo vị/size/sku trên danh sách đã tải. Lọc hết sạch thì trả nguyên danh sách (để AI tự xem).
 * Món còn hàng xếp trước rồi mới cắt còn `max`, để món còn hàng không bị đẩy ra ngoài khi món hết chiếm hết chỗ.
 */
export function filterItems(items: PriceLookupItem[], q: PriceQuery, max = 10): PriceLookupItem[] {
  let out = items;
  if (q.sku) {
    const sku = q.sku.trim().toLowerCase();
    const exact = out.filter((i) => i.sku.toLowerCase() === sku);
    if (exact.length) return exact.slice(0, max);
  }
  for (const part of [q.name, q.flavor, q.size]) {
    if (!part) continue;
    const toks = tokenize(part);
    const next = out.filter((i) => {
      const hay = normalizeVi(i.name);
      return toks.every((t) => hay.includes(t));
    });
    if (next.length) out = next;
  }
  const inStock = (i: PriceLookupItem): number => (i.stock === null || i.stock > 0 ? 1 : 0);
  return [...out].sort((a, b) => inStock(b) - inStock(a)).slice(0, max);
}

