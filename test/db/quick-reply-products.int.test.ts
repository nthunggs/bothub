// Sản phẩm gắn vào mẫu trả lời nhanh, chạy trên Postgres thật (bản tạm tự dựng) với Sapo và kênh gửi giả:
// gắn, đổi thứ tự, gỡ, giới hạn 3, quyền; tra lại lúc dùng mẫu (bỏ sản phẩm ẩn, khác cửa hàng, kênh sàn) và gửi thẻ bằng đường gửi thẻ sản phẩm có sẵn.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReplyResult, SendRequest } from '../../src/inbox/send.js';
import type { UserScope } from '../../src/server/access.js';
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
if (!bin) console.warn('[test:db] BỎ QUA: không tìm thấy initdb/pg_ctl/postgres trên máy.');

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });

// ---- Sapo giả: cửa hàng "gymplaza"; 9003 chưa đăng web (ẩn); cửa hàng "other" chỉ có 7001 ----
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const variant = (id: number, productId: number, title: string) => ({ id, product_id: productId, title: 'Default Title', sku: `SKU${id}`, price: '500000.0', inventory_quantity: 9, inventory_management: 'bizweb', _t: title });
const hidden = new Set<number>();
const gone = new Set<number>();
const sapoFetch = (async (url: URL) => {
  const u = new URL(String(url));
  if (u.hostname === 'other.mysapo.net') {
    if (u.pathname === '/admin/store.json') return json(200, { store: { domain: 'other.vn' } });
    if (u.pathname === '/admin/products.json') return json(200, { products: [{ id: 701, title: 'Hàng cửa hàng khác', alias: 'hang-khac', published_on: '2026-01-01T00:00:00Z', variants: [variant(7001, 701, '')] }] });
    return json(404, {});
  }
  if (u.hostname !== 'gymplaza.mysapo.net') throw new Error('host lạ');
  if (u.pathname === '/admin/store.json') return json(200, { store: { domain: 'gymplaza.vn' } });
  if (u.pathname === '/admin/products.json') {
    const mk = (id: number, title: string, alias: string, off: boolean) => ({ id, title, alias, published_on: off || hidden.has(id) ? '' : '2026-01-01T00:00:00Z', variants: [variant(9000 + (id - 500), id, title)] });
    return json(200, { products: [mk(501, 'Whey Gold', 'whey-gold', false), mk(502, 'Creatine Pro', 'creatine-pro', false), mk(503, 'Shaker Đen', 'shaker-den', false), mk(504, 'Bình Nước', 'binh-nuoc', false), mk(505, 'Hộp Quà', 'hop-qua', true)].filter((p) => !gone.has(p.id)) });
  }
  return json(404, {});
}) as unknown as typeof fetch;

// Bên gửi giả dùng chung: tin chữ (đường trả lời của ô soạn) và thẻ sản phẩm đều ghi vào một danh sách để kiểm thứ tự
const sent: SendRequest[] = [];
const fakeSend = async (r: SendRequest): Promise<ReplyResult> => {
  sent.push(r);
  return { ok: true, messageId: `mid-${sent.length}` };
};
vi.mock('../../src/inbox/send.js', async (orig) => ({ ...(await orig<typeof import('../../src/inbox/send.js')>()), sendToChannel: vi.fn(fakeSend) }));

type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let settings: typeof import('../../src/server/api/pk/settings.js').pkSettingsRoutes;
let tools: typeof import('../../src/server/api/inbox-tools.js').inboxToolRoutes;
let inbox: typeof import('../../src/server/api/inbox.js').inboxRoutes;
let cards: typeof import('../../src/server/api/send-products.js').productCardsRoutes;
let clearSapoCache: () => void;
let n = 0;

function as(id: number, role: AuthUser['role'], scopes: UserScope[]) {
  const user: AuthUser = { id, username: 'u', display_name: 'U', role, scopes };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/s', settings);
  app.route('/tools', tools);
  app.route('/inbox', inbox);
  app.route('/pk/conversation', cards({ fetchFn: sapoFetch, send: fakeSend }));
  return {
    json: async (method: string, url: string, body?: unknown) => {
      const r = await app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- phản hồi JSON của bài kiểm
    },
  };
}

