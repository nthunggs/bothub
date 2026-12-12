// Hỏi cầu nối lịch sử một hội thoại để lấy địa chỉ ảnh mà nền tảng đã lưu cho các tin phía cửa hàng gửi (dùng cho việc dọn ảnh nhân viên gửi ở Zalo OA).
// Yêu cầu GET ký trên đường dẫn kèm query (hợp đồng của cầu nối Zalo). Không ghi địa chỉ ảnh hay mã hội thoại ra log.
import { bridgeTarget } from './client.js';
import { bridgeHeaders } from './signature.js';

/**
 * Số tin gần nhất hỏi mỗi lần. Zalo OA chỉ cho đọc lại 40 tin gần nhất của một hội thoại: hỏi quá mức đó thì Zalo từ chối cả lượt
 * (đo 09/12/2026: hội thoại trên 40 tin hỏi 50 bị từ chối, hỏi 40 thì được).
 */
export const BRIDGE_HISTORY_LIMIT = 40;
const TIMEOUT_MS = 25_000;

export interface SentImages {
  messageId: string;
  /** Giờ nền tảng ghi cho tin, tính bằng giây */
  at: number;
  /** Địa chỉ từng ảnh của tin, đúng thứ tự; ảnh nền tảng không trả địa chỉ là null */
  images: (string | null)[];
}
export type SentImagesResult = { ok: true; items: SentImages[] } | { ok: false; reason: 'not_configured' | 'bridge_error' };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Các tin có ảnh do phía cửa hàng gửi (nhân viên, bot) trong những tin gần nhất của hội thoại. */
export async function fetchSentImages(source: 'zalo_oa', account: string, conversation: string, fetchFn: typeof fetch = fetch): Promise<SentImagesResult> {
  const { base, secret } = bridgeTarget(source);
  if (!base || !secret) return { ok: false, reason: 'not_configured' };
  const url = new URL('/internal/bot/history', base);
  url.search = new URLSearchParams({ source, account, conversation_id: conversation, limit: String(BRIDGE_HISTORY_LIMIT) }).toString();
  let body: unknown;
  try {
    const res = await fetchFn(url, { headers: bridgeHeaders(secret, url.pathname + url.search), signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    body = await res.json();
  } catch {
    return { ok: false, reason: 'bridge_error' };
  }
  const events = obj(body)?.events;
  if (!Array.isArray(events)) return { ok: false, reason: 'bridge_error' };
  const items: SentImages[] = [];
  for (const e of events.slice(0, 200)) {
    const o = obj(e);
    const messageId = typeof o?.message_id === 'string' ? o.message_id : '';
    if (!o || !messageId || o.sender === 'customer') continue;
    const images = (Array.isArray(o.attachments) ? o.attachments : [])
      .map(obj)
      .filter((a) => a?.type === 'image')
      .map((a) => (typeof a!.url === 'string' && a!.url.startsWith('https://') ? a!.url : null));
    if (images.length) items.push({ messageId, at: Number(o.created_at) || 0, images });
  }
  return { ok: true, items };
}
