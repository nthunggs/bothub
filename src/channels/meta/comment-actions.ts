// Thao tác trên bình luận qua Meta Graph API, dùng cho luật "bình luận → nhắn riêng" và nút trên bình luận ở khung chat:
// - nhắn riêng: POST /{page}/messages với recipient.comment_id (Facebook và Instagram đăng nhập bằng Facebook đều gửi qua page Facebook);
//   Meta chỉ cho một tin nhắn riêng mỗi bình luận, trong 7 ngày. Meta trả recipient_id (mã khách trên Messenger/Instagram).
// - trả lời công khai: Facebook POST /{bình luận}/comments; Instagram POST /{bình luận cấp 1}/replies.
// - ẩn, hiện lại bình luận: Facebook POST /{bình luận} is_hidden=true|false; Instagram POST /{bình luận} hide=true|false.
// - thích / bỏ thích (chỉ Facebook, cần quyền pages_manage_engagement): POST | DELETE /{bình luận}/likes.
// Không ghi token hay nội dung ra log. Phân loại lỗi dùng chung với gửi tin (classifyGraphError).
import { env } from '../../config.js';
import type { ReplyResult } from '../bridge/client.js';
import { classifyGraphError, isPreSendError, type MetaCredential } from './send.js';

export interface CommentActionDeps {
  credentialFor: (account: string) => Promise<MetaCredential | null>;
  fetchFn?: typeof fetch;
}

const TIMEOUT_MS = 20_000;
/** Đọc tag của bình luận nằm trên đường xử lý tin mới: chờ ngắn, quá thì bỏ qua bước này */
const READ_TIMEOUT_MS = 5_000;

/** Kết quả thao tác; nhắn riêng thành công kèm recipientId = mã khách trên Messenger/Instagram (nếu Meta trả). */
export type CommentActionResult = (Extract<ReplyResult, { ok: true }> & { recipientId?: string }) | Extract<ReplyResult, { ok: false }>;

async function graphPost(account: string, path: string, body: Record<string, unknown> | null, deps: CommentActionDeps, method: 'POST' | 'DELETE' = 'POST'): Promise<CommentActionResult> {
  const fail = (error: string, retryable = false, unknownOutcome = false): CommentActionResult => ({ ok: false, error, retryable, unknownOutcome });
  let cred: MetaCredential | null;
  try {
    cred = await deps.credentialFor(account);
  } catch {
    return fail('meta_internal', true);
  }
  if (!cred) return fail('meta_not_connected');
  const url = `https://graph.facebook.com/${env().META_GRAPH_VERSION}/${path.replace('{page}', encodeURIComponent(cred.facebookPageId))}`;
  let res: Response;
  try {
    res = await (deps.fetchFn ?? fetch)(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json', Authorization: `Bearer ${cred.token}` } : { Authorization: `Bearer ${cred.token}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error',
    });
  } catch (e) {
    return isPreSendError(e) ? fail('network', true) : fail('outcome_unknown', false, true);
  }
  const parsed = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok && !parsed) return fail('outcome_unknown', false, true);
  const err = parsed?.error as { code?: number; error_subcode?: number } | undefined;
  if (!res.ok || err || !parsed) {
    const c = classifyGraphError(res.status, err?.code, err?.error_subcode);
    return fail(c.error, c.retryable, c.unknownOutcome);
  }
  const id = typeof parsed.message_id === 'string' ? parsed.message_id : typeof parsed.id === 'string' ? parsed.id : '';
  const recipient = typeof parsed.recipient_id === 'string' && parsed.recipient_id ? parsed.recipient_id : null;
  return { ok: true, messageId: id, ...(recipient ? { recipientId: recipient } : {}) };
}

const seg = (id: string): string => encodeURIComponent(id);

/** Giới hạn của thẻ generic (Messenger Platform): tiêu đề 80 ký tự, dòng phụ 80 ký tự. */
export const CARD_TITLE_MAX = 80;
export const CARD_SUBTITLE_MAX = 80;

/**
 * Chia câu thành tiêu đề + dòng phụ của thẻ ảnh (generic template). Meta chỉ cho MỘT tin mỗi bình luận và một tin không vừa
 * chữ dài vừa ảnh rời, nên chữ chỉ đi cùng ảnh được khi vừa thẻ (tối đa 160 ký tự); dài hơn thì null (nơi gọi gửi chữ, bỏ ảnh).
 */
export function splitCardText(text: string): { title: string; subtitle?: string } | null {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t || t.length > CARD_TITLE_MAX + CARD_SUBTITLE_MAX) return null;
  if (t.length <= CARD_TITLE_MAX) return { title: t };
  // Cắt ở dấu cách cuối cùng còn vừa tiêu đề; không có dấu cách thì cắt cứng
  const cut = t.lastIndexOf(' ', CARD_TITLE_MAX);
  const at = cut > 0 ? cut : CARD_TITLE_MAX;
  const subtitle = t.slice(at).trim();
  return subtitle.length > CARD_SUBTITLE_MAX ? null : { title: t.slice(0, at).trim(), subtitle };
}

