// Gửi cảnh báo của worker cho Lark: ưu tiên tin nhắn riêng cho một người qua app Lark sẵn có (LARK_APP_ID/SECRET + LARK_ALERT_OPEN_ID),
// không đủ thì dùng webhook nhóm (đường dự phòng), không có gì thì chỉ ghi log. Không ghi token, secret hay nội dung tin ra log.
import { logger } from '../worker/log.js';

export const LARK_API = 'https://open.larksuite.com/open-apis';
const CALL_TIMEOUT_MS = 5000;
/** Đổi token sớm hơn hạn này để không dùng token sắp hết hạn giữa chừng */
const TOKEN_MARGIN_MS = 60_000;

export interface LarkAlertConfig {
  appId: string;
  appSecret: string;
  /** open_id Lark của người nhận tin riêng */
  openId: string;
  /** Webhook bot tuỳ chỉnh của nhóm; chỉ nhận https */
  webhook: string;
  /** Mã nhóm Lark mà bot của app đang ở: có thì bot của app nhắn vào nhóm này thay cho tin riêng */
  chatId?: string;
}

let cached: { key: string; token: string; expiresAt: number } | null = null;
let inflight: { key: string; p: Promise<string | null> } | null = null;

/** Chỉ dùng trong test */
export function resetLarkAlertTokenCache(): void {
  cached = null;
  inflight = null;
}

export function canSendDirect(c: LarkAlertConfig): boolean {
  return !!(c.appId && c.appSecret && (c.openId || c.chatId));
}

export function canSendWebhook(c: LarkAlertConfig): boolean {
  return /^https:\/\//.test(c.webhook);
}

/** Có ít nhất một đường gửi thì mới đáng làm việc */
export function larkAlertConfigured(c: LarkAlertConfig): boolean {
  return canSendDirect(c) || canSendWebhook(c);
}

async function callJson(fetchFn: typeof fetch, url: string, init: RequestInit): Promise<{ code?: unknown; [k: string]: unknown } | null> {
  const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  // Lark trả mã lỗi trong thân cả khi HTTP 4xx (vd. 99991672 thiếu quyền gửi tin): đọc thân để log được mã
  const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
  if (!res.ok) return body && body.code !== undefined && body.code !== 0 ? body : null;
  return body ?? {};
}

async function fetchToken(c: LarkAlertConfig, fetchFn: typeof fetch): Promise<string | null> {
  const body = await callJson(fetchFn, `${LARK_API}/auth/v3/tenant_access_token/internal`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app_id: c.appId, app_secret: c.appSecret }),
  });
  const token = body?.tenant_access_token;
  if (body?.code !== 0 || typeof token !== 'string' || !token) {
    logger.warn({ code: body?.code ?? null }, 'lấy token app Lark để báo lỗi');
    return null;
  }
  const expire = typeof body.expire === 'number' && body.expire > 0 ? body.expire : 600;
  cached = { key: c.appId + c.appSecret, token, expiresAt: Date.now() + Math.max(0, expire * 1000 - TOKEN_MARGIN_MS) };
  return token;
}

async function getToken(c: LarkAlertConfig, fetchFn: typeof fetch): Promise<string | null> {
  const key = c.appId + c.appSecret;
  if (cached && cached.key === key && cached.expiresAt > Date.now()) return cached.token;
  // Nhiều tin gửi song song dùng chung một lời gọi lấy token
  if (inflight?.key === key) return inflight.p;
  const p = fetchToken(c, fetchFn).catch((e) => {
    logger.warn({ err: (e as Error).name }, 'lấy token app Lark để báo lỗi');
    return null;
  });
  inflight = { key, p };
  try {
    return await p;
  } finally {
    if (inflight?.p === p) inflight = null;
  }
}

/** Gửi tin riêng cho một người qua app Lark; trả message_id của tin vừa gửi; null khi lỗi, chuỗi rỗng khi Lark nhận nhưng không trả mã tin. */
export async function sendLarkDirectMessage(c: Pick<LarkAlertConfig, 'appId' | 'appSecret' | 'openId' | 'chatId'>, text: string, fetchFn: typeof fetch = fetch): Promise<string | null> {
  return sendLarkDirect(c, 'text', { text }, fetchFn);
}

/** Gửi tin riêng dạng thẻ (Lark Card 2.0, msg_type interactive) cho một người; kết quả như sendLarkDirectMessage. */
export async function sendLarkDirectCard(c: Pick<LarkAlertConfig, 'appId' | 'appSecret' | 'openId'>, card: object, fetchFn: typeof fetch = fetch): Promise<string | null> {
  return sendLarkDirect(c, 'interactive', card, fetchFn);
}

