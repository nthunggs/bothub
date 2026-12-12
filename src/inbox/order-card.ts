// Thẻ đơn hàng gửi khách sau khi nhân viên tạo đơn Sapo (mẫu Sapo Social): thẻ hoá đơn của Messenger (Send API, template_type receipt),
// tin chữ tóm tắt cho kênh khác, và tin xác nhận theo mẫu của gian. Chỉ dựng nội dung, không gửi (xem server/order-card-send.ts).
// Thẻ hoá đơn không có khối địa chỉ: Meta đòi đủ phố, thành phố, mã bưu chính mà đơn chỉ có một dòng địa chỉ; địa chỉ nằm trong tin xác nhận.

export interface OrderCardItem {
  title: string;
  sku: string | null;
  variant: string | null;
  qty: number;
  price_vnd: number;
  /** https, host bizweb.dktcdn.net */
  image_url: string | null;
}

/** Dữ liệu thẻ, cũng là thứ lưu ở messages.meta.order_card để khung chat của nhân viên vẽ lại thẻ */
export interface OrderCard {
  order_name: string;
  /** Mã số đơn Sapo: chỉ để giao diện nhân viên dựng nút "Xem đơn trên Sapo"; KHÔNG đưa vào thẻ hay tin gửi khách (receiptPayload, summaryText chọn từng trường) */
  sapo_order_id?: string | null;
  customer_name: string;
  items: OrderCardItem[];
  subtotal_vnd: number;
  shipping_vnd: number;
  discount_vnd: number;
  /** Tổng Sapo tính khi tạo đơn (không tự cộng lại khi Sapo có số) */
  total_vnd: number;
}

export const RECEIPT_PAYMENT_METHOD = 'Thanh toán khi nhận hàng';
const MAX_ELEMENTS = 100;
const IMAGE_HOST = 'bizweb.dktcdn.net';

/** 3650000 → "3.650.000đ" */
export const moneyVi = (n: number): string => `${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}đ`;

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function safeImage(u: string | null): string | null {
  if (!u) return null;
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && url.hostname === IMAGE_HOST ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Thân `payload` của tin mẫu hoá đơn Messenger. Số tiền VND không có phần lẻ; giảm giá là số dương ở adjustments (Meta trừ vào tổng). */
export function receiptPayload(card: OrderCard): Record<string, unknown> {
  return {
    template_type: 'receipt',
    recipient_name: clip(card.customer_name || 'Quý khách', 100),
    order_number: clip(card.order_name, 40),
    currency: 'VND',
    payment_method: RECEIPT_PAYMENT_METHOD,
    elements: card.items.slice(0, MAX_ELEMENTS).map((i) => {
      const sub = [i.sku ? `SKU: ${i.sku}` : '', i.variant ?? ''].filter(Boolean).join(' | ');
      const img = safeImage(i.image_url);
      return { title: clip(i.title, 80), ...(sub ? { subtitle: clip(sub, 80) } : {}), quantity: i.qty, price: Math.round(i.price_vnd), currency: 'VND', ...(img ? { image_url: img } : {}) };
    }),
    summary: { subtotal: Math.round(card.subtotal_vnd), ...(card.shipping_vnd > 0 ? { shipping_cost: Math.round(card.shipping_vnd) } : {}), total_cost: Math.round(card.total_vnd) },
    ...(card.discount_vnd > 0 ? { adjustments: [{ name: 'Giảm giá', amount: Math.round(card.discount_vnd) }] } : {}),
  };
}

/** Tin chữ tóm tắt đơn cho kênh không có thẻ hoá đơn (Instagram, Zalo, kênh qua cầu nối) */
export function summaryText(card: OrderCard): string {
  const lines = [`Đơn hàng ${card.order_name}`];
  for (const i of card.items) lines.push(`- ${i.title}${i.variant && !i.title.includes(i.variant) ? ` (${i.variant})` : ''} × ${i.qty}: ${moneyVi(i.price_vnd * i.qty)}`);
  if (card.discount_vnd > 0) lines.push(`Giảm giá: -${moneyVi(card.discount_vnd)}`);
  if (card.shipping_vnd > 0) lines.push(`Phí giao hàng: ${moneyVi(card.shipping_vnd)}`);
  lines.push(`Tổng cộng: ${moneyVi(card.total_vnd)}`);
  return lines.join('\n');
}

/** Mẫu tin xác nhận mặc định khi gian chưa đặt (bỏ câu "Giao đến" khi đơn không có địa chỉ) */
export const defaultConfirmText = (hasAddress: boolean): string =>
  `{ten_shop} gửi anh/chị {ten} đơn hàng {ma_don}, tổng {tong_tien}.${hasAddress ? ' Giao đến: {dia_chi}.' : ''} Anh/chị kiểm tra lại thông tin và xác nhận giúp shop nhé!`;

export const CONFIRM_PLACEHOLDERS = ['{ten}', '{ma_don}', '{tong_tien}', '{dia_chi}', '{ten_shop}', '{ten_gian}'] as const;

/** Điền chỗ {ten} {ma_don} {tong_tien} {dia_chi} {ten_shop} (tên cửa hàng trên Sapo) {ten_gian} (tên gian trong botHub); chỗ điền lạ giữ nguyên chữ */
export function fillTemplate(tpl: string, v: { ten: string; ma_don: string; tong_tien: string; dia_chi: string; ten_shop: string; ten_gian: string }): string {
  return tpl.replace(/\{(ten|ma_don|tong_tien|dia_chi|ten_shop|ten_gian)\}/g, (_m, k: keyof typeof v) => v[k]);
}
