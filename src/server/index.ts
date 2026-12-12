import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
// Máy chủ Bot CS: nhận tin từ Meta và cầu nối, API cho trang quản trị, phục vụ giao diện tĩnh.
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { env } from '../config.js';
import { integ, refreshIntegrations, startIntegrationRefresh } from '../lib/integration-config.js';
import { closeDb, one } from '../db/index.js';
import { hashPassword } from '../lib/crypto.js';
import { audit } from './audit.js';
import { clientIp, isInternalIp } from './auth-helpers.js';
import { aiProviderRoutes } from './api/ai-providers.js';
import { auditRoutes } from './api/audit.js';
import { authRoutes } from './api/auth.js';
import { botRoutes } from './api/bots.js';
import { channelRoutes, metaCallbackRoutes } from './api/channels.js';
import { googleCallbackRoutes, googleChannelRoutes } from './api/google-channel.js';
import { zaloAdminRoutes } from './api/zalo-admin.js';
import { threadsCallbackRoutes, threadsChannelRoutes, threadsHookRoutes } from './api/threads-channel.js';
import { integrationRoutes } from './api/integrations.js';
import { googleReviewInboxRoutes } from './api/google-review-inbox.js';
import { aiAssistRoutes } from './api/ai-assist.js';
import { inboxRoutes } from './api/inbox.js';
import { signedFileRoutes } from './api/outgoing-files.js';
import { startFileSweep } from '../inbox/file-sweep.js';
import { startPlatformImageSweep } from '../inbox/platform-image-sweep.js';
import { inboxToolRoutes } from './api/inbox-tools.js';
import { inboxCommentRoutes } from './api/inbox-comments.js';
import { pkRoutes } from './api/pk/index.js';
import { kbRoutes } from './api/kb.js';
import { pageRoutes } from './api/pages.js';
import { userAvatarHandler } from './lark-login.js';
import { settingRoutes } from './api/settings.js';
import { translatorRoutes } from './api/translator.js';
import { larkAlertRoutes } from './api/lark-alert.js';
import { upsellSettingsRoutes } from './api/upsell-settings.js';
import { adsConnectCallbackRoutes, dataConnectionRoutes } from './api/data-connections.js';
import { closeReasonRoutes } from './api/close-reasons.js';
import { statRoutes } from './api/stats.js';
import { tryRoutes } from './api/try.js';
import { turnRoutes } from './api/turns.js';
import { userRoutes } from './api/users.js';
import { requireSomeRole } from './access.js';
import { requireAuth, type AppEnv } from './auth-middleware.js';
import { adminCsp } from './csp.js';
import { hookRoutes } from './hooks.js';
import { larkEventRoutes } from './lark-events.js';
import { hubLoginRoutes } from './hub-login.js';
import { publicPageRoutes } from './public-pages.js';
import { reviewBridgeRoutes } from './review-bridge.js';
import { log } from './logger.js';
import { HttpError } from './util.js';
import { staffSapoClient } from './sapo-order-access.js';

const app = new Hono<AppEnv>();

/** Dấu bản giao diện đang phục vụ: băm index.html lúc khởi động (tên tệp JS có mã băm nằm trong đó). Trình duyệt so dấu này để biết tab đang mở đã cũ. */
const WEB_BUILD = ((): string => {
  try {
    return createHash('sha256').update(readFileSync('./web/dist/index.html')).digest('hex').slice(0, 12);
  } catch {
    return 'dev';
  }
})();

// Tiêu đề bảo mật cho trang quản trị và API
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'same-origin');
  if (c.req.path.startsWith('/api/')) {
    // Route tự đặt Cache-Control (ảnh khách: private) thì giữ nguyên
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
    c.header('X-App-Build', WEB_BUILD);
  } else if (c.req.path.startsWith('/admin')) {
    c.header('Content-Security-Policy', adminCsp(Boolean(integ().META_WA_CONFIG_ID)));
  }
});

// Giới hạn 1 MB cho webhook và API
const tooLarge = (c: Context) => c.json({ error: 'Nội dung gửi lên quá lớn' }, 413);
// Webhook Meta có gói lịch sử WhatsApp (chế độ dùng song song) có thể lớn hơn 1 MB: cho 5 MB riêng đường này
app.use('/hooks/meta', bodyLimit({ maxSize: 5 * 1024 * 1024, onError: tooLarge }));
app.use('/hooks/*', async (c, next) => (c.req.path === '/hooks/meta' ? next() : bodyLimit({ maxSize: 1024 * 1024, onError: tooLarge })(c, next)));
const apiLimit = bodyLimit({ maxSize: 1024 * 1024, onError: tooLarge });
// Gửi ảnh, tệp trong ô soạn và ảnh của tin gửi hàng loạt: route tự đặt giới hạn lớn hơn (sau khi kiểm phiên)
const REPLY_FILES_PATH = /^\/api\/inbox\/conversations\/\d+\/reply-files$|^\/api\/pk\/automation\/broadcasts\/image$/;
app.use('/api/*', (c, next) => (c.req.method === 'POST' && REPLY_FILES_PATH.test(c.req.path) ? next() : apiLimit(c, next)));

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message, ...err.extra }, err.status);
  // Đường dẫn webhook chứa mã bí mật nên không bao giờ ghi ra log
  const path = c.req.path.startsWith('/hooks/') ? '[hooks]' : c.req.path;
  log.error({ err: err.message, path }, 'Lỗi không lường trước');
  return c.json({ error: 'Có lỗi ở máy chủ, thử lại sau' }, 500);
});

