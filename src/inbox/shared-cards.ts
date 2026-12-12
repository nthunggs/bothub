// Thẻ trong tin Messenger/Instagram mà nền tảng gửi dưới dạng attachment `template`: thẻ sản phẩm khách bấm từ danh mục (catalog) của Trang rồi nhắn,
// và thẻ generic do app khác gửi (Pancake, Business Suite). Webhook của Meta ghi `payload.product.elements[]` (id, retailer_id, image_url, title, subtitle);
// Graph `shares{template}` ghi `payload.product.elements.data[]` (id, retailer_id, image_url, name, price). Cả hai về cùng một dạng gọn lưu ở messages.meta.shared_cards.
// Chỉ lưu địa chỉ ảnh và đường dẫn https của nền tảng/cửa hàng; không tải ảnh về máy chủ.

export type SharedCardKind = 'product' | 'generic';

export interface SharedCard {
  kind: SharedCardKind;
  title: string;
  /** Dòng phụ của thẻ generic (hoặc giá khi webhook ghi giá vào subtitle) */
  subtitle?: string;
  /** Giá dạng chuỗi nguyên văn của nền tảng, vd "1.350.000 ₫" */
  price?: string;
  /** https, ảnh trên máy chủ ảnh của nền tảng/cửa hàng */
  image_url?: string;
  /** https, trang sản phẩm hoặc đường dẫn mặc định/nút có URL của thẻ */
  url?: string;
  /** Mã bên bán gắn với sản phẩm trong catalog (SKU, mã biến thể bên Sapo) */
  retailer_id?: string;
  /** Mã sản phẩm trong catalog của Meta */
  product_id?: string;
}

export const MAX_SHARED_CARDS = 10;
const TITLE_MAX = 200;
const SUBTITLE_MAX = 200;
const PRICE_MAX = 40;
const URL_MAX = 2000;
const ID_RE = /^[\w.:\-/]{1,100}$/;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** Meta ghi danh sách là mảng (webhook) hoặc { data: [...] } (Graph); đọc cả hai */
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : arr(obj(v)?.data));
// Bỏ ký tự điều khiển, gộp khoảng trắng
const text = (v: unknown, max: number): string | undefined => {
  const raw = typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
  const s = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : undefined;
};
const httpsUrl = (v: unknown): string | undefined => {
  if (typeof v !== 'string' || v.length > URL_MAX) return undefined;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : undefined;
  } catch {
    return undefined;
  }
};
const idOf = (v: unknown): string | undefined => {
  const s = text(v, 100);
  return s && ID_RE.test(s) ? s : undefined;
};

/** Một phần tử thẻ sản phẩm (webhook: title/subtitle; Graph: name/price) */
function productElement(raw: unknown): SharedCard | null {
  const e = obj(raw);
  const title = text(e?.name, TITLE_MAX) ?? text(e?.title, TITLE_MAX);
  if (!e || !title) return null;
  // Webhook ghi giá vào subtitle; Graph có trường price riêng
  const price = text(e.price, PRICE_MAX) ?? text(e.subtitle, PRICE_MAX);
  const image = httpsUrl(e.image_url);
  const url = httpsUrl(e.url) ?? httpsUrl(e.product_url) ?? httpsUrl(obj(e.default_action)?.url);
  const retailer = idOf(e.retailer_id);
  const id = idOf(e.id) ?? idOf(e.product_id);
  return { kind: 'product', title, ...(price ? { price } : {}), ...(image ? { image_url: image } : {}), ...(url ? { url } : {}), ...(retailer ? { retailer_id: retailer } : {}), ...(id ? { product_id: id } : {}) };
}

/** Một phần tử thẻ generic: đường dẫn lấy từ default_action, không có thì nút web_url đầu tiên */
function genericElement(raw: unknown): SharedCard | null {
  const e = obj(raw);
  const title = text(e?.title, TITLE_MAX) ?? text(e?.name, TITLE_MAX);
  if (!e || !title) return null;
  const subtitle = text(e.subtitle, SUBTITLE_MAX);
  const image = httpsUrl(e.image_url);
  const button = arr(e.buttons).map(obj).find((b) => b && (b.type === undefined || b.type === 'web_url') && httpsUrl(b.url));
  const url = httpsUrl(e.url) ?? httpsUrl(obj(e.default_action)?.url) ?? httpsUrl(button?.url) ?? httpsUrl(e.item_url);
  return { kind: 'generic', title, ...(subtitle ? { subtitle } : {}), ...(image ? { image_url: image } : {}), ...(url ? { url } : {}) };
}

