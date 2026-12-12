// Đệm thẻ sản phẩm, đơn hàng của sàn trên Postgres thật (bản tạm tự dựng): hạn đệm, dùng bản cũ khi cầu nối lỗi, phạm vi gian (404).
// Không có initdb/postgres thì bỏ qua. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

process.env.BRIDGE_SHOPEE_URL = 'https://shopee.example';
process.env.BRIDGE_SHOPEE_SECRET = 'test-shopee-bridge-secret-0123456789';

type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let bc: typeof import('../../src/server/bridge-card.js');
let routes: typeof import('../../src/server/api/pk/conversation.js').pkConversationRoutes;
let n = 0;

const IMG = 'https://down-vn.img.susercontent.com/file/abc';
const item = { kind: 'item', id: '555', title: 'Whey', image: IMG, price_min: 1000, price_max: 2000, currency: 'VND', url: 'https://shopee.vn/product/1/555', stock: 3, status: 'NORMAL' };
const order = { kind: 'order', id: 'SN1', status: 'COMPLETED', status_label: 'Hoàn thành', total: 5000, currency: 'VND', created_at: 1796300000, items: [{ name: 'Whey', image: IMG, qty: 1, price: 5000 }] };
const jsonRes = (o: unknown): Response => new Response(JSON.stringify(o), { status: 200 });

async function mkPage(code: string, platform: string, channel: string): Promise<number> {
  return (await db.one<{ id: number }>(
    'INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id',
    [`pg-${++n}`, `Gian ${code}`, platform, channel, `acc-${n}`, code],
  ))!.id;
}
async function mkConv(pageId: number): Promise<number> {
  return (await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at) VALUES ($1,$2,'inbox','Khách','bot', now()) RETURNING id",
    [pageId, `c-${++n}`],
  ))!.id;
}
function appFor(scopes: AuthUser['scopes'], role: AuthUser['role'] = 'agent', fetchFn?: typeof fetch): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', { id: 1, username: 'u', display_name: 'U', role, scopes } as AuthUser), next()));
  app.route('/pk', routes);
  if (fetchFn) {
    app.get('/live/conversations/:id/card', bc.cardHandler({ fetchFn }));
    app.get('/live/conversations/:id/card-image', bc.cardImageHandler({ fetchFn }));
  }
  return app;
}
const ageRow = (kind: string, id: string, interval: string): Promise<unknown[]> =>
  db.query('UPDATE bridge_cards SET fetched_at = now() - $3::interval, error_at = NULL WHERE kind=$1 AND card_id=$2', [kind, id, interval]);

