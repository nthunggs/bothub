// Phần thuần của tab "Sản phẩm": chữ tồn kho, tên rút gọn, đoạn chèn vào ô soạn và cách chèn tại con trỏ.

/** Gian có danh sách sản phẩm (nền tảng của gian): Shopee, TikTok Seller. */
export const PRODUCT_PLATFORMS = new Set(['shopee', 'tiktok_shop']);
/** Mã sản phẩm gửi được thành thẻ (chuỗi số, như máy chủ kiểm). */
export const CARD_PRODUCT_ID_RE = /^[0-9]{1,30}$/;
export const PRODUCT_CARD_UNSUPPORTED = 'App nguồn chưa hỗ trợ gửi thẻ, dùng Chèn link';

/** "Còn 34" / "Hết hàng"; sàn không báo tồn thì rỗng. */
export function stockText(stock: number | null | undefined): string {
  if (stock === null || stock === undefined) return '';
  return stock > 0 ? `Còn ${new Intl.NumberFormat('vi-VN').format(stock)}` : 'Hết hàng';
}

/** Tên ngắn để kèm link: tối đa `max` ký tự, cắt ở khoảng trắng gần nhất rồi thêm "…". */
export function shortTitle(title: string, max = 60): string {
  const t = title.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–-]+$/, '')}…`;
}

/** Đoạn gửi khách: tên rút gọn rồi link. */
export const productSnippet = (title: string, url: string): string => `${shortTitle(title)}: ${url}`;

/**
 * Chèn đoạn tại con trỏ, không đè chữ đang có. Đoạn đứng riêng một dòng: trước con trỏ có chữ thì xuống dòng,
 * sau con trỏ còn chữ thì cũng xuống dòng. Trả chuỗi mới và vị trí con trỏ ngay sau đoạn vừa chèn.
 */
export function insertSnippet(text: string, caret: number, snippet: string): { text: string; caret: number } {
  const at = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before !== '' && !before.endsWith('\n') ? '\n' : '';
  const tail = after !== '' && !after.startsWith('\n') ? '\n' : '';
  const piece = lead + snippet + tail;
  return { text: before + piece + after, caret: at + lead.length + snippet.length };
}

export type InsertResult = 'ok' | 'locked' | 'too_long' | 'no_composer';
/** Ô soạn đang mở đăng ký hàm này để cột phải chèn chữ vào đúng con trỏ (không gửi). */
export type ComposerInsert = (snippet: string) => InsertResult;
