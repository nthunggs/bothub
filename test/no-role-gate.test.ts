import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { requireSomeRole } from '../src/server/access.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';

const noRole: AuthUser = { id: 5, username: 'lark-x', display_name: 'Mới', role: 'agent', scopes: [] };
const agent: AuthUser = { ...noRole, scopes: [{ role: 'agent', all: false, codes: ['SP·GVN'] }] };

function app(u: AuthUser): Hono<AppEnv> {
  const root = new Hono<AppEnv>();
  root.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: 'x' }, 500)));
  const api = new Hono<AppEnv>();
  api.use('*', async (c, next) => { c.set('user', u); await next(); });
  api.use('*', requireSomeRole);
  api.get('*', (c) => c.json({ ok: true }));
  root.route('/api', api);
  return root;
}

describe('chặn tài khoản Mất quyền', () => {
  it('chỉ mở bảng điều khiển, số chưa đọc, danh sách gian', async () => {
    for (const p of ['/api/pk/dashboard', '/api/inbox/summary', '/api/pages']) expect((await app(noRole).request(p)).status).toBe(200);
    for (const p of ['/api/kb', '/api/kb/suggestions', '/api/bots', '/api/settings', '/api/pk/conversation/list']) expect((await app(noRole).request(p)).status).toBe(403);
  });
  it('người có vai ở ít nhất một gian đi qua bình thường', async () => {
    expect((await app(agent).request('/api/kb')).status).toBe(200);
    expect((await app({ ...noRole, role: 'admin' }).request('/api/bots')).status).toBe(200);
  });
});
