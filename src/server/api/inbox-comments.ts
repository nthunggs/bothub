// Nút trên từng bình luận khách trong hội thoại bình luận Facebook, Instagram (như Pancake), gắn ở /api/inbox:
// - Thích / bỏ thích bình luận nhân danh page (chỉ Facebook): POST | DELETE /conversations/:id/comments/:commentId/like
// - Nhắn riêng người bình luận: POST /conversations/:id/comments/:commentId/private-reply
// Quyền như trả lời trong hội thoại đó (ngoài phạm vi gian thì 404, người khác đang giữ thì 409). Mã bình luận phải là bình luận của khách
// nằm trong chính hội thoại này, không nhận mã bình luận lạ. Nhắn riêng dùng chung bảng private_replies với luật bình luận nên một bình luận
// chỉ được nhắn riêng một lần dù bấm tay hay luật tự chạy; tin hiện trong khung chat bình luận như tin nhắn riêng của luật, tin dội về
// từ Messenger/Instagram được nhận ra qua outgoing_message_ids. Nhật ký chỉ ghi mã và độ dài chữ, không ghi nội dung.
// Gian tích "Trả lời bình luận khi nhắn riêng" (Cài đặt): nhắn riêng xong thì page trả lời công khai bình luận đó theo mẫu của gian.
import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { metaDeleteComment, metaLikeComment, metaPrivateReply, type CommentActionResult } from '../../channels/meta/comment-actions.js';
import { defaultHideApi, recordHide } from '../../inbox/comment-hide.js';
import { credentialFor } from '../../channels/meta/send.js';
import { env } from '../../config.js';
import { one, query } from '../../db/index.js';
import { ALREADY_REPLIED, canLikeComment, commentActionNote, isMetaComment, isThreadsRootReply, privateReplyMax, withinPrivateReplyWindow } from '../../inbox/comment-staff.js';
import { replyCommentAfterPrivate } from '../../inbox/private-reply-comment-send.js';
import { linkPrivateReplyInbox } from '../../inbox/private-reply-inbox.js';
import { inboxRepo } from '../../inbox/repo.js';
import { sendErrorNote } from '../../inbox/send.js';
import { applySignature } from '../pk-settings/registry.js';
import { fixTypedForPage } from '../staff-text-fix.js';
import { audit } from '../audit.js';
import type { AppEnv } from '../auth-middleware.js';
import { HttpError, idParam, parseBody } from '../util.js';
import { guard, loadConv, type LoadedConv } from './inbox.js';

export const inboxCommentRoutes = new Hono<AppEnv>();

const COMMENT_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const metaDeps = { credentialFor };
// Bản demo: không gọi Meta, coi như đã làm (giống luật bình luận)
const demoOk = async (): Promise<CommentActionResult> => ({ ok: true, messageId: `demo-${Date.now()}` });

interface LoadedComment {
  conv: LoadedConv;
  commentId: string;
  messageId: number;
  /** Giờ khách bình luận */
  at: Date | string;
}

/**
 * Hội thoại (phạm vi gian, quyền trả lời) và bình luận khách thuộc chính hội thoại đó.
 * `threadsHide`: nút Ẩn còn nhận câu trả lời gốc của hội thoại Threads (Threads chỉ cho ẩn câu trả lời cấp 1 dưới bài của mình).
 */
async function loadComment(c: Context<AppEnv>, threadsHide = false): Promise<LoadedComment> {
  const user = c.get('user');
  const conv = await loadConv(idParam(c), user);
  const commentId = c.req.param('commentId') ?? '';
  if (threadsHide && conv.channel_kind === 'threads') {
    if (!isThreadsRootReply(conv, commentId)) throw new HttpError(400, 'Threads chỉ cho ẩn câu trả lời gốc dưới bài của mình, không ẩn được câu trả lời con hay lần nhắc tên');
  } else if (!isMetaComment(conv)) throw new HttpError(400, 'Chỉ hội thoại bình luận Facebook, Instagram mới thích hay nhắn riêng được bình luận');
  guard(conv, user, 'reply');
  const row = COMMENT_ID_RE.test(commentId)
    ? await one<{ id: number; at: Date | string }>("SELECT id, at FROM messages WHERE conversation_id=$1 AND external_id=$2 AND sender='customer'", [conv.id, commentId])
    : null;
  if (!row) throw new HttpError(404, 'Không thấy bình luận này của khách trong hội thoại');
  return { conv, commentId, messageId: Number(row.id), at: row.at };
}

