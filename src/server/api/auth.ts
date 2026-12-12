// Đăng nhập: Lark (lark-login.ts) và hub (hub-login.ts) cho nhân viên; mật khẩu (scrypt) chỉ cho tài khoản cứu hộ và bản demo. Khoá tạm sau 5 lần sai.
import { Hono } from 'hono';
import { z } from 'zod';
import { env } from '../../config.js';
import { one, query } from '../../db/index.js';
import { audit } from '../audit.js';
import { clientIp, verifyPasswordAsync } from '../auth-helpers.js';
import { RateLimiter } from '../rate-limit.js';
import { createSession, destroySession, requireAuth, userFromSession, type AppEnv, type AuthUser } from '../auth-middleware.js';
import { hubTicketUrl } from '../hub-login.js';
import { hubHost } from '../hub-ticket.js';
import { larkEnabled, larkLoginRoutes } from '../lark-login.js';
import { HttpError, parseBody } from '../util.js';

export const authRoutes = new Hono<AppEnv>();
authRoutes.route('/lark', larkLoginRoutes);

const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
// Băm giả để thời gian trả lời không lộ tên đăng nhập có tồn tại hay không
const DUMMY_HASH = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(64).toString('base64');

interface UserRow extends Omit<AuthUser, 'scopes'> {
  allow_password: boolean;
  password_hash: string | null;
  active: boolean;
  failed_logins: number;
  locked_until: Date | null;
}

/** 10 lần đăng nhập mỗi phút cho mỗi địa chỉ IP. */
export const loginLimiter = new RateLimiter(10, 60_000);
const BAD_LOGIN = 'Sai tên đăng nhập hoặc mật khẩu';

authRoutes.post('/login', async (c) => {
  if (c.req.header('X-Requested-With') !== 'fetch') throw new HttpError(403, 'Yêu cầu không hợp lệ');
  if (!loginLimiter.take(clientIp(c))) throw new HttpError(429, 'Thử quá nhiều lần, đợi một phút rồi thử lại');
  const body = await parseBody(c, z.object({ username: z.string().min(1).max(100), password: z.string().min(1).max(200) }));
  const username = body.username.trim().toLowerCase();
  const user = await one<UserRow>('SELECT id, username, display_name, role, password_hash, allow_password, active, failed_logins, locked_until FROM users WHERE lower(username)=$1', [username]);

  // Tài khoản đang khoá trả đúng câu như sai mật khẩu, không lộ tên đăng nhập có tồn tại hay không
  const locked = !!user?.locked_until && user.locked_until.getTime() > Date.now();
  const passOk = await verifyPasswordAsync(body.password, user?.password_hash ?? DUMMY_HASH);
  if (!user || locked || !passOk || !user.password_hash || !user.active) {
    if (user && !locked) {
      // Một câu UPDATE nguyên tử: hai lần thử đồng thời không đếm trượt
      const r = await one<{ failed_logins: number }>('UPDATE users SET failed_logins=failed_logins+1 WHERE id=$1 RETURNING failed_logins', [user.id]);
      if (r && r.failed_logins >= MAX_FAILS) {
        await query('UPDATE users SET failed_logins=0, locked_until=now() + make_interval(mins => $2::int) WHERE id=$1', [user.id, LOCK_MINUTES]);
      }
    }
    await audit(user?.id ?? null, 'AUTH_LOGIN_DENIED', 'user', user?.id ?? null, undefined, { reason: locked ? 'locked' : 'bad_credentials', username: username.slice(0, 60) });
    throw new HttpError(401, BAD_LOGIN);
  }
  // Mật khẩu đúng nhưng không phải tài khoản cứu hộ: bảo người này vào bằng hub
  if (!env().DEMO_MODE && !user.allow_password) {
    await audit(user.id, 'AUTH_LOGIN_DENIED', 'user', user.id, undefined, { reason: 'password_not_allowed' });
    const host = hubHost();
    throw new HttpError(403, host ? `Đăng nhập bằng Lark hoặc qua ${host}` : 'Đăng nhập bằng Lark');
  }
  await query('UPDATE users SET failed_logins=0, locked_until=NULL, last_login_at=now() WHERE id=$1', [user.id]);
  await createSession(c, user.id);
  await audit(user.id, 'AUTH_LOGIN', 'user', user.id);
  return c.json({ ok: true, user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role } });
});

authRoutes.post('/logout', requireAuth, async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

authRoutes.get('/me', async (c) => {
  const user = await userFromSession(c);
  if (!user) throw new HttpError(401, 'Chưa đăng nhập');
  return c.json({ user });
});

/**
 * Trang đăng nhập hỏi: địa chỉ xin vé ở hub (null ở bản demo), có phải bản demo không, có đăng nhập mật khẩu không.
 * password = true khi demo hoặc có ít nhất một tài khoản cứu hộ.
 */
authRoutes.get('/options', async (c) => {
  const demo = env().DEMO_MODE;
  const rescue = demo ? null : await one('SELECT 1 FROM users WHERE allow_password AND active AND password_hash IS NOT NULL LIMIT 1');
  return c.json({ hub: demo ? null : hubTicketUrl(), lark: !demo && larkEnabled(), demo, password: demo || rescue !== null });
});
