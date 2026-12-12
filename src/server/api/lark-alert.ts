// Cài đặt bot → Cảnh báo và báo cáo → Cảnh báo Lark (chỉ Quản trị): xem đang gửi bằng bot nào cho ai, bật/tắt từng loại, đổi người nhận hoặc bot nhóm, gửi tin thử.
// Không trả open_id, webhook hay secret ra trình duyệt; nhật ký thao tác cũng không ghi các giá trị đó.
import { Hono } from 'hono';
import { z } from 'zod';
import { integ } from '../../lib/integration-config.js';
import { getSetting, query, setSetting } from '../../db/index.js';
import { encrypt, last4 } from '../../lib/crypto.js';
import { getLarkBotName, larkAlertConfigured, listLarkBotChats, sendLarkAlert } from '../../lib/lark-alert.js';
import { reviewGroupConfigs } from '../../inbox/google-review-alerts.js';
import { LARK_ALERT_KEYS, LARK_WEBHOOK_RE, loadLarkAlertState } from '../../lib/lark-alert-settings.js';
import { requireRole } from '../access.js';
import { audit } from '../audit.js';
import type { AppEnv } from '../auth-middleware.js';
import { HttpError, parseBody } from '../util.js';

export const larkAlertRoutes = new Hono<AppEnv>();
larkAlertRoutes.use('*', requireRole('admin', 'Chỉ Quản trị xem và đổi được cảnh báo Lark'));

interface Candidate {
  id: number;
  display_name: string;
  lark_open_id: string;
}

/** Người nhận chọn được: đang hoạt động và đã đăng nhập botHub bằng Lark (mới có open_id để bot nhắn riêng) */
const candidates = (): Promise<Candidate[]> =>
  query<Candidate>('SELECT id::int AS id, display_name, lark_open_id FROM users WHERE active AND lark_open_id IS NOT NULL ORDER BY display_name, id');

async function view(fetchFn: typeof fetch = fetch): Promise<Record<string, unknown>> {
  const e = integ();
  const [st, users, botName, waitMinutes] = await Promise.all([
    loadLarkAlertState(),
    candidates(),
    getLarkBotName({ appId: e.LARK_APP_ID, appSecret: e.LARK_APP_SECRET }, fetchFn),
    getSetting<unknown>('inbox_wait_minutes', 15),
  ]);
  const recipient = st.recipientOpenId ? users.find((u) => u.lark_open_id === st.recipientOpenId) : undefined;
  return {
    bot: { configured: Boolean(e.LARK_APP_ID && e.LARK_APP_SECRET), app_id: e.LARK_APP_ID || null, name: botName },
    route: st.route,
    recipient_user_id: recipient?.id ?? null,
    recipient_name: recipient?.display_name ?? null,
    /** Có người nhận nhưng không khớp người dùng nào (open_id đặt tay trong .env) */
    recipient_set: Boolean(st.recipientOpenId),
    recipients: users.map((u) => ({ id: u.id, name: u.display_name })),
    webhook_set: Boolean(st.webhook),
    webhook_tail: st.webhook ? last4(st.webhook) : '',
    /** Nhóm nhận cảnh báo đánh giá cần xử lý (webhook bot nhóm) */
    review_webhook_set: Boolean(st.reviewWebhook),
    review_webhook_tail: st.reviewWebhook ? last4(st.reviewWebhook) : '',
    /** Nhóm nhận cảnh báo đánh giá qua chính bot của app Lark */
    review_chat_set: Boolean(st.reviewChatId),
    review_chat_name: st.reviewChatId ? st.reviewChatName || 'Nhóm đã chọn' : null,
    server_watch: st.serverWatchEnabled,
    wait: st.waitEnabled,
    wait_minutes: typeof waitMinutes === 'number' ? waitMinutes : 15,
    can_send: larkAlertConfigured(st.config),
  };
}

larkAlertRoutes.get('/', async (c) => c.json(await view()));

