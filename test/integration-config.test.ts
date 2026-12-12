// Cấu hình tích hợp nhập ở Connect: bí mật không ra API hay nhật ký, chỉ Quản trị, giao diện thắng biến môi trường, đổi xong có hiệu lực ngay.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('../src/db/index.js', async (orig) => ({
  ...(await orig<typeof import('../src/db/index.js')>()),
  one: vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith('SELECT value FROM settings')) return store.has(String(params[0])) ? { value: store.get(String(params[0])) } : null;
    if (sql.startsWith('SELECT display_name')) return { display_name: 'Quản trị', username: 'admin' };
    return null;
  }),
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith('INSERT INTO settings')) {
      store.set(String(params[0]), JSON.parse(String(params[1])));
      return [];
    }
    if (sql.startsWith('DELETE FROM settings')) return store.delete(String(params[0])) ? [{}] : [];
    if (sql.startsWith('SELECT key, value FROM settings')) return [...store.entries()].filter(([k]) => k.startsWith('integration_')).map(([key, value]) => ({ key, value }));
    if (sql.startsWith('INSERT INTO audit_log')) return [];
    return [];
  }),
}));

import { query } from '../src/db/index.js';
import { bridgeTarget } from '../src/channels/bridge/client.js';
import { legacyMetaApp, metaApps } from '../src/channels/meta/apps.js';
import { env } from '../src/config.js';
import { integ, integrationView, refreshIntegrations, saveIntegration, setIntegrationSnapshotForTest } from '../src/lib/integration-config.js';
import { integrationRoutes } from '../src/server/api/integrations.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';

const SHOPEE_SECRET = 'shopee-secret-abcdefghijklmnop';
const META_SECRET = 'meta-secret-ABCDEFGH12345678';
const VERIFY = 'verify-token-XYZ987654';

