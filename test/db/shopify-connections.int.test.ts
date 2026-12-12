// Kết nối cửa hàng Shopify ở trang Kết nối: Postgres thật (bản tạm tự dựng), Shopify giả qua fetch.
// Khoá lưu mã hoá, không lệnh nào trả khoá, nhật ký thao tác không có khoá; tên miền sai bị từ chối; chỉ Quản trị; xoá thì bỏ chọn nguồn. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { HttpError } from '../../src/server/util.js';

function findPgBin(): string | null {
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter)];
  for (const root of ['/opt/homebrew/opt', '/usr/local/opt']) {
    if (existsSync(root)) for (const d of readdirSync(root)) if (d.startsWith('postgresql')) dirs.push(path.join(root, d, 'bin'));
  }
  if (existsSync('/usr/lib/postgresql')) for (const v of readdirSync('/usr/lib/postgresql')) dirs.push(path.join('/usr/lib/postgresql', v, 'bin'));
  return dirs.find((d) => d && ['initdb', 'pg_ctl', 'postgres'].every((b) => existsSync(path.join(d, b)))) ?? null;
}
const bin = findPgBin();
if (!bin) console.warn('[test:db] BỎ QUA: không tìm thấy initdb/pg_ctl/postgres trên máy, cài PostgreSQL rồi chạy lại để kiểm trên DB thật.');

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });

const DOMAIN = 'cua-hang-mau.myshopify.com';
const TOKEN = 'shpat_token_gia_chi_dung_cho_test_01';
const CLIENT_ID = '0123456789abcdef0123456789abcdef';
const CLIENT_SECRET = 'shpss_secret_gia_chi_dung_cho_test_02';
const ISSUED = 'tokenhex0123456789abcdef00001';
const SECRETS = [TOKEN, CLIENT_SECRET, ISSUED];
const jres = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const shopOk = (async (url: URL | string) =>
  String(url).endsWith('/admin/oauth/access_token')
    ? jres(200, { access_token: ISSUED, scope: 'read_products', expires_in: 86399 })
    : jres(200, { data: { shop: { name: 'Cửa hàng mẫu' }, productsCount: { count: 1230 } } })) as typeof fetch;

let dir: string | null = null;
let db: typeof import('../../src/db/index.js');
let routes: typeof import('../../src/server/api/data-connections.js');
let shopRoutes: typeof import('../../src/server/api/data-connections-shopify.js');
let conns: typeof import('../../src/lib/shopify-connections.js');
let adminId = 0;

interface Conn { id: number; name: string; domain: string; auth_kind: string | null; facts_source: boolean; last_check_ok: boolean | null; last_check_note: string | null }
interface Body { shopify: Conn[]; check?: { ok: boolean; note: string } | null; error?: string }

const call = async (role: AuthUser['role'], method: string, url = '/', body?: unknown): Promise<{ status: number; text: string; json: Body }> => {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => { c.set('user', { id: adminId, role, scopes: [{ all: true, role, codes: [] }] } as unknown as AuthUser); await next(); });
  app.route('/', routes.dataConnectionRoutes);
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status as 400) : c.json({ error: 'x' }, 500)));
  const res = await app.request(url, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as Body };
};
const noSecret = (text: string): void => {
  for (const s of SECRETS) expect(text).not.toContain(s);
  expect(text).not.toContain('config_enc');
};

