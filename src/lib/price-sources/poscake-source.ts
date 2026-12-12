// Nguồn giá POSCake (Pancake POS): GET https://pos.pages.fm/api/v1/shops/{shopId}/products/variations. Chỉ đọc.
// Tên trường đối chiếu từ mã đồng bộ Sapo -> POSCake đang chạy (id, custom_id, display_id, fields[], retail_price).
// Tên trường tồn kho (remain_quantity...) chưa có tài liệu công khai nên mapper thử nhiều tên; ping() cho thấy số biến thể đọc được.
import type { PriceLookupItem } from '../../shared/types.js';
import { filterItems, searchItems, FETCH_TIMEOUT_MS, type PriceQuery, type PriceSource } from './common.js';

export interface PoscakeConfig {
  shopId: string;
  apiKey: string;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/** Chuyển một biến thể POSCake về dạng chung. Trả null nếu ẩn, đã xoá hoặc không có giá. */
export function mapVariation(v: unknown): PriceLookupItem | null {
  if (!isRec(v) || v.is_hidden === true || v.is_removed === true) return null;
  const price = num(v.retail_price) ?? num(v.price);
  if (price === null || price <= 0) return null;
  const product = isRec(v.product) ? v.product : null;
  const base = String(product?.name ?? v.product_name ?? v.name ?? '').trim();
  const opts = Array.isArray(v.fields) ? v.fields.filter(isRec).map((f) => String(f.value ?? '').trim()).filter(Boolean) : [];
  const name = [base, ...opts].filter(Boolean).join(' - ');
  if (!name) return null;
  const stock = num(v.remain_quantity) ?? num(v.remain) ?? num(v.total_quantity) ?? num(v.quantity);
  return { sku: String(v.custom_id ?? v.display_id ?? v.barcode ?? v.id ?? ''), name, price_vnd: Math.round(price), stock };
}

async function fetchVariations(cfg: PoscakeConfig, search: string): Promise<PriceLookupItem[]> {
  if (!/^[A-Za-z0-9_-]+$/.test(cfg.shopId)) throw new Error('Mã shop POSCake không hợp lệ');
  const url = new URL(`https://pos.pages.fm/api/v1/shops/${cfg.shopId}/products/variations`);
  url.searchParams.set('api_key', cfg.apiKey);
  url.searchParams.set('page_size', '100');
  if (search) url.searchParams.set('search', search);
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'error' });
  } catch {
    throw new Error('POSCake lỗi mạng hoặc quá thời gian chờ');
  }
  if (!res.ok) throw new Error(`POSCake trả HTTP ${res.status}`);
  const body = (await res.json()) as Rec;
  if (body.success === false) throw new Error('POSCake báo lỗi');
  const list = Array.isArray(body.data) ? body.data : Array.isArray(body.variations) ? body.variations : [];
  return list.map(mapVariation).filter((i): i is PriceLookupItem => i !== null);
}

export function createPoscakeSource(getConfig: () => PoscakeConfig, cacheKey: string): PriceSource {
  return {
    async lookup(q: PriceQuery) {
      const search = (q.sku || q.name || '').trim();
      return filterItems(await searchItems((s) => fetchVariations(getConfig(), s), cacheKey, search), q);
    },
    async ping() {
      try {
        const items = await fetchVariations(getConfig(), '');
        return { ok: true, note: `POSCake đọc được ${items.length} biến thể`, count: items.length };
      } catch (e) {
        return { ok: false, note: (e as Error).message };
      }
    },
  };
}
