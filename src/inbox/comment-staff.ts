// Luật của nút "Thích" và "Nhắn riêng" trên từng bình luận khách (khung chat hội thoại bình luận). Hàm thuần, không đụng DB.
import { PLATFORM_TEXT_LIMIT, PRIVATE_REPLY_WINDOW_MS } from './comment-rules.js';
import { sendErrorNote } from './send.js';

/** Hội thoại bình luận Facebook, Instagram nhận qua Meta (mã hội thoại c:<bình luận cấp 1>). TikTok, sàn, Zalo: không có nút. */
export function isMetaComment(conv: { channel_kind: string; platform: string; external_id: string }): boolean {
  return conv.channel_kind === 'meta' && (conv.platform === 'facebook' || conv.platform === 'instagram') && conv.external_id.startsWith('c:');
}

/** Câu trả lời gốc (cấp 1 dưới bài của mình) của hội thoại Threads 'c:<mã>': câu duy nhất Threads cho ẩn/hiện. */
export function isThreadsRootReply(conv: { channel_kind: string; external_id: string }, commentId: string): boolean {
  return conv.channel_kind === 'threads' && conv.external_id === `c:${commentId}`;
}

/** Instagram không có API cho page thích bình luận: chỉ Facebook có nút Thích. */
export const canLikeComment = (platform: string): boolean => platform === 'facebook';

/** Tin nhắn riêng tối đa: Instagram 1000 ký tự, Messenger 2000. */
export const privateReplyMax = (platform: string): number => PLATFORM_TEXT_LIMIT[platform] ?? 2000;

/** Bình luận còn trong 7 ngày Meta cho nhắn riêng. */
export function withinPrivateReplyWindow(commentAt: Date | string, now: Date): boolean {
  return now.getTime() - new Date(commentAt).getTime() <= PRIVATE_REPLY_WINDOW_MS;
}

/** Meta báo bình luận đã được nhắn riêng (từ Facebook, Pancake hay công cụ khác): mã lỗi 10900. */
export const ALREADY_REPLIED = 'meta_10900';

/** Lời báo lỗi tiếng Việt cho nhân viên. Thiếu quyền thì nói rõ quyền nào để Quản trị nối lại page. */
export function commentActionNote(error: string, action: 'like' | 'private_reply' | 'hide' | 'delete'): string {
  if (error === 'meta_permission') {
    return action !== 'private_reply'
      ? 'Page chưa cấp quyền tương tác bình luận cho botHub (pages_manage_engagement). Quản trị bấm "Nối Facebook/Instagram" lại và cấp quyền này rồi thử lại.'
      : 'Page chưa cấp quyền nhắn tin cho botHub (pages_messaging, với Instagram là instagram_manage_messages). Quản trị bấm "Nối Facebook/Instagram" lại và cấp quyền này rồi thử lại.';
  }
  if ((action === 'hide' || action === 'delete') && (error === 'outcome_unknown' || error === 'meta_temporary')) return 'Meta chưa trả lời rõ, mở bài trên Facebook/Instagram để kiểm rồi thử lại';
  if (action === 'like' && (error === 'outcome_unknown' || error === 'meta_temporary')) return 'Meta chưa trả lời rõ, bấm lại để thử (thích lại không bị trùng)';
  if (action === 'private_reply') {
    if (error === ALREADY_REPLIED) return 'Bình luận này đã được nhắn riêng trước đó (trên Facebook hoặc công cụ khác), Meta chỉ cho nhắn riêng một lần';
    if (error === 'meta_outside_window') return 'Meta không cho nhắn riêng bình luận này nữa (quá 7 ngày)';
  }
  const note = sendErrorNote(error);
  return note.charAt(0).toUpperCase() + note.slice(1);
}
