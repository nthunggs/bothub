// Metafield của sản phẩm ở cửa hàng Shopify mà botHub đọc để tư vấn: bảng trên nhãn theo TỪNG PHÂN LOẠI (specs.supplement_facts),
// hỏi đáp (info.faq), nước xuất xứ (legal.origin) và bảng thành phần dự phòng (info.facts).
// Giá trị là JSON do cửa hàng nhập: coi là dữ liệu bên thứ ba, hỏng hay sai dạng thì coi như không có. Chỉ lấy chữ; không lấy đường dẫn nguồn, không lấy ảnh.
import { MONEY_LINE_RE } from './product-sections.js';
import { clipLines } from './sapo/product-facts.js';

/**
 * Trần của một bảng nhãn dạng chữ. Đặt trên bảng dài nhất đang có ở cửa hàng thật (đo 09/12/2026 trên 1.804 bảng: dài nhất 6.895 ký tự,
 * danh sách thành phần dài nhất 5.993) để không bảng nào bị cắt: chất khách hỏi nằm cuối bảng mà bị cắt thì bot trả lời sai.
 */
export const LABEL_MAX = 7500;
export const FAQ_MAX = 1200;
const TABLES_MAX = 60;
const ROWS_MAX = 100;
/** Trần từng ô, rộng hơn giá trị dài nhất đo được ở cửa hàng thật: ô bị cắt ở đây không có dấu "…" nên phải đủ rộng */
const NAME_MAX = 600;
const INGREDIENTS_LIST_MAX = 6500;
const ALLERGENS_MAX = 1000;
const NOTES_MAX = 2000;
/** Metafield lớn hơn mức này là bất thường: bỏ, không phân tích */
const JSON_MAX = 400_000;

export interface LabelTable {
  /** Mã số các phân loại (ProductVariant) mà bảng này thuộc về; rỗng = cửa hàng không ghi */
  variantIds: string[];
  /** Tên bảng cửa hàng ghi, vd "Nutrition Facts" hoặc kèm tên vị */
  title: string;
  /** Bảng dạng chữ, mỗi dòng một chất */
  text: string;
  /** Bảng dạng chữ riêng cho phân loại có số lần dùng khác số ghi chung của bảng (cùng vị, khác cỡ); khoá là mã phân loại */
  textByVariant: Record<string, string>;
}

/** Bảng dạng chữ của đúng một phân loại */
export const labelTextFor = (l: LabelTable, variantId: string): string => l.textByVariant[variantId] ?? l.text;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** Một ô chữ: gộp khoảng trắng, cắt độ dài; không phải chữ hay số thì rỗng */
const cell = (v: unknown, max = 160): string => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, max) : '');

function parse(raw: unknown): unknown {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > JSON_MAX) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Một dòng của bảng. Dạng cửa hàng ghi (đo trên dữ liệu thật): { n: tên, a: hàm lượng mỗi khẩu phần, i: cấp thụt dòng 0/1/2,
 * d: % giá trị hằng ngày (không bắt buộc), p: hàm lượng trên 100 g (nhãn kiểu châu Âu, không bắt buộc) }. Cũng nhận dạng [tên, giá trị].
 */
function rowLine(r: unknown): string {
  if (typeof r === 'string') return cell(r);
  if (Array.isArray(r)) return [cell(r[0]), cell(r[1]), cell(r[2], 40)].filter(Boolean).join(' | ');
  const o = obj(r);
  const name = cell(o.n ?? o.name, NAME_MAX);
  if (!name) return '';
  const level = typeof o.i === 'number' && o.i > 0 ? Math.min(Math.floor(o.i), 3) : o.i === true ? 1 : 0;
  const daily = cell(o.d, 40);
  const per100 = cell(o.p, 120);
  return [`${'– '.repeat(level)}${name}`, cell(o.a ?? o.amount ?? o.value), daily && `${daily} giá trị hằng ngày`, per100 && `trên 100 g: ${per100}`].filter(Boolean).join(' | ');
}

const rowLines = (rows: unknown): string[] => arr(rows).slice(0, ROWS_MAX).map(rowLine).filter((l) => l && !MONEY_LINE_RE.test(l));

