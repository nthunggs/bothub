// Điền số điện thoại cho hội thoại từ đơn Sapo (khách cũ nhắn từ Sapo Social, hoặc số nhân viên nhập khi tạo đơn) để màn tạo đơn và lịch sử mua có số sẵn.
// Chỉ khi hội thoại chưa có số: không bao giờ ghi đè số đang có. Đánh dấu nguồn 'sapo' để lần quét tin nhắn không xoá số này khi tin không có số.
import { query } from '../db/index.js';

/** Điền số cho các hội thoại chưa có số; trả số hội thoại được điền. */
export async function fillPhones(items: { conversationId: number; phone: string }[]): Promise<number> {
  if (!items.length) return 0;
  const rows = await query(
    `UPDATE conversations c SET customer_phone = x.phone, has_phone = true, customer_phone_source = 'sapo', updated_at = now()
     FROM unnest($1::bigint[], $2::text[]) AS x(id, phone)
     WHERE c.id = x.id AND (c.customer_phone IS NULL OR c.customer_phone = '') RETURNING c.id`,
    [items.map((i) => i.conversationId), items.map((i) => i.phone)],
  );
  return rows.length;
}

/** Điền địa chỉ giao hàng của đơn vừa tạo cho hội thoại chưa có địa chỉ (không ghi đè địa chỉ nhân viên đã nhập). */
export async function fillAddress(conversationId: number, address: string | null | undefined): Promise<boolean> {
  const a = (address ?? '').trim().slice(0, 300);
  if (!a) return false;
  const rows = await query("UPDATE conversations SET customer_address = $2, updated_at = now() WHERE id = $1 AND (customer_address IS NULL OR customer_address = '') RETURNING id", [conversationId, a]);
  return rows.length > 0;
}
