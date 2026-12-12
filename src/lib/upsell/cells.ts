// Đọc giá trị ô của bảng (Lark bitable hoặc Google Sheets xuất CSV) về kiểu thường. Lark trả chữ ở dạng chuỗi hoặc mảng đoạn {text}, chọn một là chuỗi,
// chọn nhiều là mảng chuỗi, hộp kiểm là true/false (ô chưa tích có khi vắng mặt), ngày là mili giây, số là số.

export type Cell = unknown;

const rawText = (v: Cell): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (Array.isArray(v)) return v.map(rawText).join('');
  if (typeof v === 'object') {
    const o = v as { text?: unknown; name?: unknown };
    if (typeof o.text === 'string') return o.text;
    if (typeof o.name === 'string') return o.name;
  }
  return '';
};

/** Chữ của ô (nối các đoạn nếu là văn bản có định dạng, giữ dấu cách giữa các đoạn); rỗng nếu không có */
export const cellText = (v: Cell): string => rawText(v).trim();

/** Danh sách chữ: ô chọn nhiều (mảng chuỗi) hoặc ô chữ ngăn bằng dấu phẩy, chấm phẩy, xuống dòng */
export function cellList(v: Cell): string[] {
  const parts = Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : cellText(v).split(/[,;\n]+/);
  return parts.map((s) => s.trim()).filter(Boolean);
}

const TICKED = new Set(['true', 'x', 'có', 'co', 'yes', 'y', '1', '✓', '✔', '☑']);
/**
 * Ô tích "Đang bật": hộp kiểm của Lark trả true; ô chữ (Google Sheets, hoặc cột chữ trên Lark) được coi là bật khi ghi TRUE, x, có, yes, 1 (không phân biệt hoa thường).
 * Ô trống, FALSE hay chữ khác là tắt.
 */
export const cellBool = (v: Cell): boolean => v === true || (typeof v === 'string' && TICKED.has(v.normalize('NFC').trim().toLowerCase()));

/** Số của ô; null nếu trống, undefined nếu có nội dung nhưng không phải số */
export function cellNumber(v: Cell): number | null | undefined {
  if (v === null || v === undefined || cellText(v) === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  const n = Number(cellText(v).replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

const HALF_DAY_MS = 12 * 3_600_000;

/**
 * Ngày 'YYYY-MM-DD' của ô ngày; null nếu trống, undefined nếu có nội dung nhưng không đọc được.
 * Lark lưu ngày là nửa đêm theo múi giờ của Base: cộng 12 giờ rồi lấy ngày UTC thì ra đúng ngày ở mọi múi giờ.
 */
export function cellDate(v: Cell): string | null | undefined {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? new Date(v + HALF_DAY_MS).toISOString().slice(0, 10) : undefined;
  const s = cellText(v);
  if (!s) return null;
  if (/^\d{10,14}$/.test(s)) return cellDate(Number(s));
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])] as [number, number, number];
  else if ((m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s))) [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])] as [number, number, number];
  else return undefined;
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return undefined;
  return t.toISOString().slice(0, 10);
}
