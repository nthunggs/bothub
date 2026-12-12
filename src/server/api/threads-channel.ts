// Kênh Threads: nối tài khoản Threads bằng Threads Login (mỗi tài khoản là một gian), xem trạng thái đồng bộ, đồng bộ ngay.
// Callback nằm ngoài requireAuth vì cookie phiên (SameSite=Strict) không đi kèm khi Threads chuyển về; cookie state (Lax, ký HMAC) mang id
// Quản trị đã bấm nối và hạn 10 phút, như luồng nối Meta và Google. Hai địa chỉ Meta gọi khi người dùng gỡ app hoặc xin xoá dữ liệu
// (uninstall, delete) kiểm chữ ký signed_request bằng Threads App Secret, rồi gỡ mã truy cập của tài khoản đó.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { env } from '../../config.js';
import { one, query } from '../../db/index.js';
import { hmac, randomToken } from '../../lib/crypto.js';
import { exchangeThreadsCode, threadsApp, threadsAuthUrl, threadsMe, threadsRedirectUri, ThreadsError } from '../../channels/threads/api.js';
import { deleteThreadsLogin, saveThreadsLogin, type ThreadsInfo } from '../../channels/threads/logins.js';
import { THREADS_MANUAL_GAP_MS, syncThreadsPages } from '../../inbox/threads-sync.js';
import { audit } from '../audit.js';
import { isHttps, requireAdmin, type AppEnv } from '../auth-middleware.js';
import { log } from '../logger.js';
import { readMetaState } from './channels.js';
import { HttpError, idParam } from '../util.js';

export const threadsChannelRoutes = new Hono<AppEnv>();
export const threadsCallbackRoutes = new Hono<AppEnv>();
export const threadsHookRoutes = new Hono();

const STATE_COOKIE = 'botcs_threads_state';
const COOKIE_PATH = '/api/channels/threads';
const STATE_TTL_SEC = 600;
/** Cookie state dùng cùng dạng với luồng Meta (state.uid.hạn.app.chữ ký); ô app ghi số cố định này */
const STATE_APP = '10001';
const OFF = 'Chưa cấu hình app Threads: Quản trị nhập Threads App ID và Threads App Secret ở Connect → Threads → Cấu hình';
const BACK = '/admin/connect?kenh=threads';

interface AccountRow {
  page_id: number;
  name: string;
  account: string;
  connect_status: string | null;
  has_token: boolean;
  expires_at: string | null;
  info: ThreadsInfo | null;
}

/** Trạng thái kênh cho trang Connect: đã cấu hình app chưa, địa chỉ chuyển hướng cần khai báo, các tài khoản đã nối (không mã). */
threadsChannelRoutes.get('/status', requireAdmin, async (c) => {
  const rows = await query<AccountRow>(
    `SELECT p.id AS page_id, p.name, p.external_id AS account, p.connect_status, (cc.id IS NOT NULL) AS has_token, cc.expires_at, cc.info
     FROM pages p LEFT JOIN channel_credentials cc ON cc.kind='threads' AND cc.account_id = p.external_id AND cc.meta_app_id IS NULL
     WHERE p.channel_kind='threads' ORDER BY p.id`,
  );
  c.header('Cache-Control', 'no-store');
  return c.json({
    enabled: threadsApp() !== null,
    redirect_uri: threadsRedirectUri(),
    accounts: rows.map((r) => ({
      page_id: Number(r.page_id), name: r.name, username: r.info?.username ?? null, connected: r.has_token && r.connect_status !== 'disconnected',
      expires_at: r.expires_at, synced_at: r.info?.synced_at ?? null, sync_error: r.info?.sync_error ?? null, imported: Boolean(r.info?.initial_done_at),
    })),
  });
});

threadsChannelRoutes.get('/connect', requireAdmin, (c) => {
  const app = threadsApp();
  if (!app) throw new HttpError(503, OFF);
  const state = randomToken(16);
  const payload = `${state}.${c.get('user').id}.${Math.floor(Date.now() / 1000) + STATE_TTL_SEC}.${STATE_APP}`;
  setCookie(c, STATE_COOKIE, `${payload}.${hmac(payload)}`, { httpOnly: true, secure: isHttps(), sameSite: 'Lax', path: COOKIE_PATH, maxAge: STATE_TTL_SEC });
  return c.redirect(threadsAuthUrl(state, app));
});

