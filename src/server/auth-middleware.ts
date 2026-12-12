// Phiên đăng nhập lưu ở DB, cookie HttpOnly. requireAuth / requireAdmin cho /api.
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { env } from '../config.js';
import { one, query } from '../db/index.js';
import type { UserScope } from './access.js';
import { randomToken } from '../lib/crypto.js';
import { sessionKey } from './auth-helpers.js';
import { HttpError } from './util.js';

export const SESSION_COOKIE = 'botcs_session';
/** Phiên đăng nhập mật khẩu (tài khoản cứu hộ, bản demo) 12 giờ; phiên từ hub 1 giờ rồi tự xin vé mới. */
export const SESSION_HOURS_PASSWORD = 12;
/** Đăng nhập Lark: 7 ngày, cố định, không gia hạn khi dùng (đổi 05/12/2026; trước đó 24 giờ). Tài khoản bị tắt thì mất phiên ngay (userFromSession lọc u.active). */
export const SESSION_HOURS_LARK = 7 * 24;
export const SESSION_HOURS_HUB = 1;

export interface AuthUser {
  id: number;
  username: string;
  display_name: string;
  role: 'admin' | 'manager' | 'lead' | 'agent' | 'reviewer';
  /** Phạm vi theo gian lấy từ vé hub (rỗng với tài khoản cứu hộ và demo; vai admin/manager/reviewer đã tính trong access.ts). */
  scopes: UserScope[];
  /** Hồ sơ Lark (null/false khi chưa đăng nhập bằng Lark) */
  lark_name?: string | null;
  lark_email?: string | null;
  lark_linked?: boolean;
  has_avatar?: boolean;
}
export type AppEnv = { Variables: { user: AuthUser } };

export function isHttps(): boolean {
  return env().APP_ORIGIN.startsWith('https://');
}

export async function createSession(c: Context, userId: number, hours: number = SESSION_HOURS_PASSWORD): Promise<void> {
  const id = randomToken(32);
  await query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2, now() + make_interval(hours => $3::int))", [sessionKey(id), userId, hours]);
  // Dọn phiên hết hạn mỗi lần đăng nhập, đủ nhẹ cho vài người dùng
  await query('DELETE FROM sessions WHERE expires_at < now()');
  setCookie(c, SESSION_COOKIE, id, {
    httpOnly: true,
    secure: isHttps(),
    sameSite: 'Strict',
    path: '/',
    maxAge: hours * 3600,
  });
}

export async function destroySession(c: Context): Promise<void> {
  const id = getCookie(c, SESSION_COOKIE);
  if (id) await query('DELETE FROM sessions WHERE id=$1', [sessionKey(id)]);
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

export async function userFromSession(c: Context): Promise<AuthUser | null> {
  const id = getCookie(c, SESSION_COOKIE);
  if (!id) return null;
  const user = await one<Omit<AuthUser, 'scopes'>>(
    `SELECT u.id, u.username, u.display_name, u.role, u.lark_name, u.lark_email, (u.lark_open_id IS NOT NULL) AS lark_linked, (u.lark_avatar IS NOT NULL) AS has_avatar FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id=$1 AND s.expires_at > now() AND u.active`,
    [sessionKey(id)],
  );
  if (!user) return null;
  const rows = await query<{ role: UserScope['role']; all_pages: boolean; page_codes: string[] }>('SELECT role, all_pages, page_codes FROM user_scopes WHERE user_id=$1', [user.id]);
  return { ...user, scopes: rows.map((r) => ({ role: r.role, all: r.all_pages, codes: r.page_codes })) };
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Bắt buộc đăng nhập; chặn CSRF bằng header X-Requested-With khi thao tác ghi. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (MUTATING.has(c.req.method) && c.req.header('X-Requested-With') !== 'fetch') {
    throw new HttpError(403, 'Yêu cầu không hợp lệ');
  }
  const user = await userFromSession(c);
  if (!user) throw new HttpError(401, 'Chưa đăng nhập');
  c.set('user', user);
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get('user').role !== 'admin') throw new HttpError(403, 'Chỉ Quản trị làm được việc này');
  await next();
};