const likeHandler = (like: boolean) => async (c: Context<AppEnv>): Promise<Response> => {
  const { conv, commentId, messageId } = await loadComment(c);
  if (!canLikeComment(conv.platform)) throw new HttpError(400, 'Instagram không cho page thích bình luận qua botHub');
  const user = c.get('user');
  // Đã đúng trạng thái: không gọi lại Meta (bấm đúp, hai người bấm cùng lúc)
  const liked = (await one('SELECT 1 FROM comment_likes WHERE message_id=$1', [messageId])) !== null;
  if (liked === like) return c.json({ ok: true, liked });
  const r = env().DEMO_MODE ? await demoOk() : await metaLikeComment(conv.account, commentId, like, metaDeps);
  if (r.ok) {
    if (like) await query('INSERT INTO comment_likes (message_id, liked_by) VALUES ($1,$2) ON CONFLICT (message_id) DO NOTHING', [messageId, user.id]);
    else await query('DELETE FROM comment_likes WHERE message_id=$1', [messageId]);
  }
  await audit(user.id, like ? 'COMMENT_LIKE' : 'COMMENT_UNLIKE', 'conversation', conv.id, undefined, { comment_id: commentId, ok: r.ok, ...(r.ok ? {} : { error: r.error }) });
  if (!r.ok) throw new HttpError(r.unknownOutcome ? 409 : 502, commentActionNote(r.error, 'like'));
  return c.json({ ok: true, liked: like });
};

inboxCommentRoutes.post('/conversations/:id/comments/:commentId/like', likeHandler(true));
inboxCommentRoutes.delete('/conversations/:id/comments/:commentId/like', likeHandler(false));

// Nhân viên ẩn / hiện lại một bình luận (Facebook, Instagram). Ẩn: người bình luận và bạn bè họ vẫn thấy, người khác không thấy.
const hideHandler = (hide: boolean) => async (c: Context<AppEnv>): Promise<Response> => {
  const { conv, commentId, messageId } = await loadComment(c, true);
  const user = c.get('user');
  const hidden = (await one('SELECT 1 FROM comment_hides WHERE message_id=$1', [messageId])) !== null;
  if (hidden === hide) return c.json({ ok: true, hidden });
  const r = hide ? await defaultHideApi.hide(conv.platform, conv.account, commentId) : await defaultHideApi.unhide(conv.platform, conv.account, commentId);
  if (r.ok) {
    if (hide) await recordHide(messageId, conv.page_id, commentId, 'manual', null);
    else await query('DELETE FROM comment_hides WHERE message_id=$1', [messageId]);
  }
  await audit(user.id, hide ? 'COMMENT_HIDE' : 'COMMENT_UNHIDE', 'conversation', conv.id, undefined, { comment_id: commentId, ok: r.ok, ...(r.ok ? {} : { error: r.error }) });
  if (!r.ok) throw new HttpError(r.unknownOutcome ? 409 : 502, commentActionNote(r.error, 'hide'));
  return c.json({ ok: true, hidden: hide });
};
inboxCommentRoutes.post('/conversations/:id/comments/:commentId/hide', hideHandler(true));
inboxCommentRoutes.delete('/conversations/:id/comments/:commentId/hide', hideHandler(false));

// Nhân viên xoá hẳn một bình luận của khách khỏi bài (không khôi phục được). Tin vẫn nằm trong hộp thư, đánh dấu "đã xoá" kèm người xoá.
inboxCommentRoutes.delete('/conversations/:id/comments/:commentId', async (c) => {
  const { conv, commentId, messageId } = await loadComment(c);
  const user = c.get('user');
  if (await one("SELECT 1 FROM messages WHERE id=$1 AND meta ? 'comment_deleted_at'", [messageId])) return c.json({ ok: true, deleted: true });
  const r = env().DEMO_MODE ? await demoOk() : await metaDeleteComment(conv.account, commentId, metaDeps);
  if (r.ok) {
    await query("UPDATE messages SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('comment_deleted_at', now(), 'comment_deleted_by', $2::int) WHERE id=$1", [messageId, user.id]);
    await query('DELETE FROM comment_hides WHERE message_id=$1', [messageId]);
  }
  await audit(user.id, 'COMMENT_DELETE', 'conversation', conv.id, undefined, { comment_id: commentId, ok: r.ok, ...(r.ok ? {} : { error: r.error }) });
  if (!r.ok) throw new HttpError(r.unknownOutcome ? 409 : 502, commentActionNote(r.error, 'delete'));
  return c.json({ ok: true, deleted: true });
});

const fmtVn = (at: Date | string): string =>
  new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', hourCycle: 'h23' }).format(new Date(at));