describe.skipIf(!bin)('kết nối cửa hàng Shopify ở trang Kết nối (Postgres thật)', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgshop-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    await (await import('../../src/db/migrate.js')).migrate();
    routes = await import('../../src/server/api/data-connections.js');
    shopRoutes = await import('../../src/server/api/data-connections-shopify.js');
    conns = await import('../../src/lib/shopify-connections.js');
  });

  afterAll(async () => {
    if (!dir) return;
    await db?.closeDb().catch(() => undefined);
    try {
      execFileSync(path.join(bin!, 'pg_ctl'), ['-D', path.join(dir, 'data'), '-m', 'immediate', '-w', 'stop'], { stdio: 'pipe' });
    } catch {
      // đã dừng
    }
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.query('TRUNCATE users, audit_log, settings, shopify_connections RESTART IDENTITY CASCADE');
    adminId = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('quantri','Quản trị','admin') RETURNING id"))!.id;
    (await import('../../src/lib/shopify-facts.js')).clearShopifyFactsCache();
    shopRoutes.shopifyConnectionDeps.fetchFn = shopOk;
  });

  it('chưa có kết nối: danh sách trống, không có nguồn Shopify', async () => {
    const r = await call('admin', 'GET');
    expect(r.json.shopify).toEqual([]);
    expect(await conns.shopifyFactsSourceOfConnectionId(1)).toBeNull();
  });

  it('thêm bằng Client ID và Client secret: kiểm kết nối ngay, khoá mã hoá trong DB, không lệnh nào trả khoá, nhật ký không có khoá', async () => {
    const post = await call('admin', 'POST', '/shopify', { name: 'Cửa hàng web', domain: ` https://${DOMAIN}/admin `, client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
    expect(post.status).toBe(200);
    expect(post.json.check).toEqual({ ok: true, note: 'Kết nối được: Cửa hàng mẫu, 1230 sản phẩm' });
    expect(post.json.shopify).toMatchObject([{ id: 1, name: 'Cửa hàng web', domain: DOMAIN, auth_kind: 'client', facts_source: false, last_check_ok: true }]);
    const get = await call('admin', 'GET');
    expect(get.json.shopify).toHaveLength(1);
    for (const t of [post.text, get.text]) noSecret(t);
    const stored = (await db.one<{ config_enc: string }>('SELECT config_enc FROM shopify_connections WHERE id=1'))!.config_enc;
    noSecret(JSON.stringify({ stored }).replace('config_enc', ''));
    expect(stored).not.toContain(CLIENT_ID);
    const log = await db.query<{ action: string }>('SELECT action, before, after FROM audit_log');
    expect(log.map((l) => l.action)).toEqual(['SHOPIFY_CONNECTION_CREATE']);
    noSecret(JSON.stringify(log));
    expect(JSON.stringify(log)).toContain(DOMAIN);
    // Máy chủ giải mã được để gọi Shopify
    expect(conns.shopifyConnOf((await conns.shopifyConnectionById(1))!)).toEqual({ domain: DOMAIN, auth: { kind: 'client', clientId: CLIENT_ID, clientSecret: CLIENT_SECRET } });
    expect(await conns.shopifyFactsSourceOfConnectionId(1)).not.toBeNull();
  });

  it('thêm bằng Admin API access token của app tạo trong trang quản trị', async () => {
    const post = await call('admin', 'POST', '/shopify', { name: 'Cửa hàng web', domain: 'cua-hang-mau', token: TOKEN });
    expect(post.status).toBe(200);
    expect(post.json.shopify).toMatchObject([{ domain: DOMAIN, auth_kind: 'token', last_check_ok: true }]);
    noSecret(post.text);
  });

  it('tên miền sai, thiếu khoá, nhập lẫn hai cách, khoá sai dạng, trùng cửa hàng: từ chối và không lưu gì thêm', async () => {
    const base = { name: 'A', client_id: CLIENT_ID, client_secret: CLIENT_SECRET };
    for (const body of [
      { ...base, domain: 'bot.example.vn' },
      { ...base, domain: 'a.myshopify.com.evil.com' },
      { ...base, domain: 'evil.com/a.myshopify.com' },
      { name: 'A', domain: DOMAIN },
      { name: 'A', domain: DOMAIN, client_id: CLIENT_ID },
      { ...base, domain: DOMAIN, token: TOKEN },
      { name: 'A', domain: DOMAIN, token: 'co dau cach' },
      { name: 'A', domain: DOMAIN, client_id: 'x y', client_secret: CLIENT_SECRET },
    ]) {
      expect((await call('admin', 'POST', '/shopify', body)).status).toBe(400);
    }
    expect((await db.query('SELECT 1 FROM shopify_connections')).length).toBe(0);
    expect((await call('admin', 'POST', '/shopify', { ...base, domain: DOMAIN })).status).toBe(200);
    expect((await call('admin', 'POST', '/shopify', { ...base, domain: `https://${DOMAIN}` })).status).toBe(409);
  });

  it('sửa: đổi tên giữ nguyên khoá và không kiểm lại; nhập khoá mới thì thay khoá và kiểm ngay; đổi được sang cách xác thực kia', async () => {
    await call('admin', 'POST', '/shopify', { name: 'A', domain: DOMAIN, client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
    const rename = await call('admin', 'PATCH', '/shopify/1', { name: 'B' });
    expect(rename.json.check).toBeNull();
    expect(rename.json.shopify[0]).toMatchObject({ name: 'B', auth_kind: 'client' });
    expect((await call('admin', 'PATCH', '/shopify/1', { client_secret: CLIENT_SECRET })).status).toBe(400);
    const swap = await call('admin', 'PATCH', '/shopify/1', { token: TOKEN });
    expect(swap.json.check?.ok).toBe(true);
    expect(swap.json.shopify[0]).toMatchObject({ name: 'B', auth_kind: 'token' });
    noSecret(swap.text);
    const log = await db.query<{ action: string; after: unknown }>('SELECT action, after FROM audit_log ORDER BY id');
    expect(log.map((l) => l.action)).toEqual(['SHOPIFY_CONNECTION_CREATE', 'SHOPIFY_CONNECTION_UPDATE', 'SHOPIFY_CONNECTION_UPDATE']);
    expect(log[2]!.after).toMatchObject({ key_changed: true, auth_kind: 'token' });
    noSecret(JSON.stringify(log));
    expect((await call('admin', 'PATCH', '/shopify/99', { name: 'X' })).status).toBe(404);
  });

  it('kiểm kết nối: Shopify từ chối khoá, hoặc app khác tổ chức với cửa hàng, thì báo rõ lý do, không ném lỗi và không lộ khoá', async () => {
    await call('admin', 'POST', '/shopify', { name: 'A', domain: DOMAIN, client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
    (await import('../../src/lib/shopify-facts.js')).clearShopifyFactsCache();
    shopRoutes.shopifyConnectionDeps.fetchFn = (async () => jres(400, { error: 'shop_not_permitted' })) as typeof fetch;
    const org = await call('admin', 'POST', '/shopify/1/check', {});
    expect(org.status).toBe(200);
    expect(org.json.check).toMatchObject({ ok: false });
    expect(org.json.check!.note).toContain('cùng một tổ chức');
    shopRoutes.shopifyConnectionDeps.fetchFn = (async () => jres(401, {})) as typeof fetch;
    const denied = await call('admin', 'POST', '/shopify/1/check', {});
    expect(denied.json.check!.note).toContain('read_products');
    expect(denied.json.shopify[0]).toMatchObject({ last_check_ok: false });
    shopRoutes.shopifyConnectionDeps.fetchFn = (async () => jres(400, { error: 'invalid_request', error_description: 'Missing or invalid client secret' })) as typeof fetch;
    const secret = await call('admin', 'POST', '/shopify/1/check', {});
    expect(secret.json.check!.note).toContain('Client secret sai');
    for (const t of [org.text, denied.text, secret.text]) noSecret(t);
  });

  it('dán Client ID vào cả ô Client secret: không lưu, báo đúng chỗ sai', async () => {
    const res = await call('admin', 'POST', '/shopify', { name: 'A', domain: DOMAIN, client_id: CLIENT_ID, client_secret: CLIENT_ID });
    expect(res.status).toBe(400);
    expect(res.text).toContain('trùng với Client ID');
    expect((await call('admin', 'GET', '/')).json.shopify).toHaveLength(0);
  });

  it('chọn làm nguồn tư vấn thì danh sách đánh dấu; xoá kết nối thì bỏ chọn trong cài đặt và nguồn không còn', async () => {
    await call('admin', 'POST', '/shopify', { name: 'A', domain: DOMAIN, token: TOKEN });
    // Nguồn Data là đúng một cửa hàng: đang chọn cửa hàng Shopify này
    await db.setSetting('product_facts', { bot_enabled: true, sapo_connection_id: null, shopify_connection_id: 1 });
    expect((await call('admin', 'GET')).json.shopify[0]).toMatchObject({ facts_source: true });
    const del = await call('admin', 'DELETE', '/shopify/1');
    expect(del.status).toBe(200);
    expect(del.json.shopify).toEqual([]);
    expect(await db.getSetting('product_facts', null)).toEqual({ bot_enabled: true, sapo_connection_id: null, shopify_connection_id: null });
    expect(await conns.shopifyFactsSourceOfConnectionId(1)).toBeNull();
    expect((await db.query<{ action: string }>('SELECT action FROM audit_log ORDER BY id')).map((l) => l.action)).toEqual(['SHOPIFY_CONNECTION_CREATE', 'SHOPIFY_CONNECTION_DELETE']);
  });

  it('cài đặt chung nhận và trả shopify_connection_id; khoá kết nối không nằm trong cài đặt', async () => {
    await call('admin', 'POST', '/shopify', { name: 'A', domain: DOMAIN, token: TOKEN });
    const settings = await import('../../src/server/api/settings.js');
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => { c.set('user', { id: adminId, role: 'admin', scopes: [{ all: true, role: 'admin', codes: [] }] } as unknown as AuthUser); await next(); });
    app.route('/', settings.settingRoutes);
    app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status as 400) : c.json({ error: 'x' }, 500)));
    const put = await app.request('/', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ product_facts: { bot_enabled: false, sapo_connection_id: null, shopify_connection_id: 1 } }) });
    expect(put.status).toBe(200);
    const all = await (await app.request('/')).text();
    expect(JSON.parse(all).settings.product_facts).toEqual({ bot_enabled: false, sapo_connection_id: null, shopify_connection_id: 1 });
    noSecret(all);
  });

  it('chỉ Quản trị: vai trò khác không xem, không thêm, không sửa, không kiểm, không xoá được', async () => {
    await call('admin', 'POST', '/shopify', { name: 'A', domain: DOMAIN, token: TOKEN });
    for (const role of ['manager', 'lead', 'agent'] as const) {
      expect((await call(role, 'GET')).status).toBe(403);
      expect((await call(role, 'POST', '/shopify', { name: 'B', domain: 'khac.myshopify.com', token: TOKEN })).status).toBe(403);
      expect((await call(role, 'PATCH', '/shopify/1', { name: 'B' })).status).toBe(403);
      expect((await call(role, 'POST', '/shopify/1/check', {})).status).toBe(403);
      expect((await call(role, 'DELETE', '/shopify/1')).status).toBe(403);
    }
    expect((await db.query('SELECT 1 FROM shopify_connections')).length).toBe(1);
  });
});
