// Thẻ sản phẩm nhân viên gửi thẳng vào chat (hộp "Chọn sản phẩm gửi cho khách", mẫu Sapo Social): Messenger, Instagram nhận mẫu generic
// (mỗi món một thẻ: ảnh, tên, "Giá: …", bấm mở trang sản phẩm), kênh khác nhận một tin chữ. Chỉ dựng nội dung, không gửi.
import { moneyVi } from './order-card.js';

export const MAX_PRODUCT_CARDS = 10;
const IMAGE_HOST = 'bizweb.dktcdn.net';

/** Dữ liệu một thẻ, cũng là thứ lưu ở messages.meta.product_cards để khung chat của nhân viên vẽ lại */
export interface ProductCard {
  /** Tên sản phẩm (không kèm phân loại) */
  title: string;
  variant: string | null;
  price_vnd: number;
  /** https, host bizweb.dktcdn.net */
  image_url: string | null;
  /** Trang sản phẩm trên web; null khi chưa đăng web hoặc cửa hàng chưa có tên miền */
  url: string | null;
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const name = (c: ProductCard): string => (c.variant ? `${c.title} - ${c.variant}` : c.title);

function safeImage(u: string | null): string | null {
  if (!u) return null;
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && x.hostname === IMAGE_HOST ? x.toString() : null;
  } catch {
    return null;
  }
}

/** `payload` mẫu generic của Send API: tối đa 10 phần tử; có url thì có default_action và nút "Xem sản phẩm", không thì không có nút. */
export function genericPayload(cards: ProductCard[]): Record<string, unknown> {
  return {
    template_type: 'generic',
    elements: cards.slice(0, MAX_PRODUCT_CARDS).map((c) => {
      const img = safeImage(c.image_url);
      return {
        title: clip(name(c), 80), subtitle: `Giá: ${moneyVi(c.price_vnd)}`, ...(img ? { image_url: img } : {}),
        ...(c.url ? { default_action: { type: 'web_url', url: c.url }, buttons: [{ type: 'web_url', title: 'Xem sản phẩm', url: c.url }] } : {}),
      };
    }),
  };
}

/** Tin chữ cho kênh không có thẻ: mỗi món hai dòng "Tên (phân loại) - Giá: …" rồi dòng link (bỏ khi không có link), các món cách nhau một dòng trống */
export function cardsText(cards: ProductCard[]): string {
  return cards.slice(0, MAX_PRODUCT_CARDS)
    .map((c) => [`${c.title}${c.variant ? ` (${c.variant})` : ''} - Giá: ${moneyVi(c.price_vnd)}`, ...(c.url ? [c.url] : [])].join('\n'))
    .join('\n\n');
}
