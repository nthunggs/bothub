// Đăng nhập bằng Lark (OAuth của app Lark nội bộ). Khôi phục theo quyết định 02/12/2026 22:52:
// nhân viên tự đăng nhập; lần đầu vào thì tạo tài khoản chưa có quyền gì ("Mất quyền"), Quản trị phân quyền sau ở mục Phân quyền.
import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { env } from '../config.js';
import { integ } from '../lib/integration-config.js';
import { one, query } from '../db/index.js';
import { hmac, randomToken } from '../lib/crypto.js';
import { audit } from './audit.js';
import { readCapped, sniffAvatar } from './page-avatar.js';
import { createSession, isHttps, type AppEnv, SESSION_HOURS_LARK } from './auth-middleware.js';
import { log } from './logger.js';
import { HttpError } from './util.js';

export const larkLoginRoutes = new Hono<AppEnv>();

const STATE_COOKIE = 'botcs_lark_state';
const COOKIE_PATH = '/api/auth/lark';
const LARK_AUTHORIZE = 'https://accounts.larksuite.com/open-apis/authen/v1/authorize';
const LARK_TOKEN = 'https://open.larksuite.com/open-apis/authen/v2/oauth/token';
const LARK_USER_INFO = 'https://open.larksuite.com/open-apis/authen/v1/user_info';

export const larkEnabled = (): boolean => Boolean(integ().LARK_APP_ID && integ().LARK_APP_SECRET);

const redirectUri = (): string => `${env().APP_ORIGIN.replace(/\/$/, '')}/api/auth/lark/callback`;

async function larkFetch(url: string, init: RequestInit, fetchFn: typeof fetch): Promise<unknown> {
  const res = await fetchFn(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`Lark trả mã ${res.status}`);
  return JSON.parse(text) as unknown;
}

/** State trong cookie ký HMAC, so khớp thời gian hằng với state trên đường dẫn. */
export function stateValid(cookie: string | undefined, queryState: string | undefined): boolean {
  if (!cookie || !queryState) return false;
  const [state, sig] = cookie.split('.');
  if (!state || !sig) return false;
  const a = Buffer.from(sig);
  const b = Buffer.from(hmac(state));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  const s1 = Buffer.from(state);
  const s2 = Buffer.from(queryState);
  return s1.length === s2.length && timingSafeEqual(s1, s2);
}

const LarkUserInfo = z.object({
  data: z
    .object({
      open_id: z.string().min(1),
      name: z.string().nullish(),
      email: z.string().nullish(),
      enterprise_email: z.string().nullish(),
      tenant_key: z.string().nullish(),
      avatar_thumb: z.string().nullish(),
      avatar_url: z.string().nullish(),
    })
    .optional(),
});

larkLoginRoutes.get('/start', (c) => {
  if (!larkEnabled()) throw new HttpError(503, 'Đăng nhập Lark chưa bật');
  const state = randomToken(16);
  // Lax: Lark chuyển hướng về từ trang khác, Strict sẽ không gửi cookie
  setCookie(c, STATE_COOKIE, `${state}.${hmac(state)}`, { httpOnly: true, secure: isHttps(), sameSite: 'Lax', path: COOKIE_PATH, maxAge: 600 });
  const url = new URL(LARK_AUTHORIZE);
  url.searchParams.set('client_id', integ().LARK_APP_ID);
  url.searchParams.set('redirect_uri', redirectUri());
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'contact:user.base:readonly');
  url.searchParams.set('state', state);
  return c.redirect(url.toString());
});

export interface LarkIdentity {
  openId: string;
  name: string | null;
  emails: string[];
  /** Địa chỉ ảnh đại diện nhỏ trên Lark (chưa kiểm tên miền) */
  avatarUrl?: string;
}

