// Tách hai mục khách hay hỏi ra khỏi mô tả sản phẩm (HTML) của cửa hàng: bảng thành phần / Supplement Facts và hướng dẫn sử dụng.
// Mô tả dài vài nghìn ký tự, hai mục này thường nằm sau phần giới thiệu nên bản cắt 400 ký tự đầu không chứa.
// Chỉ lấy đúng chữ cửa hàng đã viết dưới tiêu đề của mục; không suy diễn, không ghép từ chỗ khác.

export interface ProductFacts {
  /** Thành phần, bảng dinh dưỡng (Supplement Facts); null = mô tả không có mục này */
  ingredients: string | null;
  /** Hướng dẫn sử dụng, liều dùng; null = mô tả không có mục này */
  usage: string | null;
}

export const NO_FACTS: ProductFacts = { ingredients: null, usage: null };

export const INGREDIENTS_MAX = 1800;
export const USAGE_MAX = 700;
/** Dòng in đậm đứng riêng dài hơn mức này là câu văn, không phải tiêu đề */
const BOLD_HEADING_MAX = 90;

export const INGREDIENTS_RE = /thành phần|supplement facts|nutrition facts|bảng dinh dưỡng|giá trị dinh dưỡng/i;
export const USAGE_RE = /hướng dẫn sử dụng|hướng dẫn dùng|cách dùng|cách sử dụng|liều dùng|suggested us/i;

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k in ENTITIES) return ENTITIES[k]!;
    if (k.startsWith('#')) {
      const code = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return Number.isFinite(code) && code > 31 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
    }
    return m;
  });
}

/** HTML → chữ, giữ xuống dòng theo khối; các ô của một hàng bảng nối bằng " | " để bảng thành phần còn đọc được. */
export function htmlToLines(html: string): string {
  const t = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/t[dh]>\s*<t[dh]\b[^>]*>/gi, ' | ')
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/table|\/ul|\/ol)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ');
  return decodeEntities(t)
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').replace(/^\|\s*|\s*\|$/g, '').trim())
    .filter(Boolean)
    .join('\n');
}

/** Cắt theo dòng cho vừa `max` ký tự; bị cắt thì thêm "…" để người đọc biết còn nữa. */
export function clipLines(text: string, max: number): string {
  if (text.length <= max) return text;
  const out: string[] = [];
  let len = 0;
  for (const line of text.split('\n')) {
    if (len + line.length + 1 > max - 1) break;
    out.push(line);
    len += line.length + 1;
  }
  return out.length ? `${out.join('\n')}\n…` : `${text.slice(0, max - 1)}…`;
}

/**
 * Cắt mô tả thành các mục theo tiêu đề. Tiêu đề là thẻ h1–h6, hoặc một đoạn chỉ gồm chữ in đậm ngắn
 * (nhiều mô tả cũ không dùng thẻ tiêu đề). Trả [tiêu đề, phần thân HTML] theo thứ tự xuất hiện.
 */
export function sections(html: string): [string, string][] {
  const HEADING = /<h[1-6]\b[^>]*>[\s\S]*?<\/h[1-6]>|<p\b[^>]*>\s*<(strong|b)\b[^>]*>[\s\S]*?<\/\1>\s*<\/p>/gi;
  const out: [string, string][] = [];
  let title = '';
  let last = 0;
  for (const m of html.matchAll(HEADING)) {
    const text = htmlToLines(m[0]).replace(/\n/g, ' ');
    // Đoạn in đậm dài là câu nhấn mạnh trong bài, không phải tiêu đề: để nguyên trong phần thân
    if (!/^<h/i.test(m[0]) && text.length > BOLD_HEADING_MAX) continue;
    const body = html.slice(last, m.index);
    if (body.trim()) out.push([title, body]);
    title = text;
    last = (m.index ?? 0) + m[0].length;
  }
  const tail = html.slice(last);
  if (tail.trim()) out.push([title, tail]);
  return out;
}

/** Thành phần và hướng dẫn sử dụng viết trong mô tả sản phẩm. Mô tả trống hoặc không có mục nào thì cả hai là null. */
export function productFactsOf(html: string | null | undefined): ProductFacts {
  if (!html || !html.trim()) return NO_FACTS;
  const ingredients: string[] = [];
  const usage: string[] = [];
  for (const [title, body] of sections(html)) {
    if (!title) continue;
    const text = htmlToLines(body);
    if (!text) continue;
    // Một tiêu đề gộp ("Thành phần và cách dùng") thì mục đó thuộc cả hai
    if (INGREDIENTS_RE.test(title)) ingredients.push(`${title}\n${text}`);
    if (USAGE_RE.test(title)) usage.push(`${title}\n${text}`);
  }
  return {
    ingredients: ingredients.length ? clipLines(ingredients.join('\n'), INGREDIENTS_MAX) : null,
    usage: usage.length ? clipLines(usage.join('\n'), USAGE_MAX) : null,
  };
}

export const hasFacts = (f: ProductFacts | null | undefined): f is ProductFacts => Boolean(f && (f.ingredients || f.usage));