/**
 * Nhắn riêng người bình luận (một lần mỗi bình luận). messageId = mã tin Messenger/Instagram của tin vừa gửi.
 * `imageUrl` (địa chỉ https Meta tải được): gửi dưới dạng thẻ generic có ảnh, chữ vào tiêu đề và dòng phụ (xem splitCardText);
 * câu không vừa thẻ thì gửi chữ thường, bỏ ảnh.
 */
export function metaPrivateReply(account: string, commentId: string, text: string, deps: CommentActionDeps, imageUrl?: string): Promise<CommentActionResult> {
  const card = imageUrl ? splitCardText(text) : null;
  const message = card
    ? { attachment: { type: 'template', payload: { template_type: 'generic', elements: [{ title: card.title, ...(card.subtitle ? { subtitle: card.subtitle } : {}), image_url: imageUrl }] } } }
    : { text };
  return graphPost(account, '{page}/messages', { recipient: { comment_id: commentId }, message }, deps);
}

/**
 * Trả lời công khai. Instagram chỉ trả lời được bình luận cấp 1 nên dùng mã luồng; Facebook trả lời thẳng bình luận.
 * `imageUrl` (chỉ Facebook): đính một ảnh vào bình luận qua attachment_url, Meta tự tải ảnh từ địa chỉ đó. Instagram chỉ nhận chữ nên bỏ qua.
 */
export function metaPublicReply(platform: string, account: string, commentId: string, threadId: string | null, text: string, deps: CommentActionDeps, imageUrl?: string): Promise<CommentActionResult> {
  return platform === 'instagram'
    ? graphPost(account, `${seg(threadId ?? commentId)}/replies`, { message: text }, deps)
    : graphPost(account, `${seg(commentId)}/comments`, { message: text, ...(imageUrl ? { attachment_url: imageUrl } : {}) }, deps);
}

/** Ẩn bình luận (người bình luận và bạn bè họ vẫn thấy, người khác không thấy). */
export function metaHideComment(platform: string, account: string, commentId: string, deps: CommentActionDeps): Promise<CommentActionResult> {
  return graphPost(account, seg(commentId), platform === 'instagram' ? { hide: true } : { is_hidden: true }, deps);
}

/** Hiện lại bình luận đã ẩn. */
export function metaUnhideComment(platform: string, account: string, commentId: string, deps: CommentActionDeps): Promise<CommentActionResult> {
  return graphPost(account, seg(commentId), platform === 'instagram' ? { hide: false } : { is_hidden: false }, deps);
}

/** Xoá hẳn bình luận khỏi bài (Facebook, Instagram). Không khôi phục được. */
export function metaDeleteComment(account: string, commentId: string, deps: CommentActionDeps): Promise<CommentActionResult> {
  return graphPost(account, seg(commentId), null, deps, 'DELETE');
}

/** Page thích (like = true) hoặc bỏ thích bình luận Facebook. Instagram không có API thích bình luận. Gọi lại khi đã thích không sao. */
export function metaLikeComment(account: string, commentId: string, like: boolean, deps: CommentActionDeps): Promise<CommentActionResult> {
  return graphPost(account, `${seg(commentId)}/likes`, null, deps, like ? 'POST' : 'DELETE');
}

/**
 * Nội dung và các tag của một bình luận Facebook (GET, không đổi gì trên Meta). Chưa nối app, Meta lỗi hay quá thời gian chờ: null,
 * nơi gọi coi như không biết và xử lý bình luận như thường.
 */
export async function metaCommentTags(account: string, commentId: string, deps: CommentActionDeps): Promise<{ message: string; tags: { offset: number; length: number; name: string }[] } | null> {
  try {
    const cred = await deps.credentialFor(account);
    if (!cred) return null;
    const url = `https://graph.facebook.com/${env().META_GRAPH_VERSION}/${seg(commentId)}?fields=message,message_tags`;
    const res = await (deps.fetchFn ?? fetch)(url, { headers: { Authorization: `Bearer ${cred.token}` }, signal: AbortSignal.timeout(READ_TIMEOUT_MS), redirect: 'error' });
    const body = (await res.json().catch(() => null)) as { message?: unknown; message_tags?: unknown; error?: unknown } | null;
    if (!res.ok || !body || body.error || typeof body.message !== 'string') return null;
    const raw = Array.isArray(body.message_tags) ? (body.message_tags as Record<string, unknown>[]) : [];
    const tags = raw.map((t) => ({ offset: Number(t.offset), length: Number(t.length), name: typeof t.name === 'string' ? t.name : '' }));
    return { message: body.message, tags };
  } catch {
    return null;
  }
}
