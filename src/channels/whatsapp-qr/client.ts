// Gọi dịch vụ cầu nối WhatsApp quét mã (container bot-cs-wa): bắt đầu quét, đọc mã QR, trạng thái phiên, đăng xuất, tải ảnh khách gửi.
// Chữ ký như các cầu nối khác (GET ký trên đường dẫn kèm query, POST ký trên thân). Không log mã QR, số điện thoại hay nội dung.
import { whatsappQrTarget } from '../bridge/client.js';
import { bridgeHeaders } from '../bridge/signature.js';

export class WhatsappQrError extends Error {
  constructor(public code: 'unreachable' | 'busy' | 'not_found' | 'rejected', message: string) {
    super(message);
    this.name = 'WhatsappQrError';
  }
}

const UNREACHABLE = 'Chưa nối được dịch vụ WhatsApp quét mã trên máy chủ (container bot-cs-wa chưa chạy?). Báo IT kiểm tra rồi thử lại';

type Json = Record<string, unknown>;

async function call(method: 'GET' | 'POST', path: string, body?: Json, fetchFn: typeof fetch = fetch, timeoutMs = 10_000): Promise<{ status: number; json: Json | null; raw?: Response }> {
  const { base, secret } = whatsappQrTarget();
  const raw = body ? JSON.stringify(body) : '';
  const url = new URL(path, base);
  try {
    const res = await fetchFn(url, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...bridgeHeaders(secret, method === 'GET' ? url.pathname + url.search : raw) },
      ...(body ? { body: raw } : {}),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    return { status: res.status, json: null, raw: res };
  } catch {
    throw new WhatsappQrError('unreachable', UNREACHABLE);
  }
}

async function callJson(method: 'GET' | 'POST', path: string, body?: Json, fetchFn?: typeof fetch): Promise<{ status: number; json: Json }> {
  const r = await call(method, path, body, fetchFn);
  const json = (await r.raw!.json().catch(() => null)) as Json | null;
  if (r.status === 401) throw new WhatsappQrError('rejected', 'Dịch vụ WhatsApp quét mã từ chối chữ ký (khoá không khớp). Báo IT');
  if (!json) throw new WhatsappQrError('unreachable', UNREACHABLE);
  return { status: r.status, json };
}

export type PairingView =
  | { status: 'starting' }
  | { status: 'qr'; qr: string }
  | { status: 'connected'; account: string; phone: string; name: string | null }
  | { status: 'expired' | 'failed' };

export async function startPairing(fetchFn?: typeof fetch): Promise<string> {
  const { json } = await callJson('POST', '/internal/wa/pair/start', {}, fetchFn);
  if (json.ok === true && typeof json.id === 'string') return json.id;
  if (json.error === 'busy') throw new WhatsappQrError('busy', 'Đang có một phiên quét mã khác chưa xong. Đợi vài phút hoặc đóng hộp quét mã cũ rồi thử lại');
  throw new WhatsappQrError('rejected', 'Dịch vụ WhatsApp quét mã không mở được phiên mới');
}

export async function pairingStatus(id: string, fetchFn?: typeof fetch): Promise<PairingView> {
  const { status, json } = await callJson('GET', `/internal/wa/pair/${encodeURIComponent(id)}`, undefined, fetchFn);
  if (status === 404) throw new WhatsappQrError('not_found', 'Phiên quét mã đã hết hạn, bấm quét lại');
  const st = json.status;
  if (st === 'qr' && typeof json.qr === 'string' && json.qr.length < 600) return { status: 'qr', qr: json.qr };
  if (st === 'connected' && typeof json.account === 'string' && typeof json.phone === 'string') {
    return { status: 'connected', account: json.account, phone: json.phone, name: typeof json.name === 'string' ? json.name.slice(0, 120) : null };
  }
  if (st === 'expired' || st === 'failed') return { status: st };
  return { status: 'starting' };
}

export async function cancelPairing(id: string, fetchFn?: typeof fetch): Promise<void> {
  await callJson('POST', `/internal/wa/pair/${encodeURIComponent(id)}/cancel`, {}, fetchFn).catch(() => undefined);
}

