// Bot tạo đơn trên Postgres thật (bản tạm tự dựng), Sapo giả qua fetch (không gọi mạng): nguồn gốc mã, giỏ, đơn nháp,
// Duyệt tạo đơn Sapo (đọc lại giá tồn, khác thì 409 kèm bảng khác biệt; bấm đúp chỉ một đơn; thiếu quyền ghi báo rõ; không rõ kết quả thì khoá),
// Huỷ, quyền (phạm vi gian, người đang giữ), cờ order_bot chỉ Quản trị bật, lượt ghi số lần gọi công cụ. Chạy: npm run test:db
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

// ---- Sapo giả ----
interface SapoState {
  prices: Record<string, number>;
  stock: Record<string, number | null>;
  /** Tổng Sapo trả khi tạo đơn (null = tổng các dòng theo giá Sapo) */
  orderTotal: number | null;
  /** Khách đã có trên Sapo (customers.json?query= trả cả khách khác số: phải so lại) */
  customers: { id: number; phone: string }[];
  orderMode: 'ok' | 'forbidden' | 'network' | 'slow';
  calls: { method: string; path: string; body: unknown }[];
}
const sapo: SapoState = { prices: {}, stock: {}, orderTotal: null, customers: [], orderMode: 'ok', calls: [] };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sapoFetch = (async (url: URL, init: RequestInit = {}) => {
  const u = new URL(String(url));
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(String(init.body)) : null;
  // Đọc tên kho (cột phải gọi khi mở hội thoại) không tính vào các lệnh đơn hàng cần kiểm
  if (u.pathname !== '/admin/locations.json') sapo.calls.push({ method, path: u.pathname, body });
  if (u.host !== 'gymplaza.mysapo.net') throw new Error('host lạ');
  const v = u.pathname.match(/^\/admin\/variants\/(\d+)\.json$/);
  if (v) {
    const id = v[1]!;
    if (!(id in sapo.prices)) return json(404, { errors: 'Not Found' });
    return json(200, { variant: { id: Number(id), product_id: 501, title: `Vị ${id}`, sku: `SKU${id}`, price: `${sapo.prices[id]}.0`, inventory_quantity: sapo.stock[id] ?? 0, inventory_management: sapo.stock[id] === null ? null : 'sapo' } });
  }
  if (u.pathname === '/admin/inventory_levels.json') {
    // Tồn theo kho: kho 800006 theo sapo.stock; kho 800007 luôn 0
    const want = (u.searchParams.get('variant_ids') ?? '').split(',').filter((x) => x in sapo.prices);
    return json(200, { inventory_levels: want.flatMap((id) => [
      { variant_id: Number(id), location_id: 800006, available: sapo.stock[id] ?? 0, on_hand: sapo.stock[id] ?? 0, committed: 0 },
      { variant_id: Number(id), location_id: 800007, available: 0, on_hand: 0, committed: 0 },
    ]) });
  }
  if (u.pathname === '/admin/customers.json' && method === 'GET') return json(200, { customers: [{ id: 5, phone: '0911111111' }, ...sapo.customers] });
  if (u.pathname === '/admin/customers.json' && method === 'POST') return json(201, { customer: { id: 77 } });
  if (u.pathname === '/admin/locations.json') return json(200, { locations: [{ id: 800006, name: 'Warehouse Hà Nội' }, { id: 800007, name: 'Kho HCM' }] });
  if (u.pathname === '/admin/products/501.json') return json(200, { product: { id: 501, title: 'Whey Gold', body_html: '<p>Whey</p>' } });
  if (u.pathname === '/admin/orders.json' && method === 'POST') {
    if (sapo.orderMode === 'forbidden') return json(403, { errors: 'Forbidden' });
    if (sapo.orderMode === 'network') throw new TypeError('fetch failed');
    if (sapo.orderMode === 'slow') await new Promise((r) => setTimeout(r, 150));
    const total = sapo.orderTotal ?? (body.order.line_items as { variant_id: number; quantity: number }[]).reduce((a, l) => a + sapo.prices[String(l.variant_id)]! * l.quantity, 0);
    return json(201, { order: { id: 88001, name: '#1055', total_price: `${total}.0000` } });
  }
  return json(404, {});
}) as unknown as typeof fetch;
const postedOrders = () => sapo.calls.filter((c) => c.method === 'POST' && c.path === '/admin/orders.json');

type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let store: typeof import('../../src/inbox/order-bot/store.js').dbOrderBotStore;
let draftOrderRoutes: typeof import('../../src/server/api/draft-orders.js').draftOrderRoutes;
let pageRoutes: typeof import('../../src/server/api/pages.js').pageRoutes;
let botRoutes: typeof import('../../src/server/api/bots.js').botRoutes;
let workerRepo: typeof import('../../src/worker/repo.js');
let clearSapoCache: () => void;
let n = 0;
let worlds = 0;

