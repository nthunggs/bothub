// Trạng thái đơn Sapo cho công cụ tra_trang_thai_don của bot (duyệt 03/12/2026 23:46): chỉ nói trạng thái và mã vận đơn,
// không đọc lại địa chỉ, số tiền, sản phẩm, tên hay số điện thoại khách. Các hàm ở đây thuần (không gọi mạng) để test từng luật.
// Trường đơn đo trên cửa hàng thật: confirmed_on, delivered_on, completed_on, cancelled_on, status open|closed|cancelled,
// fulfillment_status; fulfillments[]: status, shipment_status (delivered…), tracking_company, tracking_number(s), tracking_url(s),
// packed_on, packed_status, shipment_created_on, handed_over_at, delivered_on, expected_delivery_date.
import { normalizeVnPhone } from './client.js';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const day = (v: unknown): string | null => {
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
};

/** Mã đơn khách gõ: "SON357244", "#357244", "357244", "son 357244" → tiền tố chữ (có thể rỗng) và phần số. Sai dạng thì null. */
export function normalizeOrderCode(raw: string | null | undefined): { prefix: string; digits: string } | null {
  if (!raw) return null;
  const s = raw.normalize('NFC').toUpperCase().replace(/[\s.\-_]/g, '').replace(/^#/, '');
  const m = s.match(/^([A-Z]{0,6})(\d{3,12})$/);
  return m ? { prefix: m[1]!, digits: m[2]! } : null;
}

/** Chuỗi dùng cho tham số name khi hỏi Sapo (có tiền tố thì giữ, không thì chỉ phần số). */
export const orderCodeQuery = (c: { prefix: string; digits: string }): string => `${c.prefix}${c.digits}`;

/**
 * Đơn có đúng mã khách đưa không (so khớp chặt, vì Sapo có thể bỏ qua bộ lọc name và trả đơn bất kỳ):
 * phần số phải bằng phần số của name hoặc bằng order_number; khách có gõ tiền tố thì tiền tố của name phải trùng.
 */
export function orderMatchesCode(order: Rec, code: { prefix: string; digits: string }): boolean {
  const name = normalizeOrderCode(typeof order.name === 'string' ? order.name : null);
  const num = typeof order.order_number === 'number' || typeof order.order_number === 'string' ? String(order.order_number) : null;
  if (name) {
    if (name.digits !== code.digits) return false;
    return !code.prefix || name.prefix === code.prefix;
  }
  return !code.prefix && num === code.digits;
}

/** Mọi số điện thoại gắn với đơn (đã chuẩn hoá): đơn, địa chỉ giao, địa chỉ thanh toán, khách, địa chỉ mặc định của khách. */
export function orderPhones(order: Rec): Set<string> {
  const c = isRec(order.customer) ? order.customer : {};
  const raw = [
    order.phone,
    isRec(order.shipping_address) ? order.shipping_address.phone : null,
    isRec(order.billing_address) ? order.billing_address.phone : null,
    c.phone,
    isRec(c.default_address) ? c.default_address.phone : null,
  ];
  const out = new Set<string>();
  for (const p of raw) {
    const n = normalizeVnPhone(typeof p === 'string' ? p : null);
    if (n) out.add(n);
  }
  return out;
}

/** Bản AI được thấy: chỉ mã đơn, giai đoạn, ngày của giai đoạn, đơn vị vận chuyển, mã vận đơn, link tra (https), ngày giao dự kiến. */
export interface OrderStatusView {
  ma_don: string;
  trang_thai: string;
  ngay_trang_thai: string | null;
  don_vi_van_chuyen: string | null;
  ma_van_don: string | null;
  link_van_don: string | null;
  ngay_giao_du_kien: string | null;
}

const httpsUrl = (v: unknown): string | null => {
  const s = str(v);
  if (!s || s.length > 500) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
};
const first = (one: unknown, many: unknown): unknown => one ?? (Array.isArray(many) ? many.find((x) => typeof x === 'string' && x.trim()) : null);

/** Giai đoạn đơn theo thứ tự ưu tiên đã chốt: Đã huỷ → Đã giao → Đang giao → Đã đóng gói → Đã xác nhận → Đặt hàng. */
export function orderStatusView(order: Rec): OrderStatusView {
  // Bỏ phiếu giao đã huỷ; phiếu sau cùng là phiếu đang dùng
  const fs = (Array.isArray(order.fulfillments) ? order.fulfillments : []).filter(isRec).filter((f) => !/cancel/i.test(String(f.status ?? '')));
  const tracking = (f: Rec): string | null => str(first(f.tracking_number, f.tracking_numbers));
  const delivered = fs.filter((f) => f.shipment_status === 'delivered' || !!day(f.delivered_on));
  const shipping = fs.filter((f) => tracking(f) || day(f.shipment_created_on) || day(f.handed_over_at));
  const packed = fs.filter((f) => day(f.packed_on) || f.packed_status === 'packed');
  const name = str(order.name) ?? (order.order_number !== undefined ? `#${String(order.order_number)}` : 'Đơn hàng');

  let stage: string;
  let at: string | null;
  let f: Rec | undefined;
  if (day(order.cancelled_on) || order.status === 'cancelled') {
    stage = 'Đã huỷ';
    at = day(order.cancelled_on);
  } else if (day(order.delivered_on) || delivered.length) {
    f = delivered.at(-1) ?? shipping.at(-1);
    stage = 'Đã giao';
    at = day(order.delivered_on) ?? (f ? day(f.delivered_on) : null);
  } else if (shipping.length) {
    f = shipping.at(-1);
    stage = 'Đang giao';
    at = f ? day(f.handed_over_at) ?? day(f.shipment_created_on) : null;
  } else if (packed.length) {
    f = packed.at(-1);
    stage = 'Đã đóng gói, chờ giao';
    at = f ? day(f.packed_on) : null;
  } else if (day(order.confirmed_on)) {
    stage = 'Đã xác nhận, đang chuẩn bị hàng';
    at = day(order.confirmed_on);
  } else {
    stage = 'Đặt hàng (chờ xác nhận)';
    at = day(order.created_on) ?? day(order.created_at);
  }
  // Đã huỷ thì không nói mã vận đơn
  const ff = stage === 'Đã huỷ' ? undefined : f ?? fs.at(-1);
  return {
    ma_don: name.slice(0, 40),
    trang_thai: stage,
    ngay_trang_thai: at,
    don_vi_van_chuyen: ff ? str(ff.tracking_company)?.slice(0, 80) ?? null : null,
    ma_van_don: ff ? tracking(ff)?.slice(0, 60) ?? null : null,
    link_van_don: ff ? httpsUrl(first(ff.tracking_url, ff.tracking_urls)) : null,
    ngay_giao_du_kien: ff ? day(ff.expected_delivery_date) : null,
  };
}
