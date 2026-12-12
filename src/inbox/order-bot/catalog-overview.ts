// Xem danh mục theo nhóm cho AI (chốt 04/12/2026): khách hỏi kiểu nhóm ("có những loại whey nào", "loại nào ít ngọt"),
// gõ sai hay viết lóng thì AI xem tên sản phẩm theo nhóm rồi tìm đúng tên. Tìm ra 0 thì gợi ý vài tên gần đúng.
// Chỉ trả tên sản phẩm (không mã biến thể): muốn cho vào giỏ vẫn phải gọi tim_san_pham, giữ nguyên luật nguồn gốc mã.
import { normalizeVi } from '../../lib/text.js';

export interface OverviewVariant {
  product_id: string | null;
  variant_id: string;
  title: string;
  price_vnd: number;
  stock: number | null;
}

/** Nhóm theo từ trong tên sản phẩm (tên Sapo tiếng Anh, đã bỏ phần vị/size). Thứ tự quan trọng: khớp nhóm đầu tiên. */
export const GROUPS: { key: string; label: string; re: RegExp }[] = [
  { key: 'mass', label: 'Sữa tăng cân (mass gainer)', re: /\bmass\b|gainer/ },
  { key: 'isolate', label: 'Whey isolate, hydrolyzed, clear whey', re: /isolate|\biso ?(100|gold|surge|clear|sensation)|hydro|clear whey|iso clear|isoject|diesel/ },
  { key: 'food', label: 'Bánh, thanh protein, đồ ăn', re: /\bbars?\b|cookie|\bbites?\b|snack|pancake|\boats?\b|cereal/ },
  { key: 'whey', label: 'Whey protein (blend, concentrate), casein, protein khác', re: /whey|casein|protein(?! bar)|syntha|plant protein|vegan protein/ },
  { key: 'creatine', label: 'Creatine', re: /creatin|crea-?m\b/ },
  { key: 'pre', label: 'Pre-workout, tăng sức bền', re: /pre ?-?workout|\bpre\b|nitro|c4\b|pump|caffeine/ },
  { key: 'amino', label: 'BCAA, EAA, glutamine, amino', re: /bcaa|\beaa\b|amino|glutamine|citrulline|arginine|beta[- ]alanine/ },
  { key: 'fat', label: 'Hỗ trợ đốt mỡ (carnitine, CLA…)', re: /carnitine|\bcla\b|burner|shred|lean|thermo/ },
  { key: 'omega', label: 'Dầu cá, omega', re: /omega|fish oil|krill/ },
  { key: 'collagen', label: 'Collagen', re: /collagen/ },
  { key: 'vitamin', label: 'Vitamin, khoáng chất, thảo dược', re: /vitamin|multi|zinc|magnesium|calcium|\bd3\b|\bk2\b|iron|biotin|ashwagandha|melatonin|boron|\bzma\b|probiotic|b complex|coq10|turmeric|glucosamine|lutein/ },
  { key: 'gear', label: 'Bình lắc, phụ kiện', re: /shaker|bottle|binh|gang|belt|strap|towel/ },
];
const OTHER = { key: 'khac', label: 'Khác', re: /.^/ };

export function groupOf(title: string): (typeof GROUPS)[number] | typeof OTHER {
  const t = normalizeVi(title);
  return GROUPS.find((g) => g.re.test(t)) ?? OTHER;
}

/** Tên sản phẩm (bỏ phần biến thể sau " - " cuối) */
export function productName(title: string): string {
  const i = title.lastIndexOf(' - ');
  return (i > 0 ? title.slice(0, i) : title).trim();
}

interface ProductRow {
  ten: string;
  gia_tu_vnd: number;
  gia_den_vnd?: number;
  con_hang: boolean;
  so_bien_the_con: number;
}

