// Cài đặt cảnh báo Lark, sửa ở Cài đặt bot → Cảnh báo Lark: bật/tắt từng loại, người nhận, gửi bằng bot nào.
// Giá trị trong bảng settings thắng; mục nào chưa đặt thì theo .env (LARK_ALERT_OPEN_ID, LARK_ALERT_WEBHOOK) như trước khi có màn này.
import { integ } from './integration-config.js';
import { one, query } from '../db/index.js';
import { decrypt } from './crypto.js';
import type { LarkAlertConfig } from './lark-alert.js';

export const LARK_ALERT_KEYS = {
  /** Báo khi máy chủ botHub không trả lời; mặc định bật */
  serverWatch: 'lark_alert_server_watch',
  /** Báo từng hội thoại chờ nhân viên quá ngưỡng; mặc định tắt */
  wait: 'lark_alert_wait',
  /** Lúc bật báo khách chờ gần nhất (ISO): chỉ báo hội thoại quá ngưỡng sau mốc này, không báo bù phần tồn */
  waitOnAt: 'lark_alert_wait_on_at',
  /** id người dùng botHub nhận tin riêng (lấy open_id Lark của người đó) */
  recipient: 'lark_alert_recipient_user_id',
  /** direct = tin riêng từ bot của app Lark botHub; webhook = bot tuỳ chỉnh của một nhóm Lark */
  route: 'lark_alert_route',
  /** Webhook bot nhóm, đã mã hoá; chuỗi rỗng = đã xoá */
  webhook: 'lark_alert_webhook_enc',
  /** Webhook bot của nhóm nhận cảnh báo đánh giá cần xử lý (nhóm quản lý), đã mã hoá; chuỗi rỗng hoặc chưa đặt = không gửi nhóm */
  reviewWebhook: 'lark_alert_review_webhook_enc',
  /** Nhóm nhận cảnh báo đánh giá qua chính bot của app Lark: mã nhóm và tên nhóm lúc chọn; chuỗi rỗng hoặc chưa đặt = không dùng */
  reviewChatId: 'lark_alert_review_chat_id',
  reviewChatName: 'lark_alert_review_chat_name',
} as const;

export type LarkAlertRoute = 'direct' | 'webhook';

/** Chỉ nhận webhook bot tuỳ chỉnh của Lark/Feishu: máy chủ sẽ gọi địa chỉ này nên không cho địa chỉ tuỳ ý */
export const LARK_WEBHOOK_RE = /^https:\/\/open\.(larksuite\.com|feishu\.cn)\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9-]{8,}$/;

export interface LarkAlertState {
  route: LarkAlertRoute;
  serverWatchEnabled: boolean;
  waitEnabled: boolean;
  waitOnAt: string | null;
  /** open_id người nhận tin riêng đang có hiệu lực (không gửi ra trình duyệt) */
  recipientOpenId: string;
  /** Webhook đang có hiệu lực (không gửi ra trình duyệt) */
  webhook: string;
  /** Webhook của nhóm nhận cảnh báo đánh giá (không gửi ra trình duyệt); rỗng = chưa đặt */
  reviewWebhook: string;
  /** Nhóm nhận cảnh báo đánh giá qua bot của app Lark; rỗng = chưa chọn */
  reviewChatId: string;
  reviewChatName: string;
  /** Cấu hình đưa thẳng cho sendLarkAlert */
  config: LarkAlertConfig;
}

export interface LarkAlertInputs {
  appId: string;
  appSecret: string;
  route: LarkAlertRoute;
  recipientOpenId: string;
  webhook: string;
}

/** Gửi qua bot nhóm thì chỉ dùng webhook; gửi tin riêng thì webhook (nếu có) là đường dự phòng khi tin riêng lỗi. */
export function buildLarkAlertConfig(i: LarkAlertInputs): LarkAlertConfig {
  if (i.route === 'webhook') return { appId: '', appSecret: '', openId: '', webhook: i.webhook };
  return { appId: i.appId, appSecret: i.appSecret, openId: i.recipientOpenId, webhook: i.webhook };
}

/** Cấu hình chỉ theo .env: dùng khi không đọc được DB (máy chủ hỏng thường kéo theo lúc này), để cảnh báo sức khoẻ vẫn đi được. */
export function envLarkAlertConfig(): LarkAlertConfig {
  const e = integ();
  return { appId: e.LARK_APP_ID, appSecret: e.LARK_APP_SECRET, openId: e.LARK_ALERT_OPEN_ID, webhook: e.LARK_ALERT_WEBHOOK };
}

function plainWebhook(stored: unknown, fallback: string): string {
  if (typeof stored !== 'string') return fallback;
  if (!stored) return '';
  try {
    return decrypt(stored);
  } catch {
    return '';
  }
}

export async function loadLarkAlertState(): Promise<LarkAlertState> {
  const e = integ();
  const rows = await query<{ key: string; value: unknown }>('SELECT key, value FROM settings WHERE key = ANY($1::text[])', [Object.values(LARK_ALERT_KEYS)]);
  const s = new Map(rows.map((r) => [r.key, r.value]));
  const route: LarkAlertRoute = s.get(LARK_ALERT_KEYS.route) === 'webhook' ? 'webhook' : 'direct';
  let recipientOpenId = e.LARK_ALERT_OPEN_ID;
  const uid = s.get(LARK_ALERT_KEYS.recipient);
  if (typeof uid === 'number') {
    // Người nhận đã bị khoá hoặc mất liên kết Lark thì quay về người đặt trong .env, không để cảnh báo rơi mất
    const u = await one<{ lark_open_id: string | null }>('SELECT lark_open_id FROM users WHERE id=$1 AND active', [uid]);
    if (u?.lark_open_id) recipientOpenId = u.lark_open_id;
  }
  const webhook = plainWebhook(s.get(LARK_ALERT_KEYS.webhook), e.LARK_ALERT_WEBHOOK);
  const on = s.get(LARK_ALERT_KEYS.waitOnAt);
  return {
    route,
    serverWatchEnabled: s.get(LARK_ALERT_KEYS.serverWatch) !== false,
    waitEnabled: s.get(LARK_ALERT_KEYS.wait) === true,
    waitOnAt: typeof on === 'string' && !Number.isNaN(Date.parse(on)) ? on : null,
    recipientOpenId,
    webhook,
    reviewWebhook: plainWebhook(s.get(LARK_ALERT_KEYS.reviewWebhook), ''),
    reviewChatId: typeof s.get(LARK_ALERT_KEYS.reviewChatId) === 'string' ? (s.get(LARK_ALERT_KEYS.reviewChatId) as string) : '',
    reviewChatName: typeof s.get(LARK_ALERT_KEYS.reviewChatName) === 'string' ? (s.get(LARK_ALERT_KEYS.reviewChatName) as string) : '',
    config: buildLarkAlertConfig({ appId: e.LARK_APP_ID, appSecret: e.LARK_APP_SECRET, route, recipientOpenId, webhook }),
  };
}