describe.skipIf(!bin)('sản phẩm gắn vào mẫu trả lời nhanh', () => {
  let lead: ReturnType<typeof as>;
  let agent: ReturnType<typeof as>;
  const world: Record<string, { page: number; conv: number }> = {};

  async function mkWorld(key: string, o: { channel: string; platform: string; code: string; store: string | null; ext?: string }): Promise<void> {
    const { encrypt } = await import('../../src/lib/crypto.js');
    const bot = (await db.one<{ id: number }>(
      'INSERT INTO bots (name, brand, price_source, price_config_enc) VALUES ($1,$1,$2,$3) RETURNING id',
      [`Bot ${key}`, o.store ? 'sapo' : 'none', o.store ? encrypt(JSON.stringify({ store: o.store, apiKey: 'k', apiPassword: 'p' })) : null],
    ))!.id;
    const page = (await db.one<{ id: number }>(
      "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled, bot_id) VALUES ($1,$2,$3,$4,$5,$6,true,$7) RETURNING id",
      [`pg-${++n}`, `Gian ${key}`, o.platform, o.channel, `acc-${n}`, o.code, bot],
    ))!.id;
    const conv = (await db.one<{ id: number }>(
      "INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at, last_customer_at) VALUES ($1,$2,'inbox','Lan','staff', now(), now()) RETURNING id",
      [page, o.ext ?? `m:t-${n}`],
    ))!.id;
    world[key] = { page: Number(page), conv: Number(conv) };
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgqrp-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('053_quick_reply_products.sql');
    // Chạy lại không đổi gì và không lỗi
    expect(await migrate()).not.toContain('053_quick_reply_products.sql');
    settings = (await import('../../src/server/api/pk/settings.js')).pkSettingsRoutes;
    tools = (await import('../../src/server/api/inbox-tools.js')).inboxToolRoutes;
    inbox = (await import('../../src/server/api/inbox.js')).inboxRoutes;
    cards = (await import('../../src/server/api/send-products.js')).productCardsRoutes;
    (await import('../../src/server/quick-reply-products.js')).quickReplySapoFetch.fn = sapoFetch;
    clearSapoCache = (await import('../../src/lib/sapo/client.js')).clearSapoCache;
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
    await db.query('TRUNCATE users, pages, bots, quick_replies, quick_reply_products, conversations, messages, audit_log RESTART IDENTITY CASCADE');
    clearSapoCache();
    hidden.clear();
    gone.clear();
    sent.length = 0;
    const mk = async (name: string): Promise<number> => Number((await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ($1,$1,'agent') RETURNING id", [name]))!.id);
    const all = (role: 'lead' | 'agent'): UserScope[] => [{ role, all: true, codes: [] }];
    // Sửa mẫu trả lời nhanh là cài đặt hệ thống: người sửa trong bài là Quản trị (biến giữ tên cũ)
    lead = as(await mk('lead'), 'agent', [{ role: 'admin', all: true, codes: [] }]);
    agent = as(await mk('agent'), 'agent', all('agent'));
    await mkWorld('fb', { channel: 'meta', platform: 'facebook', code: 'FB·GVN', store: 'gymplaza' });
    await mkWorld('zalo', { channel: 'zalo_oa', platform: 'zalo_oa', code: 'ZL·GVN', store: 'gymplaza', ext: 'z-1' });
    await mkWorld('other', { channel: 'meta', platform: 'facebook', code: 'FB·KHAC', store: 'other' });
    await mkWorld('none', { channel: 'meta', platform: 'facebook', code: 'FB·TRONG', store: null });
    await mkWorld('shopee', { channel: 'shopee', platform: 'shopee', code: 'SP·GVN', store: 'gymplaza', ext: 's-1' });
  });

  const create = (products?: { variant_id: string }[], page = 'fb') =>
    lead.json('POST', `/s/${world[page]!.page}/quick-replies`, { shortcut: 'gioithieu', blocks: ['Em gửi anh chị sản phẩm ạ'], ...(products ? { products } : {}) });
  const listed = async (id: number) => (await lead.json('GET', `/s/${world.fb!.page}/quick-replies`)).body.items.find((r: { id: number }) => r.id === id);
  const resolve = (id: number, conv: number, who = agent) => who.json('GET', `/tools/quick-replies/${id}/products?conversation_id=${conv}`);

  it('mẫu không gắn sản phẩm: danh sách có products rỗng, tra lúc dùng không có gì để gửi, thêm sửa như trước', async () => {
    const made = await create();
    expect(made.status).toBe(200);
    expect((await listed(made.body.id)).products).toEqual([]);
    expect((await resolve(made.body.id, world.fb!.conv)).body).toEqual({ variant_ids: [], skipped: [], blocked: null });
    expect((await lead.json('PUT', `/s/${world.fb!.page}/quick-replies/${made.body.id}`, { shortcut: 'gioithieu', blocks: ['Nội dung mới'] })).status).toBe(200);
    expect((await listed(made.body.id)).products).toEqual([]);
  });

  it('tìm sản phẩm theo gian: có cửa hàng thì ra danh sách, gian chưa nối cửa hàng và gian sàn thì có lý do; Chăm sóc khách không tìm được', async () => {
    const found = (await lead.json('GET', `/s/${world.fb!.page}/quick-reply-products?q=whey`)).body;
    expect(found.store).toBe('gymplaza');
    expect(found.products.map((p: { variant_id: string }) => p.variant_id)).toEqual(['9001']);
    expect(found.products[0]).toMatchObject({ title: 'Whey Gold', price_vnd: 500000 });
    expect((await lead.json('GET', `/s/${world.fb!.page}/quick-reply-products`)).body).toMatchObject({ store: 'gymplaza', products: [] });
    expect((await lead.json('GET', `/s/${world.none!.page}/quick-reply-products?q=whey`)).body).toMatchObject({ store: null, reason: expect.stringContaining('chưa nối cửa hàng'), products: [] });
    expect((await lead.json('GET', `/s/${world.shopee!.page}/quick-reply-products?q=whey`)).body).toMatchObject({ store: null, reason: expect.stringContaining('Gian sàn') });
    expect((await agent.json('GET', `/s/${world.fb!.page}/quick-reply-products?q=whey`)).status).toBe(403);
  });

  it('gắn, đổi thứ tự, gỡ; tối đa 3; mã lạ hoặc trùng bị chặn; bỏ trống trường products thì giữ nguyên; xoá mẫu thì sản phẩm mất theo', async () => {
    const made = await create([{ variant_id: '9001' }, { variant_id: '9002' }]);
    expect(made.status).toBe(200);
    const id = made.body.id as number;
    expect((await listed(id)).products).toEqual([{ variant_id: '9001', title: 'Whey Gold', store: 'gymplaza' }, { variant_id: '9002', title: 'Creatine Pro', store: 'gymplaza' }]);
    expect((await agent.json('GET', '/tools/quick-replies')).body.items[0].products).toHaveLength(2);

    const put = (body: Record<string, unknown>) => lead.json('PUT', `/s/${world.fb!.page}/quick-replies/${id}`, { shortcut: 'gioithieu', blocks: ['Em gửi anh chị sản phẩm ạ'], ...body });
    expect((await put({ products: [{ variant_id: '9002' }, { variant_id: '9001' }, { variant_id: '9003' }] })).status).toBe(200);
    expect((await listed(id)).products.map((p: { variant_id: string }) => p.variant_id)).toEqual(['9002', '9001', '9003']);
    expect((await put({})).status).toBe(200);
    expect((await listed(id)).products).toHaveLength(3);

    expect((await put({ products: [{ variant_id: '9001' }, { variant_id: '9002' }, { variant_id: '9003' }, { variant_id: '9004' }] })).status).toBe(400);
    expect((await put({ products: [{ variant_id: '9001' }, { variant_id: '9001' }] })).status).toBe(400);
    expect((await put({ products: [{ variant_id: '123456' }] })).body.error).toContain('không còn trong danh mục');
    expect((await put({ products: [{ variant_id: 'abc' }] })).status).toBe(400);
    expect((await listed(id)).products).toHaveLength(3);
    expect((await agent.json('PUT', `/s/${world.fb!.page}/quick-replies/${id}`, { shortcut: 'gioithieu', blocks: ['x'], products: [] })).status).toBe(403);

    expect((await put({ products: [] })).status).toBe(200);
    expect((await listed(id)).products).toEqual([]);
    expect((await put({ products: [{ variant_id: '9001' }] })).status).toBe(200);
    expect((await lead.json('DELETE', `/s/${world.fb!.page}/quick-replies/${id}`)).status).toBe(200);
    expect(await db.query('SELECT 1 FROM quick_reply_products')).toHaveLength(0);
  });

  it('gian chưa nối cửa hàng hoặc gian sàn không gắn được sản phẩm; mẫu tạo lỗi thì không để lại mẫu', async () => {
    expect((await create([{ variant_id: '9001' }], 'none')).status).toBe(409);
    expect((await create([{ variant_id: '9001' }], 'shopee')).status).toBe(409);
    expect(await db.query('SELECT 1 FROM quick_replies')).toHaveLength(0);
  });

  it('dùng mẫu ở hội thoại Facebook: tra ra đúng sản phẩm theo thứ tự, gửi một thẻ generic qua đường gửi thẻ có sẵn, không có giá trong mẫu', async () => {
    const made = await create([{ variant_id: '9001' }]);
    const r = await resolve(made.body.id, world.fb!.conv);
    expect(r.body).toEqual({ variant_ids: ['9001'], skipped: [], blocked: null });
    expect(JSON.stringify(await db.query('SELECT product_ref FROM quick_reply_products'))).not.toMatch(/price|500000/);
    const send = await agent.json('POST', `/pk/conversation/conversations/${world.fb!.conv}/products/send`, { variant_ids: r.body.variant_ids, idempotency_key: 'khoa-mau-0001' });
    expect(send.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ platform: 'facebook', text: '', metaTemplate: { template_type: 'generic' } });
    expect((sent[0]!.metaTemplate as { elements: { title: string; subtitle: string }[] }).elements).toMatchObject([{ title: 'Whey Gold', subtitle: expect.stringContaining('500.000') }]);
  });

  it('gửi mẫu có 1 sản phẩm ở Facebook: đúng hai lượt gửi, tin chữ trước rồi thẻ sản phẩm', async () => {
    const made = await create([{ variant_id: '9001' }]);
    const text = await agent.json('POST', `/inbox/conversations/${world.fb!.conv}/reply`, { text: 'Em gửi anh chị sản phẩm ạ', client_key: 'khoa-chu-0001' });
    expect(text.status).toBe(200);
    const r = await resolve(made.body.id, world.fb!.conv);
    expect((await agent.json('POST', `/pk/conversation/conversations/${world.fb!.conv}/products/send`, { variant_ids: r.body.variant_ids, idempotency_key: 'khoa-mau-0003' })).status).toBe(200);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ text: 'Em gửi anh chị sản phẩm ạ' });
    expect(sent[0]!.metaTemplate).toBeUndefined();
    expect(sent[1]).toMatchObject({ text: '', metaTemplate: { template_type: 'generic' } });
  });

  it('cùng mẫu ở kênh không có thẻ (Zalo OA): khách nhận một tin chữ có tên, giá, link', async () => {
    const made = await create([{ variant_id: '9001' }, { variant_id: '9002' }]);
    const r = await resolve(made.body.id, world.zalo!.conv);
    expect(r.body.variant_ids).toEqual(['9001', '9002']);
    expect((await agent.json('POST', `/pk/conversation/conversations/${world.zalo!.conv}/products/send`, { variant_ids: r.body.variant_ids, idempotency_key: 'khoa-mau-0002' })).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.metaTemplate).toBeUndefined();
    expect(sent[0]!.text).toContain('Whey Gold - Giá: 500.000');
    expect(sent[0]!.text).toContain('https://gymplaza.vn/whey-gold');
    expect(sent[0]!.text).toContain('Creatine Pro');
  });

  it('sản phẩm đã ẩn hoặc không còn trong danh mục: bị bỏ qua và nêu tên, sản phẩm còn lại vẫn gửi được', async () => {
    const made = await create([{ variant_id: '9001' }, { variant_id: '9002' }, { variant_id: '9003' }]);
    hidden.add(502);
    gone.add(503);
    clearSapoCache();
    expect((await resolve(made.body.id, world.fb!.conv)).body).toEqual({ variant_ids: ['9001'], skipped: ['Creatine Pro', 'Shaker Đen'], blocked: null });
    hidden.add(501);
    clearSapoCache();
    expect((await resolve(made.body.id, world.fb!.conv)).body).toEqual({ variant_ids: [], skipped: ['Whey Gold', 'Creatine Pro', 'Shaker Đen'], blocked: null });
  });

  it('không gửi sản phẩm ở gian khác cửa hàng, gian chưa nối cửa hàng, gian sàn, hội thoại bình luận; vẫn báo lý do', async () => {
    const made = await create([{ variant_id: '9001' }]);
    for (const key of ['other', 'none', 'shopee']) {
      const r = await resolve(made.body.id, world[key]!.conv);
      expect(r.body.variant_ids).toEqual([]);
      expect(r.body.skipped).toEqual(['Whey Gold']);
      expect(r.body.blocked).toEqual(expect.any(String));
    }
    await mkWorld('cmt', { channel: 'meta', platform: 'facebook', code: 'FB·CMT', store: 'gymplaza', ext: 'c:post-1' });
    expect((await resolve(made.body.id, world.cmt!.conv)).body.blocked).toContain('bình luận');
  });

  it('người ngoài phạm vi gian của hội thoại không tra được', async () => {
    const made = await create([{ variant_id: '9001' }]);
    const outsider = as(Number((await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('ngoai','ngoai','agent') RETURNING id"))!.id), 'agent', []);
    expect((await resolve(made.body.id, world.fb!.conv, outsider)).status).toBeGreaterThanOrEqual(403);
  });
});
