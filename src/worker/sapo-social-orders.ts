// Chỉ mục đơn Sapo Social (bảng sapo_social_orders) và việc nối đơn cũ vào hội thoại.
// Khách từng đặt qua Sapo Social nhắn vào botHub: mã Page và mã khách theo Page của hội thoại trùng với hai thẻ trên đơn, nên botHub nối được
// các đơn cũ vào hội thoại (số đơn, lịch sử mua) và điền số điện thoại để màn tạo đơn nhận ra khách cũ trên Sapo.
// Bảng chỉ mục không lưu tên, số điện thoại, địa chỉ; số điện thoại đọc từ Sapo đúng lúc nối và chỉ ghi vào hội thoại đó.
import { query } from '../db/index.js';
import { fillPhones } from '../inbox/customer-phone.js';
import type { SapoClient } from '../lib/sapo/client.js';
import { toSyncedOrder, type SyncedOrder } from '../lib/sapo/order-tags.js';

const BATCH = 500;
/** Mỗi lượt nối chỉ hỏi Sapo số điện thoại cho tối đa chừng này hội thoại (mỗi hội thoại một lệnh đọc đơn) */
export const LINK_PHONE_MAX = 20;

/** Ghi các đơn có đủ thẻ mã Page và mã khách vào chỉ mục (ghi đè theo mã đơn nên đổi trạng thái, huỷ đều được cập nhật). Trả số đơn đã ghi. */
export async function upsertSocialOrders(store: string, orders: SyncedOrder[]): Promise<number> {
  const social = orders.filter((o) => o.psid && o.page_tag);
  for (let i = 0; i < social.length; i += BATCH) {
    const part = social.slice(i, i + BATCH);
    await query(
      `INSERT INTO sapo_social_orders (store, sapo_order_id, page_external_id, psid, name, created_on, total_vnd, status, cancelled, financial_status, fulfillment_status, location_id, items, synced_at)
       SELECT $1, x.oid, x.page, x.psid, x.name, x.created, x.total, x.status, x.cancelled, x.fin, x.ful, x.loc, x.items::jsonb, now()
       FROM unnest($2::bigint[], $3::text[], $4::text[], $5::text[], $6::timestamptz[], $7::bigint[], $8::text[], $9::boolean[], $10::text[], $11::text[], $12::bigint[], $13::text[])
         AS x(oid, page, psid, name, created, total, status, cancelled, fin, ful, loc, items)
       ON CONFLICT (store, sapo_order_id) DO UPDATE SET page_external_id = EXCLUDED.page_external_id, psid = EXCLUDED.psid, name = EXCLUDED.name, created_on = EXCLUDED.created_on,
         total_vnd = EXCLUDED.total_vnd, status = EXCLUDED.status, cancelled = EXCLUDED.cancelled, financial_status = EXCLUDED.financial_status,
         fulfillment_status = EXCLUDED.fulfillment_status, location_id = EXCLUDED.location_id, items = EXCLUDED.items, synced_at = now()`,
      [
        store, part.map((o) => o.id), part.map((o) => o.page_tag), part.map((o) => o.psid), part.map((o) => o.name), part.map((o) => o.created_on), part.map((o) => o.total_vnd),
        part.map((o) => o.status), part.map((o) => o.cancelled), part.map((o) => o.financial_status), part.map((o) => o.fulfillment_status), part.map((o) => o.location_id),
        part.map((o) => JSON.stringify(o.items)),
      ],
    );
  }
  return social.length;
}

export interface LinkResult { linked: number; conversations: number; phones: number }

/**
 * Nối đơn trong chỉ mục với hội thoại có cùng mã Page và mã khách mà chưa nối (khách cũ vừa nhắn lần đầu, hoặc đơn cũ vừa kéo về).
 * Hội thoại mới nối mà chưa có số điện thoại: đọc đơn mới nhất chưa huỷ từ Sapo, đơn có đúng một số hợp lệ thì điền (không ghi đè số đang có).
 */
export async function linkSocialOrders(store: string, botIds: number[], client: Pick<SapoClient, 'getOrder'>): Promise<LinkResult> {
  const rows = await query<{ conv: string; order_id: string; created_on: Date; cancelled: boolean }>(
    `INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, total_vnd, status, cancelled, financial_status, fulfillment_status, location_id, items, matched_by, synced_at)
     SELECT c.id, o.sapo_order_id, o.name, o.created_on, o.total_vnd, o.status, o.cancelled, o.financial_status, o.fulfillment_status, o.location_id, o.items, 'psid', now()
     FROM sapo_social_orders o
     JOIN pages p ON p.external_id = o.page_external_id AND p.bot_id = ANY($2::bigint[])
     JOIN conversations c ON c.page_id = p.id AND c.customer_external_id = o.psid
     WHERE o.store = $1 AND NOT EXISTS (SELECT 1 FROM conversation_sapo_orders x WHERE x.conversation_id = c.id AND x.sapo_order_id = o.sapo_order_id)
     ON CONFLICT (conversation_id, sapo_order_id) DO NOTHING
     RETURNING conversation_id::text AS conv, sapo_order_id::text AS order_id, created_on, cancelled`,
    [store, botIds],
  );
  if (!rows.length) return { linked: 0, conversations: 0, phones: 0 };
  const convIds = [...new Set(rows.map((r) => Number(r.conv)))];
  const noPhone = await query<{ id: string }>("SELECT id::text FROM conversations WHERE id = ANY($1::bigint[]) AND (customer_phone IS NULL OR customer_phone = '') ORDER BY id DESC LIMIT $2", [convIds, LINK_PHONE_MAX]);
  const fills: { conversationId: number; phone: string }[] = [];
  for (const { id } of noPhone) {
    const newest = rows.filter((r) => r.conv === id && !r.cancelled).sort((a, b) => new Date(b.created_on).getTime() - new Date(a.created_on).getTime())[0];
    if (!newest) continue;
    try {
      const o = toSyncedOrder(await client.getOrder(newest.order_id));
      if (o && !o.cancelled && o.phones.length === 1) fills.push({ conversationId: Number(id), phone: o.phones[0]! });
    } catch {
      // Sapo lỗi tạm: đơn đã nối, số điện thoại để lượt đồng bộ sau hoặc nhân viên nhập
    }
  }
  const phones = await fillPhones(fills).catch(() => 0);
  return { linked: rows.length, conversations: convIds.length, phones };
}