// Meta gọi khi người dùng gỡ app Threads hoặc xin xoá dữ liệu (chữ ký signed_request bằng Threads App Secret)
app.route('/hooks/threads', threadsHookRoutes);
app.route('/hooks', hookRoutes);
// App sàn tải tệp nhân viên gửi kèm bằng địa chỉ ký ngắn hạn (không cần phiên)
app.route('/files', signedFileRoutes);

// Trang công khai cho Meta: /privacy, /data-deletion (không cần đăng nhập, nằm ngoài /admin nên giao diện SPA không nuốt)
app.route('/', publicPageRoutes);
// Trang trung gian mở màn hình đánh giá Google từ trình duyệt nhúng: /r/<mã>
app.route('/', reviewBridgeRoutes);

// Công khai chỉ trả {ok:true}; chi tiết chỉ cho mạng nội bộ
app.get('/healthz', async (c) => {
  const detail = isInternalIp(clientIp(c));
  try {
    const r = await one<{ queued: number; last_event_at: string | null }>("SELECT (SELECT count(*) FROM events WHERE status='queued')::int AS queued, (SELECT max(received_at) FROM events) AS last_event_at");
    return c.json(detail ? { ok: true, db: true, queued: r?.queued ?? 0, lastEventAt: r?.last_event_at ?? null } : { ok: true });
  } catch {
    return c.json(detail ? { ok: false, db: false, queued: 0, lastEventAt: null } : { ok: false }, 503);
  }
});

// Đăng nhập tự xử lý quyền từng route; phần còn lại đi qua requireAuth
app.route('/api/auth', authRoutes);
// Lark gọi vào khi người nhận tin chuyển tiếp trả lời (tự xác thực bằng Verification Token trong sự kiện)
app.route('/api/lark/events', larkEventRoutes());
// Cổng nhận vé từ hub (trình duyệt đi thẳng tới, không qua /api)
app.route('/auth', hubLoginRoutes);
// Meta chuyển hướng về từ trang khác nên cookie phiên (Strict) không đi kèm; route tự kiểm cookie state
app.route('/api/channels/meta/callback', metaCallbackRoutes);
// Tương tự cho đăng nhập OAuth của máy chủ MCP quảng cáo: route tự kiểm state lưu ở máy chủ
app.route('/api/ads-connect/callback', adsConnectCallbackRoutes);
// Google chuyển về sau khi đăng nhập: route tự kiểm cookie state như Meta
app.route('/api/channels/google/callback', googleCallbackRoutes);
// Threads chuyển về sau khi đăng nhập Threads Login: route tự kiểm cookie state như Meta
app.route('/api/channels/threads/callback', threadsCallbackRoutes);
const api = new Hono<AppEnv>();
api.use('*', requireAuth);
api.use('*', requireSomeRole);
api.get('/users/:id/avatar', userAvatarHandler); // mọi người đã đăng nhập xem được; phải đứng trước userRoutes (chỉ Quản trị)
api.route('/pages', pageRoutes);
api.route('/integrations', integrationRoutes);
api.route('/channels/google', googleChannelRoutes);
api.route('/channels/threads', threadsChannelRoutes);
api.route('/channels/zalo', zaloAdminRoutes);
api.route('/channels', channelRoutes);
api.route('/inbox', inboxRoutes);
api.route('/inbox', inboxToolRoutes);
api.route('/inbox', inboxCommentRoutes);
api.route('/inbox', googleReviewInboxRoutes);
api.route('/inbox', aiAssistRoutes);
// Giao diện kiểu Pancake (làm lại từ 02/12/2026)
api.route('/pk', pkRoutes);
api.route('/settings', settingRoutes);
api.route('/translator', translatorRoutes);
api.route('/lark-alert', larkAlertRoutes);
api.route('/upsell-settings', upsellSettingsRoutes());
api.route('/data-connections', dataConnectionRoutes);
api.route('/close-reasons', closeReasonRoutes);
api.route('/bots', botRoutes);
api.route('/ai-providers', aiProviderRoutes);
api.route('/kb', kbRoutes);
api.route('/turns', turnRoutes);
api.route('/stats', statRoutes);
api.route('/users', userRoutes);
api.route('/audit', auditRoutes);
api.route('/try', tryRoutes);
// Lỗi màn hình phía trình duyệt: ghi vào nhật ký máy chủ để tra khi nhân viên báo "mất trang". Không ghi nội dung hội thoại hay dữ liệu khách.
const clientErrorSchema = z.object({
  kind: z.enum(['render', 'error', 'rejection']),
  message: z.string().max(500),
  stack: z.string().max(4000).optional(),
  component: z.string().max(2000).optional(),
  path: z.string().max(200),
  build: z.string().max(40).optional(),
});
api.post('/client-errors', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
  const b = clientErrorSchema.safeParse(await c.req.json().catch(() => null));
  if (b.success) log.error({ clientError: b.data, userId: c.get('user').id, serverBuild: WEB_BUILD }, 'Lỗi màn hình phía trình duyệt');
  return c.body(null, 204);
});
app.route('/api', api);
app.notFound((c) => (c.req.path.startsWith('/api/') ? c.json({ error: 'Không có địa chỉ này' }, 404) : c.text('Not found', 404)));

