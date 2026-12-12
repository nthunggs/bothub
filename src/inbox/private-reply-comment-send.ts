// Gửi câu "trả lời bình luận khi nhắn riêng": chạy ngay sau khi nhân viên nhắn riêng thành công một bình luận Facebook, Instagram,
// chỉ ở gian đã tích bật trong Cài đặt. Câu trả lời hiện trong khung chat như tin nhân viên gửi; mỗi bình luận chỉ trả lời tự động một lần.
// Việc phụ của nhắn riêng: lỗi ở đây không làm hỏng tin nhắn riêng đã gửi, chỉ báo lại để nhân viên tự trả lời tay.
import { metaPublicReply, type CommentActionResult } from '../channels/meta/comment-actions.js';
import { credentialFor } from '../channels/meta/send.js';
import { listPackStickers } from '../channels/meta/stickers.js';
import { env } from '../config.js';
import { one, query } from '../db/index.js';
import { autoLikeAfterReply } from './comment-auto-like.js';
import { guessGender, parsePrivateReplyComment, renderCommentReply, type Gender, type PrivateReplyCommentValue } from './private-reply-comment.js';
import { inboxRepo } from './repo.js';
import { sendErrorNote } from './send.js';

export const SETTING_KEY = 'private_reply_comment';

export type PublicReplyFn = (platform: string, account: string, commentId: string, threadId: string | null, text: string, imageUrl?: string) => Promise<CommentActionResult>;
const defaultReply: PublicReplyFn = (platform, account, commentId, threadId, text, imageUrl) =>
  env().DEMO_MODE ? Promise.resolve({ ok: true, messageId: `demo-${Date.now()}` }) : metaPublicReply(platform, account, commentId, threadId, text, { credentialFor }, imageUrl);
/** Địa chỉ hình hiện tại của một nhãn dán trong kho Messenger (địa chỉ có hạn nên tra theo bộ mỗi lần gửi, kho có đệm 30 phút); null = không còn. */
export type StickerUrlFn = (stickerId: string, packId: string) => Promise<string | null>;
const defaultStickerUrl: StickerUrlFn = async (stickerId, packId) => (await listPackStickers(packId)).find((s) => s.id === stickerId)?.image_url ?? null;

export interface CommentReplyConv { id: number; page_id: number; channel_kind: string; platform: string; account: string; external_id: string }
/** Xưng hô nhân viên chọn lúc gửi; 'unknown' = dùng chữ "chưa rõ" của gian, không đoán theo tên */
export type GenderChoice = Gender | 'unknown';
export type CommentReplyOutcome = { sent: true; text: string; sticker: boolean } | { sent: false; error: string; note: string };

/** Cấu hình của gian; null khi gian chưa tích bật. */
export async function pageCommentReplyConfig(pageId: number): Promise<PrivateReplyCommentValue | null> {
  const row = await one<{ value: unknown }>('SELECT value FROM page_settings WHERE page_id=$1 AND key=$2', [pageId, SETTING_KEY]);
  const cfg = parsePrivateReplyComment(row?.value);
  return row && cfg.enabled ? cfg : null;
}

/** Giới tính dùng để xưng hô: nhân viên đã chọn trước đó thì theo đó, chưa thì đoán theo tên. */
export const genderOf = (saved: string | null, name: string | null): Gender | null => (saved === 'male' || saved === 'female' ? saved : guessGender(name));

/**
 * Trả lời công khai bình luận vừa được nhắn riêng. null = gian chưa bật (không làm gì).
 * Nhân viên chọn nam/nữ thì lưu vào hội thoại để lần sau xưng hô đúng.
 */
