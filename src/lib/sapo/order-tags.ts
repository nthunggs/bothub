// Đọc đơn Sapo thô thành dạng đồng bộ cho hội thoại: mã khách theo Page (PSID) và mã page từ thẻ của Sapo Social (Chat OmniAI), số điện thoại
// đã chuẩn hoá để khớp hội thoại, và các trường lưu vào conversation_sapo_orders (không có tên, số điện thoại, địa chỉ).
import { normalizeVnPhone } from './client.js';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);

/** Mã khách theo Page từ thẻ đơn Sapo (Chat OmniAI): channel_user_id_<PSID> */
export const psidOfTags = (tags: string): string | null => /channel_user_id_(\d+)/.exec(tags)?.[1] ?? null;
/** Mã page Facebook từ thẻ đơn Sapo: page_id_<mã> */
export const pageIdOfTags = (tags: string): string | null => /page_id_(\d+)/.exec(tags)?.[1] ?? null;

export interface SyncedOrder {
  id: string;
  name: string;
  created_on: string;
  total_vnd: number;
  status: 'open' | 'closed' | 'cancelled';
  cancelled: boolean;
  financial_status: string | null;
  fulfillment_status: string | null;
  location_id: string | null;
  /**
   * Dòng hàng (tối đa 20). variant_id, live_qty, net_vnd phục vụ việc nhận ra sản phẩm được thêm vào đơn sau khi tạo:
   * live_qty = số lượng hiện còn trên đơn (0 khi dòng đã bị bỏ), net_vnd = tiền hàng hiện còn của dòng sau giảm giá dòng
   * và phần giảm giá cả đơn chia theo tỉ lệ (không gồm phí giao hàng).
   */
  items: { title: string; qty: number; variant_id?: string; live_qty?: number; net_vnd?: number }[];
  psid: string | null;
  page_tag: string | null;
  /** Số điện thoại Việt Nam chuẩn hoá có trên đơn (chỉ để khớp, không lưu) */
  phones: string[];
}

const idStr = (v: unknown): string | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? String(v) : typeof v === 'string' && /^\d{1,18}$/.test(v) ? v : null);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Dòng hàng của đơn Sapo: tên và số lượng lúc đặt (như trước), kèm mã biến thể, số lượng hiện còn và tiền hàng hiện còn của dòng */
function orderItems(o: Rec): SyncedOrder['items'] {
  const lines = (Array.isArray(o.line_items) ? o.line_items : []).filter(isRec).slice(0, 20).map((l) => {
    const qty = Math.max(1, Math.trunc(num(l.quantity) ?? 1));
    // Dòng bị bỏ khi sửa đơn: Sapo giữ lại dòng với deleted = true hoặc current_quantity = 0
    const live = l.deleted === true ? 0 : Math.max(0, Math.trunc(num(l.current_quantity) ?? qty));
    const unit = num(l.discounted_unit_price) ?? Math.max(0, (num(l.price) ?? 0) - (num(l.total_discount) ?? 0) / qty);
    return { title: text(l.name ?? l.title, 160), qty, variant_id: idStr(l.variant_id), live, net: Math.max(0, Math.round(unit * live)) };
  });
  const sum = lines.reduce((t, l) => t + l.net, 0);
  const cart = Math.max(0, num(o.current_cart_discount_amount) ?? num(o.cart_discount_amount) ?? 0);
  return lines.map((l) => ({
    title: l.title, qty: l.qty,
    ...(l.variant_id ? { variant_id: l.variant_id, live_qty: l.live, net_vnd: Math.max(0, l.net - (sum > 0 ? Math.round((cart * l.net) / sum) : 0)) } : {}),
  }));
}

/**
 * Đơn Sapo thô → SyncedOrder; null khi thiếu mã đơn hoặc ngày tạo. bucket: trạng thái của danh sách đã hỏi (open, closed, cancelled);
 * bỏ trống (đọc theo mã) thì theo trường status của đơn.
 */
export function toSyncedOrder(o: unknown, bucket?: 'open' | 'closed' | 'cancelled'): SyncedOrder | null {
  if (!isRec(o)) return null;
  const id = idStr(o.id);
  const created = typeof o.created_on === 'string' ? Date.parse(o.created_on) : NaN;
  if (!id || !Number.isFinite(created)) return null;
  const raw = bucket ?? (o.status === 'closed' ? 'closed' : o.status === 'cancelled' ? 'cancelled' : 'open');
  const cancelled = raw === 'cancelled' || !!o.cancelled_on;
  const tags = typeof o.tags === 'string' ? o.tags : Array.isArray(o.tags) ? o.tags.join(',') : '';
  const phoneSources = [o.phone, isRec(o.customer) ? o.customer.phone : null, isRec(o.shipping_address) ? o.shipping_address.phone : null, isRec(o.billing_address) ? o.billing_address.phone : null];
  const phones = [...new Set(phoneSources.map((p) => normalizeVnPhone(typeof p === 'string' ? p : null)).filter((p): p is string => p !== null))];
  const total = Number(o.total_price);
  return {
    id, name: text(o.name, 40) || `#${id}`, created_on: new Date(created).toISOString(), total_vnd: Number.isFinite(total) ? Math.round(total) : 0,
    status: cancelled ? 'cancelled' : raw === 'closed' ? 'closed' : 'open', cancelled,
    financial_status: text(o.financial_status, 30) || null, fulfillment_status: text(o.fulfillment_status, 30) || null, location_id: idStr(o.location_id),
    items: orderItems(o),
    psid: psidOfTags(tags), page_tag: pageIdOfTags(tags), phones,
  };
}
