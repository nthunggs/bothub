// Quản trị cầu nối Zalo ngay trong trang Kết nối kênh (thay cho trang /zalo/admin của app cầu nối), chỉ Quản trị:
//   GET  /channels/zalo/status               các OA đã nối, các nick Zalo cá nhân (kèm mã QR khi đang chờ quét), địa chỉ cần khai báo
//   POST /channels/zalo/oa/connect           {alias} → địa chỉ trang cấp quyền của Zalo; nối xong Zalo đưa về trang Kết nối kèm ?zalo=<mã>
//   POST /channels/zalo/oa/check             {alias} đọc lại tên, gói, trạng thái xác thực của OA
//   POST /channels/zalo/personal/login       {alias} hiện mã QR để nối một nick
//   POST /channels/zalo/personal/disconnect  {alias} ngắt nick và xoá phiên đã lưu
// Mọi lệnh đi qua cầu nối bằng chữ ký HMAC; bot không giữ và không thấy token Zalo. Thao tác đổi trạng thái có ghi nhật ký.
import { Hono } from 'hono';
import { z } from 'zod';
import { env } from '../../config.js';
import { audit } from '../audit.js';
import { requireAdmin, type AppEnv } from '../auth-middleware.js';
import { bridgeJson } from '../pk-posts/zalo-articles.js';
import { HttpError, parseBody } from '../util.js';

export const zaloAdminRoutes = new Hono<AppEnv>();
zaloAdminRoutes.use('*', requireAdmin);

const aliasSchema = z.object({ alias: z.string().trim().regex(/^[a-z0-9_]{2,32}$/, 'Bí danh chỉ gồm chữ thường, số, gạch dưới, dài 2–32 ký tự') });

const REASON: Record<string, string> = {
  bridge_disabled: 'cầu nối Zalo đang tắt',
  unauthorized: 'khoá ký giữa botHub và cầu nối Zalo không khớp (kiểm cấu hình cầu nối Zalo)',
  oa_app_not_configured: 'cầu nối chưa có App ID và App Secret của ứng dụng Zalo',
  oa_check_failed: 'Zalo chưa trả được thông tin OA, thử lại sau',
  personal_off: 'Zalo cá nhân đang tắt ở cầu nối',
  personal_not_ready: 'cầu nối vừa khởi động, thử lại sau ít giây',
  bad_return_to: 'cầu nối không nhận địa chỉ quay về của botHub (kiểm BOT_FILE_ORIGINS ở cầu nối)',
  bad_alias: 'bí danh không hợp lệ',
};

/** Gọi cầu nối; không gọi được hoặc cầu nối từ chối thì ném lỗi kèm lý do bằng tiếng thường. */
async function bridge(path: string, init: { query?: Record<string, string>; body?: unknown }): Promise<Record<string, unknown>> {
  const j = await bridgeJson(path, init, fetch);
  if ('unreachable' in j) throw new HttpError(502, `Chưa làm được: ${String(j.unreachable)}`);
  if (j.ok !== true) throw new HttpError(409, `Chưa làm được: ${REASON[String(j.error)] ?? 'cầu nối Zalo từ chối'}`);
  return j;
}

zaloAdminRoutes.get('/status', async (c) => {
  const j = await bridge('/internal/bot/admin/status', { query: {} });
  c.header('Cache-Control', 'private, no-store');
  return c.json({ bridge: j.bridge, oa: j.oa, personal: j.personal });
});

zaloAdminRoutes.post('/oa/connect', async (c) => {
  const { alias } = await parseBody(c, aliasSchema);
  // Nối xong Zalo gọi lại cầu nối, cầu nối đưa người dùng về đây kèm kết quả
  const returnTo = `${env().APP_ORIGIN}/admin/connect?kenh=zalo_oa&tab=cau-hinh`;
  const j = await bridge('/internal/bot/admin/oa-connect', { body: { alias, return_to: returnTo } });
  const url = typeof j.url === 'string' && j.url.startsWith('https://oauth.zaloapp.com/') ? j.url : null;
  if (!url) throw new HttpError(502, 'Cầu nối Zalo trả địa chỉ cấp quyền không hợp lệ');
  await audit(c.get('user').id, 'CHANNEL_ZALO_OA_CONNECT_START', 'channel', null, undefined, { alias });
  return c.json({ url });
});

zaloAdminRoutes.post('/oa/check', async (c) => {
  const { alias } = await parseBody(c, aliasSchema);
  await bridge('/internal/bot/admin/oa-check', { body: { alias } });
  return c.json({ ok: true });
});

zaloAdminRoutes.post('/personal/login', async (c) => {
  const { alias } = await parseBody(c, aliasSchema);
  await bridge('/internal/bot/admin/personal-login', { body: { alias } });
  await audit(c.get('user').id, 'CHANNEL_ZALO_PERSONAL_QR', 'channel', null, undefined, { alias });
  return c.json({ ok: true });
});

zaloAdminRoutes.post('/personal/disconnect', async (c) => {
  const { alias } = await parseBody(c, aliasSchema);
  await bridge('/internal/bot/admin/personal-disconnect', { body: { alias } });
  await audit(c.get('user').id, 'CHANNEL_ZALO_PERSONAL_DISCONNECT', 'channel', null, undefined, { alias });
  return c.json({ ok: true });
});