threadsCallbackRoutes.get('/', async (c) => {
  const back = (q: string) => c.redirect(`${BACK}&threads=${q}`);
  const cookie = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: COOKIE_PATH }); // dùng một lần
  const app = threadsApp();
  if (!app) return back('chua_bat');
  const st = readMetaState(cookie, c.req.query('state'));
  if (!st || st.appId !== STATE_APP) return back('het_han');
  const admin = await one<{ id: number }>("SELECT id FROM users WHERE id=$1 AND active AND role='admin'", [st.userId]);
  if (!admin) return back('khong_co_quyen');
  const code = c.req.query('code');
  if (!code) return back('huy');
  try {
    const ex = await exchangeThreadsCode(code, app);
    const me = await threadsMe(ex.token);
    if (me.id !== ex.userId) throw new ThreadsError('invalid', 'Mã tài khoản Threads không khớp');
    await saveThreadsLogin(me.id, ex.token, ex.expiresAt, { username: me.username, name: me.name });
    const name = me.username ? `@${me.username}` : `Threads ${me.id}`;
    const existing = await one<{ id: number }>("SELECT id FROM pages WHERE channel_kind='threads' AND external_id=$1", [me.id]);
    let pageId: number;
    if (existing) {
      pageId = Number(existing.id);
      await query("UPDATE pages SET name=$2, connect_status='connected', updated_at=now() WHERE id=$1", [pageId, name]);
    } else {
      // Gian mới luôn tắt bot; botHub không tự trả lời Threads
      const row = await one<{ id: number }>(
        `INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, connect_status) VALUES ($1,$2,'threads','threads',$3,'connected') RETURNING id`,
        [`threads:${me.id}`, name, me.id],
      );
      pageId = Number(row!.id);
    }
    await audit(st.userId, existing ? 'CHANNEL_THREADS_RECONNECT' : 'PAGE_ADD_THREADS', 'page', pageId, undefined, { account: me.id, username: me.username });
    // Nhập lần đầu ở nền: Quản trị không phải chờ; lỗi ghi vào trạng thái đồng bộ của tài khoản
    void syncThreadsPages({ pageIds: [pageId], minGapMs: 0 }).catch((e: unknown) => log.warn({ err: (e as Error).name, page: pageId }, 'Nhập Threads lần đầu lỗi'));
    return back(existing ? 'cap_nhat' : 'ok');
  } catch (e) {
    if (e instanceof ThreadsError && e.code === 'permission') return back('thieu_quyen');
    log.warn({ err: e instanceof ThreadsError ? e.code : (e as Error).name }, 'Nối Threads lỗi');
    return back('loi');
  }
});

/** Đồng bộ ngay một gian Threads (Quản trị bấm). Gian vừa hỏi trong 1 phút thì bỏ qua. */
threadsChannelRoutes.post('/pages/:id/sync', requireAdmin, async (c) => {
  const id = idParam(c);
  if (!(await one("SELECT 1 FROM pages WHERE id=$1 AND channel_kind='threads'", [id]))) throw new HttpError(404, 'Không thấy gian Threads này');
  const [r] = await syncThreadsPages({ pageIds: [id], minGapMs: THREADS_MANUAL_GAP_MS });
  if (!r) return c.json({ ok: true, skipped: true });
  return c.json({ ok: r.status === 'ok', status: r.status, fetched: r.fetched, fresh: r.fresh, mentions_skipped: r.mentionsSkipped });
});

/** Giải signed_request của Meta (chữ ký HMAC-SHA256 bằng App Secret). Sai chữ ký hay sai dạng thì null. */
export function parseSignedRequest(raw: string, secret: string): { userId: string } | null {
  const [sig, payload] = raw.split('.', 2);
  if (!sig || !payload) return null;
  const expected = createHmac('sha256', secret).update(payload).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as { user_id?: unknown; algorithm?: unknown };
    if (typeof data.algorithm === 'string' && data.algorithm.toUpperCase() !== 'HMAC-SHA256') return null;
    const userId = typeof data.user_id === 'string' || typeof data.user_id === 'number' ? String(data.user_id) : '';
    return /^\d{1,30}$/.test(userId) ? { userId } : null;
  } catch {
    return null;
  }
}

/** Người dùng gỡ app hoặc xin xoá dữ liệu trên Threads: gỡ mã truy cập, gian chuyển "ngắt kết nối" (tin đã có giữ theo hạn giữ dữ liệu). */
async function revoke(raw: string): Promise<string | null> {
  const app = threadsApp();
  const parsed = app ? parseSignedRequest(raw, app.secret) : null;
  if (!parsed) return null;
  await deleteThreadsLogin(parsed.userId);
  await query("UPDATE pages SET connect_status='disconnected', updated_at=now() WHERE channel_kind='threads' AND external_id=$1", [parsed.userId]);
  return parsed.userId;
}

const signedRequestOf = async (c: { req: { parseBody: () => Promise<Record<string, unknown>> } }): Promise<string> => {
  const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  return typeof body.signed_request === 'string' ? body.signed_request : '';
};

threadsHookRoutes.post('/uninstall', async (c) => {
  const account = await revoke(await signedRequestOf(c));
  if (!account) return c.json({ error: 'invalid signed_request' }, 400);
  log.info({ account }, 'Threads: người dùng gỡ app, đã gỡ mã truy cập');
  return c.json({ ok: true });
});

threadsHookRoutes.post('/delete', async (c) => {
  const account = await revoke(await signedRequestOf(c));
  if (!account) return c.json({ error: 'invalid signed_request' }, 400);
  const confirmation = randomToken(8);
  log.info({ account, confirmation }, 'Threads: người dùng xin xoá dữ liệu, đã gỡ mã truy cập');
  return c.json({ url: `${env().APP_ORIGIN.replace(/\/$/, '')}/privacy`, confirmation_code: confirmation });
});
