// Công tắc "Bot trả lời khi khách chỉ gửi thẻ sản phẩm": chỉ Quản trị đổi được, có ghi nhật ký, giá trị sai bị từ chối.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ set: [] as [string, unknown][], audits: [] as unknown[][], values: {} as Record<string, unknown> }));
vi.mock('../src/db/index.js', () => ({
  query: async (_sql: string, params: unknown[]) => (Array.isArray(params[0]) ? (params[0] as string[]).filter((k) => k in store.values).map((key) => ({ key, value: store.values[key] })) : []),
  setSetting: async (k: string, v: unknown) => void store.set.push([k, v]),
}));
vi.mock('../src/server/audit.js', () => ({ audit: async (...a: unknown[]) => void store.audits.push(a) }));

import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { settingRoutes } from '../src/server/api/settings.js';
import { HttpError } from '../src/server/util.js';

const appAs = (role: AuthUser['role']): Hono<AppEnv> => {
  const user = { id: 3, username: 'u', display_name: 'u', role, scopes: [{ role, all: true, codes: [] }] } as AuthUser;
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/settings', settingRoutes);
  return app;
};
const put = (app: Hono<AppEnv>, body: unknown) => app.request('/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('công tắc bot trả lời thẻ sản phẩm', () => {
  beforeEach(() => {
    store.set.length = 0;
    store.audits.length = 0;
    store.values = {};
  });
  it('Quản trị bật được và có nhật ký; mặc định chưa có giá trị (tắt)', async () => {
    expect(store.values.read_shared_product_cards).toBeUndefined();
    const r = await put(appAs('admin'), { read_shared_product_cards: true });
    expect(r.status).toBe(200);
    expect(store.set).toEqual([['read_shared_product_cards', true]]);
    expect(store.audits).toHaveLength(1);
    expect(store.audits[0]).toEqual([3, 'SETTINGS_UPDATE', 'settings', null, { read_shared_product_cards: null }, { read_shared_product_cards: true }]);
  });
  it('Quản lý, Trưởng nhóm CS, Chăm sóc khách không đổi được', async () => {
    for (const role of ['manager', 'lead', 'agent'] as const) {
      expect((await put(appAs(role), { read_shared_product_cards: true })).status).toBe(403);
    }
    expect(store.set).toEqual([]);
  });
  it('giá trị không phải true/false bị từ chối', async () => {
    expect((await put(appAs('admin'), { read_shared_product_cards: 'bật' })).status).toBe(400);
    expect(store.set).toEqual([]);
  });
});
