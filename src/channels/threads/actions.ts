// Thao tác nhân viên trên Threads từ hộp thư: trả lời một câu trả lời hoặc một lần nhắc tên, ẩn/hiện câu trả lời cấp 1 dưới bài của mình.
// Hội thoại Threads có mã 'c:<mã câu trả lời cấp 1>' (trả lời dưới bài) hoặc 'n:<mã bài nhắc tên>' (nhắc tên); câu trả lời của nhân viên
// gắn ngay dưới câu mới nhất của khách trong hội thoại (không có thì dưới câu gốc), để người đọc trên Threads thấy nối đúng chỗ. Kết quả theo dạng ReplyResult của các kênh khác.
import type { ReplyResult } from '../bridge/client.js';
import { createReplyContainer, manageThreadsReply, publishContainer, THREADS_TEXT_MAX, ThreadsError, type ThreadsDeps } from './api.js';
import { freshThreadsToken, threadsLogin } from './logins.js';

const fail = (error: string, retryable = false, unknownOutcome = false): Extract<ReplyResult, { ok: false }> => ({ ok: false, error, retryable, unknownOutcome });

/** Mã Threads mà câu trả lời của nhân viên gắn vào: phần sau tiền tố của mã hội thoại. */
export function threadsReplyTarget(conversationExternalId: string): string | null {
  const m = /^[cn]:([0-9A-Za-z_]{1,64})$/.exec(conversationExternalId);
  return m ? m[1]! : null;
}

/** Hội thoại nhắc tên (không phải dưới bài của mình): không ẩn được. */
export const isThreadsMention = (conversationExternalId: string): boolean => conversationExternalId.startsWith('n:');

function mapError(e: unknown, published: boolean): Extract<ReplyResult, { ok: false }> {
  if (!(e instanceof ThreadsError)) return fail('outcome_unknown', false, true);
  switch (e.code) {
    case 'auth': return fail('threads_auth');
    case 'permission': return fail('threads_permission');
    case 'rate_limit': return fail('threads_rate_limit', true);
    case 'not_found': return fail('threads_not_found');
    case 'invalid': return fail('threads_invalid');
    // Lỗi mạng hay lỗi tạm ở bước đăng: không biết đã lên chưa; ở bước tạo khung chứa thì chắc chắn chưa lên
    default: return published ? fail('threads_temporary', false, true) : fail(e.code === 'unreachable' ? 'threads_unreachable' : 'threads_temporary', true);
  }
}

export interface ThreadsReplyRequest {
  account: string;
  conversationExternalId: string;
  /** Câu mới nhất của khách trong hội thoại: trả lời ngay dưới câu đó; không có thì dưới câu gốc */
  replyToMessageId?: string | null;
  text: string;
}

/** Nhân viên trả lời trên Threads. Không tự trả lời: chỉ gọi từ luồng gửi của nhân viên. */
export async function threadsReply(r: ThreadsReplyRequest, deps: ThreadsDeps & { waitMs?: number } = {}): Promise<ReplyResult> {
  const root = threadsReplyTarget(r.conversationExternalId);
  if (!root) return fail('channel_not_supported');
  const target = r.replyToMessageId && /^[0-9A-Za-z_]{1,64}$/.test(r.replyToMessageId) ? r.replyToMessageId : root;
  const text = r.text.trim();
  if (!text) return fail('threads_invalid');
  if ([...text].length > THREADS_TEXT_MAX) return fail('threads_too_long');
  const login = await threadsLogin(r.account);
  if (!login) return fail('threads_not_connected');
  const token = await freshThreadsToken(login, Date.now(), deps);
  let creationId: string;
  try {
    creationId = await createReplyContainer(token, login.userId, target, text, deps);
  } catch (e) {
    return mapError(e, false);
  }
  try {
    return { ok: true, messageId: await publishContainer(token, login.userId, creationId, deps) };
  } catch (e) {
    // Lỗi ở bước đăng: không chắc câu trả lời đã lên chưa
    return mapError(e, true);
  }
}

export type HideResult = { ok: true; messageId: string } | Extract<ReplyResult, { ok: false }>;

/** Ẩn/hiện một câu trả lời cấp 1 dưới bài của tài khoản `account`. */
export async function threadsSetHidden(account: string, replyId: string, hide: boolean, deps: ThreadsDeps = {}): Promise<HideResult> {
  const login = await threadsLogin(account);
  if (!login) return fail('threads_not_connected');
  try {
    await manageThreadsReply(await freshThreadsToken(login, Date.now(), deps), replyId, hide, deps);
    return { ok: true, messageId: replyId };
  } catch (e) {
    const m = mapError(e, false);
    // Ẩn lặp lại không sinh trùng gì: lỗi tạm thì cho bấm lại
    return m.error === 'outcome_unknown' ? fail('threads_temporary', true) : m;
  }
}