async function sendLarkDirect(c: Pick<LarkAlertConfig, 'appId' | 'appSecret' | 'openId' | 'chatId'>, msgType: 'text' | 'interactive', content: object, fetchFn: typeof fetch): Promise<string | null> {
  const cfg: LarkAlertConfig = { ...c, webhook: '' };
  try {
    const token = await getToken(cfg, fetchFn);
    if (!token) return null;
    // Có mã nhóm thì nhắn vào nhóm (bot của app phải đang ở trong nhóm); không thì nhắn riêng cho một người
    const body = await callJson(fetchFn, `${LARK_API}/im/v1/messages?receive_id_type=${c.chatId ? 'chat_id' : 'open_id'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ receive_id: c.chatId || c.openId, msg_type: msgType, content: JSON.stringify(content) }),
    });
    if (body?.code === 0) {
      const id = (body.data as { message_id?: unknown } | undefined)?.message_id;
      return typeof id === 'string' && id ? id : '';
    }
    // Token hỏng giữa chừng thì bỏ để lượt sau lấy lại
    cached = null;
    logger.warn({ code: body?.code ?? null }, 'gửi tin riêng Lark lỗi');
    return null;
  } catch (e) {
    logger.warn({ err: (e as Error).name }, 'gửi tin riêng Lark lỗi');
    return null;
  }
}

async function sendDirect(c: LarkAlertConfig, text: string, fetchFn: typeof fetch): Promise<boolean> {
  return (await sendLarkDirectMessage(c, text, fetchFn)) !== null;
}

async function sendWebhook(webhook: string, text: string, fetchFn: typeof fetch): Promise<boolean> {
  try {
    const body = await callJson(fetchFn, webhook, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ msg_type: 'text', content: { text } }),
    });
    // Lark trả 200 kèm mã lỗi trong thân (vd sai khoá, chặn từ khoá)
    const code = body ? (body.code ?? body.StatusCode) : null;
    if (body && (code === undefined || code === 0)) return true;
    logger.warn({ code: code ?? null }, 'gửi webhook Lark lỗi');
    return false;
  } catch (e) {
    logger.warn({ err: (e as Error).name }, 'gửi webhook Lark lỗi');
    return false;
  }
}

/** Token truy cập của app (tenant access token), dùng chung bộ nhớ đệm với việc gửi cảnh báo. null khi chưa cấu hình app hoặc Lark từ chối. */
export async function larkTenantToken(app: Pick<LarkAlertConfig, 'appId' | 'appSecret'>, fetchFn: typeof fetch = fetch): Promise<string | null> {
  if (!app.appId || !app.appSecret) return null;
  return getToken({ ...app, openId: '', webhook: '' }, fetchFn);
}

/** Tên bot của app Lark, để màn Cài đặt ghi rõ đang gửi bằng bot nào. null khi chưa cấu hình app, app chưa bật bot, hoặc Lark không trả lời. */
export async function getLarkBotName(app: Pick<LarkAlertConfig, 'appId' | 'appSecret'>, fetchFn: typeof fetch = fetch): Promise<string | null> {
  if (!app.appId || !app.appSecret) return null;
  try {
    const token = await getToken({ ...app, openId: '', webhook: '' }, fetchFn);
    if (!token) return null;
    const body = await callJson(fetchFn, `${LARK_API}/bot/v3/info`, { headers: { Authorization: `Bearer ${token}` } });
    const name = (body?.bot as { app_name?: unknown } | undefined)?.app_name;
    return body?.code === 0 && typeof name === 'string' && name ? name : null;
  } catch {
    return null;
  }
}

export interface LarkChat {
  id: string;
  name: string;
}
export type LarkChatsResult = { ok: true; chats: LarkChat[] } | { ok: false; reason: 'no_app' | 'no_scope' | 'failed' };
/** Mã Lark trả khi app thiếu quyền gọi một API */
const LARK_NO_SCOPE = 99991672;
const CHAT_PAGES_MAX = 5;

/**
 * Các nhóm Lark mà bot của app đang là thành viên (để chọn nhóm nhận cảnh báo). App cần quyền đọc danh sách nhóm (im:chat:readonly);
 * thiếu quyền trả no_scope. Tối đa 500 nhóm.
 */
export async function listLarkBotChats(app: Pick<LarkAlertConfig, 'appId' | 'appSecret'>, fetchFn: typeof fetch = fetch): Promise<LarkChatsResult> {
  if (!app.appId || !app.appSecret) return { ok: false, reason: 'no_app' };
  try {
    const token = await getToken({ ...app, openId: '', webhook: '' }, fetchFn);
    if (!token) return { ok: false, reason: 'failed' };
    const chats: LarkChat[] = [];
    let pageToken = '';
    for (let i = 0; i < CHAT_PAGES_MAX; i++) {
      const body = await callJson(fetchFn, `${LARK_API}/im/v1/chats?page_size=100${pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ''}`, { headers: { Authorization: `Bearer ${token}` } });
      if (body?.code === LARK_NO_SCOPE) return { ok: false, reason: 'no_scope' };
      if (body?.code !== 0) return { ok: false, reason: 'failed' };
      const data = (body.data ?? {}) as { items?: { chat_id?: unknown; name?: unknown }[]; has_more?: unknown; page_token?: unknown };
      for (const c of Array.isArray(data.items) ? data.items : []) {
        if (typeof c.chat_id === 'string' && c.chat_id) chats.push({ id: c.chat_id, name: typeof c.name === 'string' && c.name ? c.name.slice(0, 120) : 'Nhóm chưa đặt tên' });
      }
      pageToken = data.has_more === true && typeof data.page_token === 'string' ? data.page_token : '';
      if (!pageToken) break;
    }
    return { ok: true, chats };
  } catch (e) {
    logger.warn({ err: (e as Error).name }, 'đọc danh sách nhóm Lark của bot lỗi');
    return { ok: false, reason: 'failed' };
  }
}

/** Gửi một tin cảnh báo. Trả true khi Lark nhận; không bao giờ ném lỗi. */
export async function sendLarkAlert(c: LarkAlertConfig, text: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  if (canSendDirect(c) && (await sendDirect(c, text, fetchFn))) return true;
  if (canSendWebhook(c)) return sendWebhook(c.webhook, text, fetchFn);
  if (!canSendDirect(c)) logger.warn('chưa cấu hình nơi nhận cảnh báo Lark, bỏ qua tin');
  return false;
}