const admin: AuthUser = { id: 1, username: 'a', display_name: 'Quản trị', role: 'admin', scopes: [] };
const lead: AuthUser = { id: 2, username: 'b', display_name: 'Trưởng nhóm', role: 'lead', scopes: [] };
const app = (u: AuthUser = admin): Hono<AppEnv> => {
  const h = new Hono<AppEnv>();
  h.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: (e as Error).message }, 500)));
  h.use('*', async (c, next) => (c.set('user', u), next()));
  h.route('/integrations', integrationRoutes);
  return h;
};
const put = (id: string, values: Record<string, string>, u?: AuthUser) =>
  app(u).request(`/integrations/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values }) });

beforeEach(async () => {
  store.clear();
  setIntegrationSnapshotForTest({});
  vi.mocked(query).mockClear();
});

describe('cấu hình tích hợp', () => {
  it('chưa lưu gì trên giao diện thì dùng biến môi trường như trước', () => {
    expect(integ().META_APP_ID).toBe(env().META_APP_ID);
    expect(bridgeTarget('zalo_oa')).toEqual({ base: env().BRIDGE_ZALO_URL, secret: env().BRIDGE_ZALO_SECRET });
  });

  it('lưu trên giao diện: có hiệu lực ngay, thắng biến môi trường, bí mật lưu mã hoá', async () => {
    const res = await put('shopee', { BRIDGE_SHOPEE_URL: 'https://bridge.example.org/', BRIDGE_SHOPEE_SECRET: SHOPEE_SECRET });
    expect(res.status).toBe(200);
    expect(bridgeTarget('shopee')).toEqual({ base: 'https://bridge.example.org', secret: SHOPEE_SECRET });
    const saved = JSON.stringify(store.get('integration_shopee'));
    expect(saved).not.toContain(SHOPEE_SECRET);
    expect(saved).toContain('v1.');
  });

  it('phản hồi API và nhật ký thao tác không chứa bí mật', async () => {
    const res = await put('meta', { META_APP_ID: '1234567890', META_APP_SECRET: META_SECRET, META_VERIFY_TOKEN: VERIFY, META_WA_APP: 'legacy' });
    const body = await res.text();
    expect(body).not.toContain(META_SECRET);
    expect(body).not.toContain(VERIFY);
    expect(body).not.toContain('1234567890'); // App ID chỉ hiện che bớt
    const list = await (await app().request('/integrations')).text();
    expect(list).not.toContain(META_SECRET);
    expect(list).not.toContain(VERIFY);
    const auditCall = vi.mocked(query).mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO audit_log'))!;
    expect(JSON.stringify(auditCall[1])).not.toContain(META_SECRET);
    expect(JSON.stringify(auditCall[1])).toContain('META_APP_SECRET');
  });

  it('nhóm đã lưu trên giao diện lấy trọn giá trị giao diện, không trộn biến môi trường', async () => {
    await put('meta', { META_APP_ID: '1234567890', META_APP_SECRET: META_SECRET, META_VERIFY_TOKEN: VERIFY });
    expect(legacyMetaApp()).toEqual({ id: '1234567890', secret: META_SECRET, legacy: true });
    expect(metaApps()).toHaveLength(1); // app thứ hai trong biến môi trường không còn dùng
    expect(integ().META_WA_APP).toBe('legacy');
    expect(integ().META_WA_CONFIG_ID).toBe('');
  });

  it('để trống ô bí mật khi sửa thì giữ bí mật cũ; lần lưu đầu phải nhập đủ', async () => {
    expect((await put('tiktok', { BRIDGE_TIKTOK_URL: 'https://t.example' })).status).toBe(400);
    expect((await put('tiktok', { BRIDGE_TIKTOK_URL: 'https://t.example', BRIDGE_TIKTOK_SECRET: 'tiktok-secret-0123456789abc' })).status).toBe(200);
    expect((await put('tiktok', { BRIDGE_TIKTOK_URL: 'https://t2.example', BRIDGE_TIKTOK_SECRET: '' })).status).toBe(200);
    expect(bridgeTarget('tiktok_shop')).toEqual({ base: 'https://t2.example', secret: 'tiktok-secret-0123456789abc' });
  });

  it('kiểm dữ liệu: địa chỉ, mã, app thứ hai phải đủ cặp, trường lạ bị từ chối', async () => {
    expect((await put('shopee', { BRIDGE_SHOPEE_URL: 'ftp://x', BRIDGE_SHOPEE_SECRET: SHOPEE_SECRET })).status).toBe(400);
    expect((await put('shopee', { BRIDGE_SHOPEE_URL: 'https://u:p@x.example', BRIDGE_SHOPEE_SECRET: SHOPEE_SECRET })).status).toBe(400);
    expect((await put('lark', { LARK_APP_ID: 'abc', LARK_APP_SECRET: 'lark-secret-0123456' })).status).toBe(400);
    expect((await put('meta', { META_APP_ID: '1234567890', META_APP_SECRET: META_SECRET, META_VERIFY_TOKEN: VERIFY, META_APP2_ID: '999999999' })).status).toBe(400);
    expect((await put('meta', { META_APP_ID: '1234567890', META_APP_SECRET: META_SECRET, META_VERIFY_TOKEN: VERIFY, META_WA_APP: 'new' })).status).toBe(400);
    expect((await put('shopee', { BRIDGE_SHOPEE_URL: 'https://x.example', BRIDGE_SHOPEE_SECRET: SHOPEE_SECRET, DATABASE_URL: 'x' })).status).toBe(400);
    expect((await put('khong-co', {})).status).toBe(404);
  });

  it('chỉ Quản trị xem, lưu, xoá', async () => {
    expect((await app(lead).request('/integrations')).status).toBe(403);
    expect((await put('shopee', { BRIDGE_SHOPEE_URL: 'https://x.example', BRIDGE_SHOPEE_SECRET: SHOPEE_SECRET }, lead)).status).toBe(403);
    expect((await app(lead).request('/integrations/shopee', { method: 'DELETE' })).status).toBe(403);
    expect(store.size).toBe(0);
  });

  it('xoá trên giao diện thì về biến môi trường; tiến trình khác thấy thay đổi sau lần nạp lại', async () => {
    await saveIntegration('zalo', { BRIDGE_ZALO_URL: 'http://zalo-bridge:3000', BRIDGE_ZALO_SECRET: 'zalo-secret-0123456789abcdef-0123456789' }, 1);
    setIntegrationSnapshotForTest({}); // giả lập tiến trình khác chưa nạp
    expect(bridgeTarget('zalo_oa').base).toBe(env().BRIDGE_ZALO_URL);
    await refreshIntegrations();
    expect(bridgeTarget('zalo_oa').base).toBe('http://zalo-bridge:3000');
    const del = await app().request('/integrations/zalo', { method: 'DELETE' });
    expect(del.status).toBe(200);
    expect(bridgeTarget('zalo_oa').base).toBe(env().BRIDGE_ZALO_URL);
  });

  it('trạng thái hiển thị: nguồn, đã cấu hình, ô bí mật chỉ báo có hay không', async () => {
    const before = await integrationView('lark');
    expect(before.source).toBeNull();
    expect(before.configured).toBe(false);
    await saveIntegration('lark', { LARK_APP_ID: 'cli_a1b2c3d4e5f6', LARK_APP_SECRET: 'lark-secret-0123456789' }, 1);
    const v = await integrationView('lark');
    expect(v.source).toBe('ui');
    expect(v.configured).toBe(true);
    expect(v.saved_by).toBe('Quản trị');
    const secret = v.fields.find((f) => f.key === 'LARK_APP_SECRET')!;
    expect(secret).toMatchObject({ secret: true, value: null, has_value: true });
    expect(v.fields.find((f) => f.key === 'LARK_APP_ID')!.value).toBe('cli_…f6');
    expect(integ().LARK_TENANT_KEY).toBe('');
  });
});

describe('chữ trên Connect trung tính, dùng được cho mọi doanh nghiệp', () => {
  it('không có tên công ty, tên miền riêng hay thuật ngữ nội bộ', async () => {
    const { readFileSync } = await import('node:fs');
    const files = ['connect-page', 'connect-modals', 'connect-guide', 'integration-config', 'google-connect', 'whatsapp-token-connect', 'whatsapp-connect-button', 'shopify-connections']
      .map((f) => readFileSync(`web/src/pk/bot/${f}.tsx`, 'utf8'));
    for (const src of files) {
      expect(src).not.toMatch(/gymplaza|sampleplus|sample plus|\bSPI\b|Connect Platform|App cũ|App mới|đang xin duyệt|ZL·GYM/i);
      expect(src).not.toMatch(/[ '"]anh (quản lý|cần|nhập|bấm)/);
    }
  });
});
