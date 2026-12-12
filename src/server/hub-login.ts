// Cổng đăng nhập từ hub: GET /auth/hub?ticket=… (đi thẳng từ trình duyệt, không qua /api).
import { Hono } from 'hono';
import { one, query, withTx } from '../db/index.js';
import { audit } from './audit.js';
import { createSession, SESSION_HOURS_HUB } from './auth-middleware.js';
import { highestRole, hubHost, HubKeysError, hubOrigin, mapTicketScopes, verifyHubTicket } from './hub-ticket.js';
import { log } from './logger.js';

export const hubLoginRoutes = new Hono();

export const NO_SCOPE_MESSAGE = 'Bạn chưa được cấp quyền Hộp thư khách, nhờ Quản trị cấp ở hub';

/** Địa chỉ xin vé ở hub; null khi bản cài này không dùng hub. */
export function hubTicketUrl(): string | null {
  const origin = hubOrigin();
  return origin ? `${origin}/auth/ticket?app=bot` : null;
}

function page(status: 400 | 401 | 403 | 503, title: string, text: string): Response {
  const hub = hubTicketUrl();
  const html = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><link rel="icon" type="image/png" href="/admin/favicon-32.png">
<style>body{font:16px/1.5 system-ui,sans-serif;background:#e6efe9;color:#1c2221;display:grid;place-items:center;min-height:100vh;margin:0}main{background:#f6faf7;border-radius:12px;padding:32px;max-width:420px;box-shadow:0 1px 4px #0002}h1{font-size:20px;margin:0 0 8px}a{color:#1d5c33}.brand{display:flex;align-items:center;gap:10px;margin:0 0 20px;font-weight:600}</style></head>
<body><main><p class="brand"><img src="/admin/logo.png" width="32" height="32" alt=""> botHub</p><h1>${title}</h1><p>${text}</p>${hub ? `<p><a href="${hub}">Thử lại từ hub</a></p>` : ''}</main></body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

hubLoginRoutes.get('/hub', async (c) => {
  const host = hubHost();
  if (!host) return page(400, 'Chưa bật đăng nhập qua hub', 'Bản cài này chưa cấu hình hub. Đăng nhập bằng cách khác ở trang đăng nhập.');
  const ticket = c.req.query('ticket');
  if (!ticket || ticket.length > 4000) return page(400, 'Thiếu vé đăng nhập', `Vào Hộp thư khách từ ${host}.`);

  let payload;
  try {
    payload = await verifyHubTicket(ticket);
  } catch (e) {
    if (e instanceof HubKeysError) {
      log.warn({ err: e.message }, 'Không lấy được khoá của hub');
      return page(503, 'Chưa kiểm được vé', 'Bot chưa lấy được khoá xác thực từ hub. Thử lại sau ít phút, hoặc dùng tài khoản cứu hộ.');
    }
    throw e;
  }
  if (!payload) {
    await audit(null, 'AUTH_LOGIN_DENIED', 'user', null, undefined, { reason: 'bad_ticket', via: 'hub' });
    return page(401, 'Vé đăng nhập không dùng được', 'Vé sai hoặc đã hết hạn. Quay lại hub và bấm Hộp thư khách lần nữa.');
  }

  // Mỗi vé dùng một lần: ghi jti, trùng thì từ chối. Dọn vé hết hạn cùng lúc.
  await query('DELETE FROM used_tickets WHERE expires_at < now()');
  const fresh = await one('INSERT INTO used_tickets (jti, expires_at) VALUES ($1, to_timestamp($2::double precision)) ON CONFLICT (jti) DO NOTHING RETURNING jti', [payload.jti, payload.exp + 60]);
  if (!fresh) {
    await audit(null, 'AUTH_LOGIN_DENIED', 'user', null, undefined, { reason: 'ticket_replayed', via: 'hub', sub: payload.sub });
    return page(401, 'Vé đã được dùng', 'Mỗi vé chỉ dùng một lần. Quay lại hub và bấm Hộp thư khách để lấy vé mới.');
  }

  const scopes = mapTicketScopes(payload.scopes);
  const role = highestRole(scopes);
  if (!role) {
    await audit(null, 'AUTH_LOGIN_DENIED', 'user', null, undefined, { reason: 'no_scope', via: 'hub', sub: payload.sub });
    return page(403, 'Chưa có quyền Hộp thư khách', NO_SCOPE_MESSAGE);
  }

  const name = payload.name.trim() || `Nhân viên ${payload.sub}`;
  let user: { id: number; active: boolean } | null;
  try {
    user = await one<{ id: number; active: boolean }>(
      `INSERT INTO users (username, display_name, role, hub_user_id) VALUES ($1,$2,$3,$4)
       ON CONFLICT (hub_user_id) DO UPDATE SET display_name=EXCLUDED.display_name, role=EXCLUDED.role, failed_logins=0, locked_until=NULL, last_login_at=now()
       RETURNING id, active`,
      [`hub-${payload.sub}`.slice(0, 100), name.slice(0, 80), role, payload.sub],
    );
  } catch (e) {
    // Tên đăng nhập hub-<mã> đã bị tài khoản khác dùng: báo rõ thay vì lỗi máy chủ
    if ((e as { code?: string }).code !== '23505') throw e;
    await audit(null, 'AUTH_LOGIN_DENIED', 'user', null, undefined, { reason: 'username_taken', via: 'hub', sub: payload.sub });
    return page(403, 'Không tạo được tài khoản', 'Tên đăng nhập của tài khoản này đã có người khác dùng ở bot. Nhờ Quản trị xử lý.');
  }
  if (!user?.active) {
    await audit(user?.id ?? null, 'AUTH_LOGIN_DENIED', 'user', user?.id ?? null, undefined, { reason: 'inactive', via: 'hub' });
    return page(403, 'Tài khoản đang bị khoá', 'Tài khoản này đã bị khoá ở bot. Nhờ Quản trị mở lại.');
  }

  // Thay phạm vi do hub cấp theo vé mới nhất; phạm vi Quản trị cấp trong bot (source 'bot') giữ nguyên
  await withTx(async (cl) => {
    await cl.query("DELETE FROM user_scopes WHERE user_id=$1 AND source='hub'", [user.id]);
    for (const s of scopes) await cl.query("INSERT INTO user_scopes (user_id, role, all_pages, page_codes, source) VALUES ($1,$2,$3,$4,'hub')", [user.id, s.role, s.all, s.codes]);
  });

  await createSession(c, user.id, SESSION_HOURS_HUB);
  await audit(user.id, 'AUTH_LOGIN', 'user', user.id, undefined, { via: 'hub', role, scopes: scopes.map((s) => ({ role: s.role, all: s.all, pages: s.codes.length })) });
  return c.redirect('/admin/dashboard');
});