/** Người dùng mặc định có quyền tạo đơn ở hai kho của Sapo giả; `access` null = chưa gắn tài khoản Sapo */
async function mkUser(name: string, role = 'agent', access: { canCreate?: boolean; locations?: number[]; linked?: boolean } | null = {}): Promise<number> {
  const linked = access !== null && access.linked !== false;
  const id = (await db.one<{ id: number }>(
    'INSERT INTO users (username, display_name, role, sapo_user_id, sapo_user_name, sapo_can_create_orders) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [`${name}-${++n}`, name, role, linked ? 3000 + n : null, linked ? `Sapo ${name}` : null, linked && access?.canCreate !== false],
  ))!.id;
  for (const loc of access === null ? [] : (access.locations ?? [800006, 800007])) await db.query('INSERT INTO user_sapo_locations (user_id, location_id) VALUES ($1,$2)', [id, loc]);
  return id;
}
async function mkWorld(channel = 'meta', platform = 'facebook', orderBot = true, locationId: number | null = 800006): Promise<{ page: number; conv: number; pid: string }> {
  const { encrypt } = await import('../../src/lib/crypto.js');
  const bot = (await db.one<{ id: number }>("INSERT INTO bots (name, brand, price_source, price_config_enc) VALUES ('Bot Gymplaza','Gymplaza','sapo',$1) RETURNING id", [encrypt(JSON.stringify({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' }))]))!.id;
  const pid = `pg-${++n}`;
  // Ký hiệu gian là duy nhất: gian đầu là gian thử FB·GVDD, các gian sau đặt ký hiệu riêng
  const code = ++worlds === 1 ? 'FB·GVDD' : `FB·X${worlds}`;
  const page = (await db.one<{ id: number }>(
    "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled, bot_id, order_bot, mode_inbox, sapo_location_id) VALUES ($1,'Gymplaza.vn - Dinh Dưỡng Thể Hình',$2,$3,$4,$7,true,$5,$6,'draft',$8) RETURNING id",
    [pid, platform, channel, `acc-${n}`, bot, orderBot, code, locationId],
  ))!.id;
  const conv = (await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at, last_customer_at) VALUES ($1,'t-1','inbox','Lan','bot', now(), now()) RETURNING id",
    [page],
  ))!.id;
  return { page, conv, pid };
}
function appFor(id: number, codes: string[] | 'all', role: AuthUser['role'] = 'agent'): Hono<AppEnv> {
  const user: AuthUser = { id, username: 'u', display_name: `u${id}`, role, scopes: role === 'admin' ? [] : [{ role: role === 'lead' ? 'lead' : 'agent', all: codes === 'all', codes: codes === 'all' ? [] : codes }] };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/pk/conversation', draftOrderRoutes({ fetchFn: sapoFetch }));
  app.route('/pages', pageRoutes);
  app.route('/bots', botRoutes);
  return app;
}
const call = (app: Hono<AppEnv>, method: string, p: string, body?: unknown) =>
  app.request(p, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const getOrder = async (app: Hono<AppEnv>, conv: number) => (await call(app, 'GET', `/pk/conversation/conversations/${conv}/order`)).json() as Promise<{
  enabled: boolean; can_order: boolean; draft: { id: number; status: string; approving: boolean; total_vnd: number; customer_phone: string | null; last_error: string | null; sapo_order_name: string | null; version: string; staff_edited: boolean; total_mismatch: boolean; sapo_total_vnd: number | null; lines: { variant_id: string; qty: number; price_vnd: number }[] } | null;
  unchecked: { id: number; status: string }[];
  cart: unknown[]; proposed_card: unknown;
}>;
const ver = (d: { version: string }) => d.version;
const CUSTOMER = { name: 'Nguyễn Thị Lan', phone: '0901234567', address: '12 Lê Lợi, Bến Nghé, Q1, TP.HCM', note: null };

/** Bot đã tìm, thêm giỏ và dựng đơn nháp (qua kho thật) */
async function botDraft(conv: number, page: number, lines: [string, number, number][] = [['9001', 1650000, 2]]): Promise<number> {
  await store.rememberSeen(conv, lines.map(([id, price]) => ({ source: 'sapo', item_id: id, product_id: '501', title: `Whey ${id}`, sku: null, price_vnd: price, stock: 10 })));
  for (const [id, price, qty] of lines) await store.setCartLine(conv, { variant_id: id, product_id: '501', sku: null, title: `Whey ${id}`, price_vnd: price, qty });
  const r = await store.saveDraftFromCart(conv, page, CUSTOMER);
  if (!r.ok) throw new Error(r.reason);
  for (const [id, price] of lines) {
    sapo.prices[id] = price;
    sapo.stock[id] = 10;
  }
  return r.id;
}

describe.skipIf(!bin)('bot tạo đơn trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgorder-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    await migrate();
    store = (await import('../../src/inbox/order-bot/store.js')).dbOrderBotStore;
    draftOrderRoutes = (await import('../../src/server/api/draft-orders.js')).draftOrderRoutes;
    pageRoutes = (await import('../../src/server/api/pages.js')).pageRoutes;
    botRoutes = (await import('../../src/server/api/bots.js')).botRoutes;
    workerRepo = await import('../../src/worker/repo.js');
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
    await db.query('TRUNCATE users, bots, pages, conversations, messages, audit_log, turns RESTART IDENTITY CASCADE');
    Object.assign(sapo, { prices: {}, stock: {}, orderTotal: null, customers: [], orderMode: 'ok', calls: [] });
    clearSapoCache();
    n = 0;
    worlds = 0;
  });

  it('kho: nguồn gốc mã theo hội thoại (giữ 200 dòng mới nhất), giỏ, đơn nháp tạo rồi cập nhật cùng đơn, giỏ trống, đang duyệt', async () => {
    const { page, conv } = await mkWorld();
    const items = Array.from({ length: 205 }, (_, i) => ({ source: 'sapo' as const, item_id: String(1000 + i), product_id: null, title: `SP ${i}`, sku: null, price_vnd: 1000 + i, stock: null }));
    await store.rememberSeen(conv, items.slice(0, 100));
    await store.rememberSeen(conv, items.slice(100));
    expect(Number((await db.one<{ n: string }>('SELECT count(*) AS n FROM bot_seen_products WHERE conversation_id=$1', [conv]))!.n)).toBe(200);
    expect(await store.getSeen(conv, 'sapo', '1204')).toMatchObject({ title: 'SP 204', price_vnd: 1204 });
    expect(await store.getSeen(conv, 'bridge', '1204')).toBeNull();
    expect(await store.saveDraftFromCart(conv, page, CUSTOMER)).toEqual({ ok: false, reason: 'empty_cart' });
    await store.setCartLine(conv, { variant_id: '1204', product_id: null, sku: null, title: 'SP 204', price_vnd: 1204, qty: 2 });
    await store.setCartLine(conv, { variant_id: '1203', product_id: null, sku: null, title: 'SP 203', price_vnd: 1203, qty: 1 });
    await store.setCartLine(conv, { variant_id: '1204', product_id: null, sku: null, title: 'SP 204', price_vnd: 1204, qty: 5 });
    expect((await store.cart(conv)).map((l) => [l.variant_id, l.qty])).toEqual([['1204', 5], ['1203', 1]]);
    const a = await store.saveDraftFromCart(conv, page, CUSTOMER);
    expect(a).toMatchObject({ ok: true, created: true, total_vnd: 5 * 1204 + 1203 });
    expect(await store.removeCartLine(conv, '1203')).toBe(true);
    const b = await store.saveDraftFromCart(conv, page, { ...CUSTOMER, note: 'giao chiều' });
    expect(b).toMatchObject({ ok: true, created: false, id: (a as { id: number }).id, total_vnd: 5 * 1204 });
    expect(Number((await db.one<{ n: string }>('SELECT count(*) AS n FROM draft_order_lines WHERE draft_order_id=$1', [(a as { id: number }).id]))!.n)).toBe(1);
    await db.query('UPDATE draft_orders SET approve_started_at=now() WHERE id=$1', [(a as { id: number }).id]);
    expect(await store.saveDraftFromCart(conv, page, CUSTOMER)).toEqual({ ok: false, reason: 'approving', id: (a as { id: number }).id });
    // Đơn đã duyệt của chính hội thoại (đường A của tra đơn): mới nhất trước, tối đa n; hội thoại khác không tính
    expect(await store.approvedSapoOrderIds(conv, 3)).toEqual([]);
    const other = await mkWorld();
    for (const [c, sid, ago] of [[conv, '1001', 3], [conv, '1002', 1], [conv, '1003', 2], [other.conv, '2001', 0]] as const) {
      await db.query(
        "INSERT INTO draft_orders (conversation_id, page_id, status, idempotency_key, sapo_order_id, approved_at) SELECT $1, page_id, 'approved', $2, $3, now() - make_interval(hours => $4) FROM conversations WHERE id=$1",
        [c, `k-${sid}`, sid, ago],
      );
    }
    expect(await store.approvedSapoOrderIds(conv, 2)).toEqual(['1002', '1003']);
    // Đếm lần tra đơn không khớp trong 1 giờ
    expect(await store.lookupFailuresLastHour(conv)).toBe(0);
    await store.recordLookupFailure(conv);
    await store.recordLookupFailure(conv);
    await db.query("INSERT INTO bot_order_lookup_failures (conversation_id, failed_at) VALUES ($1, now() - interval '2 hours')", [conv]);
    expect(await store.lookupFailuresLastHour(conv)).toBe(2);
    expect(await store.lookupFailuresLastHour(other.conv)).toBe(0);
  });

  it('đơn nháp mới dựng hoặc vừa cập nhật thì tính là của tin khách này; đơn nháp cũ, đơn đã huỷ thì không', async () => {
    const { page, conv } = await mkWorld();
    const { draftOrderTouchedSince } = await import('../../src/inbox/repo.js');
    const now = new Date();
    expect(await draftOrderTouchedSince(conv, now)).toBe(false);
    await store.rememberSeen(conv, [{ source: 'sapo', item_id: '1204', product_id: null, title: 'SP', sku: null, price_vnd: 1204, stock: null }]);
    await store.setCartLine(conv, { variant_id: '1204', product_id: null, sku: null, title: 'SP', price_vnd: 1204, qty: 1 });
    expect(await store.saveDraftFromCart(conv, page, CUSTOMER)).toMatchObject({ ok: true });
    expect(await draftOrderTouchedSince(conv, now)).toBe(true);
    // Tin khách đến 10 phút sau khi đơn nháp được cập nhật lần cuối: đơn đó thuộc lượt trước
    expect(await draftOrderTouchedSince(conv, new Date(now.getTime() + 10 * 60_000))).toBe(false);
    await db.query("UPDATE draft_orders SET status='cancelled' WHERE conversation_id=$1", [conv]);
    expect(await draftOrderTouchedSince(conv, now)).toBe(false);
  });
  it('tra trạng thái đơn trên kho thật + Sapo giả: đường A theo đơn đã duyệt; đường B sai 3 lần thì dừng (đếm trong DB)', async () => {
    const { page, conv } = await mkWorld();
    const { createToolbox } = await import('../../src/inbox/order-bot/tools.js');
    const { sapoClientFor } = await import('../../src/inbox/order-bot/index.js');
    const bot = (await db.one<{ price_config_enc: string }>('SELECT b.price_config_enc FROM pages p JOIN bots b ON b.id = p.bot_id WHERE p.id=$1', [page]))!;
    const order = {
      id: 88001, name: 'SON357244', order_number: 357244, status: 'open', phone: '0901234567', total_price: '3300000.0000', confirmed_on: '2026-12-03T10:00:00Z',
      shipping_address: { address1: '12 Lê Lợi', phone: '0901234567' }, line_items: [{ title: 'Whey', quantity: 2 }],
      fulfillments: [{ status: 'success', shipment_status: 'delivered', delivered_on: '2026-12-04T09:00:00Z', tracking_company: 'HN Ahamove', tracking_number: 'AHM1' }],
    };
    const urls: string[] = [];
    const fetchFn = (async (url: URL) => {
      const u = new URL(String(url));
      urls.push(u.pathname + u.search);
      if (u.pathname === '/admin/orders/88001.json') return json(200, { order });
      // Bộ lọc name bị bỏ qua: trả đơn bất kỳ
      if (u.pathname === '/admin/orders.json') return json(200, { orders: [order] });
      return json(404, {});
    }) as unknown as typeof fetch;
    const tb = () => createToolbox({ convId: conv, pageId: page, catalog: null, sapo: sapoClientFor({ price_source: 'sapo', price_config_enc: bot.price_config_enc }, fetchFn), store, kb: [] });
    // Chưa có đơn của hội thoại: cần mã và số
    expect(await tb().handler('tra_trang_thai_don', { ma_don: null, so_dien_thoai: null })).toMatchObject({ found: false, need: expect.any(Array) });
    for (let i = 0; i < 3; i++) expect(await tb().handler('tra_trang_thai_don', { ma_don: 'SON357244', so_dien_thoai: '0999999999' })).toMatchObject({ found: false });
    expect(Number((await db.one<{ n: string }>('SELECT count(*) AS n FROM bot_order_lookup_failures WHERE conversation_id=$1', [conv]))!.n)).toBe(3);
    const box = tb();
    expect(await box.handler('tra_trang_thai_don', { ma_don: 'SON357244', so_dien_thoai: '0901234567' })).toMatchObject({ trang_thai: 'da_vuot_luot' });
    expect(box.state.checkNotes).toEqual(['khách tra đơn sai nhiều lần']);
    // Đơn bot lập trong hội thoại và đã duyệt: tra luôn, không cần mã hay số, không bị chặn bởi lần sai
    await db.query("INSERT INTO draft_orders (conversation_id, page_id, status, idempotency_key, sapo_order_id, approved_at) VALUES ($1,$2,'approved','k-a','88001', now())", [conv, page]);
    const out = await tb().handler('tra_trang_thai_don', { ma_don: null, so_dien_thoai: null });
    expect(out).toEqual({ found: true, don: [{ ma_don: 'SON357244', trang_thai: 'Đã giao', ngay_trang_thai: '2026-12-04', don_vi_van_chuyen: 'HN Ahamove', ma_van_don: 'AHM1', link_van_don: null, ngay_giao_du_kien: null }] });
    expect(JSON.stringify(out)).not.toMatch(/Lê Lợi|3300000|Whey|0901234567/);
    expect(urls.filter((x) => x.startsWith('/admin/orders.json')).every((x) => !x.includes('status=any'))).toBe(true);
  });

  it('xem, sửa đơn nháp: chỉ sửa số lượng dòng đã có, số điện thoại phải đúng dạng; ngoài phạm vi gian 404', async () => {
    const { page, conv } = await mkWorld();
    const u = await mkUser('an');
    const app = appFor(u, ['FB·GVDD']);
    expect(await getOrder(app, conv)).toMatchObject({ enabled: true, can_order: true, draft: null, cart: [] });
    const id = await botDraft(conv, page, [['9001', 1650000, 2], ['9003', 450000, 1]]);
    expect((await getOrder(app, conv)).draft).toMatchObject({ id, status: 'draft', approving: false, total_vnd: 3750000, customer_phone: '0901234567' });
    const base = { customer_name: 'Lan', customer_phone: '0901 234 567', address: '12 Lê Lợi, Q1, TP.HCM', note: null };
    expect((await call(app, 'PUT', `/pk/conversation/conversations/${conv}/order/${id}`, { ...base, customer_phone: '123', lines: [{ variant_id: '9001', qty: 1 }] })).status).toBe(400);
    expect((await call(app, 'PUT', `/pk/conversation/conversations/${conv}/order/${id}`, { ...base, lines: [{ variant_id: '7777', qty: 1 }] })).status).toBe(400);
    // Nhân viên đặt được tới 99 mỗi sản phẩm (mức 10 chỉ áp cho bot tự dựng giỏ); quá 99 thì từ chối
    expect((await call(app, 'PUT', `/pk/conversation/conversations/${conv}/order/${id}`, { ...base, lines: [{ variant_id: '9001', qty: 100 }] })).status).toBe(400);
    expect((await call(app, 'PUT', `/pk/conversation/conversations/${conv}/order/${id}`, { ...base, lines: [{ variant_id: '9001', qty: 24 }] })).status).toBe(200);
    expect((await getOrder(app, conv)).max_qty).toBe(99);
    const ok = await call(app, 'PUT', `/pk/conversation/conversations/${conv}/order/${id}`, { ...base, lines: [{ variant_id: '9001', qty: 3 }] });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { draft: unknown }).draft).toMatchObject({ customer_name: 'Lan', customer_phone: '0901234567', total_vnd: 4950000, lines: [{ variant_id: '9001', qty: 3 }] });
    expect((await call(appFor(u, ['SP·KHAC']), 'GET', `/pk/conversation/conversations/${conv}/order`)).status).toBe(404);
    expect((await call(appFor(u, ['SP·KHAC']), 'PUT', `/pk/conversation/conversations/${conv}/order/${id}`, { ...base, lines: [{ variant_id: '9001', qty: 1 }] })).status).toBe(404);
    const audit = await db.one<{ after: Record<string, unknown> }>("SELECT after FROM audit_log WHERE action='DRAFT_ORDER_EDIT'");
    expect(audit!.after).toEqual({ conversation_id: conv, lines: 1 });
    // Mã 7777 không có trên Sapo: chỉ một lệnh đọc, không ghi gì
    expect(sapo.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /admin/variants/7777.json']);
  });

  it('Duyệt: đọc lại Sapo, tạo đúng một đơn (khách kèm trong đơn, Sapo tính giá); ghi mã đơn, người duyệt, tổng Sapo; nhật ký chỉ mã và số', async () => {
    const { page, conv } = await mkWorld();
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const id = await botDraft(conv, page);
    const d = (await getOrder(app, conv)).draft!;
    expect(d.version).toMatch(/^[0-9a-f]{24}$/);
    const r = await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, { version: ver(d) });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, sapo_order_id: '88001', sapo_order_name: '#1055', draft: { status: 'approved', total_mismatch: false, sapo_total_vnd: 3300000 } });
    // Khách chưa có (Sapo trả khách khác số): tạo khách rồi gắn vào đơn; không dùng customers/search.json (403 trên cửa hàng thật)
    expect(sapo.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /admin/variants/9001.json', 'GET /admin/products/501.json', 'GET /admin/inventory_levels.json', 'GET /admin/customers.json',
      // Danh mục địa chỉ Sapo hỏi một lần trước khi ghi (Sapo giả không trả danh mục nên địa chỉ đi dạng một dòng, lần tạo đơn không hỏi lại)
      'GET /admin/provinces.json', 'GET /admin/districts.json', 'GET /admin/wards.json',
      'POST /admin/customers.json', 'POST /admin/orders.json',
    ]);
    expect(sapo.calls.find((c) => c.method === 'POST' && c.path === '/admin/customers.json')!.body).toEqual({
      customer: { first_name: 'Lan', last_name: 'Nguyễn Thị', phone: '0901234567', addresses: [{ first_name: 'Lan', last_name: 'Nguyễn Thị', phone: '0901234567', address1: '12 Lê Lợi, Bến Nghé, Q1', city: 'TP.HCM', province: 'TP.HCM', country: 'Vietnam' }] },
    });
    const key = (await db.one<{ idempotency_key: string }>('SELECT idempotency_key FROM draft_orders WHERE id=$1', [id]))!.idempotency_key;
    expect(postedOrders()[0]!.body).toMatchObject({
      order: {
        line_items: [{ variant_id: 9001, quantity: 2 }], customer: { id: 77 }, location_id: 800006, phone: '0901234567',
        shipping_address: { address1: '12 Lê Lợi, Bến Nghé, Q1', province: 'TP.HCM', city: 'TP.HCM', country: 'Vietnam' },
        billing_address: { address1: '12 Lê Lợi, Bến Nghé, Q1', phone: '0901234567' },
        financial_status: 'pending', confirm: false, source_identifier: `botHub-${conv}`,
        tags: expect.stringMatching(new RegExp(`^botHub, (channel_user_id_[^,]+, )?page_Gymplaza\\.vn - Dinh Dưỡng Thể Hình, (page_id_[^,]+, )?(post_id_[^,]+, )?(Tạo bởi [^,]+, )?bothub-${key.replace(/-/g, '')}$`)),
      },
    });
    expect((postedOrders()[0]!.body as { order: { line_items: Record<string, unknown>[] } }).order.line_items[0]).not.toHaveProperty('price');
    const row = await db.one<{ status: string; sapo_order_id: string; approved_by: number }>('SELECT status, sapo_order_id, approved_by FROM draft_orders WHERE id=$1', [id]);
    expect(row).toMatchObject({ status: 'approved', sapo_order_id: '88001', approved_by: u });
    expect(await store.cart(conv)).toEqual([]);
    const a = await db.one<{ user_id: number; after: Record<string, unknown> }>("SELECT user_id, after FROM audit_log WHERE action='DRAFT_ORDER_APPROVE' AND entity='draft_order' AND entity_id=$1", [String(id)]);
    expect(a).toMatchObject({ user_id: u, after: { conversation_id: conv, sapo_order_id: '88001', lines: 1, total_vnd: 3300000, sapo_total_vnd: 3300000, low_stock_confirmed: false } });
    expect(JSON.stringify(a!.after)).not.toMatch(/0901234567|Lan|Lê Lợi/);
    // Duyệt lại: không tạo thêm
    const again = await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, { version: ver(d) });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: 'approved' });
    expect(postedOrders()).toHaveLength(1);
    // Sapo tính tổng khác tổng nháp (khuyến mãi, phí...): ghi lại, cột phải báo kiểm
    const w2 = await mkWorld();
    const id2 = await botDraft(w2.conv, w2.page);
    sapo.orderTotal = 3000000;
    // Khách đã có trên Sapo (số ghi dạng +84): dùng lại, không tạo khách mới
    sapo.customers = [{ id: 55, phone: '+84 901 234 567' }];
    expect((await call(app, 'POST', `/pk/conversation/conversations/${w2.conv}/order/${id2}/approve`, { version: ver((await getOrder(app, w2.conv)).draft!) })).status).toBe(200);
    expect((await getOrder(app, w2.conv)).draft).toMatchObject({ status: 'approved', total_vnd: 3300000, sapo_total_vnd: 3000000, total_mismatch: true });
    expect(sapo.calls.filter((c) => c.method === 'POST' && c.path === '/admin/customers.json')).toHaveLength(1);
    expect(postedOrders()[1]!.body).toMatchObject({ order: { customer: { id: 55 } } });
    // Gian chưa chọn kho: kho của gian chỉ là mặc định, đơn vào kho đầu tiên người duyệt được phân
    const w3 = await mkWorld('meta', 'facebook', true, null);
    const id3 = await botDraft(w3.conv, w3.page);
    expect((await getOrder(app, w3.conv))).toMatchObject({ location_set: false, default_location_id: '800006' });
    expect((await call(app, 'POST', `/pk/conversation/conversations/${w3.conv}/order/${id3}/approve`, { version: ver((await getOrder(app, w3.conv)).draft!) })).status).toBe(200);
    expect(postedOrders()[2]!.body).toMatchObject({ order: { location_id: 800006 } });
  });

  it('nhân viên đã sửa thì bot không ghi đè; bot đổi địa chỉ khi nhân viên đang mở thì Duyệt bản cũ bị 409', async () => {
    const { page, conv } = await mkWorld();
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const id = await botDraft(conv, page);
    const shown = (await getOrder(app, conv)).draft!;
    // Bot dựng lại với địa chỉ khác (dòng hàng giữ nguyên): phiên bản đổi, Duyệt bản đang thấy bị từ chối
    expect(await store.saveDraftFromCart(conv, page, { ...CUSTOMER, address: '99 Hai Bà Trưng, Q3, TP.HCM' })).toMatchObject({ ok: true, id });
    const stale = await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, { version: ver(shown) });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'stale' });
    expect(postedOrders()).toHaveLength(0);
    // Nhân viên sửa: từ đây bot không ghi đè
    const put = await call(app, 'PUT', `/pk/conversation/conversations/${conv}/order/${id}`, { customer_name: 'Lan', customer_phone: '0901234567', address: '12 Lê Lợi, Q1, TP.HCM', note: null, lines: [{ variant_id: '9001', qty: 1 }] });
    expect(put.status).toBe(200);
    expect(await store.saveDraftFromCart(conv, page, { ...CUSTOMER, address: '1 Nguyễn Huệ, Q1, TP.HCM' })).toEqual({ ok: false, reason: 'staff_edited', id });
    const after = (await getOrder(app, conv)).draft!;
    expect(after).toMatchObject({ staff_edited: true, lines: [{ variant_id: '9001', qty: 1 }] });
    expect((await db.one<{ address: string }>('SELECT address FROM draft_orders WHERE id=$1', [id]))!.address).toBe('12 Lê Lợi, Q1, TP.HCM');
    expect((await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, { version: ver(after) })).status).toBe(200);
  });

  it('bấm đúp, hai người cùng bấm: chỉ một đơn Sapo', async () => {
    const { page, conv } = await mkWorld();
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const id = await botDraft(conv, page);
    sapo.orderMode = 'slow';
    const body = { version: ver((await getOrder(app, conv)).draft!) };
    const rs = await Promise.all([1, 2, 3].map(() => call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, body)));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(postedOrders()).toHaveLength(1);
  });

  it('giá Sapo đổi: 409 kèm khác biệt, nháp nhận giá mới; xác nhận lại thì tạo đúng giá mới. Tồn thiếu: cần xác nhận', async () => {
    const { page, conv } = await mkWorld();
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const id = await botDraft(conv, page);
    const before = (await getOrder(app, conv)).draft!;
    sapo.prices['9001'] = 1700000;
    sapo.stock['9001'] = 1;
    const r = await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, { version: ver(before) });
    expect(r.status).toBe(409);
    const j = (await r.json()) as { code: string; diff: unknown[]; draft: { version: string; lines: { variant_id: string; qty: number; price_vnd: number }[]; total_vnd: number } };
    expect(j.code).toBe('changed');
    expect(j.diff).toEqual([
      { kind: 'price', variant_id: '9001', title: 'Whey 9001', old_price: 1650000, new_price: 1700000 },
      { kind: 'stock', variant_id: '9001', title: 'Whey 9001', qty: 2, stock: 1 },
    ]);
    expect(j.draft.total_vnd).toBe(3400000);
    expect(postedOrders()).toHaveLength(0);
    // Bản cũ trên màn hình không duyệt được nữa
    expect((await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, { version: ver(before), allow_low_stock: true })).status).toBe(409);
    // Không xác nhận tồn thiếu: vẫn 409
    expect((await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, { version: ver(j.draft) })).status).toBe(409);
    const ok = await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, { version: ver(j.draft), allow_low_stock: true });
    expect(ok.status).toBe(200);
    expect(postedOrders()).toHaveLength(1);
    expect(postedOrders()[0]!.body).toMatchObject({ order: { line_items: [{ variant_id: 9001, quantity: 2 }] } });
    expect((await getOrder(app, conv)).draft).toMatchObject({ status: 'approved', total_vnd: 3400000, sapo_total_vnd: 3400000, total_mismatch: false });
    // Sản phẩm không còn trên Sapo
    const w2 = await mkWorld();
    const id2 = await botDraft(w2.conv, w2.page, [['9005', 300000, 1]]);
    delete sapo.prices['9005'];
    const gone = await call(app, 'POST', `/pk/conversation/conversations/${w2.conv}/order/${id2}/approve`, { version: ver((await getOrder(app, w2.conv)).draft!), allow_low_stock: true });
    expect(gone.status).toBe(409);
    expect(await gone.json()).toMatchObject({ code: 'changed', diff: [{ kind: 'missing', variant_id: '9005' }] });
    expect((await db.one<{ approve_started_at: Date | null }>('SELECT approve_started_at FROM draft_orders WHERE id=$1', [id2]))!.approve_started_at).toBeNull();
  });

  it('Sapo thiếu quyền ghi: báo rõ, nháp giữ nguyên để duyệt lại; mất mạng lúc tạo đơn: không rõ kết quả, khoá không cho duyệt lại', async () => {
    const { page, conv } = await mkWorld();
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const id = await botDraft(conv, page);
    const body = { version: ver((await getOrder(app, conv)).draft!) };
    sapo.orderMode = 'forbidden';
    const r = await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, body);
    expect(r.status).toBe(502);
    const j = (await r.json()) as { error: string; code: string };
    expect(j).toMatchObject({ code: 'sapo_forbidden' });
    expect(j.error).toContain('Đơn hàng đọc + ghi');
    expect((await getOrder(app, conv)).draft).toMatchObject({ status: 'draft', approving: false, last_error: expect.stringContaining('quyền') });
    expect(await db.one("SELECT 1 FROM audit_log WHERE action='DRAFT_ORDER_APPROVE_FAILED'")).not.toBeNull();
    sapo.orderMode = 'network';
    const net2 = await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, body);
    expect(net2.status).toBe(502);
    expect(await net2.json()).toMatchObject({ code: 'unknown_outcome' });
    // Đơn không rõ kết quả vẫn cho biết đã nhắm kho nào
    expect(await db.one('SELECT location_id::text AS l FROM draft_orders WHERE id=$1', [id])).toMatchObject({ l: '800006' });
    expect((await getOrder(app, conv)).draft).toMatchObject({ status: 'failed', last_error: expect.stringContaining('Kiểm đơn trên Sapo') });
    sapo.orderMode = 'ok';
    expect((await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, body)).status).toBe(409);
    expect((await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/cancel`)).status).toBe(409);
    expect(postedOrders()).toHaveLength(2);
    // Không rõ kết quả: giỏ bị bỏ (bot không dựng lại đúng đơn đó); đơn nháp mới của hội thoại bị chặn duyệt tới khi kiểm Sapo
    expect(await store.cart(conv)).toEqual([]);
    const id2 = await botDraft(conv, page, [['9003', 450000, 1]]);
    const view = await getOrder(app, conv);
    expect(view.unchecked).toEqual([{ id, status: 'failed' }]);
    const blocked = await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id2}/approve`, { version: ver(view.draft!) });
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ code: 'unchecked' });
    expect(postedOrders()).toHaveLength(2);
    expect((await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id2}/sapo-checked`)).status).toBe(409);
    expect((await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id}/sapo-checked`)).status).toBe(200);
    expect(await db.one('SELECT status, sapo_checked_by FROM draft_orders WHERE id=$1', [id])).toMatchObject({ status: 'cancelled', sapo_checked_by: u });
    expect((await getOrder(app, conv)).unchecked).toEqual([]);
    expect((await call(app, 'POST', `/pk/conversation/conversations/${conv}/order/${id2}/approve`, { version: ver((await getOrder(app, conv)).draft!) })).status).toBe(200);
    expect(postedOrders()).toHaveLength(3);
  });

  it('quyền: người khác đang giữ hội thoại 409, ngoài phạm vi gian 404; Huỷ thì không gọi Sapo và không duyệt được nữa', async () => {
    const { page, conv } = await mkWorld();
    const u = await mkUser('an');
    const other = await mkUser('bao');
    const id = await botDraft(conv, page);
    const body = { version: ver((await getOrder(appFor(u, 'all'), conv)).draft!) };
    expect((await call(appFor(u, ['SP·KHAC']), 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, body)).status).toBe(404);
    await db.query("UPDATE conversations SET status='staff', assignee_user_id=$2, assigned_at=now() WHERE id=$1", [conv, other]);
    const held = await call(appFor(u, 'all'), 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, body);
    expect(held.status).toBe(409);
    expect(await held.json()).toMatchObject({ code: 'held' });
    expect((await call(appFor(u, 'all'), 'POST', `/pk/conversation/conversations/${conv}/order/${id}/cancel`)).status).toBe(409);
    expect(sapo.calls).toHaveLength(0);
    // Người đang giữ huỷ được
    expect((await call(appFor(other, 'all'), 'POST', `/pk/conversation/conversations/${conv}/order/${id}/cancel`)).status).toBe(200);
    expect((await db.one<{ status: string; cancelled_by: number }>('SELECT status, cancelled_by FROM draft_orders WHERE id=$1', [id]))).toMatchObject({ status: 'cancelled', cancelled_by: other });
    expect((await call(appFor(other, 'all'), 'POST', `/pk/conversation/conversations/${conv}/order/${id}/approve`, body)).status).toBe(409);
    expect(sapo.calls).toHaveLength(0);
    // Bản nhân viên thấy đã cũ (bot vừa dựng lại): tải lại
    const w2 = await mkWorld();
    const id2 = await botDraft(w2.conv, w2.page);
    const stale = await call(appFor(u, 'all'), 'POST', `/pk/conversation/conversations/${w2.conv}/order/${id2}/approve`, { version: 'a'.repeat(24) });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'stale' });
    expect((await db.one<{ approve_started_at: Date | null }>('SELECT approve_started_at FROM draft_orders WHERE id=$1', [id2]))!.approve_started_at).toBeNull();
  });

  it('gian sàn: không tạo đơn Sapo được; thẻ bot đề xuất hiện ở cột phải', async () => {
    const { conv } = await mkWorld('shopee', 'shopee');
    const u = await mkUser('an');
    await store.rememberSeen(conv, [{ source: 'bridge', item_id: '24680', product_id: '24680', title: 'Whey sàn', sku: null, price_vnd: 1500000, stock: 3 }]);
    const turn = (await db.one<{ id: number }>(
      `INSERT INTO turns (page_id, conversation_id, source, customer_message, route, outcome, tools_used) SELECT page_id, id::text, 'inbox', 'x', 'ai', 'drafted', $2 FROM conversations WHERE id=$1 RETURNING id`,
      [conv, JSON.stringify([{ name: 'tim_san_pham', args: { q: 'whey' }, count: 1 }, { name: 'gui_the_san_pham', args: { id: '24680' }, count: 1 }])],
    ))!.id;
    await db.query("UPDATE conversations SET status='draft', draft_turn_id=$2 WHERE id=$1", [conv, turn]);
    expect(await getOrder(appFor(u, 'all'), conv)).toMatchObject({ enabled: true, can_order: false, proposed_card: { id: '24680', title: 'Whey sàn' } });
  });

  it('cờ order_bot: chỉ Quản trị bật; worker đọc được cờ; lượt ghi số lần gọi công cụ', async () => {
    const { page, pid } = await mkWorld('meta', 'facebook', false);
    const lead = await mkUser('lead', 'agent');
    const admin = await mkUser('admin', 'admin');
    const r = await call(appFor(lead, 'all', 'lead'), 'PATCH', `/pages/${page}`, { order_bot: true });
    expect(r.status).toBe(403);
    expect((await call(appFor(admin, 'all', 'admin'), 'PATCH', `/pages/${page}`, { order_bot: true })).status).toBe(200);
    const list = (await (await call(appFor(admin, 'all', 'admin'), 'GET', '/pages')).json()) as { groups: { pages: { id: number; order_bot: boolean }[] }[] };
    expect(list.groups.flatMap((g) => g.pages).find((p) => p.id === page)).toMatchObject({ order_bot: true });
    expect(await workerRepo.loadPage(pid)).toMatchObject({ order_bot: true });
    const t = await workerRepo.insertTurn({
      page_id: page, bot_id: null, conversation_id: '1', message_id: 'm', source: 'inbox', customer_name: null, customer_message: 'x', context_messages: null,
      route: 'ai', template_id: null, ai_provider_id: null, ai_raw: null, draft_text: 'Dạ', tools_used: [], guard_result: null, confidence: 'high', outcome: 'drafted',
      outcome_reason: null, platform_rule_note: null, usage: { input: 1200, output: 150, cacheRead: 6000 }, cost_vnd: 512.5, latency_ms: 900, tool_calls: 4,
    });
    expect(await db.one('SELECT tool_calls, input_tokens, output_tokens, cache_read_tokens, cost_vnd::float AS cost FROM turns WHERE id=$1', [t])).toEqual({ tool_calls: 4, input_tokens: 1200, output_tokens: 150, cache_read_tokens: 6000, cost: 512.5 });
  });
  it('ô tên cửa hàng Sapo nhận địa chỉ đầy đủ, lưu tên trần; host khác bị từ chối', async () => {
    const admin = await mkUser('admin', 'admin');
    const app = appFor(admin, 'all', 'admin');
    const { decrypt } = await import('../../src/lib/crypto.js');
    const cfg = (store: string) => ({ name: 'Bot Gymplaza', brand: 'Gymplaza', price_source: 'sapo', price_config: { store, apiKey: 'key-1234', apiPassword: 'pass-1234' } });
    const ok = await call(app, 'POST', '/bots', cfg('https://gymplaza.mysapo.net/'));
    expect(ok.status).toBe(200);
    const id = ((await ok.json()) as { bot: { id: number } }).bot.id;
    const enc = (await db.one<{ price_config_enc: string }>('SELECT price_config_enc FROM bots WHERE id=$1', [id]))!.price_config_enc;
    expect(JSON.parse(decrypt(enc))).toMatchObject({ store: 'gymplaza' });
    const bad = await call(app, 'POST', '/bots', cfg('https://gymplaza.evil.com/'));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain('Tên cửa hàng Sapo không hợp lệ');
  });
  it('kho Sapo của gian: chỉ Quản trị chọn; danh sách kho đọc từ Sapo', async () => {
    const { page } = await mkWorld('meta', 'facebook', true, null);
    const lead = await mkUser('lead');
    const admin = await mkUser('admin', 'admin');
    expect((await call(appFor(lead, 'all', 'lead'), 'PATCH', `/pages/${page}`, { sapo_location_id: 800006 })).status).toBe(403);
    expect((await call(appFor(admin, 'all', 'admin'), 'PATCH', `/pages/${page}`, { sapo_location_id: 0 })).status).toBe(400);
    expect((await call(appFor(admin, 'all', 'admin'), 'PATCH', `/pages/${page}`, { sapo_location_id: 800006 })).status).toBe(200);
    const list = (await (await call(appFor(admin, 'all', 'admin'), 'GET', '/pages')).json()) as { groups: { pages: { id: number; sapo_location_id: string | null }[] }[] };
    expect(list.groups.flatMap((g) => g.pages).find((x) => x.id === page)).toMatchObject({ sapo_location_id: '800006' });
    const pagesMod = await import('../../src/server/api/pages.js');
    pagesMod.sapoLocationsFetch.fn = sapoFetch;
    const locs = await call(appFor(admin, 'all', 'admin'), 'GET', `/pages/${page}/sapo-locations`);
    expect(await locs.json()).toEqual({ locations: [{ id: '800006', name: 'Warehouse Hà Nội' }, { id: '800007', name: 'Kho HCM' }] });
    expect((await call(appFor(lead, 'all', 'lead'), 'GET', `/pages/${page}/sapo-locations`)).status).toBe(403);
    expect((await call(appFor(admin, 'all', 'admin'), 'PATCH', `/pages/${page}`, { sapo_location_id: null })).status).toBe(200);
  });
  it('tin xác nhận đơn hàng của gian: chỉ Quản trị sửa, tối đa 1000 ký tự, để trống là dùng mẫu mặc định; nhật ký ghi thay đổi', async () => {
    const { page } = await mkWorld();
    const lead = await mkUser('lead');
    const admin = await mkUser('admin', 'admin');
    const adminApp = appFor(admin, 'all', 'admin');
    expect((await call(appFor(lead, 'all', 'lead'), 'PATCH', `/pages/${page}`, { order_confirm_text: 'Cảm ơn {ten}' })).status).toBe(403);
    expect((await call(adminApp, 'PATCH', `/pages/${page}`, { order_confirm_text: 'x'.repeat(1001) })).status).toBe(400);
    expect((await call(adminApp, 'PATCH', `/pages/${page}`, { order_confirm_text: '  Cảm ơn {ten}, đơn {ma_don}  ' })).status).toBe(200);
    const list = (await (await call(adminApp, 'GET', '/pages')).json()) as { groups: { pages: { id: number; order_confirm_text: string | null }[] }[] };
    expect(list.groups.flatMap((g) => g.pages).find((x) => x.id === page)).toMatchObject({ order_confirm_text: 'Cảm ơn {ten}, đơn {ma_don}' });
    expect(await db.one("SELECT 1 FROM audit_log WHERE action='PAGE_UPDATE'")).not.toBeNull();
    expect((await call(adminApp, 'PATCH', `/pages/${page}`, { order_confirm_text: '   ' })).status).toBe(200);
    expect(await db.one<{ t: string | null }>('SELECT order_confirm_text AS t FROM pages WHERE id=$1', [page])).toEqual({ t: null });
  });
});
