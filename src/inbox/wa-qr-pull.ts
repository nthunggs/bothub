// Kéo tin cũ của một người ở gian WhatsApp quét mã: tính mốc, nhờ cầu nối kéo, đọc kết quả bằng lời thường. Không ghi số điện thoại đầy đủ ra log hay nhật ký.
import { one } from '../db/index.js';
import { historyPullStatus, startHistoryPull, type PullView } from '../channels/whatsapp-qr/client.js';
import { phoneKey } from './wa-qr-phone.js';

export { normalizePhone, last3 } from './wa-qr-phone.js';

const DAY_MS = 86_400_000;
const VN_OFFSET_MS = 7 * 3_600_000;
export const PULL_DAYS = [3, 7, 30] as const;

/** 00:00 giờ Việt Nam của ngày chứa mốc `nowMs`, trừ `days` ngày: "N ngày gần nhất" tính từ đầu ngày (3 ngày gần nhất vào 11/12 = từ 00:00 ngày 08/12) */
export function sinceForDays(days: number, nowMs = Date.now()): number {
  return Math.floor((nowMs + VN_OFFSET_MS) / DAY_MS) * DAY_MS - VN_OFFSET_MS - days * DAY_MS;
}

/** Tin cũ nhất botHub đang có (có mã tin WhatsApp) của hội thoại, làm mốc để kéo tin cũ hơn */
export async function oldestAnchor(conversationId: number): Promise<{ messageId: string; fromMe: boolean; atMs: number } | null> {
  const r = await one<{ external_id: string; sender: string; at: string }>(
    "SELECT external_id, sender, at FROM messages WHERE conversation_id=$1 AND external_id IS NOT NULL AND external_id ~ '^[A-Za-z0-9_-]{4,64}$' ORDER BY at ASC, id ASC LIMIT 1",
    [conversationId],
  );
  return r ? { messageId: r.external_id, fromMe: r.sender !== 'customer', atMs: new Date(r.at).getTime() } : null;
}

const ERROR_TEXT: Record<string, string> = {
  busy: 'Đang có một lượt kéo tin cũ chạy, đợi xong rồi thử lại.',
  rate_limited: 'Đã kéo 5 lượt trong một giờ, đợi một lúc rồi kéo tiếp (giới hạn để WhatsApp không khóa số).',
  not_connected: 'Số WhatsApp đang không kết nối, chưa kéo được.',
  not_in_sync_list: 'Số này không nằm trong danh sách đồng bộ của gian. Thêm vào danh sách trước.',
  account_not_enabled: 'Cầu nối chưa có phiên của gian này.',
  bad_request: 'Số hoặc hội thoại không hợp lệ.',
};
export const pullErrorText = (code: string): string => ERROR_TEXT[code] ?? 'Cầu nối từ chối lượt kéo.';

const day = (ms: number): string => new Date(ms * 1000).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' });

/** Kết quả lượt kéo bằng lời thường */
export function pullResultText(v: PullView): string {
  if (v.state === 'running') return v.count ? `Đang kéo… đã được ${v.count} tin.` : 'Đang hỏi điện thoại…';
  if (v.state === 'idle') return 'Chưa kéo lượt nào.';
  if (v.count > 0 && v.oldest_at && v.newest_at) {
    const tail = v.ended === 'cap' ? ' Đã chạm trần số tin mỗi lượt, bấm kéo thêm nếu cần.' : v.ended === 'timeout' ? ' Điện thoại ngừng trả lời giữa chừng.' : '';
    return `Đã kéo ${v.count} tin, từ ${day(v.oldest_at)} đến ${day(v.newest_at)}.${tail}`;
  }
  if (v.ended === 'no_reply') return 'Điện thoại không trả lời sau 60 giây. Kiểm tra điện thoại đang bật mạng và mở WhatsApp, rồi thử lại.';
  if (v.ended === 'error') return 'Lượt kéo bị lỗi. Thử lại sau ít phút.';
  return 'Điện thoại không trả tin nào.';
}

export async function startPull(account: string, conversationId: string, o: { anchor?: { messageId: string; fromMe: boolean; atMs: number } | null; max?: number; sinceMs?: number | null }): Promise<{ ok: true } | { ok: false; error: string }> {
  return startHistoryPull(account, conversationId, o);
}

export { historyPullStatus, phoneKey };