inboxCommentRoutes.post('/conversations/:id/comments/:commentId/private-reply', async (c) => {
  const { text: typed, gender } = await parseBody(c, z.object({
    text: z.string().trim().min(1, 'Nội dung nhắn riêng đang trống').max(2000, 'Tin nhắn riêng tối đa 2000 ký tự'),
    // Xưng hô nhân viên chọn cho câu trả lời bình luận tự động (gian có bật "Trả lời bình luận khi nhắn riêng")
    gender: z.enum(['male', 'female', 'unknown']).optional(),
  }));
  const { conv, commentId, at } = await loadComment(c);
  const user = c.get('user');
  if (!withinPrivateReplyWindow(at, new Date())) throw new HttpError(400, 'Bình luận đã quá 7 ngày, Meta không cho nhắn riêng nữa');
  const max = privateReplyMax(conv.platform);
  if (typed.length > max) throw new HttpError(400, `Tin nhắn riêng tối đa ${max} ký tự`);
  // Chữ ký của gian như mọi tin nhân viên gửi; không vừa giới hạn ký tự thì không ký
  const sig = await one<{ value: unknown }>("SELECT value FROM page_settings WHERE page_id=$1 AND key='signature'", [conv.page_id]);
  const text = applySignature(await fixTypedForPage(conv.page_id, typed, max), sig?.value, max);
  // Giữ chỗ trước khi gọi Meta: một bình luận chỉ nhắn riêng một lần, dù luật bình luận hay người bấm trước
  const claimed = await one('INSERT INTO private_replies (comment_id, page_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING comment_id', [commentId, conv.page_id]);
  if (!claimed) {
    const prior = await one<{ sent_at: Date | string }>('SELECT sent_at FROM private_replies WHERE comment_id=$1', [commentId]);
    throw new HttpError(409, `Bình luận này đã được nhắn riêng${prior ? ` lúc ${fmtVn(prior.sent_at)}` : ''}, Meta chỉ cho nhắn riêng một lần`, { code: 'already_replied' });
  }
  // Bình luận đang chờ Auto inbox (hàng chờ, kể cả bị dồn sang hôm sau) mà nhân viên đã nhắn tay: rút khỏi hàng chờ, không gửi lần hai
  await query("UPDATE comment_rule_actions SET status='skipped', error='nhân viên đã nhắn riêng bằng tay', finished_at=now() WHERE page_id=$1 AND comment_id=$2 AND status='queued'", [conv.page_id, commentId]);
  let msgId: number | null;
  try {
    msgId = await inboxRepo.insertOutgoing(conv.id, 'staff', text, `staff:pr:${randomUUID()}`, user.id, [], { message_type: 'private_reply' });
  } catch (e) {
    await query('DELETE FROM private_replies WHERE comment_id=$1 AND page_id=$2', [commentId, conv.page_id]);
    throw e;
  }
  const r = env().DEMO_MODE ? await demoOk() : await metaPrivateReply(conv.account, commentId, text, metaDeps);
  if (r.ok) {
    // Mã tin Messenger/Instagram ghi vào outgoing_message_ids: tin dội về không thành bong bóng thứ hai (như luật bình luận)
    if (msgId !== null) await inboxRepo.markOutgoing(msgId, 'sent', r.messageId, null, r.messageId ? [r.messageId] : []);
    await query('UPDATE private_replies SET sent_at=now(), recipient_id=$3 WHERE comment_id=$1 AND page_id=$2', [commentId, conv.page_id, r.recipientId ?? null]);
  } else {
    if (msgId !== null) await inboxRepo.markOutgoing(msgId, r.unknownOutcome ? 'unknown' : 'failed', null, r.error);
    if (r.unknownOutcome) await inboxRepo.flagCheck(conv.id, sendErrorNote(r.error));
    // Chắc chưa gửi thì nhả chỗ để bấm lại được; không rõ kết quả hoặc Meta báo đã nhắn riêng rồi thì giữ, không bao giờ gửi lần hai
    else if (r.error !== ALREADY_REPLIED) await query('DELETE FROM private_replies WHERE comment_id=$1 AND page_id=$2', [commentId, conv.page_id]);
  }
  await audit(user.id, 'COMMENT_PRIVATE_REPLY', 'conversation', conv.id, undefined, {
    comment_id: commentId, text_length: text.length, ok: r.ok, ...(r.ok ? {} : { error: r.error }),
  });
  if (!r.ok) throw new HttpError(r.unknownOutcome || r.error === ALREADY_REPLIED ? 409 : 502, commentActionNote(r.error, 'private_reply'));
  // Hội thoại hộp thư của khách có tên, ảnh và chính tin vừa nhắn riêng, để "Mở hộp thư" ra một hội thoại đọc được như thường
  const inboxId = r.recipientId
    ? await linkPrivateReplyInbox({ pageId: conv.page_id, commentConversationId: conv.id, recipientId: r.recipientId, externalId: r.messageId || null, text, sender: 'staff', staffUserId: user.id }).catch(() => null)
    : null;
  // Gian có tích "Trả lời bình luận khi nhắn riêng": trả lời công khai ngay dưới bình luận theo mẫu của gian. Lỗi ở bước này không
  // làm hỏng tin nhắn riêng đã gửi; giao diện báo để nhân viên tự trả lời tay.
  const reply = await replyCommentAfterPrivate(conv, commentId, user.id, gender).catch(() => ({ sent: false as const, error: 'internal', note: 'lỗi máy chủ' }));
  if (reply) await audit(user.id, 'COMMENT_REPLY_AUTO', 'conversation', conv.id, undefined, { comment_id: commentId, ok: reply.sent, ...(reply.sent ? { text_length: reply.text.length, sticker: reply.sticker } : { error: reply.error }) });
  return c.json({
    ok: true, sent_at: new Date().toISOString(), inbox_conversation_id: inboxId,
    ...(reply ? { comment_reply: reply.sent ? { sent: true } : { sent: false, note: reply.note } } : {}),
  });
});
