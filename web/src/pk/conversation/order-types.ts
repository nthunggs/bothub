// Kiểu dữ liệu và chữ dùng chung của tab đơn (order-panel) và màn tạo đơn (order-builder).
import { vnd } from './money';

export interface Line {
  variant_id: string; title: string; sku?: string | null; price_vnd: number; qty: number;
  /** Giảm giá trên mỗi đơn vị của dòng đơn nháp (nhân viên có quyền giảm giá đặt) và lý do */
  discount_vnd?: number; discount_reason?: string | null;
}

export interface Draft {
  id: number;
  status: 'draft' | 'approved' | 'cancelled' | 'failed';
  source: 'bot' | 'staff';
  customer_name: string | null;
  customer_phone: string | null;
  address: string | null;
  note: string | null;
  /** Kho của đơn (location_id Sapo); đơn bot dựng chưa có kho thì null */
  location_id: string | null;
  discount_vnd: number;
  shipping_fee_vnd: number;
  approving: boolean;
  approve_stale: boolean;
  sapo_order_id: string | null;
  sapo_order_name: string | null;
  /** Địa chỉ xem đơn trên Sapo (máy chủ dựng); null khi chưa có đơn hoặc thiếu cấu hình */
  sapo_order_url: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  last_error: string | null;
  lines: Line[];
  /** Tiền hàng (theo giá đã giảm từng dòng), và số khách phải trả = tiền hàng − giảm giá cả đơn + phí giao hàng */
  total_vnd: number;
  /** Tổng giảm giá của các dòng (mỗi đơn vị × số lượng) */
  line_discount_vnd: number;
  payable_vnd: number;
  /** Dấu phiên bản (dòng hàng, thông tin khách, kho, giảm giá, phí giao), gửi kèm khi Duyệt */
  version: string;
  staff_edited: boolean;
  sapo_total_vnd: number | null;
  total_mismatch: boolean;
  needs_sapo_check: boolean;
  /** Thẻ đơn hàng gửi khách sau khi tạo đơn: sending | sent | failed | skipped (null = chưa có việc gửi, vd đơn tạo từ trước) */
  card_status: 'sending' | 'sent' | 'failed' | 'skipped' | null;
  card_error: string | null;
  card_sent_at: string | null;
}

export type DenyReason = 'no_sapo_account' | 'no_create_right' | 'no_location';
export const DENY_TEXT: Record<DenyReason, string> = {
  no_sapo_account: 'Chưa gắn tài khoản Sapo cho bạn nên chưa tạo đơn được. Nhờ Quản trị gắn ở Cài đặt › Nhân viên.',
  no_create_right: 'Tài khoản Sapo của bạn không có quyền tạo đơn. Nhờ Quản trị kiểm ở Sapo và Cài đặt › Nhân viên.',
  no_location: 'Bạn chưa được phân kho nào để tạo đơn. Nhờ Quản trị chọn kho ở Cài đặt › Nhân viên.',
};

export interface OrderRes {
  /** Người xem tạo được đơn ở gian này (đủ quyền, có kho); locations là các kho được chọn */
  can_create: boolean; deny_reason: DenyReason | null; locations: { id: string; name: string }[]; default_location_id: string | null;
  /** Tài khoản Sapo của người xem có quyền giảm giá */
  can_discount: boolean;
  /** Tên tài khoản Sapo (hoặc tên botHub) của người xem, hiện ở "Nhân viên phụ trách" */
  staff_name: string;
  /** Nền tảng của gian (facebook, instagram, zalo_oa, ...) */
  channel: string;
  enabled: boolean; can_order: boolean; location_set: boolean; max_qty: number; draft: Draft | null; cart: Line[]; proposed_card: { id: string; title: string } | null;
  /** Đơn có thể đã thành đơn Sapo mà chưa ai kiểm (chặn duyệt đơn khác của hội thoại) */
  unchecked: { id: number; status: string }[];
}

export type DiffItem =
  | { kind: 'missing'; variant_id: string; title: string }
  | { kind: 'price'; variant_id: string; title: string; old_price: number; new_price: number }
  | { kind: 'stock'; variant_id: string; title: string; qty: number; stock: number };

export function diffText(d: DiffItem): string {
  if (d.kind === 'missing') return `${d.title}: không còn trên Sapo`;
  if (d.kind === 'price') return `${d.title}: giá ${vnd(d.old_price)} → ${vnd(d.new_price)}`;
  return `${d.title}: đặt ${d.qty}, Sapo còn ${d.stock}`;
}

const CHANNEL: Record<string, string> = {
  facebook: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp', whatsapp_qr: 'WhatsApp QR', zalo_oa: 'Zalo OA', zalo_personal: 'Zalo cá nhân', zalo: 'Zalo',
};
export const channelLabel = (platform: string): string => CHANNEL[platform] ?? platform;