/**
 * Các thẻ trong `payload` của một template (webhook: attachments[].payload; Graph: shares.data[].template.payload).
 * Thiếu payload, dạng lạ hoặc phần tử không có tên thì bỏ; tối đa MAX_SHARED_CARDS thẻ; ảnh và đường dẫn không phải https bị bỏ.
 */
export function parseTemplatePayload(payload: unknown): SharedCard[] {
  const p = obj(payload);
  if (!p) return [];
  const product = obj(p.product);
  if (product) {
    return list(product.elements).slice(0, MAX_SHARED_CARDS).flatMap((e) => productElement(e) ?? []);
  }
  return list(p.elements).slice(0, MAX_SHARED_CARDS).flatMap((e) => genericElement(e) ?? []);
}

/** Thẻ của các attachment `template` trong tin webhook (attachments thô của Meta) */
export function cardsFromWebhookAttachments(raw: unknown): SharedCard[] {
  const out: SharedCard[] = [];
  for (const a of arr(raw).slice(0, 10)) {
    const x = obj(a);
    if (!x || x.type !== 'template') continue;
    out.push(...parseTemplatePayload(x.payload));
    if (out.length >= MAX_SHARED_CARDS) break;
  }
  return out.slice(0, MAX_SHARED_CARDS);
}

/** Thẻ của kết quả Graph `GET /{mã tin}?fields=shares{template}` */
export function cardsFromGraphMessage(raw: unknown): SharedCard[] {
  const out: SharedCard[] = [];
  for (const s of list(obj(raw)?.shares).slice(0, 10)) {
    out.push(...parseTemplatePayload(obj(obj(s)?.template)?.payload));
    if (out.length >= MAX_SHARED_CARDS) break;
  }
  return out.slice(0, MAX_SHARED_CARDS);
}

/** Đọc lại thẻ đã lưu ở messages.meta.shared_cards (giá trị lạ → mảng rỗng); lọc lại để dữ liệu hỏng không lọt ra giao diện hay AI */
export function storedSharedCards(v: unknown): SharedCard[] {
  return arr(v).slice(0, MAX_SHARED_CARDS).flatMap((raw) => (obj(raw)?.kind === 'generic' ? genericElement(raw) : productElement(raw)) ?? []);
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const labelOf = (c: SharedCard): string => (c.kind === 'product' ? 'thẻ sản phẩm' : 'thẻ');
const priceOf = (c: SharedCard): string | undefined => c.price ?? (c.kind === 'product' ? c.subtitle : undefined);

/** Dòng xem trước ở danh sách hội thoại: "Thẻ sản phẩm: <tên>" (thẻ đầu tiên) */
export function sharedCardsPreview(cards: SharedCard[]): string {
  const c = cards[0];
  return c ? clip(`${c.kind === 'product' ? 'Thẻ sản phẩm' : 'Thẻ'}: ${c.title}`, 140) : '';
}

/** Dòng chữ cho AI: "[Khách gửi thẻ sản phẩm: <tên>, giá <giá>]"; nhiều thẻ thì nối bằng "; " (tối đa 3 thẻ, còn lại ghi số) */
export function sharedCardsLine(cards: SharedCard[], fromCustomer: boolean): string {
  if (!cards.length) return '';
  const who = fromCustomer ? 'Khách gửi' : 'Shop gửi';
  const parts = cards.slice(0, 3).map((c) => {
    const price = priceOf(c);
    const extra = price ? `, giá ${price}` : c.subtitle ? `, ${c.subtitle}` : '';
    return `${labelOf(c)}: ${c.title}${extra}`;
  });
  const more = cards.length > 3 ? ` (và ${cards.length - 3} thẻ khác)` : '';
  return `[${who} ${parts.join('; ')}${more}]`;
}

/** Dòng chữ AI đã diễn giải từ thẻ (để biết hội thoại có thẻ mà dặn AI cách đọc) */
export const isSharedCardLine = (t: string): boolean => /^\[(Khách|Shop) gửi thẻ/.test(t) || /\n\[(Khách|Shop) gửi thẻ/.test(t);