// Giao diện tĩnh (web/dist), chạy từ thư mục gốc dự án
app.get('/', (c) => c.redirect('/admin/'));
app.get('/admin', (c) => c.redirect('/admin/'));
// Tệp đóng gói có mã băm trong tên: trình duyệt giữ lâu, chỉ tải lại khi có bản mới (trang mở nhanh từ lần thứ hai)
app.use('/admin/assets/*', async (c, next) => {
  await next();
  if (c.res.status === 200) c.header('Cache-Control', 'public, max-age=31536000, immutable');
});
app.use('/admin/*', serveStatic({ root: './web/dist', rewriteRequestPath: (p) => p.replace(/^\/admin/, '') }));
// Trang chính (index.html) luôn hỏi lại máy chủ để bản mới lên là thấy ngay; tệp có mã băm ở /admin/assets vẫn giữ lâu
app.use('/admin/*', async (c, next) => {
  await next();
  if (!c.req.path.startsWith('/admin/assets/') && (c.res.headers.get('content-type') ?? '').includes('text/html')) c.header('Cache-Control', 'no-cache');
});
app.get('/admin/*', serveStatic({ path: './web/dist/index.html' }));

/** Lần chạy đầu: chưa có người dùng nào thì tạo Quản trị từ biến môi trường (tài khoản cứu hộ, được đăng nhập mật khẩu). */
async function bootstrapAdmin(): Promise<void> {
  const { ADMIN_USERNAME, ADMIN_PASSWORD } = env();
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD) return;
  const has = await one<{ n: number }>('SELECT count(*)::int AS n FROM users');
  if ((has?.n ?? 0) > 0) return;
  const row = await one<{ id: number }>("INSERT INTO users (username, display_name, role, password_hash, allow_password) VALUES ($1,$1,'admin',$2,true) ON CONFLICT (username) DO NOTHING RETURNING id", [ADMIN_USERNAME.toLowerCase(), hashPassword(ADMIN_PASSWORD)]);
  if (row) {
    await audit(null, 'USER_BOOTSTRAP', 'user', row.id, undefined, { username: ADMIN_USERNAME.toLowerCase(), role: 'admin' });
    log.info('Đã tạo tài khoản Quản trị đầu tiên');
  }
}

async function main(): Promise<void> {
  const { HOST, PORT } = env();
  await bootstrapAdmin();
  // Cấu hình tích hợp nhập ở Connect: nạp trước khi nhận yêu cầu, rồi 15 giây một lần (lưu ở worker hay bản khác cũng có hiệu lực)
  const integErr = (e: unknown): void => log.warn({ err: e instanceof Error ? e.message : String(e) }, 'Chưa nạp được cấu hình tích hợp');
  await refreshIntegrations().catch(integErr);
  startIntegrationRefresh(integErr);
  startFileSweep();
  startPlatformImageSweep();
  // Nạp sẵn danh mục sản phẩm Sapo để lần tìm đầu tiên ở màn tạo đơn sau khi khởi động không phải chờ
  void staffSapoClient()
    .then((sapo) => sapo?.listCatalog())
    .then((items) => items && log.info({ variants: items.length }, 'Đã nạp sẵn danh mục Sapo'))
    .catch((e: unknown) => log.warn({ err: e instanceof Error ? e.message : String(e) }, 'Chưa nạp sẵn được danh mục Sapo'));
const server = serve({ fetch: app.fetch, hostname: HOST, port: PORT }, (info) => log.info({ host: HOST, port: info.port }, 'Máy chủ đang chạy'));
  const stop = (): void => {
    server.close(() => {
      closeDb().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((e: Error) => {
  log.fatal({ err: e.message }, 'Không khởi động được máy chủ');
  process.exit(1);
});
