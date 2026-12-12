// Xoá dữ liệu một khách theo yêu cầu (khách gửi email theo trang /data-deletion, Quản trị bấm "Xoá dữ liệu khách").
// Tìm mọi hội thoại của khách: cùng mã khách trên nền tảng (customer_external_id) và cùng nền tảng (pages.platform), ở mọi gian;
// khách không có mã thì chỉ hội thoại đang mở. Xoá trong một giao dịch: hội thoại (kéo theo tin, tệp đính kèm, ghi chú, thẻ, người nhận
// tin hàng loạt, dấu page đã thích bình luận…), lượt bot, sự kiện webhook, việc luật bình luận, nhắn riêng, bảng ghép hội thoại kênh cũ (channel_conv_map); bỏ câu trích trong mẫu chấm điểm.
// Tệp nhân viên gửi trên đĩa được job dọn tệp mồ côi xoá ở lượt sau. Hàm chỉ trả số đếm và mã, không trả nội dung.
import { withTx } from '../db/index.js';

export interface CustomerEraseResult {
  conversationIds: number[];
  pageIds: number[];
  messages: number;
  turns: number;
  events: number;
  commentRuleActions: number;
  privateReplies: number;
  broadcastRecipients: number;
  convMaps: number;
  scoreSamples: number;
  orderCards: number;
  syncedOrders: number;
}

