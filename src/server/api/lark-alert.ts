// Cài đặt bot → Cảnh báo và báo cáo → Cảnh báo Lark (chỉ Quản trị): xem đang gửi bằng bot nào cho ai, bật/tắt từng loại, đổi người nhận hoặc bot nhóm, gửi tin thử.
// Không trả open_id, webhook hay secret ra trình duyệt; nhật ký thao tác cũng không ghi các giá trị đó.
import { Hono } from 'hono';
import { z } from 'zod';
import { integ } from '../../lib/integration-config.js';
import { getSetting, query, setSetting } from '../../db/index.js';
import { encrypt, last4 } from '../../lib/crypto.js';
import { getLarkBotName, larkAlertConfigured, sendLarkAlert } from '../../lib/lark-alert.js';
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
    server_watch: st.serverWatchEnabled,
    wait: st.waitEnabled,
    wait_minutes: typeof waitMinutes === 'number' ? waitMinutes : 15,
    can_send: larkAlertConfigured(st.config),
  };
}

larkAlertRoutes.get('/', async (c) => c.json(await view()));

const Patch = z
  .object({
    server_watch: z.boolean(),
    wait: z.boolean(),
    route: z.enum(['direct', 'webhook']),
    recipient_user_id: z.number().int().positive(),
    /** Chuỗi rỗng = xoá webhook đang lưu */
    webhook: z.string().trim().max(400),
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

larkAlertRoutes.post('/test', async (c) => {
  const st = await loadLarkAlertState();
  if (!larkAlertConfigured(st.config)) throw new HttpError(400, 'Chưa có nơi nhận: chọn người nhận hoặc dán webhook của bot nhóm rồi lưu');
  const user = c.get('user');
  const ok = await sendLarkAlert(st.config, `[botHub] Tin thử cảnh báo, do ${user.display_name} bấm ở Cài đặt bot. Nhận được tin này là đường cảnh báo đang chạy.`);
  await audit(user.id, 'LARK_ALERT_TEST', 'settings', null, undefined, { ok });
  return c.json({ ok });
});
