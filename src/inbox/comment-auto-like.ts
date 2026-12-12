// "Tự động thích bình luận khi trả lời" (Cài đặt chung): nhân viên trả lời xong một hội thoại bình luận Facebook thì page thích bình luận
// mới nhất của khách. Instagram không có API thích bình luận. Việc phụ: lỗi của Meta không ảnh hưởng tin trả lời đã gửi.
import { metaLikeComment, type CommentActionResult } from '../channels/meta/comment-actions.js';
import { credentialFor } from '../channels/meta/send.js';
import { env } from '../config.js';
import { one, query } from '../db/index.js';
import { canLikeComment, isMetaComment } from './comment-staff.js';

export type LikeFn = (account: string, commentId: string) => Promise<CommentActionResult>;

const defaultLike: LikeFn = (account, commentId) =>
  env().DEMO_MODE ? Promise.resolve({ ok: true, messageId: `demo-${Date.now()}` }) : metaLikeComment(account, commentId, true, { credentialFor });

/**
 * Trả mã bình luận vừa thích; null khi không thích (gian chưa bật, không phải bình luận Facebook, đã thích rồi, hoặc Meta báo lỗi).
 */
export async function autoLikeAfterReply(conv: { id: number; page_id: number; channel_kind: string; platform: string; account: string; external_id: string }, userId: number, like: LikeFn = defaultLike): Promise<string | null> {
  if (!isMetaComment(conv) || !canLikeComment(conv.platform)) return null;
  const on = await one<{ value: unknown }>("SELECT value FROM page_settings WHERE page_id=$1 AND key='auto_like_comment'", [conv.page_id]);
  if (on?.value !== true) return null;
  const last = await one<{ id: number; external_id: string; liked: boolean }>(
    `SELECT m.id, m.external_id, EXISTS (SELECT 1 FROM comment_likes cl WHERE cl.message_id = m.id) AS liked
     FROM messages m WHERE m.conversation_id=$1 AND m.sender='customer' AND m.external_id IS NOT NULL ORDER BY m.at DESC, m.id DESC LIMIT 1`,
    [conv.id],
  );
  if (!last || last.liked) return null;
  const r = await like(conv.account, last.external_id);
  if (!r.ok) return null;
  await query('INSERT INTO comment_likes (message_id, liked_by) VALUES ($1,$2) ON CONFLICT (message_id) DO NOTHING', [last.id, userId]);
  return last.external_id;
}
