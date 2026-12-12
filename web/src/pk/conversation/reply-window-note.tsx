// Dòng hạn trả lời trên ô soạn tin: chỉ hiện khi gian bật thẻ Human Agent, cho tin nhắn Messenger/Instagram.
import { HUMAN_AGENT_WINDOW_HOURS, staffWindowHours, staffWindowState } from '../../pages/inbox/platform';
import type { ConvDetailRow } from './types';

/** "5 ngày 3 giờ", "7 giờ", "40 phút" từ số giờ còn lại. */
export function fmtWindowLeft(hours: number): string {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} phút`;
  const d = Math.floor(hours / 24);
  const h = Math.floor(hours - d * 24);
  return d > 0 ? `${d} ngày${h ? ` ${h} giờ` : ''}` : `${h} giờ`;
}

/** Chữ của dòng hạn; null = không hiện (gian tắt thẻ, kênh không áp dụng, chưa có tin khách). */
export function replyWindowNoteText(c: Pick<ConvDetailRow, 'platform' | 'external_id' | 'last_customer_at' | 'human_agent_reply'>, now = Date.now()): string | null {
  if (!c.human_agent_reply || staffWindowHours(c.platform, c.external_id, true) !== HUMAN_AGENT_WINDOW_HOURS) return null;
  const s = staffWindowState(c, true, now);
  if (!s) return null;
  if (s.hoursLeft <= 0) return 'Đã quá 7 ngày từ tin cuối của khách, Meta không nhận tin nữa';
  return `Hạn trả lời còn ${fmtWindowLeft(s.hoursLeft)}${s.viaHumanAgent ? ' · đang gửi bằng thẻ Human Agent' : ''}`;
}

export function ReplyWindowNote({ conv }: { conv: ConvDetailRow }) {
  const text = replyWindowNoteText(conv);
  return text ? <div className="pk-window-note pk-dim">{text}</div> : null;
}