const CHATS_ERROR: Record<'no_app' | 'no_scope' | 'failed', string> = {
  no_app: 'Máy chủ chưa cấu hình app Lark nên chưa dùng được bot của app',
  no_scope: 'App Lark chưa có quyền đọc danh sách nhóm (im:chat:readonly). Thêm quyền này cho app và phát hành bản mới của app, rồi thử lại',
  failed: 'Lark chưa trả được danh sách nhóm, thử lại sau',
};

// Các nhóm Lark mà bot của app đang ở, để chọn nhóm quản lý nhận cảnh báo đánh giá
larkAlertRoutes.get('/chats', async (c) => {
  const e = integ();
  const list = await listLarkBotChats({ appId: e.LARK_APP_ID, appSecret: e.LARK_APP_SECRET });
  c.header('Cache-Control', 'private, no-store');
  return c.json(list.ok ? { chats: list.chats, error: null } : { chats: [], error: CHATS_ERROR[list.reason] });
});

const Patch = z
  .object({
    server_watch: z.boolean(),
    wait: z.boolean(),
    route: z.enum(['direct', 'webhook']),
    recipient_user_id: z.number().int().positive(),
    /** Chuỗi rỗng = xoá webhook đang lưu */
    webhook: z.string().trim().max(400),
    /** Webhook bot của nhóm nhận cảnh báo đánh giá; chuỗi rỗng = xoá */
    review_webhook: z.string().trim().max(400),
    /** Mã nhóm Lark mà bot của app đang ở (lấy từ GET /chats); chuỗi rỗng = bỏ nhóm */
    review_chat_id: z.string().trim().max(100),
  })
  .partial()
  .strict();

larkAlertRoutes.put('/', async (c) => {
  const body = await parseBody(c, Patch);
  const e = integ();
  const st = await loadLarkAlertState();
  const users = await candidates();
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  const writes: [string, unknown][] = [];

  let recipientOpenId = st.recipientOpenId;
  if (body.recipient_user_id !== undefined) {
    const u = users.find((x) => x.id === body.recipient_user_id);
    if (!u) throw new HttpError(400, 'Người nhận phải là người dùng đang hoạt động và đã đăng nhập botHub bằng Lark');
    if (u.lark_open_id !== st.recipientOpenId) {
      before.recipient = users.find((x) => x.lark_open_id === st.recipientOpenId)?.display_name ?? null;
      after.recipient = u.display_name;
      writes.push([LARK_ALERT_KEYS.recipient, u.id]);
      recipientOpenId = u.lark_open_id;
    }
  }

  let webhook = st.webhook;
  if (body.webhook !== undefined && body.webhook !== st.webhook) {
    if (body.webhook && !LARK_WEBHOOK_RE.test(body.webhook)) throw new HttpError(400, 'Webhook phải là địa chỉ bot tuỳ chỉnh của Lark, dạng https://open.larksuite.com/open-apis/bot/v2/hook/…');
    before.webhook = st.webhook ? 'đã có' : 'chưa có';
    after.webhook = body.webhook ? 'đã đổi' : 'đã xoá';
    writes.push([LARK_ALERT_KEYS.webhook, body.webhook ? encrypt(body.webhook) : '']);
    webhook = body.webhook;
  }

  if (body.review_webhook !== undefined && body.review_webhook !== st.reviewWebhook) {
    if (body.review_webhook && !LARK_WEBHOOK_RE.test(body.review_webhook)) throw new HttpError(400, 'Webhook phải là địa chỉ bot tuỳ chỉnh của Lark, dạng https://open.larksuite.com/open-apis/bot/v2/hook/…');
    before.review_webhook = st.reviewWebhook ? 'đã có' : 'chưa có';
    after.review_webhook = body.review_webhook ? 'đã đổi' : 'đã xoá';
    writes.push([LARK_ALERT_KEYS.reviewWebhook, body.review_webhook ? encrypt(body.review_webhook) : '']);
  }

  if (body.review_chat_id !== undefined && body.review_chat_id !== st.reviewChatId) {
    let name = '';
    if (body.review_chat_id) {
      // Chỉ nhận nhóm mà bot của app đang là thành viên: bot không ở trong nhóm thì không nhắn được
      const list = await listLarkBotChats({ appId: e.LARK_APP_ID, appSecret: e.LARK_APP_SECRET });
      if (!list.ok) throw new HttpError(400, CHATS_ERROR[list.reason]);
      const chat = list.chats.find((x) => x.id === body.review_chat_id);
      if (!chat) throw new HttpError(400, 'Bot của app Lark không ở trong nhóm này. Thêm bot vào nhóm rồi chọn lại');
      name = chat.name;
    }
    before.review_chat = st.reviewChatId ? st.reviewChatName || 'đã có' : 'chưa có';
    after.review_chat = body.review_chat_id ? name : 'đã bỏ';
    writes.push([LARK_ALERT_KEYS.reviewChatId, body.review_chat_id], [LARK_ALERT_KEYS.reviewChatName, name]);
  }

  const route = body.route ?? st.route;
  if (route === 'webhook' && !webhook) throw new HttpError(400, 'Muốn gửi qua bot của nhóm thì dán webhook của bot đó trước');
  if (route === 'direct' && body.route !== undefined) {
    if (!e.LARK_APP_ID || !e.LARK_APP_SECRET) throw new HttpError(400, 'Máy chủ chưa cấu hình app Lark nên chưa gửi tin riêng được');
    if (!recipientOpenId) throw new HttpError(400, 'Chọn người nhận trước khi gửi bằng tin riêng');
  }
  if (route !== st.route) {
    before.route = st.route;
    after.route = route;
    writes.push([LARK_ALERT_KEYS.route, route]);
  }

  if (body.server_watch !== undefined && body.server_watch !== st.serverWatchEnabled) {
    before.server_watch = st.serverWatchEnabled;
    after.server_watch = body.server_watch;
    writes.push([LARK_ALERT_KEYS.serverWatch, body.server_watch]);
  }
  if (body.wait !== undefined && body.wait !== st.waitEnabled) {
    before.wait = st.waitEnabled;
    after.wait = body.wait;
    writes.push([LARK_ALERT_KEYS.wait, body.wait]);
    // Bật lên chỉ báo hội thoại quá ngưỡng từ lúc này, không dồn tin của phần đang tồn
    if (body.wait) writes.push([LARK_ALERT_KEYS.waitOnAt, new Date().toISOString()]);
  }

  for (const [k, v] of writes) await setSetting(k, v);
  if (writes.length) await audit(c.get('user').id, 'LARK_ALERT_UPDATE', 'settings', null, before, after);
  return c.json(await view());
});