/** Đổi mã Lark lấy danh tính. Ném lỗi nếu Lark từ chối hoặc người dùng không thuộc tổ chức (khi có LARK_TENANT_KEY). */
export async function larkIdentity(code: string, fetchFn: typeof fetch = fetch): Promise<LarkIdentity> {
  const { LARK_APP_ID, LARK_APP_SECRET } = integ();
  const tok = (await larkFetch(LARK_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ grant_type: 'authorization_code', client_id: LARK_APP_ID, client_secret: LARK_APP_SECRET, code, redirect_uri: redirectUri() }),
  }, fetchFn)) as { access_token?: string };
  if (!tok.access_token) throw new Error('Lark không trả mã truy cập');
  const info = LarkUserInfo.parse(await larkFetch(LARK_USER_INFO, { headers: { Authorization: `Bearer ${tok.access_token}` } }, fetchFn));
  if (!info.data) throw new Error('Lark không trả thông tin người dùng');
  // App Lark là app nội bộ nên chỉ người trong tổ chức mới cấp quyền được; có LARK_TENANT_KEY thì kiểm thêm cho chắc
  const wantTenant = integ().LARK_TENANT_KEY;
  if (wantTenant && info.data.tenant_key !== wantTenant) throw new Error('Người dùng Lark không thuộc tổ chức này');
  return {
    openId: info.data.open_id,
    name: info.data.name?.trim() || null,
    emails: [info.data.email, info.data.enterprise_email].filter((e): e is string => !!e).map((e) => e.toLowerCase()),
    ...((info.data.avatar_thumb || info.data.avatar_url) && { avatarUrl: (info.data.avatar_thumb || info.data.avatar_url) as string }),
  };
}

/**
 * Tìm hoặc tạo tài khoản cho người đăng nhập Lark: theo open_id; chưa có thì gắn vào tài khoản cùng email Lark;
 * vẫn chưa có thì tạo mới với vai 'agent' và không có phạm vi gian nào (Mất quyền), chờ Quản trị phân quyền.
 */
export async function userForLark(id: LarkIdentity): Promise<{ id: number; active: boolean; created: boolean } | null> {
  const found = await one<{ id: number; active: boolean }>('SELECT id, active FROM users WHERE lark_open_id=$1', [id.openId]);
  if (found) return { ...found, created: false };
  if (id.emails.length) {
    const bound = await one<{ id: number; active: boolean }>(
      `UPDATE users SET lark_open_id=$1 WHERE id = (
         SELECT id FROM users WHERE lark_open_id IS NULL AND lower(lark_email) = ANY($2::text[]) ORDER BY id LIMIT 1
       ) RETURNING id, active`,
      [id.openId, id.emails],
    );
    if (bound) {
      await audit(bound.id, 'AUTH_LARK_BIND', 'user', bound.id);
      return { ...bound, created: false };
    }
  }
  const name = (id.name ?? id.emails[0]?.split('@')[0] ?? 'Nhân viên Lark').slice(0, 80);
  const created = await one<{ id: number; active: boolean }>(
    `INSERT INTO users (username, display_name, role, lark_open_id, lark_email) VALUES ($1,$2,'agent',$3,$4)
     ON CONFLICT (lark_open_id) DO UPDATE SET display_name = users.display_name RETURNING id, active`,
    [`lark-${id.openId}`.slice(0, 100), name, id.openId, id.emails[0] ?? null],
  );
  if (created) await audit(created.id, 'USER_CREATE', 'user', created.id, undefined, { via: 'lark', display_name: name });
  return created ? { ...created, created: true } : null;
}

/** Tên miền ảnh đại diện của Lark/Feishu; ảnh ngoài danh sách này không tải. */
const LARK_AVATAR_SUFFIXES = ['larksuitecdn.com', 'feishucdn.com', 'larksuite.com', 'feishu.cn', 'larkoffice.com', 'bytednsdoc.com'];
export const LARK_AVATAR_MAX_BYTES = 100 * 1024;

export function allowedLarkAvatarUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
  const host = u.hostname.toLowerCase();
  return LARK_AVATAR_SUFFIXES.some((s) => host.endsWith(`.${s}`)) ? u : null;
}

