// Quản trị cầu nối Zalo trong trang Kết nối: chỉ Quản trị, gọi đúng lệnh cầu nối, địa chỉ quay về thuộc botHub, lỗi có lời báo dễ hiểu.
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/server/audit.js', () => ({ audit: vi.fn(async () => undefined) }));

import { env } from '../src/config.js';
import { zaloAdminRoutes } from '../src/server/api/zalo-admin.js';
import { audit } from '../src/server/audit.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';

const admin: AuthUser = { id: 1, username: 'a', display_name: 'Quản trị', role: 'admin', scopes: [] };
const lead: AuthUser = { id: 2, username: 'b', display_name: 'Trưởng nhóm', role: 'lead', scopes: [] };
const app = (u: AuthUser = admin): Hono<AppEnv> => {
  const h = new Hono<AppEnv>();
  h.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: (e as Error).message }, 500)));
  h.use('*', async (c, next) => (c.set('user', u), next()));
  h.route('/channels/zalo', zaloAdminRoutes);
  return h;
};
const post = (path: string, body: unknown, u?: AuthUser) => app(u).request(`/channels/zalo${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Thay fetch toàn cục bằng cầu nối giả, ghi lại các lệnh đã gọi. */
function bridgeReplies(reply: unknown, status = 200) {
  const calls: { path: string; method: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init?: RequestInit) => {
    const u = new URL(String(input));
    calls.push({ path: u.pathname + u.search, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply), { status });
  }));
  return calls;
}

describe('quản trị cầu nối Zalo trong Connect', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.mocked(audit).mockClear(); });

  it('chỉ Quản trị được xem và thao tác', async () => {
    bridgeReplies({ ok: true });
    expect((await app(lead).request('/channels/zalo/status')).status).toBe(403);
    expect((await post('/personal/disconnect', { alias: 'zalo_a' }, lead)).status).toBe(403);
  });

  it('trạng thái: chuyển nguyên phần OA và nick từ cầu nối', async () => {
    const calls = bridgeReplies({ ok: true, bridge: { enabled: true, outbox: 0 }, oa: { list: [{ alias: 'oa_a' }] }, personal: { enabled: true, list: [] } });
    const r = await app().request('/channels/zalo/status');
    expect(await r.json()).toEqual({ bridge: { enabled: true, outbox: 0 }, oa: { list: [{ alias: 'oa_a' }] }, personal: { enabled: true, list: [] } });
    expect(calls[0]).toEqual({ path: '/internal/bot/admin/status', method: 'GET', body: null });
  });

  it('nối OA: gửi bí danh và địa chỉ quay về của botHub, chỉ nhận địa chỉ cấp quyền của Zalo, có ghi nhật ký', async () => {
    const calls = bridgeReplies({ ok: true, url: 'https://oauth.zaloapp.com/v4/oa/permission?app_id=1&state=s' });
    const r = await post('/oa/connect', { alias: 'oa_a' });
    expect(await r.json()).toEqual({ url: 'https://oauth.zaloapp.com/v4/oa/permission?app_id=1&state=s' });
    expect(calls[0]).toEqual({ path: '/internal/bot/admin/oa-connect', method: 'POST', body: { alias: 'oa_a', return_to: `${env().APP_ORIGIN}/admin/connect?kenh=zalo_oa&tab=cau-hinh` } });
    expect(audit).toHaveBeenCalledWith(1, 'CHANNEL_ZALO_OA_CONNECT_START', 'channel', null, undefined, { alias: 'oa_a' });
    bridgeReplies({ ok: true, url: 'https://evil.example/login' });
    expect((await post('/oa/connect', { alias: 'oa_a' })).status).toBe(502);
    expect((await post('/oa/connect', { alias: 'OA Sai' })).status).toBe(400);
  });

  it('nick cá nhân: hiện QR, ngắt nick; cầu nối từ chối hoặc chưa cập nhật thì báo lý do', async () => {
    const calls = bridgeReplies({ ok: true });
    expect((await post('/personal/login', { alias: 'zalo_a' })).status).toBe(200);
    expect((await post('/personal/disconnect', { alias: 'zalo_a' })).status).toBe(200);
    expect(calls.map((c) => c.path)).toEqual(['/internal/bot/admin/personal-login', '/internal/bot/admin/personal-disconnect']);
    bridgeReplies({ ok: false, error: 'personal_off', retryable: false });
    const off = await post('/personal/login', { alias: 'zalo_a' });
    expect(off.status).toBe(409);
    expect(await off.json()).toEqual({ error: 'Chưa làm được: Zalo cá nhân đang tắt ở cầu nối' });
    bridgeReplies({}, 404);
    const old = await app().request('/channels/zalo/status');
    expect(old.status).toBe(502);
    expect(await old.json()).toEqual({ error: 'Chưa làm được: cầu nối Zalo chưa hỗ trợ lệnh này (cần cập nhật cầu nối)' });
  });
});