/** Trả null khi không thấy hội thoại. */
/** userId: Quản trị bấm xoá. Nhật ký ghi trong cùng giao dịch, nên không có chuyện dữ liệu đã xoá mà thiếu dòng nhật ký. */
export async function eraseCustomerData(conversationId: number, userId: number | null = null): Promise<CustomerEraseResult | null> {
  return withTx(async (cx) => {
    const rows = async <T>(sql: string, params: unknown[]): Promise<T[]> => (await cx.query(sql, params)).rows as T[];
    const count = async (sql: string, params: unknown[]): Promise<number> => (await cx.query(sql, params)).rowCount ?? 0;

    const target = (await rows<{ customer_external_id: string | null; platform: string }>(
      'SELECT c.customer_external_id, p.platform FROM conversations c JOIN pages p ON p.id = c.page_id WHERE c.id = $1',
      [conversationId],
    ))[0];
    if (!target) return null;
    const cust = target.customer_external_id || null;
    const convs = await rows<{ id: string; page_id: string; external_id: string; pancake_page_id: string }>(
      `SELECT c.id, c.page_id, c.external_id, p.pancake_page_id FROM conversations c JOIN pages p ON p.id = c.page_id
       WHERE c.id = $1 OR ($2::text IS NOT NULL AND c.customer_external_id = $2 AND p.platform = $3)
       ORDER BY c.id FOR UPDATE OF c`,
      [conversationId, cust, target.platform],
    );
    const ids = convs.map((r) => Number(r.id));
    const convPages = convs.map((r) => Number(r.page_id));
    const pageIds = [...new Set(convPages)];
    const exts = convs.map((r) => r.external_id);

    const actions = await rows<{ comment_id: string }>(
      `DELETE FROM comment_rule_actions WHERE conversation_id = ANY($1::bigint[]) OR ($2::text IS NOT NULL AND customer_id = $2 AND page_id = ANY($3::bigint[]))
       RETURNING comment_id`,
      [ids, cust, pageIds],
    );
    // Nhắn riêng của luật và nhắn riêng bằng tay (bình luận của khách trong các hội thoại này; dòng có mã khách trên Messenger/Instagram)
    const privateReplies = await count(
      `DELETE FROM private_replies WHERE page_id = ANY($2::bigint[]) AND (comment_id = ANY($1::text[])
         OR comment_id IN (SELECT m.external_id FROM messages m WHERE m.conversation_id = ANY($3::bigint[]) AND m.sender = 'customer' AND m.external_id IS NOT NULL))`,
      [actions.map((a) => a.comment_id), pageIds, ids],
    );
    // Hộp thư ghi turns.conversation_id = mã hội thoại trong bot (String(conv.id)); lượt cũ (thời nhận tin qua Pancake) ghi mã hội thoại của nền tảng
    const turns = await count(
      `DELETE FROM turns t USING unnest($1::bigint[], $2::text[], $3::text[]) AS x(page_id, ext, cid)
       WHERE t.page_id = x.page_id AND (t.conversation_id = x.cid OR t.conversation_id = x.ext)`,
      [convPages, exts, ids.map(String)],
    );
    // Thẻ đơn hàng khách gửi (đệm từ sàn) có thể chứa thông tin người mua: xoá theo mã đơn xuất hiện trong tin của khách
    const orderCards = await count(
      `DELETE FROM bridge_cards b USING (
         SELECT DISTINCT p.channel_kind, p.external_id, m.meta->>'order_id' AS oid
         FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id
         WHERE m.conversation_id = ANY($1::bigint[]) AND m.meta->>'order_id' IS NOT NULL) o
       WHERE b.kind = 'order' AND b.card_id = o.oid AND b.account = o.external_id`,
      [ids],
    );
    const events = await count(
      `DELETE FROM events e USING unnest($1::text[], $2::text[]) AS x(pp, ext)
       WHERE e.pancake_page_id = x.pp AND (e.payload->>'conversationId' = x.ext OR e.payload #>> '{data,conversation,id}' = x.ext
         OR ($3::text IS NOT NULL AND e.payload->>'customerId' = $3))`,
      [convs.map((r) => r.pancake_page_id), exts, cust],
    );
    const broadcastRecipients = await count(
      'DELETE FROM broadcast_recipients WHERE conversation_id = ANY($1::bigint[]) OR ($2::text IS NOT NULL AND customer_key = $2 AND page_id = ANY($3::bigint[]))',
      [ids, cust, pageIds],
    );
    const convMaps = await count(
      `DELETE FROM channel_conv_map WHERE page_id = ANY($1::bigint[])
         AND (conversation_id = ANY($2::text[]) OR ($3::text IS NOT NULL AND (external_key = 'inbox:' || $3 OR right(external_key, length($3) + 1) = ':' || $3)))`,
      [pageIds, exts, cust],
    );
    // Mẫu chấm điểm nhân viên giữ câu trích của hội thoại: bỏ phần kết quả (câu trích), giữ số đã tính
    const scoreSamples = await count(
      `UPDATE cs_scores s SET detail = jsonb_set(s.detail, '{mau}', (
         SELECT COALESCE(jsonb_agg(CASE WHEN COALESCE(x->>'conv', x->>'conversation_id') = ANY($1::text[]) THEN x || '{"result": null}'::jsonb ELSE x END ORDER BY t.ord), '[]'::jsonb)
         FROM jsonb_array_elements(s.detail->'mau') WITH ORDINALITY AS t(x, ord)))
       WHERE jsonb_typeof(s.detail->'mau') = 'array'
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.detail->'mau') y WHERE COALESCE(y->>'conv', y->>'conversation_id') = ANY($1::text[]))`,
      [ids.map(String)],
    );
    // Đơn Sapo đã đồng bộ của các hội thoại này (không có thông tin cá nhân nhưng là dấu vết mua hàng của khách)
    const syncedOrders = await count('DELETE FROM conversation_sapo_orders WHERE conversation_id = ANY($1::bigint[])', [ids]);
    // Chỉ mục đơn Sapo Social của đúng khách này (theo mã Page và mã khách theo Page), để đơn cũ không tự nối lại
    await count(
      `DELETE FROM sapo_social_orders s USING conversations c JOIN pages p ON p.id = c.page_id
       WHERE c.id = ANY($1::bigint[]) AND c.customer_external_id IS NOT NULL AND s.page_external_id = p.external_id AND s.psid = c.customer_external_id`,
      [ids],
    );
    const messages = Number((await rows<{ n: number }>('SELECT count(*)::int AS n FROM messages WHERE conversation_id = ANY($1::bigint[])', [ids]))[0]?.n ?? 0);
    await cx.query('DELETE FROM conversations WHERE id = ANY($1::bigint[])', [ids]);
    const result = { conversationIds: ids, pageIds, messages, turns, events, commentRuleActions: actions.length, privateReplies, broadcastRecipients, convMaps, scoreSamples, orderCards, syncedOrders };
    const { conversationIds, pageIds: pages, ...counts } = result;
    await cx.query(
      'INSERT INTO audit_log (user_id, action, entity, entity_id, before, after) VALUES ($1,$2,$3,$4,NULL,$5)',
      [userId, 'CUSTOMER_DATA_ERASE', 'conversation', String(conversationId), JSON.stringify({ conversation_ids: conversationIds, page_ids: pages, counts })],
    );
    return result;
  });
}