describe.skipIf(!bin)('đệm thẻ sàn trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgcard-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('023_bridge_cards.sql');
    bc = await import('../../src/server/bridge-card.js');
    routes = (await import('../../src/server/api/pk/conversation.js')).pkConversationRoutes;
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
    await db.query('TRUNCATE bridge_cards, users, pages, conversations, user_scopes RESTART IDENTITY CASCADE');
    n = 0;
  });

  it('hạn đệm: còn hạn không gọi cầu nối; sản phẩm quá 6 giờ, đơn quá 10 phút thì gọi lại', async () => {
    const key = { source: 'shopee', account: 'acc', kind: 'item', id: '555' } as const;
    const fetchFn = vi.fn(async () => jsonRes({ ok: true, card: item })) as unknown as typeof fetch;
    expect((await bc.getCard(key, { fetchFn })).ok).toBe(true);
    await bc.getCard(key, { fetchFn });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await ageRow('item', '555', '5 hours');
    await bc.getCard(key, { fetchFn });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await ageRow('item', '555', '7 hours');
    await bc.getCard(key, { fetchFn });
    expect(fetchFn).toHaveBeenCalledTimes(2);

    const okey = { ...key, kind: 'order', id: 'SN1' } as const;
    const ofetch = vi.fn(async () => jsonRes({ ok: true, card: order })) as unknown as typeof fetch;
    await bc.getCard(okey, { fetchFn: ofetch });
    await ageRow('order', 'SN1', '9 minutes');
    await bc.getCard(okey, { fetchFn: ofetch });
    expect(ofetch).toHaveBeenCalledTimes(1);
    await ageRow('order', 'SN1', '11 minutes');
    await bc.getCard(okey, { fetchFn: ofetch });
    expect(ofetch).toHaveBeenCalledTimes(2);
  });

  it('cầu nối lỗi: dùng bản cũ đã đệm, ghi last_error; chưa từng có thì lỗi 502 và không có data', async () => {
    const key = { source: 'shopee', account: 'acc', kind: 'item', id: '555' } as const;
    await bc.getCard(key, { fetchFn: (async () => jsonRes({ ok: true, card: item })) as unknown as typeof fetch });
    await ageRow('item', '555', '8 hours');
    const down = vi.fn(async () => { throw new Error('down'); }) as unknown as typeof fetch;
    const r = await bc.getCard(key, { fetchFn: down });
    expect(r).toMatchObject({ ok: true, stale: true });
    const row = await db.one<{ last_error: string; data: { title: string } }>("SELECT last_error, data FROM bridge_cards WHERE card_id='555'");
    expect(row).toMatchObject({ last_error: 'network', data: { title: 'Whey' } });
    // vừa lỗi thì không dồn gọi lại
    await bc.getCard(key, { fetchFn: down });
    expect(down).toHaveBeenCalledTimes(1);
    const none = await bc.getCard({ ...key, id: '777' }, { fetchFn: down });
    expect(none).toMatchObject({ ok: false, status: 502 });
    expect((await db.one<{ data: unknown }>("SELECT data FROM bridge_cards WHERE card_id='777'"))!.data).toBeNull();
  });

  it('route: người có phạm vi xem được thẻ lần đầu gọi cầu nối, lần hai không; ảnh tải qua máy chủ', async () => {
    const page = await mkPage('SP·GVN', 'shopee', 'shopee');
    const conv = await mkConv(page);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(16)]);
    const fetchFn = vi.fn(async (u: URL | string) => (String(u).startsWith('https://shopee.example/internal/bot/card') ? jsonRes({ ok: true, card: item }) : new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } }))) as unknown as typeof fetch;
    const app = appFor([{ role: 'agent', all: false, codes: ['SP·GVN'] }], 'agent', fetchFn);
    for (let i = 0; i < 2; i++) {
      const r = await app.request(`/live/conversations/${conv}/card?kind=item&id=555`);
      expect(r.status).toBe(200);
      expect(((await r.json()) as { card: { title: string } }).card.title).toBe('Whey');
    }
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const img = await app.request(`/live/conversations/${conv}/card-image?kind=item&id=555&i=0`);
    expect(img.status).toBe(200);
    expect(img.headers.get('cache-control')).toBe('private, max-age=3600');
  });

  it('danh sách đơn của sàn trong hội thoại: mỗi mã đơn một dòng, mới nhất trước; ngoài phạm vi và gian không phải sàn 404', async () => {
    const page = await mkPage('SP·GVN', 'shopee', 'shopee');
    const fb = await mkPage('SP·FB', 'facebook', 'meta');
    const conv = await mkConv(page);
    const convFb = await mkConv(fb);
    const add = (c: number, meta: object, ago: string) =>
      db.query("INSERT INTO messages (conversation_id, sender, text, at, meta) VALUES ($1,'customer','', now() - $3::interval, $2::jsonb)", [c, JSON.stringify(meta), ago]);
    await add(conv, { message_type: 'order', order_id: 'A111' }, '3 hours');
    await add(conv, { message_type: 'order', order_id: 'B222' }, '2 hours');
    await add(conv, { order_id: 'A111' }, '1 hour');
    await add(conv, { message_type: 'item', product_id: '555' }, '30 minutes');
    await add(conv, { order_id: 'sai mã <script>' }, '10 minutes');
    const app = appFor([{ role: 'agent', all: false, codes: ['SP·GVN', 'SP·FB'] }]);
    const r = await app.request(`/pk/conversations/${conv}/platform-orders`);
    expect(r.status).toBe(200);
    expect(((await r.json()) as { orders: { id: string }[] }).orders.map((o) => o.id)).toEqual(['A111', 'B222']);
    expect((await app.request(`/pk/conversations/${convFb}/platform-orders`)).status).toBe(404);
    expect((await appFor([{ role: 'agent', all: false, codes: ['SP·KHAC'] }]).request(`/pk/conversations/${conv}/platform-orders`)).status).toBe(404);
  });

  it('người không có phạm vi gian đó nhận 404 ở cả card và card-image (route thật); gian không phải sàn cũng 404', async () => {
    const page = await mkPage('SP·GVN', 'shopee', 'shopee');
    const other = await mkPage('SP·OTH', 'shopee', 'shopee');
    const fb = await mkPage('SP·FB', 'facebook', 'meta');
    const conv = await mkConv(page);
    const convFb = await mkConv(fb);
    void other;
    const stranger = appFor([{ role: 'agent', all: false, codes: ['SP·OTH'] }]);
    expect((await stranger.request(`/pk/conversations/${conv}/card?kind=item&id=555`)).status).toBe(404);
    expect((await stranger.request(`/pk/conversations/${conv}/card-image?kind=item&id=555&i=0`)).status).toBe(404);
    const insider = appFor([{ role: 'agent', all: false, codes: ['SP·FB'] }]);
    expect((await insider.request(`/pk/conversations/${convFb}/card?kind=item&id=555`)).status).toBe(404);
  });
});
