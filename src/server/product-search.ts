// Tìm sản phẩm cho màn tạo đơn và hộp "Gửi sản phẩm": hoàn toàn trong bộ nhớ (danh mục Sapo đã đệm kèm ảnh, bản đồ tồn của kho), không gọi Sapo mỗi lần gõ.
// q trống: danh sách mặc định gồm hàng còn ở kho, nhiều nhất trước (không có kho thì không có danh sách mặc định). Có q: tìm theo tên, SKU, hàng còn xếp trước.
import { scoreCatalog, searchCatalog } from '../lib/sapo/catalog-search.js';
import type { SapoClient, SapoVariant } from '../lib/sapo/client.js';
import { stockViewFor } from './order-stock.js';

export const PRODUCT_SEARCH_LIMIT = 30;
/** Số sản phẩm của danh sách mặc định (chưa gõ gì) */
export const DEFAULT_LIST_LIMIT = 20;
/** Số biến thể tối đa của một sản phẩm trong kết quả tìm (một sản phẩm nhiều cỡ, nhiều vị: nhân viên cần thấy đủ cỡ còn hàng) */
export const PER_PRODUCT_LIMIT = 8;

export interface FoundVariants {
  /** false khi bản đồ tồn của kho đang tải lần đầu (giao diện hỏi lại sau ~1,5 giây) */
  stock_ready: boolean;
  items: SapoVariant[];
  /** Tồn có thể bán theo mã biến thể ở kho đã chọn; null khi không có kho hoặc chưa tải xong */
  stock: Map<string, number> | null;
}

/** locationId null: không biết kho, không có tồn và không có danh sách mặc định. */
export async function findVariants(sapo: SapoClient, configEnc: string, locationId: string | null, q: string): Promise<FoundVariants> {
  const stock = locationId ? stockViewFor(configEnc, sapo, locationId).map : null;
  const catalog = await sapo.listCatalog();
  const items = q
    ? searchCatalog(catalog, q, PRODUCT_SEARCH_LIMIT, PER_PRODUCT_LIMIT, stock ? (v) => locationRank(v, stock) : undefined)
    : (stock ? catalog.filter((v) => (stock.get(v.variant_id) ?? 0) > 0).sort((a, b) => (stock.get(b.variant_id) ?? 0) - (stock.get(a.variant_id) ?? 0)).slice(0, DEFAULT_LIST_LIMIT) : []);
  return { stock_ready: locationId === null || stock !== null, items, stock };
}

/** Xếp hạng còn hàng theo kho đang xem: còn ở kho trước, không theo dõi tồn ở giữa, hết ở kho sau cùng */
function locationRank(v: SapoVariant, stock: Map<string, number>): number {
  if (v.stock === null) return 1;
  return (stock.get(v.variant_id) ?? 0) > 0 ? 2 : 0;
}

/** Không theo dõi tồn: để trống; có theo dõi mà kho này chưa có dòng tồn: chưa rõ (null) */
export const stockAtLocation = (v: SapoVariant, stock: Map<string, number> | null): number | null => (v.stock === null || !stock ? null : (stock.get(v.variant_id) ?? null));

/** Tên sản phẩm cha (bỏ phần phân loại ở cuối tên biến thể) */
export const productTitle = (v: Pick<SapoVariant, 'title' | 'variant'>): string => (v.variant && v.title.endsWith(` - ${v.variant}`) ? v.title.slice(0, -(v.variant.length + 3)) : v.title);

/** Số sản phẩm tối đa của kết quả gộp theo sản phẩm */
export const GROUP_PRODUCT_LIMIT = 20;
/** Số biến thể tối đa của một sản phẩm trong kết quả gộp (sản phẩm hơn chừng này biến thể thì giữ biến thể còn hàng trước) */
export const GROUP_VARIANT_CAP = 60;

export interface FoundGroups extends FoundVariants {
  /** Biến thể khớp riêng từ khoá (SKU, mã vạch, tên biến thể): giao diện tự mở sản phẩm đó và tô biến thể này */
  hits: Set<string>;
}

/**
 * Tìm cho màn của nhân viên, gộp theo sản phẩm: lấy tối đa GROUP_PRODUCT_LIMIT sản phẩm có biến thể khớp (thứ tự như findVariants),
 * rồi trả MỌI biến thể của các sản phẩm đó (tối đa GROUP_VARIANT_CAP mỗi sản phẩm), liền nhau theo sản phẩm, trong sản phẩm hàng còn ở kho đang xem trước.
 * Biến thể "khớp riêng": từ khoá khớp đúng SKU, hoặc khớp nhiều nhóm từ hơn các biến thể khác cùng sản phẩm (vd "creatine 200" chỉ khớp cỡ 200).
 */
export async function findProductGroups(sapo: SapoClient, configEnc: string, locationId: string | null, q: string): Promise<FoundGroups> {
  const stock = locationId ? stockViewFor(configEnc, sapo, locationId).map : null;
  const catalog = await sapo.listCatalog();
  const rank = (v: SapoVariant): number => (stock ? locationRank(v, stock) : v.stock === null ? 1 : v.stock > 0 ? 2 : 0);
  const keyOf = (v: SapoVariant): string => v.product_id ?? v.variant_id;
  const hits = new Set<string>();
  let ordered: SapoVariant[];
  if (q) {
    const scored = scoreCatalog(catalog, q);
    const byKey = new Map<string, { v: SapoVariant; score: number }[]>();
    for (const s of scored) byKey.set(keyOf(s.v), [...(byKey.get(keyOf(s.v)) ?? []), s]);
    const sku = q.trim().toLowerCase();
    for (const list of byKey.values()) {
      const exact = list.filter((s) => s.v.sku?.toLowerCase() === sku);
      if (exact.length) { for (const s of exact) hits.add(s.v.variant_id); continue; }
      const top = Math.max(...list.map((s) => s.score));
      const best = list.filter((s) => s.score === top);
      if (best.length < list.length) for (const s of best) hits.add(s.v.variant_id);
    }
    scored.sort((a, b) => b.score - a.score || rank(b.v) - rank(a.v));
    ordered = scored.map((s) => s.v);
  } else {
    ordered = stock ? catalog.filter((v) => (stock.get(v.variant_id) ?? 0) > 0).sort((a, b) => (stock.get(b.variant_id) ?? 0) - (stock.get(a.variant_id) ?? 0)) : [];
  }
  const keys: string[] = [];
  for (const v of ordered) {
    const k = keyOf(v);
    if (!keys.includes(k)) keys.push(k);
    if (keys.length >= GROUP_PRODUCT_LIMIT) break;
  }
  const want = new Set(keys);
  const all = new Map<string, SapoVariant[]>();
  for (const v of catalog) if (want.has(keyOf(v))) all.set(keyOf(v), [...(all.get(keyOf(v)) ?? []), v]);
  const items = keys.flatMap((k) => {
    // Sắp ổn định: biến thể khớp riêng lên đầu, rồi còn ở kho trước, giữ thứ tự danh mục
    const vs = (all.get(k) ?? []).map((v, i) => ({ v, i })).sort((a, b) => Number(hits.has(b.v.variant_id)) - Number(hits.has(a.v.variant_id)) || rank(b.v) - rank(a.v) || a.i - b.i);
    return vs.slice(0, GROUP_VARIANT_CAP).map((x) => x.v);
  });
  return { stock_ready: locationId === null || stock !== null, items, stock, hits };
}