/** `servings`: số lần dùng của đúng phân loại đang xét khi cửa hàng ghi riêng (một bảng dùng chung cho nhiều cỡ); không có thì lấy số ghi ở bảng */
function tableText(t: Json, servings = cell(t.servings, 60)): string {
  const lines = rowLines(t.rows);
  const amino = rowLines(t.amino);
  const ingredients = cell(t.ingredients, INGREDIENTS_LIST_MAX);
  if (!lines.length && !amino.length && !ingredients) return '';
  const head = [`Bảng trên nhãn: ${cell(t.title, 80) || 'Supplement Facts'}`, cell(t.serving, 200) && `Khẩu phần: ${cell(t.serving, 200)}`, servings && `Số lần dùng: ${servings}`].filter(Boolean).join(' · ');
  const notes = arr(t.footnotes).map((f) => cell(f, 600)).filter((f) => f && !/^không có\.?$/i.test(f)).join(' ').slice(0, NOTES_MAX);
  return clipLines(
    [
      head,
      ...lines,
      ...(amino.length ? ['Amino:', ...amino] : []),
      ...(ingredients ? [`Thành phần: ${ingredients}`] : []),
      ...(cell(t.allergens, ALLERGENS_MAX) ? [`Dị ứng: ${cell(t.allergens, ALLERGENS_MAX)}`] : []),
      ...(notes ? [`Ghi chú trên nhãn: ${notes}`] : []),
    ].join('\n'),
    LABEL_MAX,
  );
}

/** Các bảng trên nhãn của specs.supplement_facts: { tables: [ { variants: [mã phân loại], title, serving, servings, servings_by_variant: { mã phân loại: số lần dùng }, rows, amino, ingredients, allergens, footnotes } ] } */
export function labelTablesOf(raw: unknown): LabelTable[] {
  const data = parse(raw);
  const tables = Array.isArray(data) ? data : arr(obj(data).tables);
  const out: LabelTable[] = [];
  for (const t of tables.slice(0, TABLES_MAX)) {
    const o = obj(t);
    const text = tableText(o);
    if (!text) continue;
    const variantIds = arr(o.variants).map((v) => cell(v, 30)).filter((v) => /^\d{1,25}$/.test(v));
    const textByVariant: Record<string, string> = {};
    for (const [id, n] of Object.entries(obj(o.servings_by_variant))) {
      const own = cell(n, 60);
      if (own && own !== cell(o.servings, 60) && variantIds.includes(id)) textByVariant[id] = tableText(o, own);
    }
    out.push({ variantIds, title: cell(o.title, 80), text, textByVariant });
  }
  return out;
}

/** Bảng dự phòng của info.facts: một bảng { title, rows: [[tên, giá trị]] }, tên bảng thường ghi vị. */
export function infoFactsOf(raw: unknown): { title: string; text: string } | null {
  const data = parse(raw);
  const o = obj(Array.isArray(data) ? data[0] : (arr(obj(data).tables)[0] ?? data));
  const text = tableText(o);
  return text ? { title: cell(o.title, 80), text } : null;
}

/** Hỏi đáp của info.faq: [ { q, a } ]. Bỏ cặp có nêu giá tiền; cắt theo trần. */
export function faqOf(raw: unknown): string | null {
  const data = parse(raw);
  const pairs = (Array.isArray(data) ? data : arr(obj(data).items))
    .map((p) => [cell(obj(p).q ?? obj(p).question, 200), cell(obj(p).a ?? obj(p).answer, 500)] as const)
    .filter(([q, a]) => q && a && !MONEY_LINE_RE.test(q) && !MONEY_LINE_RE.test(a));
  return pairs.length ? clipLines(pairs.map(([q, a]) => `Hỏi: ${q}\nĐáp: ${a}`).join('\n'), FAQ_MAX) : null;
}

/** Nước xuất xứ của legal.origin: một dòng chữ ngắn. */
export function originOf(raw: unknown): string | null {
  const s = cell(raw, 80);
  return s && !/^[[{]/.test(s) ? s : null;
}

/** So tên không phân biệt hoa thường, dấu, ký tự ngăn */
export const foldName = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