const TestBody = z.object({ target: z.enum(['general', 'review_group']) }).partial().strict();

larkAlertRoutes.post('/test', async (c) => {
  const { target = 'general' } = await parseBody(c, TestBody);
  const st = await loadLarkAlertState();
  const user = c.get('user');
  if (target === 'review_group') {
    const e = integ();
    const groups = reviewGroupConfigs(st, e);
    if (!groups.length) throw new HttpError(400, 'Chưa có nhóm nhận cảnh báo đánh giá: chọn nhóm có bot của app, hoặc dán webhook của bot nhóm, rồi lưu');
    const text = `[botHub] Tin thử cảnh báo đánh giá, do ${user.display_name} bấm ở Cài đặt bot. Nhóm này sẽ nhận tin khi có đánh giá cần xử lý.`;
    // Mọi đường đang đặt đều phải nhận được thì mới báo đạt
    const ok = (await Promise.all(groups.map((g) => sendLarkAlert(g, text)))).every(Boolean);
    await audit(user.id, 'LARK_ALERT_TEST', 'settings', null, undefined, { ok, target });
    return c.json({ ok });
  }
  if (!larkAlertConfigured(st.config)) throw new HttpError(400, 'Chưa có nơi nhận: chọn người nhận hoặc dán webhook của bot nhóm rồi lưu');
  const ok = await sendLarkAlert(st.config, `[botHub] Tin thử cảnh báo, do ${user.display_name} bấm ở Cài đặt bot. Nhận được tin này là đường cảnh báo đang chạy.`);
  await audit(user.id, 'LARK_ALERT_TEST', 'settings', null, undefined, { ok });
  return c.json({ ok });
});