/** Tải ảnh đại diện Lark: https, tên miền Lark/Feishu, không theo chuyển hướng, tối đa 100 KB, png/jpg/webp theo byte đầu. Không đạt thì null. */
export async function fetchLarkAvatar(raw: string, fetchFn: typeof fetch = fetch): Promise<{ data: Buffer; mime: string } | null> {
  const url = allowedLarkAvatarUrl(raw);
  if (!url) return null;
  const res = await fetchFn(url, { redirect: 'error', signal: AbortSignal.timeout(8_000), headers: { Accept: 'image/*' } });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (Number(res.headers.get('content-length') ?? 0) > LARK_AVATAR_MAX_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  const data = await readCapped(res.body, LARK_AVATAR_MAX_BYTES);
  if (!data) return null;
  const sniffed = sniffAvatar(data, LARK_AVATAR_MAX_BYTES);
  return sniffed.ok ? { data, mime: sniffed.image.mime } : null;
}

/**
 * Mỗi lần đăng nhập Lark: đặt tên hiển thị bằng tên Lark, cập nhật email và ảnh đại diện.
 * Tải ảnh lỗi chỉ ghi log, không làm hỏng đăng nhập.
 */
export async function syncLarkProfile(userId: number, id: LarkIdentity, fetchFn: typeof fetch = fetch): Promise<void> {
  const name = id.name?.slice(0, 80) ?? null;
  await query(
    'UPDATE users SET lark_name = COALESCE($2, lark_name), display_name = COALESCE($2, display_name), lark_email = COALESCE($3, lark_email) WHERE id=$1',
    [userId, name, id.emails[0] ?? null],
  );
  if (!id.avatarUrl) return;
  try {
    const img = await fetchLarkAvatar(id.avatarUrl, fetchFn);
    if (img) await query('UPDATE users SET lark_avatar=$2, lark_avatar_type=$3 WHERE id=$1', [userId, img.data, img.mime]);
  } catch (e) {
    log.warn({ err: (e as Error).message, user: userId }, 'Tải ảnh đại diện Lark lỗi');
  }
}

/** GET /api/users/:id/avatar: ảnh Lark đã lưu của một người; ai đã đăng nhập cũng xem được. */
export async function userAvatarHandler(c: import('hono').Context<AppEnv>): Promise<Response> {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, 'Không có ảnh');
  const row = await one<{ lark_avatar: Buffer | null; lark_avatar_type: string | null }>('SELECT lark_avatar, lark_avatar_type FROM users WHERE id=$1', [id]);
  if (!row?.lark_avatar || !row.lark_avatar_type) throw new HttpError(404, 'Không có ảnh');
  return new Response(new Uint8Array(row.lark_avatar), {
    headers: {
      'Content-Type': row.lark_avatar_type,
      'Content-Length': String(row.lark_avatar.length),
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}

larkLoginRoutes.get('/callback', async (c) => {
  if (!larkEnabled()) throw new HttpError(503, 'Đăng nhập Lark chưa bật');
  const fail = (reason: string) => c.redirect(`/admin/login?error=${reason}`);
  const cookie = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: COOKIE_PATH }); // dùng một lần
  const code = c.req.query('code');
  if (!code || !stateValid(cookie, c.req.query('state'))) {
    await audit(null, 'AUTH_LOGIN_DENIED', 'user', null, undefined, { reason: 'bad_state', via: 'lark' });
    return fail('phien-het-han');
  }
  let id: LarkIdentity;
  try {
    id = await larkIdentity(code);
  } catch (e) {
    log.warn({ err: (e as Error).message }, 'Đăng nhập Lark lỗi');
    return fail('lark-loi');
  }
  const user = await userForLark(id);
  if (!user || !user.active) {
    await audit(user?.id ?? null, 'AUTH_LOGIN_DENIED', 'user', user?.id ?? null, undefined, { reason: user ? 'inactive' : 'no_account', via: 'lark' });
    return fail('tai-khoan-bi-khoa');
  }
  await query('UPDATE users SET failed_logins=0, locked_until=NULL, last_login_at=now() WHERE id=$1', [user.id]);
  await syncLarkProfile(user.id, id).catch((e: unknown) => log.warn({ err: (e as Error).message, user: user.id }, 'Cập nhật hồ sơ Lark lỗi'));
  await createSession(c, user.id, SESSION_HOURS_LARK);
  await audit(user.id, 'AUTH_LOGIN', 'user', user.id, undefined, { via: 'lark', first_time: user.created });
  return c.redirect('/admin/dashboard');
});
