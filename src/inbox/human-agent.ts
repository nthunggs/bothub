// Thẻ Human Agent của Meta: nhân viên tự gõ trả lời tin nhắn Messenger/Instagram quá 24 giờ nhưng chưa quá 7 ngày kể từ tin khách cuối.
// Chỉ đường gửi của nhân viên (staffReply ở src/server/api/inbox.ts) hỏi hàm này; bot, gửi hàng loạt, nhắn riêng từ bình luận không bao giờ gọi.
import { one } from '../db/index.js';
import { HUMAN_AGENT_PLATFORMS, HUMAN_AGENT_WINDOW_HOURS, REPLY_WINDOW_HOURS } from './reply-window.js';

export type HumanAgentChoice = 'response' | 'human_agent' | 'outside';

const HOUR_MS = 3_600_000;

/**
 * Chọn kiểu gửi cho tin nhân viên: 'response' (như cũ), 'human_agent' (MESSAGE_TAG + HUMAN_AGENT) hay 'outside' (quá 7 ngày, không gọi Meta).
 * Gian tắt, kênh không phải tin nhắn Messenger/Instagram, hoặc chưa có tin khách thì luôn 'response'.
 */
export function chooseHumanAgent(r: { platform: string; conversationExternalId: string; lastCustomerAt: Date | string | null; enabled: boolean; now?: Date }): HumanAgentChoice {
  if (!r.enabled || !HUMAN_AGENT_PLATFORMS.includes(r.platform) || !r.conversationExternalId.startsWith('m:') || !r.lastCustomerAt) return 'response';
  const t = new Date(r.lastCustomerAt).getTime();
  if (!Number.isFinite(t)) return 'response';
  const ageMs = (r.now ?? new Date()).getTime() - t;
  if (ageMs <= REPLY_WINDOW_HOURS[r.platform]! * HOUR_MS) return 'response';
  return ageMs <= HUMAN_AGENT_WINDOW_HOURS * HOUR_MS ? 'human_agent' : 'outside';
}

/** Gian đã bật cài đặt `human_agent_reply` chưa (mặc định tắt). */
export async function humanAgentEnabled(pageId: number): Promise<boolean> {
  const r = await one<{ value: unknown }>("SELECT value FROM page_settings WHERE page_id=$1 AND key='human_agent_reply'", [pageId]);
  return r?.value === true;
}

/**
 * Kiểu gửi cho tin nhân viên vừa bấm gửi trong hội thoại này. Gian tắt cài đặt `human_agent_reply` (mặc định) thì luôn 'response' và không đọc thêm gì.
 * Lỗi DB thì ném lên, người gọi báo lỗi thay vì đoán.
 */
export async function humanAgentChoiceFor(conv: { id: number; page_id: number; platform: string; external_id: string }, now?: Date): Promise<HumanAgentChoice> {
  if (!HUMAN_AGENT_PLATFORMS.includes(conv.platform) || !conv.external_id.startsWith('m:')) return 'response';
  if (!(await humanAgentEnabled(conv.page_id))) return 'response';
  const c = await one<{ last: string | null }>('SELECT last_customer_at AS last FROM conversations WHERE id=$1', [conv.id]);
  return chooseHumanAgent({ platform: conv.platform, conversationExternalId: conv.external_id, lastCustomerAt: c?.last ?? null, enabled: true, now });
}

export const HUMAN_AGENT_OUTSIDE_NOTE = 'Quá 7 ngày từ tin cuối của khách, Meta không cho nhắn tiếp (kể cả bằng thẻ Human Agent); gọi hoặc chờ khách nhắn lại';

/**
 * Lỗi Meta khi gửi bằng thẻ: hết 7 ngày (cùng mã "ngoài cửa sổ" của Send API) hoặc app chưa được duyệt quyền thẻ (code 10/200 khác).
 * Cả hai chắc chắn chưa gửi, không thử lại bằng RESPONSE. Lỗi khác giữ nguyên.
 */
export function humanAgentError(error: string): string {
  if (error === 'meta_outside_window') return 'meta_outside_human_window';
  if (error === 'meta_permission') return 'meta_human_agent_denied';
  return error;
}
