// Gửi câu trả lời công khai cho đánh giá Google (thay câu trả lời cũ nếu có). Mã tin trả về trùng mã lần đồng bộ sau đặt cho câu trả lời,
// nên tin nhân viên vừa gửi không bị nhân đôi khi đánh giá được đồng bộ lại.
import type { ReplyResult } from '../bridge/client.js';
import { env } from '../../config.js';
import { query } from '../../db/index.js';
import { GbpError, putGbpReply, replyMessageId, type GbpDeps } from './business.js';
import { locationLogin } from './logins.js';

export interface GoogleReplyRequest {
  /** external_id của gian: accounts/<a>/locations/<l> */
  account: string;
  /** Mã đánh giá (external_id của hội thoại) */
  reviewId: string;
  text: string;
}

export async function googleReviewReply(r: GoogleReplyRequest, deps: GbpDeps = {}): Promise<ReplyResult> {
  const text = r.text.trim();
  if (!text) return { ok: false, error: 'google_empty', retryable: false, unknownOutcome: false };
  // Bản demo: không đăng gì lên Google (mọi đường gửi, kể cả luật tự gửi, đi qua đây)
  if (env().DEMO_MODE) return { ok: true, messageId: replyMessageId(r.reviewId, text) };
  const login = await locationLogin(r.account);
  if (!login) return { ok: false, error: 'google_not_connected', retryable: false, unknownOutcome: false };
  try {
    await putGbpReply(login.refreshToken, r.account, r.reviewId, text, deps);
  } catch (e) {
    if (!(e instanceof GbpError)) throw e;
    const map: Record<GbpError['code'], string> = {
      auth: 'google_auth', permission: 'google_permission', not_found: 'google_not_found', rate_limit: 'google_rate_limit',
      invalid: 'google_invalid', temporary: 'google_temporary', network: 'google_temporary', config: 'google_not_configured',
    };
    // Lỗi mạng hay lỗi 5xx khi đã gọi lệnh trả lời: Google có thể đã nhận; nhân viên kiểm trên Google (gửi lại chỉ thay câu trả lời, không tạo câu thứ hai).
    // Lỗi trước bước đó (đổi mã truy cập): chắc chắn chưa đăng.
    const transient = e.code === 'network' || e.code === 'temporary';
    if (transient && !e.requestSent) return { ok: false, error: 'google_unreachable', retryable: true, unknownOutcome: false };
    return { ok: false, error: map[e.code], retryable: e.code === 'rate_limit', unknownOutcome: transient };
  }
  await query(
    `UPDATE google_reviews SET has_reply=true, reply_at=now(), updated_at=now()
     WHERE review_id=$2 AND page_id = (SELECT id FROM pages WHERE channel_kind='google' AND external_id=$1)`,
    [r.account, r.reviewId],
  ).catch(() => undefined);
  return { ok: true, messageId: replyMessageId(r.reviewId, text) };
}
