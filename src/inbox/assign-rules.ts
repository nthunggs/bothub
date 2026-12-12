// Ai được làm gì với hội thoại đang do ai giữ. Thuần logic (không đụng DB) để test từng vai.
import { roleRank, type Role } from '../server/access.js';

export type InboxAction = 'reply' | 'take' | 'release' | 'to_bot' | 'close' | 'reopen' | 'assign';

export interface Holder {
  id: number | null;
  name: string | null;
  /** ISO, lúc người này nhận */
  since: string | null;
}

export type Verdict = { ok: true; takeover: boolean } | { ok: false; status: 403 | 409; message: string };

const VN_TZ = 'Asia/Ho_Chi_Minh';

/** HH:MM giờ Việt Nam. */
export function fmtHm(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('vi-VN', { timeZone: VN_TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
}

/** "Đang do <tên> xử lý từ HH:MM" (bỏ phần giờ khi không rõ). */
export function heldBy(h: Holder): string {
  const hm = fmtHm(h.since);
  return `Đang do ${h.name ?? 'một nhân viên'} xử lý${hm ? ` từ ${hm}` : ''}`;
}

const yes = (takeover = false): Verdict => ({ ok: true, takeover });
const no = (status: 403 | 409, message: string): Verdict => ({ ok: false, status, message });

/**
 * Quyết định một thao tác. `role` là vai của người thao tác trên gian của hội thoại; `me` là id người đó.
 * - Gửi tin / duyệt nháp: chỉ người giữ, hoặc chưa ai giữ (khi đó người gửi tự nhận). Người khác nhận 409, kể cả trưởng nhóm (phải "Nhận lại" trước).
 * - Chăm sóc khách: nhận chỗ chưa ai nhận; nhả, giao bot, đóng, mở lại chỉ phần mình đang giữ.
 * - Trưởng nhóm trở lên: làm được với hội thoại của bất kỳ ai trong phạm vi, giao cho người khác được.
 */
export function checkAction(role: Role, action: InboxAction, holder: Holder, me: number): Verdict {
  const mine = holder.id === me;
  const free = holder.id === null;
  const lead = roleRank(role) >= roleRank('lead');
  const other = !mine && !free;
  const agentBlocked = (): Verdict => no(403, `${heldBy(holder)}. Nhờ trưởng nhóm giao lại nếu cần.`);

  switch (action) {
    case 'reply':
      return other ? no(409, heldBy(holder)) : yes();
    case 'take':
      if (!other) return yes();
      return lead ? yes(true) : agentBlocked();
    case 'release':
    case 'to_bot':
    case 'close':
      if (mine || lead) return yes();
      return other ? agentBlocked() : no(403, 'Bạn chưa nhận hội thoại này. Bấm "Nhận xử lý" trước.');
    case 'reopen':
      if (lead || mine) return yes();
      return other ? agentBlocked() : no(403, 'Chỉ mở lại được hội thoại của bạn. Nhờ trưởng nhóm nếu cần.');
    case 'assign':
      return lead ? yes(other) : no(403, 'Chỉ trưởng nhóm trở lên giao việc cho người khác');
  }
}
