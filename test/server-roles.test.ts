// Kiểm phân quyền: Duyệt không đổi được cấu hình, thao tác ghi cần header chống giả mạo.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));
vi.mock('../src/server/external.js', () => ({}));

import { one, query } from '../src/db/index.js';
import { authRoutes, loginLimiter } from '../src/server/api/auth.js';
import { pageRoutes } from '../src/server/api/pages.js';
import { RateLimiter } from '../src/server/rate-limit.js';
import { requireAdmin, requireAuth, type AppEnv } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';

function makeApp(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: 'lỗi' }, 500)));
  app.use('*', requireAuth);
  app.get('/pages', (c) => c.json({ ok: true }));
  app.patch('/pages/1', requireAdmin, (c) => c.json({ ok: true }));
  return app;
}

const headers = { Cookie: 'botcs_session=abc', 'X-Requested-With': 'fetch' };
const asUser = (role: 'admin' | 'reviewer'): void => {
  vi.mocked(one).mockResolvedValue({ id: 1, username: 'u', display_name: 'U', role });
};

describe('phân quyền API', () => {
  beforeEach(() => {
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([]);
  });

  it('chưa đăng nhập thì 401', async () => {
    vi.mocked(one).mockResolvedValue(null);
    const res = await makeApp().request('/pages', { headers: { Cookie: 'botcs_session=abc' } });
    expect(res.status).toBe(401);
  });

  it('Duyệt xem được danh sách nhưng không đổi được cấu hình page', async () => {
    asUser('reviewer');
    const app = makeApp();
    expect((await app.request('/pages', { headers })).status).toBe(200);
    expect((await app.request('/pages/1', { method: 'PATCH', headers })).status).toBe(403);
  });

  it('Quản trị đổi được cấu hình page', async () => {
    asUser('admin');
    expect((await makeApp().request('/pages/1', { method: 'PATCH', headers })).status).toBe(200);
  });

  it('thao tác ghi thiếu header chống giả mạo thì 403', async () => {
    asUser('admin');
    const res = await makeApp().request('/pages/1', { method: 'PATCH', headers: { Cookie: 'botcs_session=abc' } });
    expect(res.status).toBe(403);
  });
});

function pagesApp(role: 'admin' | 'reviewer' = 'admin'): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: 'lỗi' }, 500)));
  app.use('*', async (c, next) => {
    c.set('user', { id: 1, username: 'u', display_name: 'U', role, scopes: [] });
    await next();
  });
  app.route('/pages', pageRoutes);
  return app;
}
const json = (body: unknown): RequestInit => ({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const basePage = { id: 1, platform: 'facebook', enabled: false, bot_id: 1, mode_inbox: 'draft', mode_comment: 'off', mode_private_reply: 'off' };

describe('page: tự gửi, nền tảng', () => {
  beforeEach(() => {
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([]);
  });

  it('bật page ở chế độ auto mà thiếu xác nhận thì 409, có xác nhận thì qua', async () => {
    vi.mocked(one).mockResolvedValue({ ...basePage, mode_inbox: 'auto' });
    const app = pagesApp();
    const denied = await app.request('/pages/1', json({ enabled: true }));
    expect(denied.status).toBe(409);
    expect((await denied.json()) as { error: string }).toEqual({ error: 'Cần xác nhận cho bot tự gửi' });
    expect((await app.request('/pages/1', json({ enabled: true, confirm_auto: true }))).status).toBe(200);
  });

  it('đổi chế độ sang auto khi page đang bật cũng cần xác nhận', async () => {
    vi.mocked(one).mockResolvedValue({ ...basePage, enabled: true });
    const app = pagesApp();
    expect((await app.request('/pages/1', json({ mode_inbox: 'auto' }))).status).toBe(409);
    expect((await app.request('/pages/1', json({ mode_inbox: 'draft' }))).status).toBe(200);
  });

  it('gian Zalo cá nhân: đặt được ký hiệu gian để phân quyền, còn bật bot vẫn 400', async () => {
    vi.mocked(one).mockResolvedValue({ ...basePage, platform: 'zalo_personal', bot_id: null, mode_inbox: 'off' });
    const app = pagesApp();
    expect((await app.request('/pages/1', json({ code: 'ZC·ZS' }))).status).toBe(200);
    const bot = await app.request('/pages/1', json({ code: 'ZC·ZS', mode_inbox: 'draft' }));
    expect(bot.status).toBe(400);
    expect(((await bot.json()) as { error: string }).error).toBe('Zalo cá nhân không hỗ trợ');
  });

  it('Threads không bật được inbox', async () => {
    vi.mocked(one).mockResolvedValue({ ...basePage, platform: 'threads' });
    expect((await pagesApp().request('/pages/1', json({ mode_inbox: 'draft' }))).status).toBe(400);
  });
});

describe('đăng nhập', () => {
  const login = (ip = '1.1.1.1'): Promise<Response> => {
    const app = new Hono<AppEnv>();
    app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: 'lỗi' }, 500)));
    app.route('/auth', authRoutes);
    return Promise.resolve(
      app.request('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Forwarded-For': ip },
        body: JSON.stringify({ username: 'ai', password: 'sai-mat-khau' }),
      }),
    );
  };
  beforeEach(() => {
    loginLimiter.reset();
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([]);
  });

  it('tài khoản đang khoá trả đúng câu 401 như sai mật khẩu', async () => {
    vi.mocked(one).mockResolvedValueOnce({ id: 7, username: 'ai', password_hash: null, active: true, failed_logins: 0, locked_until: new Date(Date.now() + 600_000) });
    const locked = await login();
    vi.mocked(one).mockResolvedValueOnce(null);
    const unknown = await login('2.2.2.2');
    expect(locked.status).toBe(401);
    expect(await locked.json()).toEqual(await unknown.json());
  });

  it('quá 10 lần mỗi phút từ một IP thì 429', async () => {
    vi.mocked(one).mockResolvedValue(null);
    for (let i = 0; i < 10; i++) expect((await login('3.3.3.3')).status).toBe(401);
    expect((await login('3.3.3.3')).status).toBe(429);
    expect((await login('4.4.4.4')).status).toBe(401);
  });

  it('bộ giới hạn mở lại sau khi hết cửa sổ', () => {
    const l = new RateLimiter(2, 1000);
    expect(l.take('a', 0)).toBe(true);
    expect(l.take('a', 1)).toBe(true);
    expect(l.take('a', 2)).toBe(false);
    expect(l.take('a', 1500)).toBe(true);
  });
});
