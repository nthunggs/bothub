// Nguồn gốc sản phẩm (chốt 04/12/2026): Quản trị tải file đánh dấu sản phẩm nào xách tay, sản phẩm nào chính ngạch có tem phụ.
// Bot trả lời câu hỏi tem phụ, xách tay theo danh sách này; sản phẩm không có trong danh sách thì không đoán.
import { normalizeVi } from './text.js';

export type OriginKind = 'xach_tay' | 'tem_phu';

export interface ProductOrigin {
  sku: string | null;
  name: string | null;
  kind: OriginKind;
  note: string | null;
}

/** Câu mô tả cho bot (đưa vào kết quả công cụ) */
export const ORIGIN_LABEL: Record<OriginKind, string> = {
  xach_tay: 'hàng xách tay, không có tem phụ tiếng Việt',
  tem_phu: 'hàng chính ngạch, có tem phụ tiếng Việt',
};

export const MAX_ORIGIN_ROWS = 5000;

/** Loại từ chữ người nhập: "xách tay", "XT" → xach_tay; "tem phụ", "chính ngạch", "CN" → tem_phu; còn lại null. */
export function parseOriginKind(raw: string): OriginKind | null {
  const s = normalizeVi(raw).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (/xach tay|^xt$/.test(s)) return 'xach_tay';
  if (/tem phu|chinh ngach|nhap khau chinh|^cn$|^tp$/.test(s)) return 'tem_phu';
  return null;
}

const cell = (v: unknown, max: number): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Đọc bảng (dòng đầu là tiêu đề): cột SKU (hoặc "mã"), cột tên sản phẩm, cột loại, cột ghi chú (không bắt buộc).
 * Mỗi dòng cần SKU hoặc tên, và loại hợp lệ. Trả dòng nhận được và dòng lỗi (số dòng tính như trên Excel, tiêu đề là dòng 1).
 */
export function parseOriginTable(rows: unknown[][]): { items: ProductOrigin[]; errors: { row: number; reason: string }[] } {
  const errors: { row: number; reason: string }[] = [];
  if (!rows.length) return { items: [], errors: [{ row: 1, reason: 'file trống' }] };
  const head = rows[0]!.map((h) => normalizeVi(cell(h, 60)));
  const col = (re: RegExp): number => head.findIndex((h) => re.test(h));
  const iSku = col(/\bsku\b|^ma\b|ma san pham|ma sp|barcode/);
  const iName = col(/ten/);
  const iKind = col(/loai|nguon|xach tay|tem/);
  const iNote = col(/ghi chu|note/);
  if (iKind < 0 || (iSku < 0 && iName < 0)) {
    return { items: [], errors: [{ row: 1, reason: 'thiếu cột: cần cột "Loại" và cột "SKU" hoặc "Tên sản phẩm"' }] };
  }
  const items: ProductOrigin[] = [];
  const seen = new Set<string>();
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const sku = iSku >= 0 ? cell(row[iSku], 80) : '';
    const name = iName >= 0 ? cell(row[iName], 200) : '';
    const kindRaw = cell(row[iKind], 60);
    if (!sku && !name && !kindRaw) continue; // dòng trống
    const kind = parseOriginKind(kindRaw);
    if (!sku && !name) { errors.push({ row: r + 1, reason: 'thiếu SKU và tên sản phẩm' }); continue; }
    if (!kind) { errors.push({ row: r + 1, reason: `loại "${kindRaw}" không hiểu (ghi "xách tay" hoặc "tem phụ")` }); continue; }
    const key = `${sku.toLowerCase()}|${normalizeVi(name)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (items.length >= MAX_ORIGIN_ROWS) { errors.push({ row: r + 1, reason: `quá ${MAX_ORIGIN_ROWS} dòng, phần sau bị bỏ` }); break; }
    items.push({ sku: sku || null, name: name || null, kind, note: iNote >= 0 ? cell(row[iNote], 200) || null : null });
  }
  return { items, errors };
}

/** Hàm khớp: SKU trùng (không phân biệt hoa thường) trước; rồi tên trong danh sách nằm trong tên sản phẩm (đã bỏ dấu), tên dài khớp trước. */
export function originMatcher(list: ProductOrigin[]): (item: { sku: string | null; title: string }) => ProductOrigin | null {
  const bySku = new Map<string, ProductOrigin>();
  for (const o of list) if (o.sku) bySku.set(o.sku.toLowerCase(), o);
  const byName = list
    .filter((o) => o.name)
    .map((o) => ({ o, key: normalizeVi(o.name!).replace(/\s+/g, ' ').trim() }))
    .filter((x) => x.key.length >= 4)
    .sort((a, b) => b.key.length - a.key.length);
  return (item) => {
    if (item.sku) {
      const hit = bySku.get(item.sku.toLowerCase());
      if (hit) return hit;
    }
    const title = normalizeVi(item.title).replace(/\s+/g, ' ');
    return byName.find((x) => title.includes(x.key))?.o ?? null;
  };
}
