// Chia mô tả sản phẩm (HTML) thành các mục có tên theo tiêu đề cửa hàng viết, để bot và trợ lý soạn tư vấn bằng đúng lời của cửa hàng:
// thành phần, cách dùng, tóm tắt, lưu ý, công dụng, điểm nổi bật, dùng kèm, ưu nhược điểm, so sánh, hỏi đáp, thương hiệu, đánh giá người dùng;
// tiêu đề lạ gom vào một mục chung.
// Chỉ lấy chữ nằm dưới tiêu đề; không suy diễn. Mỗi mục có trần ký tự và cả lượt có trần tổng để không làm phình lượt hỏi AI.
import { clipLines, htmlToLines, INGREDIENTS_RE, sections, USAGE_RE } from './sapo/product-facts.js';

/** Các mục, xếp theo thứ tự ưu tiên giữ lại khi chạm trần tổng */
export const SECTION_KEYS = ['thanh_phan', 'cach_dung', 'tom_tat', 'luu_y', 'cong_dung', 'diem_noi_bat', 'dung_kem', 'uu_nhuoc', 'so_sanh', 'hoi_dap', 'khac', 'thuong_hieu', 'danh_gia_nguoi_dung'] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];
export type ProductSections = Partial<Record<SectionKey, string>>;

export const SECTION_MAX: Record<SectionKey, number> = {
  thanh_phan: 1800, cach_dung: 1200, tom_tat: 700, luu_y: 700, cong_dung: 900, diem_noi_bat: 900, dung_kem: 500, uu_nhuoc: 700, so_sanh: 700, hoi_dap: 1200, khac: 600, thuong_hieu: 600, danh_gia_nguoi_dung: 600,
};
/** Một mô tả thật đủ 11 mục dài chừng 6.000 ký tự sau khi cắt theo trần từng mục; để dư một ít cho mô tả dài hơn */
export const SECTIONS_TOTAL_MAX = 6500;

/** Tiêu đề không phải thành phần hay cách dùng: khớp mục đầu tiên theo thứ tự này */
const OTHER_RES: [Exclude<SectionKey, 'thanh_phan' | 'cach_dung' | 'khac'>, RegExp][] = [
  ['thuong_hieu', /uy tín thương hiệu|về thương hiệu|vị thế của/i],
  ['danh_gia_nguoi_dung', /trải nghiệm thực tế|đánh giá (?:từ|của) (?:người dùng|khách)|khách hàng nói gì/i],
  ['so_sanh', /khác gì|so với|so sánh/i],
  ['uu_nhuoc', /ưu điểm|nhược điểm|ưu,? ?nhược|ưu (?:và|&) nhược/i],
  ['dung_kem', /dùng cùng|dụng cùng|dùng kèm|dụng kèm|dùng chung với|kết hợp/i],
  ['luu_y', /lưu ý|cảnh báo|thận trọng|chống chỉ định|bảo quản/i],
  ['tom_tat', /tóm tắt|thông tin sản phẩm|thông tin chung|thông số/i],
  ['diem_noi_bat', /nổi bật|điểm mạnh|đặc điểm/i],
  ['cong_dung', /công dụng|lợi ích|tác dụng|hiệu quả/i],
  ['hoi_dap', /câu hỏi thường gặp|hỏi đáp|hỏi & đáp|\bfaq\b/i],
];
/** Cột lời bình trong bảng thành phần (nhận theo tên cột ở hàng tiêu đề); nội dung tương đương đã có ở mục công dụng */
const DROP_COLUMN_RE = /đánh giá|vai trò|cơ chế|công dụng|tác dụng|lợi ích/i;
/** Dòng nêu giá tiền: bỏ, vì giá chỉ được lấy từ danh mục của gian đang trả lời */
export const MONEY_LINE_RE = /\d[\d.,]*\s*(?:đ|₫|vnd|vnđ|đồng)(?![a-zà-ỹ])|giá (?:bán|niêm yết|tham khảo|khuyến mãi)/i;

/** Các hàng của một bảng HTML, mỗi hàng là danh sách chữ của từng ô. */
function tableRows(table: string): string[][] {
  return [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map((r) => [...r[1]!.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => htmlToLines(c[1]!).replace(/\n/g, ' ')))
    .filter((cells) => cells.length > 0);
}

/**
 * Bảng thành phần có cột đánh giá, công dụng (nhận theo tên cột ở hàng tiêu đề): bỏ cột đó ở mọi hàng, giữ tên chất và hàm lượng.
 * Bảng không có cột như vậy thì để nguyên.
 */
function dropPromoColumns(html: string): string {
  return html.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (table) => {
    const rows = tableRows(table);
    // Chỉ xét hàng tiêu đề của bảng từ 3 cột, ô tiêu đề ngắn: bảng hai cột "tên | giá trị" không có hàng tiêu đề nên không đụng tới
    const head = rows[0] ?? [];
    const drop = new Set(head.length >= 3 ? head.map((c, i) => (i > 0 && c.length <= 60 && DROP_COLUMN_RE.test(c) ? i : -1)).filter((i) => i >= 0) : []);
    if (!drop.size) return table;
    const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<table>${rows.map((cells) => `<tr>${cells.filter((_, i) => !drop.has(i)).map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;
  });
}

function keysOf(title: string): SectionKey[] {
  // Một tiêu đề gộp ("Thành phần và cách dùng") thuộc cả hai mục
  const main: SectionKey[] = [...(INGREDIENTS_RE.test(title) ? (['thanh_phan'] as const) : []), ...(USAGE_RE.test(title) ? (['cach_dung'] as const) : [])];
  if (main.length) return main;
  return [OTHER_RES.find(([, re]) => re.test(title))?.[0] ?? 'khac'];
}

/** Các mục của một mô tả. Mô tả trống, hoặc không có tiêu đề nào, thì trả đối tượng rỗng. Phần mở đầu không có tiêu đề không lấy. */
export function productSectionsOf(html: string | null | undefined, extra: { hoi_dap?: string | null } = {}): ProductSections {
  const parts: Partial<Record<SectionKey, string[]>> = {};
  // Hỏi đáp cửa hàng nhập riêng (ngoài mô tả) đi chung trần tổng với các mục của mô tả
  if (extra.hoi_dap) parts.hoi_dap = [extra.hoi_dap];
  for (const [title, body] of html && html.trim() ? sections(html) : []) {
    if (!title) continue;
    const keys = keysOf(title);
    // Bảng thành phần chỉ giữ tên chất và hàm lượng
    const text = htmlToLines(keys.includes('thanh_phan') ? dropPromoColumns(body) : body).split('\n').filter((l) => !MONEY_LINE_RE.test(l)).join('\n');
    if (!text) continue;
    for (const k of keys) (parts[k] ??= []).push(`${title}\n${text}`);
  }
  const out: ProductSections = {};
  let left = SECTIONS_TOTAL_MAX;
  for (const k of SECTION_KEYS) {
    const max = Math.min(SECTION_MAX[k], left);
    if (!parts[k] || max < 80) continue;
    out[k] = clipLines(parts[k].join('\n'), max);
    left -= out[k].length;
  }
  return out;
}

export const hasSections = (s: ProductSections | null | undefined): s is ProductSections => Boolean(s && SECTION_KEYS.some((k) => s[k]));
