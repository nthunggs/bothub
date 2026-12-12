// Danh thiếp khách gửi qua Zalo OA (meta.message_type = 'business_card'): cầu nối gửi tên ở phần chữ của tin và số điện thoại ở meta.card_phone.
// Danh thiếp có thể là của người khác (khách chuyển số người nhận hàng), nên chỉ hiện và đưa cho bot đọc, không tự ghi làm số của khách.
import { normalizeVnPhone } from '../lib/sapo/client.js';

export const CONTACT_CARD_KIND = 'business_card';

/** Số trên danh thiếp về dạng 0xxxxxxxxx khi là số Việt Nam hợp lệ; số nước ngoài giữ nguyên chữ số; không có thì null. */
export function contactCardPhone(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^\+?\d{8,15}$/.test(raw.trim())) return null;
  return normalizeVnPhone(raw) ?? raw.trim();
}

/** Câu mô tả danh thiếp đưa cho bot thay cho phần chữ của tin (tin danh thiếp chỉ có tên). */
export function contactCardText(name: string | null | undefined, phone: unknown): string {
  const p = contactCardPhone(phone);
  const who = name?.trim() ? `tên ${name.trim().slice(0, 80)}` : 'không rõ tên';
  return `[Khách gửi danh thiếp Zalo: ${who}, ${p ? `số điện thoại ${p}` : 'không kèm số điện thoại'}]`;
}
