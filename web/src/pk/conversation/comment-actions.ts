// Luật hiện nút trên bình luận khách (như Pancake): "Thích" chỉ bình luận Facebook; "Nhắn riêng", "Ẩn", "Xoá" bình luận Facebook và Instagram;
// Threads chỉ có "Ẩn" cho câu trả lời gốc dưới bài của mình (Threads không cho xoá câu của người khác, không có tin nhắn riêng).
// Bình luận TikTok, tin sàn, Zalo, tin nhắn thường: không có nút. Hàm thuần, không đụng DOM.
import type { ConvRow, PkMsg } from './types';

export interface CommentActionSet {
  like: boolean;
  privateReply: boolean;
  /** Ẩn / hiện lại bình luận trên bài (Facebook, Instagram, câu trả lời gốc trên Threads) */
  moderate: boolean;
  /** Xoá hẳn bình luận khỏi bài (Facebook, Instagram) */
  remove: boolean;
}

const NONE: CommentActionSet = { like: false, privateReply: false, moderate: false, remove: false };

/** Meta chỉ cho nhắn riêng bình luận trong 7 ngày, mỗi bình luận một lần. */
export const PRIVATE_REPLY_WINDOW_MS = 7 * 86_400_000;

export function commentActionsFor(conv: Pick<ConvRow, 'source' | 'channel_kind' | 'platform'> & { external_id?: string }, m: Pick<PkMsg, 'id' | 'sender' | 'comment_id'>): CommentActionSet {
  if (conv.source !== 'comment' || m.sender !== 'customer' || !m.comment_id || m.id < 0) return NONE;
  // Threads: hội thoại 'c:<mã>' là câu trả lời gốc dưới bài của mình; chỉ câu gốc ẩn được, lần nhắc tên ('n:') thì không
  if (conv.channel_kind === 'threads') return conv.external_id === `c:${m.comment_id}` ? { ...NONE, moderate: true } : NONE;
  if (conv.channel_kind !== 'meta') return NONE;
  if (conv.platform === 'facebook') return { like: true, privateReply: true, moderate: true, remove: true };
  if (conv.platform === 'instagram') return { like: false, privateReply: true, moderate: true, remove: true };
  return NONE;
}

/** Trạng thái nút Nhắn riêng: còn nhắn được, đã nhắn, hay quá 7 ngày. */
export function privateReplyState(m: Pick<PkMsg, 'at' | 'private_replied_at'>, now = new Date()): 'open' | 'sent' | 'expired' {
  if (m.private_replied_at) return 'sent';
  return now.getTime() - new Date(m.at).getTime() > PRIVATE_REPLY_WINDOW_MS ? 'expired' : 'open';
}

/** Hàng nút luôn hiện (không chỉ khi rê chuột) khi page đã thích hoặc đã nhắn riêng, để nhân viên thấy ngay. */
export const commentBarPinned = (m: Pick<PkMsg, 'comment_liked' | 'private_replied_at' | 'comment_hidden'>): boolean => Boolean(m.comment_hidden || m.comment_liked || m.private_replied_at);

/** Instagram tối đa 1000 ký tự mỗi tin, Messenger 2000. */
export const privateReplyMax = (platform: string): number => (platform === 'instagram' ? 1000 : 2000);