export type SessionState = 'qr' | 'connecting' | 'open' | 'reconnecting' | 'relink' | 'closed' | 'none' | 'unreachable';

export async function sessionState(account: string, fetchFn?: typeof fetch): Promise<SessionState> {
  try {
    const { json } = await callJson('GET', `/internal/wa/status?account=${encodeURIComponent(account)}`, undefined, fetchFn);
    const s = json.state;
    return s === 'qr' || s === 'connecting' || s === 'open' || s === 'reconnecting' || s === 'relink' || s === 'closed' || s === 'none' ? s : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

export async function logoutSession(account: string, fetchFn?: typeof fetch): Promise<boolean> {
  const { json } = await callJson('POST', '/internal/wa/logout', { account }, fetchFn);
  return json.ok === true;
}

/** Ảnh khách gửi hoặc nhân viên đã gửi: cầu nối tải từ WhatsApp và giải mã lúc xem */
export async function fetchQrMedia(account: string, id: string, fetchFn?: typeof fetch): Promise<{ ok: true; body: Buffer; contentType: string } | { ok: false; reason: 'not_found' | 'upstream' }> {
  try {
    const r = await call('GET', `/internal/wa/media?account=${encodeURIComponent(account)}&id=${encodeURIComponent(id)}`, undefined, fetchFn, 15_000);
    if (r.status === 404) return { ok: false, reason: 'not_found' };
    if (r.status !== 200) return { ok: false, reason: 'upstream' };
    const type = (r.raw!.headers.get('content-type') ?? '').split(';')[0]!.trim();
    // Tệp không phải ảnh (tài liệu, video, tin thoại) chỉ đi qua đường tải tệp, không bao giờ vẽ như ảnh
    const kind = r.raw!.headers.get('x-wa-kind');
    if (!/^image\/(jpeg|png|webp)$/.test(type) || (kind !== null && kind !== 'image')) return { ok: false, reason: 'upstream' };
    const body = Buffer.from(await r.raw!.arrayBuffer());
    return body.length > 12 * 1024 * 1024 ? { ok: false, reason: 'upstream' } : { ok: true, body, contentType: type };
  } catch {
    return { ok: false, reason: 'upstream' };
  }
}

/** Giới hạn tệp khách gửi tải qua botHub (cùng giới hạn giữ tham chiếu ở cầu nối) */
export const QR_FILE_MAX_BYTES = 50 * 1024 * 1024;

/** Tệp khách gửi (tài liệu, video, tin thoại): cầu nối tải từ WhatsApp và giải mã lúc bấm; chỉ nhận loại không phải ảnh. Nội dung do khách đặt nên loại tệp bên cầu nối không được tin */
export async function fetchQrFile(account: string, id: string, fetchFn?: typeof fetch): Promise<{ ok: true; body: Buffer } | { ok: false; reason: 'not_found' | 'too_large' | 'upstream' }> {
  try {
    const r = await call('GET', `/internal/wa/media?account=${encodeURIComponent(account)}&id=${encodeURIComponent(id)}`, undefined, fetchFn, 60_000);
    if (r.status === 404) return { ok: false, reason: 'not_found' };
    if (r.status !== 200) return { ok: false, reason: 'upstream' };
    const kind = r.raw!.headers.get('x-wa-kind');
    if (kind !== 'document' && kind !== 'video' && kind !== 'audio') return { ok: false, reason: 'upstream' };
    const declared = Number(r.raw!.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > QR_FILE_MAX_BYTES) return { ok: false, reason: 'too_large' };
    const body = Buffer.from(await r.raw!.arrayBuffer());
    return body.length > QR_FILE_MAX_BYTES ? { ok: false, reason: 'too_large' } : { ok: true, body };
  } catch {
    return { ok: false, reason: 'upstream' };
  }
}

/** Địa chỉ ảnh đại diện hiện tại của khách (cầu nối chỉ hỏi WhatsApp tối đa một lần mỗi ngày cho mỗi khách, còn lại trả kết quả đã nhớ); null = không có */
export async function fetchQrAvatar(account: string, conversationId: string, fetchFn?: typeof fetch): Promise<string | null> {
  try {
    const { json } = await callJson('GET', `/internal/wa/avatar?account=${encodeURIComponent(account)}&conversation_id=${encodeURIComponent(conversationId)}`, undefined, fetchFn);
    return json.ok === true && typeof json.url === 'string' ? json.url : null;
  } catch {
    return null;
  }
}

export interface PullView {
  state: 'idle' | 'running' | 'done';
  conversation_id: string | null;
  count: number;
  oldest_at: number | null;
  newest_at: number | null;
  ended: 'cap' | 'since' | 'exhausted' | 'empty' | 'no_reply' | 'timeout' | 'error' | null;
  started_at: number | null;
}

export interface PullOptions {
  /** Mốc tin cũ nhất botHub đang có (kéo các tin cũ hơn mốc này) */
  anchor?: { messageId: string; fromMe: boolean; atMs: number } | null;
  max?: number;
  /** Bỏ tin cũ hơn mốc này (ms); gặp tin cũ hơn thì dừng */
  sinceMs?: number | null;
}

/** Nhờ cầu nối kéo tin cũ của MỘT người (chạy nền ở cầu nối; hỏi tiến độ bằng historyPullStatus). Lý do từ chối trả ở `error`. */
export async function startHistoryPull(account: string, conversationId: string, o: PullOptions = {}, fetchFn?: typeof fetch): Promise<{ ok: true } | { ok: false; error: string }> {
  const { json } = await callJson('POST', '/internal/wa/history/pull', {
    account, conversation_id: conversationId,
    ...(o.max ? { max: o.max } : {}),
    ...(o.sinceMs ? { since_ms: o.sinceMs } : {}),
    ...(o.anchor ? { anchor: { message_id: o.anchor.messageId, from_me: o.anchor.fromMe, at_ms: o.anchor.atMs } } : {}),
  }, fetchFn);
  return json.ok === true ? { ok: true } : { ok: false, error: typeof json.error === 'string' ? json.error : 'rejected' };
}

export async function historyPullStatus(account: string, fetchFn?: typeof fetch): Promise<PullView | null> {
  try {
    const { json } = await callJson('GET', `/internal/wa/history/status?account=${encodeURIComponent(account)}`, undefined, fetchFn);
    if (json.ok !== true) return null;
    const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return {
      state: json.state === 'running' || json.state === 'done' ? json.state : 'idle',
      conversation_id: typeof json.conversation_id === 'string' ? json.conversation_id : null,
      count: n(json.count) ?? 0, oldest_at: n(json.oldest_at), newest_at: n(json.newest_at), started_at: n(json.started_at),
      ended: ['cap', 'since', 'exhausted', 'empty', 'no_reply', 'timeout', 'error'].includes(String(json.ended)) ? (json.ended as PullView['ended']) : null,
    };
  } catch {
    return null;
  }
}

/** Danh sách người được đồng bộ ở cầu nối (số quốc tế chỉ chữ số) và số tin đã bỏ từ lần khởi động cầu nối; null = không hỏi được */
export async function getSyncList(account: string, fetchFn?: typeof fetch): Promise<{ phones: string[]; dropped: number } | null> {
  try {
    const { json } = await callJson('GET', `/internal/wa/sync-list?account=${encodeURIComponent(account)}`, undefined, fetchFn);
    if (json.ok !== true || !Array.isArray(json.phones)) return null;
    return { phones: json.phones.filter((p): p is string => typeof p === 'string'), dropped: typeof json.dropped === 'number' ? json.dropped : 0 };
  } catch {
    return null;
  }
}

/** Đẩy danh sách xuống cầu nối (trống = đồng bộ mọi người). false = cầu nối không nhận. */
export async function setSyncList(account: string, phones: string[], fetchFn?: typeof fetch): Promise<boolean> {
  const { json } = await callJson('POST', '/internal/wa/sync-list', { account, phones }, fetchFn);
  return json.ok === true;
}
