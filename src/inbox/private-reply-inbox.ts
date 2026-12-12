// Sau khi nhắn riêng cho người bình luận (bấm tay hay theo luật), Meta trả mã khách trên Messenger/Instagram. Tin nhắn riêng nằm ở hộp thư
// của khách, nên hội thoại hộp thư m:<mã khách> phải mở ra như một hội thoại thường: có tên, ảnh của khách (lấy từ hội thoại bình luận)
// và có chính tin vừa gửi. Trước đây hội thoại này do tin dội về tạo ra nên trống tên và trống nội dung.
// Hội thoại mới chưa có tin khách thì để "đã xong": không nằm trong việc cần xử lý, khách trả lời thì mở lại vào Chờ nhân viên.
import { one, query } from '../db/index.js';

export interface PrivateReplyLink {
  pageId: number;
  /** Hội thoại bình luận chứa bình luận vừa được nhắn riêng */
  commentConversationId: number;
  /** Mã khách trên Messenger/Instagram do Meta trả */
  recipientId: string;
  /** Mã tin Meta trả (null khi Meta không trả) */
  externalId: string | null;
  text: string;
  sender: 'staff' | 'bot';
  staffUserId: number | null;
}

const FRESH = "conversations.status = 'bot' AND conversations.last_customer_at IS NULL AND conversations.assignee_user_id IS NULL";

/** Tạo hoặc bổ sung hội thoại hộp thư của người được nhắn riêng và chép tin nhắn riêng vào đó. Trả id hội thoại hộp thư. Gọi lặp không ghi trùng. */
export async function linkPrivateReplyInbox(a: PrivateReplyLink): Promise<number | null> {
  const conv = await one<{ id: number }>(
    `INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, customer_avatar_url, customer_avatar_at, status, closed_from)
     SELECT $1, $2, 'inbox', $3, cc.customer_name, cc.customer_avatar_url, cc.customer_avatar_at, 'closed', 'staff' FROM conversations cc WHERE cc.id = $4 AND cc.page_id = $1
     ON CONFLICT (page_id, external_id) DO UPDATE SET
       customer_name = COALESCE(conversations.customer_name, EXCLUDED.customer_name),
       customer_external_id = COALESCE(conversations.customer_external_id, EXCLUDED.customer_external_id),
       customer_avatar_url = COALESCE(conversations.customer_avatar_url, EXCLUDED.customer_avatar_url),
       customer_avatar_at = COALESCE(conversations.customer_avatar_at, EXCLUDED.customer_avatar_at),
       closed_from = CASE WHEN ${FRESH} THEN 'staff' ELSE conversations.closed_from END,
       status = CASE WHEN ${FRESH} THEN 'closed' ELSE conversations.status END,
       updated_at = now()
     RETURNING id`,
    [a.pageId, `m:${a.recipientId}`, a.recipientId, a.commentConversationId],
  );
  if (!conv) return null;
  const convId = Number(conv.id);
  const meta = JSON.stringify({ message_type: 'private_reply' });
  const inserted = a.externalId
    ? await query(
      `INSERT INTO messages (conversation_id, external_id, sender, staff_user_id, text, meta, at, send_status) VALUES ($1,$2,$3,$4,$5,$6::jsonb, now(), 'sent')
       ON CONFLICT (conversation_id, external_id) WHERE external_id IS NOT NULL DO NOTHING RETURNING id`,
      [convId, a.externalId, a.sender, a.staffUserId, a.text, meta],
    )
    : await query(
      `INSERT INTO messages (conversation_id, sender, staff_user_id, text, meta, at, send_status)
       SELECT $1,$2,$3,$4,$5::jsonb, now(), 'sent'
       WHERE NOT EXISTS (SELECT 1 FROM messages o WHERE o.conversation_id=$1 AND o.text=$4 AND o.meta->>'message_type' = 'private_reply' AND o.at > now() - interval '5 minutes') RETURNING id`,
      [convId, a.sender, a.staffUserId, a.text, meta],
    );
  if (inserted.length) {
    await query(
      `UPDATE conversations SET last_message_at = GREATEST(COALESCE(last_message_at, now()), now()),
         last_preview = CASE WHEN last_message_at IS NULL OR last_message_at <= now() THEN left($2, 140) ELSE last_preview END WHERE id=$1`,
      [convId, a.text],
    );
  }
  return convId;
}
