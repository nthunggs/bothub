// Ảnh và tin không có chữ của một lượt khách nhắn:
// - ảnh khách gửi được tải về và đưa cho AI xem (khách chụp hộp sản phẩm hỏi "cái này còn không");
// - tin chỉ có nhãn dán hoặc biểu tượng (thả like, cảm ơn bằng sticker) thì bot không trả lời và không chuyển nhân viên.
import type { AiImage } from '../lib/ai-providers/types.js';
import { fetchMedia, type MediaResult } from './media.js';
import type { Attachment, InboundMessage } from './types.js';

/** Số ảnh tối đa đưa cho AI trong một lượt */
export const MAX_TURN_IMAGES = 2;
/** Ảnh lớn hơn mức này thì bỏ (giới hạn của AI là 5 MB sau khi mã hoá base64) */
export const MAX_IMAGE_BYTES = 3_500_000;

export const REACTION_NOTE = 'khách chỉ gửi nhãn dán hoặc biểu tượng, bot không trả lời';
/** Lý do bỏ câu trả lời đã soạn khi khách nhắn thêm tin trong lúc bot soạn */
export const NEWER_MESSAGE_NOTE = 'khách nhắn tiếp trong lúc bot soạn, trả lời ở tin sau';

const MEDIA_TYPES: Record<string, AiImage['mediaType']> = {
  'image/jpeg': 'image/jpeg', 'image/jpg': 'image/jpeg', 'image/png': 'image/png', 'image/gif': 'image/gif', 'image/webp': 'image/webp',
};

/**
 * Tải ảnh trong tin của khách để AI xem. Chỉ lấy tệp loại ảnh có địa chỉ https nằm trong danh sách máy chủ ảnh cho phép (fetchMedia kiểm);
 * ảnh tải lỗi, quá lớn hoặc định dạng AI không đọc được thì bỏ qua ảnh đó. Không còn ảnh nào thì trả mảng rỗng (lượt xử lý như tin không có ảnh).
 */
export async function loadTurnImages(attachments: Attachment[], fetchImage: (url: string) => Promise<MediaResult> = fetchMedia): Promise<AiImage[]> {
  const out: AiImage[] = [];
  for (const a of attachments) {
    if (out.length >= MAX_TURN_IMAGES) break;
    if (a.type !== 'image' || !a.url) continue;
    const r = await fetchImage(a.url);
    if (!r.ok || r.body.length > MAX_IMAGE_BYTES) continue;
    const mediaType = MEDIA_TYPES[r.contentType];
    if (!mediaType) continue;
    out.push({ mediaType, base64: r.body.toString('base64') });
  }
  return out;
}

const hasLetterOrDigit = (s: string): boolean => /[\p{L}\p{N}]/u.test(s);

/**
 * Tin không cần trả lời: chỉ nhãn dán, hoặc chỉ biểu tượng và dấu câu ("👍", "❤️", "."), không kèm ảnh, tệp, thẻ sản phẩm hay đơn hàng.
 * Tin rỗng hoàn toàn mà không rõ loại thì không tính (để nhân viên xem).
 */
export function isReactionOnly(m: Pick<InboundMessage, 'text' | 'attachments' | 'meta'>): boolean {
  if (hasLetterOrDigit(m.text)) return false;
  const kind = typeof m.meta?.message_type === 'string' ? m.meta.message_type : null;
  if (m.attachments.length) return m.attachments.every((a) => a.type === 'sticker');
  if (kind !== null) return kind === 'sticker';
  return m.text.trim().length > 0;
}
