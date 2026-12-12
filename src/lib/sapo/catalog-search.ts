// Tìm sản phẩm trong danh mục Sapo đã tải về: khách gõ tiếng Việt, không dấu, viết tắt; tên trên Sapo là tiếng Anh.
// Không bắt khớp đủ mọi từ (tham số query của Sapo chỉ khớp cả cụm nên "whey gold standard" ra 0):
// mỗi từ khách gõ đổi sang các cách viết tương đương, chấm điểm theo số từ khớp, ưu tiên hàng còn.
import { normalizeVi, tokenize } from '../text.js';

/** Cụm nhiều từ, đổi trước khi tách từ (chuỗi đã bỏ dấu, chữ thường) */
const PHRASES: [RegExp, string][] = [
  [/\bsua tang can\b|\btang can\b/g, ' mass gainer '],
  [/\bdau ca\b/g, ' fish oil omega '],
  [/\bdua hau\b/g, ' watermelon '],
  [/\bdau tay\b/g, ' strawberry '],
  [/\bbo dau phong\b|\bbo lac\b|\bbo dau\b/g, ' peanut butter '],
  [/\bkhong vi\b|\bko vi\b|\bk vi\b/g, ' unflavored '],
  [/\bbac ha\b/g, ' mint '],
  [/\bca phe\b|\bcafe\b/g, ' coffee '],
  [/\btra xanh\b/g, ' green tea '],
  [/\bbanh quy\b/g, ' cookies '],
  [/\bpre\s*wo(rkout)?\b|\bpre-workout\b|\bpreworkout\b/g, ' pre workout '],
  [/\bmulti\s*vitamin\b|\bvitamin tong hop\b/g, ' multivitamin '],
  [/\b(\d+(?:[.,]\d+)?)\s*(lbs?|pound)\b/g, ' $1 lbs '],
  [/\b(\d+)\s*(kg)\b/g, ' $1 kg '],
  [/\b(\d+)\s*(vien|v)\b/g, ' $1 '],
];

/** Một từ của khách và các từ tương đương trong tên tiếng Anh */
const WORDS: Record<string, string[]> = {
  socola: ['chocolate', 'choco'], socolate: ['chocolate'], chocolate: ['chocolate'], choco: ['chocolate'],
  vani: ['vanilla'], vanila: ['vanilla'], vanilla: ['vanilla'],
  dau: ['strawberry'], chuoi: ['banana'], cam: ['orange'], xoai: ['mango'], dao: ['peach'],
  chanh: ['lemon', 'lime'], caramel: ['caramel'],
  vien: ['capsules', 'tablets', 'softgels', 'caps'], gel: ['softgels'],
  omega: ['omega'], ca: ['fish'], collagen: ['collagen'],
  whey: ['whey'], isolate: ['isolate'], iso: ['iso', 'isolate'], casein: ['casein'], mass: ['mass'], gainer: ['gainer'],
  kem: ['zinc'], magie: ['magnesium'], magne: ['magnesium'], canxi: ['calcium'], sat: ['iron'],
  creatin: ['creatine'], creatine: ['creatine'], crea: ['creatine'],
  on: ['on', 'optimum'], gold: ['gold'], standard: ['standard'], nutrabio: ['nutrabio'], now: ['now'],
};

/** Từ không mang nghĩa tìm kiếm (câu hỏi, xưng hô, đơn vị chung) */
const STOP = new Set(
  ('shop co khong ko k kh gia bao nhieu nhieu bn loai nao cho minh em e anh a chi c ban hop hu tui goi con hang vi size mua lay '
    + 'oi nhe nha a ah voi va hay the vay sao gi la cua ben san pham sp duoc dc muon can tim xem hoi ib inbox giup ok ha nhi '
    + 'tot ngon re nhat dang nay do kia mot hai ba').split(/\s+/),
);

export interface SearchableVariant {
  variant_id: string;
  product_id: string | null;
  title: string;
  sku: string | null;
  stock: number | null;
}

/** Các nhóm từ của câu tìm: mỗi nhóm là một từ khách gõ cùng các từ tương đương. */
export function queryGroups(q: string): string[][] {
  let s = ` ${normalizeVi(q)} `;
  for (const [re, rep] of PHRASES) s = s.replace(re, rep);
  const groups: string[][] = [];
  const seen = new Set<string>();
  for (const t of tokenize(s)) {
    if (STOP.has(t) || seen.has(t)) continue;
    seen.add(t);
    groups.push([...new Set([t, ...(WORDS[t] ?? [])])]);
  }
  return groups;
}

/** Từ khớp: số thì đúng hẳn (5 khớp 5, không khớp 500); chữ thì khớp nguyên từ hoặc đầu từ khi từ đủ dài. */
function tokenHit(alt: string, hay: string[]): boolean {
  if (/^\d/.test(alt)) return hay.includes(alt) || hay.some((h) => h.startsWith(alt) && !/^\d/.test(h.slice(alt.length)) && h.slice(alt.length).length <= 3);
  return hay.some((h) => h === alt || (alt.length >= 4 && h.startsWith(alt)));
}

/** Điểm khớp của từng biến thể (số nhóm từ khớp); chỉ giữ biến thể khớp ít nhất nửa số nhóm từ (tối thiểu 1), theo thứ tự danh mục. */
export function scoreCatalog<T extends SearchableVariant>(items: T[], q: string): { v: T; score: number }[] {
  const groups = queryGroups(q);
  if (!groups.length) return [];
  const need = Math.max(1, Math.ceil(groups.length / 2));
  const scored: { v: T; score: number }[] = [];
  for (const v of items) {
    const hay = tokenize(`${v.title} ${v.sku ?? ''}`);
    // Tên viết liền ("iso100", "c4original") so với tên bỏ khoảng trắng ("ISO 100")
    const joined = hay.join('');
    const hit = (alt: string): boolean => tokenHit(alt, hay) || (alt.length >= 4 && /[a-z]/.test(alt) && /\d/.test(alt) && joined.includes(alt));
    const score = groups.reduce((n, g) => n + (g.some(hit) ? 1 : 0), 0);
    if (score >= need) scored.push({ v, score });
  }
  return scored;
}

/**
 * Chấm và lọc biến thể (xem scoreCatalog); xếp theo số nhóm khớp, rồi còn hàng trước. Mỗi sản phẩm tối đa `perProduct` biến thể để kết quả có nhiều sản phẩm.
 * stockRank: điểm còn hàng để xếp các kết quả cùng mức khớp (lớn trước). Mặc định theo tồn toàn cửa hàng;
 * màn của nhân viên truyền tồn ở kho đang xem để hàng còn ở kho đó lên trước, không bị giới hạn perProduct cắt mất.
 */
export function searchCatalog<T extends SearchableVariant>(items: T[], q: string, limit: number, perProduct = 3, stockRank?: (v: T) => number): T[] {
  const scored = scoreCatalog(items, q);
  const inStock = stockRank ?? ((v: T): number => (v.stock === null ? 1 : v.stock > 0 ? 2 : 0));
  scored.sort((a, b) => b.score - a.score || inStock(b.v) - inStock(a.v));
  const per = new Map<string, number>();
  const out: T[] = [];
  for (const { v } of scored) {
    const k = v.product_id ?? v.variant_id;
    const n = per.get(k) ?? 0;
    if (n >= perProduct) continue;
    per.set(k, n + 1);
    out.push(v);
    if (out.length >= limit) break;
  }
  return out;
}