export async function replyCommentAfterPrivate(
  conv: CommentReplyConv, commentId: string, userId: number, choice: GenderChoice | undefined, deps: { reply?: PublicReplyFn; rand?: () => number; stickerUrl?: StickerUrlFn } = {},
): Promise<CommentReplyOutcome | null> {
  const cfg = await pageCommentReplyConfig(conv.page_id);
  if (!cfg) return null;
  if (choice === 'male' || choice === 'female') await query('UPDATE conversations SET customer_gender=$2 WHERE id=$1', [conv.id, choice]);
  const row = await one<{ customer_name: string | null; customer_gender: string | null; page_name: string }>(
    'SELECT c.customer_name, c.customer_gender, p.name AS page_name FROM conversations c JOIN pages p ON p.id = c.page_id WHERE c.id=$1', [conv.id]);
  const gender = choice === 'unknown' ? null : genderOf(row?.customer_gender ?? null, row?.customer_name ?? null);
  const { text, sticker } = renderCommentReply(cfg, { name: row?.customer_name ?? null, page: row?.page_name ?? '', gender }, deps.rand);
  if (!text) return { sent: false, error: 'empty_text', note: 'mẫu câu của gian đang trống' };
  // Nhãn dán: Meta không cho đăng nhãn dán thật vào bình luận, nên đính hình nhãn dán như một ảnh (chỉ Facebook). Không tra được hình thì chỉ gửi chữ.
  const stickerUrl = sticker && conv.platform === 'facebook' ? await (deps.stickerUrl ?? defaultStickerUrl)(sticker.id, sticker.pack).catch(() => null) : null;
  // Khoá theo bình luận: bấm lại, hai người bấm cùng lúc cũng chỉ ra một câu trả lời
  const msgId = await inboxRepo.insertOutgoing(
    conv.id, 'staff', text, `staff:prc:${conv.page_id}:${commentId}`, userId, [], null,
    stickerUrl && sticker ? [{ type: 'sticker', url: stickerUrl, sticker_id: sticker.id }] : null,
  );
  if (msgId === null) return { sent: false, error: 'already_replied', note: 'bình luận này đã được trả lời tự động' };
  // Instagram chỉ trả lời được bình luận cấp 1 (mã luồng = mã hội thoại); Facebook trả lời thẳng bình luận
  const threadId = conv.external_id.startsWith('c:') ? conv.external_id.slice(2) : null;
  const send = async (imageUrl?: string): Promise<CommentActionResult> => {
    try {
      return await (deps.reply ?? defaultReply)(conv.platform, conv.account, commentId, threadId, text, imageUrl);
    } catch {
      return { ok: false, error: 'outcome_unknown', retryable: false, unknownOutcome: true };
    }
  };
  let r = await send(stickerUrl ?? undefined);
  let withSticker = Boolean(stickerUrl);
  // Meta từ chối bản có hình (chắc chắn chưa đăng): gửi lại một lần chỉ có chữ, để khách vẫn nhận được lời nhắn mở hộp thư
  if (!r.ok && stickerUrl && !r.unknownOutcome) {
    r = await send();
    withSticker = false;
    if (r.ok) await query("UPDATE messages SET attachments = NULL WHERE id=$1", [msgId]);
  }
  if (!r.ok) {
    await inboxRepo.markOutgoing(msgId, r.unknownOutcome ? 'unknown' : 'failed', null, r.error);
    if (r.unknownOutcome) await inboxRepo.flagCheck(conv.id, sendErrorNote(r.error));
    return { sent: false, error: r.error, note: sendErrorNote(r.error) };
  }
  await inboxRepo.markOutgoing(msgId, 'sent', r.messageId, null);
  // Như nhân viên tự gõ câu trả lời: nhận hội thoại (nếu chưa ai giữ), đánh dấu đã đọc, thích bình luận nếu gian bật
  if (await inboxRepo.claimForReply(conv.id, userId, true)) await inboxRepo.setStatus(conv.id, 'staff', { assignee: userId });
  await inboxRepo.markRead(conv.id, userId);
  void autoLikeAfterReply(conv, userId).catch(() => undefined);
  return { sent: true, text, sticker: withSticker };
}