function products(items: OverviewVariant[]): Map<string, { group: string; row: ProductRow }> {
  const map = new Map<string, { group: string; row: ProductRow }>();
  for (const v of items) {
    const key = v.product_id ?? productName(v.title);
    const inStock = v.stock === null || v.stock > 0;
    const cur = map.get(key);
    if (!cur) {
      map.set(key, { group: groupOf(productName(v.title)).key, row: { ten: productName(v.title), gia_tu_vnd: v.price_vnd, con_hang: inStock, so_bien_the_con: inStock ? 1 : 0 } });
      continue;
    }
    const r = cur.row;
    const lo = Math.min(r.gia_tu_vnd, v.price_vnd);
    const hi = Math.max(r.gia_den_vnd ?? r.gia_tu_vnd, v.price_vnd);
    r.gia_tu_vnd = lo;
    if (hi !== lo) r.gia_den_vnd = hi;
    r.con_hang ||= inStock;
    if (inStock) r.so_bien_the_con++;
  }
  return map;
}

export const MAX_OVERVIEW_PRODUCTS = 40;

/**
 * Không có nhóm: danh sách nhóm kèm số sản phẩm còn hàng. Có nhóm: tên sản phẩm của nhóm (còn hàng trước, rẻ trước), tối đa 40.
 * `prices` nhận mọi giá đã đưa cho AI (để kiểm giá câu trả lời).
 */
export function catalogOverview(items: OverviewVariant[], nhom: string | null, prices: (...n: number[]) => void): unknown {
  const all = [...products(items).values()];
  if (!nhom) {
    const groups = [...GROUPS, OTHER].map((g) => {
      const rows = all.filter((p) => p.group === g.key);
      return { nhom: g.key, ten_nhom: g.label, so_san_pham: rows.length, con_hang: rows.filter((p) => p.row.con_hang).length };
    }).filter((g) => g.so_san_pham > 0);
    return { cac_nhom: groups, ghi_chu: 'Gọi lại xem_danh_muc với nhom để xem tên sản phẩm trong nhóm.' };
  }
  const key = [...GROUPS, OTHER].find((g) => g.key === nhom)?.key;
  if (!key) return { san_pham: [], ghi_chu: `Không có nhóm "${nhom}". Gọi xem_danh_muc không có nhom để xem danh sách nhóm.` };
  const rows = all
    .filter((p) => p.group === key)
    .map((p) => p.row)
    .sort((a, b) => Number(b.con_hang) - Number(a.con_hang) || a.gia_tu_vnd - b.gia_tu_vnd);
  for (const r of rows.slice(0, MAX_OVERVIEW_PRODUCTS)) prices(r.gia_tu_vnd, ...(r.gia_den_vnd ? [r.gia_den_vnd] : []));
  return {
    san_pham: rows.slice(0, MAX_OVERVIEW_PRODUCTS),
    ...(rows.length > MAX_OVERVIEW_PRODUCTS ? { ghi_chu: `Còn ${rows.length - MAX_OVERVIEW_PRODUCTS} sản phẩm nữa; dùng tim_san_pham theo hãng để xem thêm.` } : {}),
    huong_dan: 'Muốn báo vị, size hay cho vào giỏ thì gọi tim_san_pham với tên sản phẩm để lấy mã. Sản phẩm con_hang=false là đã hết: không gợi ý cho khách.',
  };
}

/** Bộ ba ký tự của chuỗi đã bỏ dấu, để so gần đúng (chịu được gõ sai, viết liền) */
function trigrams(s: string): Set<string> {
  const t = ` ${normalizeVi(s).replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= t.length; i++) out.add(t.slice(i, i + 3));
  return out;
}

/** Tên sản phẩm gần đúng nhất với câu tìm (hệ số trùng bộ ba ký tự theo câu tìm), tối đa n tên, ngưỡng 0,35. */
export function similarProducts(items: OverviewVariant[], q: string, n = 5): string[] {
  const qt = trigrams(q);
  if (qt.size < 3) return [];
  const names = [...new Set(items.map((v) => productName(v.title)))];
  return names
    .map((name) => {
      const nt = trigrams(name);
      let hit = 0;
      for (const g of qt) if (nt.has(g)) hit++;
      return { name, score: hit / qt.size };
    })
    .filter((x) => x.score >= 0.35)
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .map((x) => x.name);
}
