// Nhân viên tạo đơn Sapo trong hội thoại, phân quyền theo người và theo kho, lịch sử mua: chạy trên Postgres thật (bản tạm tự dựng),
// Sapo giả qua fetch (không gọi mạng). Kiểm: không đủ quyền thì 403 và không có lệnh ghi nào tới Sapo; chỉ tạo ở kho được phân;
// đơn lên Sapo chờ xác nhận, đúng kho, có thẻ botHub, khoá chống trùng, tên nhân viên; bấm đúp chỉ một đơn; ngoài phạm vi gian 404;
// lịch sử mua (lọc lại theo khách, đệm 60 giây); Cài đặt › Nhân viên gắn tài khoản Sapo và kho. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SendRequest } from '../../src/inbox/send.js';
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
interface FakeOrder { id: number; name: string; customer: { id: number }; status: string; cancelled_on?: string; created_on: string; total_price: string; financial_status: string; fulfillment_status: string; location_id: number; line_items: { name: string; quantity: number }[] }
interface SapoState {
  prices: Record<string, number>;
  /** Tồn có thể bán ở kho 800006 (kho 800007 đặt riêng ở stock2); null = Sapo không theo dõi tồn */
  stock: Record<string, number | null>;
  stock2: Record<string, number>;
  customers: ({ id: number; phone: string | null } & Record<string, unknown>)[];
  /** Tên cửa hàng store.json trả (không có = store.json chỉ có tên miền) */
  storeName?: string;
  /** customers.json trả 500 */
  customersFail?: boolean;
  /** Đơn huỷ xuất hiện cả ở danh sách closed */
  dupLists?: boolean;
  orders: FakeOrder[];
  users: { id: number; first_name: string; last_name: string; email: string; active: boolean; permissions: string[] }[];
  orderMode: 'ok' | 'slow';
  /** Chậm (ms) khi đọc tồn cả kho, để kiểm stock_ready */
  inventorySlow: number;
  /** Thêm một sản phẩm chưa đăng web vào danh mục */
  unpublished?: boolean;
  orderTotalDelta: number;
  calls: { method: string; path: string; search: string; body: unknown }[];
}
const sapo: SapoState = { prices: {}, stock: {}, stock2: {}, customers: [], orders: [], users: [], orderMode: 'ok', inventorySlow: 0, orderTotalDelta: 0, calls: [] };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sapoFetch = (async (url: URL, init: RequestInit = {}) => {
  const u = new URL(String(url));
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(String(init.body)) : null;
  sapo.calls.push({ method, path: u.pathname, search: u.search, body });
  if (u.host !== 'gymplaza.mysapo.net') throw new Error('host lạ');
  const v = u.pathname.match(/^\/admin\/variants\/(\d+)\.json$/);
  if (v) {
    const id = v[1]!;
    if (!(id in sapo.prices)) return json(404, { errors: 'Not Found' });
    return json(200, { variant: { id: Number(id), product_id: 501, title: `Vị ${id}`, sku: `SKU${id}`, price: `${sapo.prices[id]}.0`, inventory_quantity: sapo.stock[id] ?? 0, inventory_management: sapo.stock[id] === null ? null : 'bizweb' } });
  }
  if (u.pathname === '/admin/products/501.json') return json(200, { product: { id: 501, title: 'Whey Gold', body_html: '<p>Whey</p>' } });
  if (u.pathname === '/admin/store.json') return json(200, { store: { domain: 'gymplaza.vn', ...(sapo.storeName ? { name: sapo.storeName } : {}) } });
  if (u.pathname === '/admin/products.json') {
    return json(200, {
      products: [...(sapo.unpublished ? [{ id: 600, title: 'Hộp quà tặng', alias: 'hop-qua-tang', published_on: '', variants: [{ id: 9100, product_id: 600, title: 'Default Title', sku: 'GIFT', price: '100000.0', inventory_quantity: 5, inventory_management: 'bizweb' }] }] : []), {
        id: 501, title: 'Whey Gold', alias: 'whey-gold', published_on: '2026-01-01T00:00:00Z', images: [{ id: 7, src: 'https://bizweb.dktcdn.net/100/1/products/whey.jpg', position: 1, variant_ids: [9001] }, { id: 8, src: 'https://bizweb.dktcdn.net/100/1/products/whey2.jpg', position: 2, variant_ids: [] }],
        variants: Object.keys(sapo.prices).map((id) => ({ id: Number(id), product_id: 501, title: `Vị ${id}`, sku: `WG-${id}`, price: `${sapo.prices[id]}.0`, inventory_quantity: 99, inventory_management: sapo.stock[id] === null ? null : 'bizweb', image_id: 8 })),
      }],
    });
  }
  if (u.pathname === '/admin/inventory_levels.json' && u.searchParams.has('location_ids')) {
    // Đọc cả kho theo trang: mỗi biến thể một dòng, chỉ kho được hỏi
    const loc = Number(u.searchParams.get('location_ids'));
    if (sapo.inventorySlow) await new Promise((r) => setTimeout(r, sapo.inventorySlow));
    return json(200, { inventory_levels: Object.keys(sapo.prices).filter((id) => (loc === 800006 ? sapo.stock[id] !== undefined : id in sapo.stock2)).map((id) => ({ variant_id: Number(id), location_id: loc, available: loc === 800006 ? sapo.stock[id] ?? 0 : sapo.stock2[id] ?? 0 })) });
  }
  if (u.pathname === '/admin/inventory_levels.json') {
    const want = (u.searchParams.get('inventory_item_ids') ?? '').split(',').filter((x) => x in sapo.prices);
    return json(200, {
      inventory_levels: want.flatMap((id) => [
        { variant_id: Number(id), location_id: 800006, available: sapo.stock[id] ?? 0, on_hand: 99, committed: 0 },
        { variant_id: Number(id), location_id: 800007, available: sapo.stock2[id] ?? 0, on_hand: 99, committed: 0 },
      ]),
    });
  }
  if (u.pathname === '/admin/locations.json') return json(200, { locations: [{ id: 800006, name: 'Warehouse Hà Nội' }, { id: 800007, name: 'Gymplaza Xã Đàn' }, { id: 800008, name: 'Kho khác' }] });
  if (u.pathname === '/admin/users.json') return json(200, { users: sapo.users });
  if (u.pathname === '/admin/customers.json' && method === 'GET') return sapo.customersFail ? json(500, {}) : json(200, { customers: [{ id: 5, phone: '0911111111' }, ...sapo.customers.map((c) => ({ orders_count: 3, total_spent: '5400000.0', ...c }))] });
  if (u.pathname === '/admin/customers.json' && method === 'POST') return json(201, { customer: { id: 77 } });
  const cu = u.pathname.match(/^\/admin\/customers\/(\d+)\.json$/);
  if (cu) return json(200, { customer: { id: Number(cu[1]), orders_count: 3, total_spent: '5400000.0', last_order_name: 'SON1' } });
  const oid = u.pathname.match(/^\/admin\/orders\/(\d+)\.json$/);
  if (oid && method === 'GET') {
    const o = sapo.orders.find((x) => x.id === Number(oid[1]));
    return o ? json(200, { order: o }) : json(404, {});
  }
  if (u.pathname === '/admin/orders.json' && method === 'GET') {
    // Bỏ qua customer_id như Sapo thật có thể làm: bên gọi phải lọc lại
    const st = u.searchParams.get('status');
    // dupLists: đơn đã huỷ còn nằm ở danh sách closed (như Sapo thật): cùng một đơn xuất hiện ở hai danh sách
    return json(200, { orders: sapo.orders.filter((o) => (o.cancelled_on ? (st === 'cancelled' || (sapo.dupLists === true && st === 'closed')) : o.status === st)) });
  }
  if (u.pathname === '/admin/orders.json' && method === 'POST') {
    if (sapo.orderMode === 'slow') await new Promise((r) => setTimeout(r, 150));
    const lines = (body.order.line_items as { variant_id: number; quantity: number; total_discount?: number }[]).reduce((a, l) => a + (sapo.prices[String(l.variant_id)]! - (l.total_discount ?? 0)) * l.quantity, 0);
    // Tổng Sapo = tiền hàng − giảm giá + phí giao hàng (đã thử trên cửa hàng thật); orderTotalDelta giả lập Sapo tính khác (khuyến mãi)
    const discount = ((body.order.discount_codes as { amount: number }[] | undefined) ?? []).reduce((a, d) => a + d.amount, 0);
    const ship = ((body.order.shipping_lines as { price: number }[] | undefined) ?? []).reduce((a, d) => a + d.price, 0);
    const total = lines - discount + ship + sapo.orderTotalDelta;
    return json(201, { order: { id: 88001, name: 'SON360001', total_price: `${total}.0000` } });
  }
  return json(404, {});
}) as unknown as typeof fetch;
// ---- Gửi tin ra kênh giả: ghi lại từng lần gửi, có thể cho lỗi theo từng phần ----
const sent: SendRequest[] = [];
const sendMode: { fail: ((r: SendRequest) => { error: string; unknown?: boolean } | null) | null; slow: number } = { fail: null, slow: 0 };
const fakeSend = async (r: SendRequest) => {
  if (sendMode.slow) await new Promise((x) => setTimeout(x, sendMode.slow));
  const f = sendMode.fail?.(r);
  if (f) return { ok: false as const, error: f.error, retryable: false, unknownOutcome: f.unknown === true };
  sent.push(r);
  return { ok: true as const, messageId: `mid-${sent.length}` };
};
const postedOrders = () => sapo.calls.filter((c) => c.method === 'POST' && c.path === '/admin/orders.json');
const writes = () => sapo.calls.filter((c) => c.method === 'POST');

type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let draftOrderRoutes: typeof import('../../src/server/api/draft-orders.js').draftOrderRoutes;
let staffOrderRoutes: typeof import('../../src/server/api/staff-orders.js').staffOrderRoutes;
let userRoutes: typeof import('../../src/server/api/users.js').userRoutes;
let clearSapoCache: () => void;
let clearHistoryCache: () => void;
let clearStockMaps: () => void;
let sendProductsHandler: typeof import('../../src/server/api/send-products.js').sendProductsHandler;
let productLinksHandler: typeof import('../../src/server/api/send-products.js').productLinksHandler;
let pkRoutes: typeof import('../../src/server/api/pk/conversation.js').pkConversationRoutes;
let productCardsRoutes: typeof import('../../src/server/api/send-products.js').productCardsRoutes;
let n = 0;
let worlds = 0;

async function mkUser(name: string, o: { role?: string; access?: { canCreate?: boolean; locations?: number[]; linked?: boolean; active?: boolean; discount?: boolean }; email?: string; larkName?: string } = {}): Promise<number> {
  const a = o.access ?? {};
  const linked = a.linked !== false;
  const id = (await db.one<{ id: number }>(
    'INSERT INTO users (username, display_name, role, active, sapo_user_id, sapo_user_name, sapo_can_create_orders, sapo_can_discount, lark_email, lark_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
    [`${name}-${++n}`, name, o.role ?? 'agent', a.active !== false, linked ? 4000 + n : null, linked ? `Sapo ${name}` : null, linked && a.canCreate !== false, linked && a.discount === true, o.email ?? null, o.larkName ?? null],
  ))!.id;
  for (const loc of a.locations ?? [800006, 800007]) await db.query('INSERT INTO user_sapo_locations (user_id, location_id) VALUES ($1,$2)', [id, loc]);
  return id;
}
async function mkWorld(channel = 'meta', platform = 'facebook', o: { orderBot?: boolean; pageLocation?: number | null; phone?: string | null; botSapo?: boolean; extId?: string } = {}): Promise<{ page: number; conv: number }> {
  const { encrypt } = await import('../../src/lib/crypto.js');
  const bot = (await db.one<{ id: number }>(
    "INSERT INTO bots (name, brand, price_source, price_config_enc) VALUES ('Bot Gymplaza','Gymplaza',$2,$1) RETURNING id",
    [o.botSapo === false ? null : encrypt(JSON.stringify({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' })), o.botSapo === false ? 'none' : 'sapo'],
  ))!.id;
  const code = ++worlds === 1 ? 'FB·GVDD' : `FB·X${worlds}`;
  const page = (await db.one<{ id: number }>(
    "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled, bot_id, order_bot, mode_inbox, sapo_location_id) VALUES ($1,'Gymplaza.vn',$2,$3,$4,$5,true,$6,$7,'draft',$8) RETURNING id",
    [`pg-${++n}`, platform, channel, `acc-${n}`, code, bot, o.orderBot ?? false, o.pageLocation === undefined ? 800006 : o.pageLocation],
  ))!.id;
  const conv = (await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_name, customer_phone, status, last_message_at, last_customer_at) VALUES ($1,$3,'inbox','Lan',$2,'bot', now(), now()) RETURNING id",
    [page, o.phone === undefined ? '0901234567' : o.phone, o.extId ?? 't-1'],
  ))!.id;
  return { page, conv };
}
function appFor(id: number, codes: string[] | 'all', role: AuthUser['role'] = 'agent', display = `u${id}`): Hono<AppEnv> {
  const user: AuthUser = { id, username: 'u', display_name: display, role, scopes: role === 'admin' ? [] : [{ role: 'agent', all: codes === 'all', codes: codes === 'all' ? [] : codes }] };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/pk/conversation', draftOrderRoutes({ fetchFn: sapoFetch, send: fakeSend }));
  app.get('/pk/conversation/conversations/:id/products', sendProductsHandler({ fetchFn: sapoFetch }));
  app.get('/pk/conversation/conversations/:id/product-links', productLinksHandler({ fetchFn: sapoFetch }));
  app.route('/pk/conversation', productCardsRoutes({ fetchFn: sapoFetch, send: fakeSend }));
  app.route('/pk', pkRoutes);
  app.route('/pk/conversation', staffOrderRoutes({ fetchFn: sapoFetch }));
  app.route('/users', userRoutes);
  return app;
}
const call = (app: Hono<AppEnv>, method: string, p: string, body?: unknown) =>
  app.request(p, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const base = (conv: number) => `/pk/conversation/conversations/${conv}`;
interface DraftView { id: number; status: string; source: string; location_id: string | null; version: string; total_vnd: number; customer_name: string | null; customer_phone: string | null; lines: { variant_id: string; qty: number; price_vnd: number }[] }
const getOrder = async (app: Hono<AppEnv>, conv: number) => (await call(app, 'GET', `${base(conv)}/order`)).json() as Promise<{
  can_order: boolean; can_create: boolean; deny_reason: string | null; locations: { id: string; name: string }[]; default_location_id: string | null; draft: DraftView | null;
}>;
const FORM = { customer_name: 'Nguyễn Thị Lan', customer_phone: '0901234567', address: '12 Lê Lợi, Bến Nghé, Q1, TP.HCM', note: 'giao giờ hành chính' };

interface Found { id: string; title: string; sku: string | null; variant: string | null; price_vnd: number; image_url: string | null; stock_at_location: number | null }
/** Tìm sản phẩm; bản đồ tồn của kho tải lần đầu ở nền nên hỏi lại (như giao diện) tới khi stock_ready */
async function search(app: Hono<AppEnv>, conv: number, q: string, loc: string): Promise<{ stock_ready: boolean; products: Found[] }> {
  for (let i = 0; i < 40; i++) {
    const r = (await (await call(app, 'GET', `${base(conv)}/order/products?q=${encodeURIComponent(q)}&location_id=${loc}`)).json()) as { stock_ready: boolean; products: Found[] };
    if (r.stock_ready) return r;
    await new Promise((x) => setTimeout(x, 25));
  }
  throw new Error('bản đồ tồn không sẵn sàng');
}

/** Nhân viên tạo đơn nháp, thêm sản phẩm 9001 (2 cái) và điền thông tin khách; trả mã đơn nháp */
async function staffDraft(app: Hono<AppEnv>, conv: number, location?: string): Promise<number> {
  const made = await call(app, 'POST', `${base(conv)}/order`, location ? { location_id: location } : {});
  expect([200, 201]).toContain(made.status);
  const id = ((await made.json()) as { draft: DraftView }).draft.id;
  const put = await call(app, 'PUT', `${base(conv)}/order/${id}`, { ...FORM, lines: [{ variant_id: '9001', qty: 2 }] });
  expect(put.status).toBe(200);
  return id;
}

describe.skipIf(!bin)('nhân viên tạo đơn Sapo, quyền theo kho, lịch sử mua (Postgres thật)', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgstaff-'));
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
    draftOrderRoutes = (await import('../../src/server/api/draft-orders.js')).draftOrderRoutes;
    staffOrderRoutes = (await import('../../src/server/api/staff-orders.js')).staffOrderRoutes;
    const usersMod = await import('../../src/server/api/users.js');
    userRoutes = usersMod.userRoutes;
    usersMod.sapoStaffFetch.fn = sapoFetch;
    clearSapoCache = (await import('../../src/lib/sapo/client.js')).clearSapoCache;
    clearHistoryCache = (await import('../../src/server/api/staff-orders.js')).clearPurchaseHistoryCache;
    const sp = await import('../../src/server/api/send-products.js');
    sendProductsHandler = sp.sendProductsHandler;
    productLinksHandler = sp.productLinksHandler;
    productCardsRoutes = sp.productCardsRoutes;
    pkRoutes = (await import('../../src/server/api/pk/conversation.js')).pkConversationRoutes;
    clearStockMaps = (await import('../../src/lib/sapo/stock-map.js')).stockMaps.clear;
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
    Object.assign(sapo, {
      prices: { '9001': 1650000, '9002': 450000 }, stock: { '9001': 10, '9002': null }, stock2: { '9001': 1 }, customers: [], orders: [], orderMode: 'ok', inventorySlow: 0, orderTotalDelta: 0, unpublished: false, storeName: undefined, customersFail: false, dupLists: false, calls: [],
      users: [
        { id: 111, first_name: 'Tùng', last_name: 'Nguyễn', email: 'a@x.vn', active: true, permissions: ['create_orders', 'read_orders', 'apply_discounts'] },
        { id: 222, first_name: 'Khánh', last_name: 'Đình', email: 'b@x.vn', active: true, permissions: ['read_orders'] },
        { id: 333, first_name: 'Chủ', last_name: 'Cửa hàng', email: 'c@x.vn', active: true, permissions: ['full'] },
        { id: 444, first_name: 'Nghỉ', last_name: 'Việc', email: 'd@x.vn', active: false, permissions: ['create_orders'] },
      ],
    });
    clearSapoCache();
    clearHistoryCache();
    clearStockMaps();
    sent.length = 0;
    sendMode.fail = null;
    sendMode.slow = 0;
    n = 0;
    worlds = 0;
  });

  it('không gắn Sapo, thiếu quyền create_orders, chưa được phân kho, tài khoản tắt, kể cả Quản trị: không thấy nút, mọi lệnh 403, không có lệnh ghi tới Sapo', async () => {
    const { conv } = await mkWorld();
    const cases: [string, number, string][] = [
      ['chưa gắn Sapo', await mkUser('a', { access: { linked: false, locations: [] } }), 'no_sapo_account'],
      ['không có quyền tạo đơn', await mkUser('b', { access: { canCreate: false } }), 'no_create_right'],
      ['chưa được phân kho', await mkUser('c', { access: { locations: [] } }), 'no_location'],
      ['tài khoản botHub tắt', await mkUser('d', { access: { active: false } }), 'no_sapo_account'],
      ['Quản trị không bỏ qua', await mkUser('e', { role: 'admin', access: { linked: false, locations: [] } }), 'no_sapo_account'],
    ];
    for (const [label, uid, reason] of cases) {
      const app = appFor(uid, 'all', label.startsWith('Quản') ? 'admin' : 'agent');
      const view = await getOrder(app, conv);
      expect(view, label).toMatchObject({ can_order: true, can_create: false, deny_reason: reason, locations: [], default_location_id: null });
      for (const [method, url, body] of [
        ['POST', `${base(conv)}/order`, {}],
        ['GET', `${base(conv)}/order/products?q=whey`, undefined],
      ] as const) {
        const r = await call(app, method, url, body);
        expect(r.status, `${label} ${method} ${url}`).toBe(403);
        expect(await r.json()).toMatchObject({ code: reason });
      }
    }
    // Đơn bot dựng: người không đủ quyền duyệt không được, đổi kho hay thêm dòng cũng không
    const owner = await mkUser('chu');
    const bot = (await db.one<{ id: number }>(
      "INSERT INTO draft_orders (conversation_id, page_id, customer_name, customer_phone, address, idempotency_key) SELECT id, page_id, 'Lan', '0901234567', '12 Lê Lợi, Q1, TP.HCM', 'k-1' FROM conversations WHERE id=$1 RETURNING id", [conv],
    ))!.id;
    await db.query("INSERT INTO draft_order_lines (draft_order_id, variant_id, title, price_vnd, qty) VALUES ($1,'9001','Whey',1650000,1)", [bot]);
    const draft = (await getOrder(appFor(owner, 'all'), conv)).draft!;
    for (const [, uid] of cases) {
      const app = appFor(uid, 'all');
      expect((await call(app, 'POST', `${base(conv)}/order/${bot}/approve`, { version: draft.version })).status).toBe(403);
      expect((await call(app, 'PUT', `${base(conv)}/order/${bot}`, { ...FORM, location_id: '800006', lines: [{ variant_id: '9001', qty: 1 }] })).status).toBe(403);
      expect((await call(app, 'PUT', `${base(conv)}/order/${bot}`, { ...FORM, lines: [{ variant_id: '9001', qty: 1 }, { variant_id: '9002', qty: 1 }] })).status).toBe(403);
    }
    expect(sapo.calls.filter((c) => c.path !== '/admin/locations.json')).toEqual([]);
    expect(await db.one("SELECT 1 FROM draft_orders WHERE id=$1 AND approve_started_at IS NOT NULL", [bot])).toBeNull();
  });

  it('chỉ tạo ở kho được phân: kho khác 403 khi tạo, sửa, duyệt và không có lệnh Sapo nào; kho mặc định theo gian rồi kho đầu tiên', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { pageLocation: 800006 });
    const onlyXaDan = await mkUser('xadan', { access: { locations: [800007] } });
    const app = appFor(onlyXaDan, 'all');
    const view = await getOrder(app, conv);
    expect(view).toMatchObject({ can_create: true, locations: [{ id: '800007', name: 'Gymplaza Xã Đàn' }], default_location_id: '800007' });
    sapo.calls = [];
    expect((await call(app, 'POST', `${base(conv)}/order`, { location_id: '800006' })).status).toBe(403);
    expect((await call(app, 'GET', `${base(conv)}/order/products?q=whey&location_id=800006`)).status).toBe(403);
    expect(sapo.calls).toEqual([]);
    // Tạo ở kho được phép (không gửi kho: lấy kho đầu tiên vì kho của gian không được phép)
    const made = await call(app, 'POST', `${base(conv)}/order`, {});
    expect(made.status).toBe(201);
    const d = ((await made.json()) as { draft: DraftView }).draft;
    expect(d).toMatchObject({ source: 'staff', location_id: '800007', status: 'draft' });
    // Đổi sang kho không được phép: 403, kho giữ nguyên
    expect((await call(app, 'PUT', `${base(conv)}/order/${d.id}`, { ...FORM, location_id: '800006', lines: [] })).status).toBe(403);
    expect((await getOrder(app, conv)).draft!.location_id).toBe('800007');
    // Quyền kho bị thu sau khi tạo nháp: duyệt bị chặn, chưa có lệnh ghi
    const put = await call(app, 'PUT', `${base(conv)}/order/${d.id}`, { ...FORM, lines: [{ variant_id: '9001', qty: 1 }] });
    expect(put.status).toBe(200);
    await db.query('DELETE FROM user_sapo_locations WHERE user_id=$1', [onlyXaDan]);
    await db.query('INSERT INTO user_sapo_locations (user_id, location_id) VALUES ($1, 800006)', [onlyXaDan]);
    sapo.calls = [];
    const fresh = (await getOrder(app, conv)).draft!;
    const r = await call(app, 'POST', `${base(conv)}/order/${d.id}/approve`, { version: fresh.version });
    expect(r.status).toBe(403);
    expect(sapo.calls).toEqual([]);
    expect(await db.one('SELECT approve_started_at FROM draft_orders WHERE id=$1', [d.id])).toMatchObject({ approve_started_at: null });
    // Đơn bot (chưa có kho): duyệt kèm kho không được phép cũng 403
    await db.query("UPDATE draft_orders SET status='cancelled' WHERE id=$1", [d.id]);
    const bot = (await db.one<{ id: number }>("INSERT INTO draft_orders (conversation_id, page_id, customer_name, customer_phone, address, idempotency_key) SELECT id, page_id, 'Lan', '0901234567', '12 Lê Lợi, Q1, TP.HCM', 'k-2' FROM conversations WHERE id=$1 RETURNING id", [conv]))!.id;
    await db.query("INSERT INTO draft_order_lines (draft_order_id, variant_id, title, price_vnd, qty) VALUES ($1,'9001','Whey',1650000,1)", [bot]);
    const v = (await getOrder(app, conv)).draft!.version;
    expect((await call(app, 'POST', `${base(conv)}/order/${bot}/approve`, { version: v, location_id: '800007' })).status).toBe(403);
    expect(sapo.calls).toEqual([]);
    expect(postedOrders()).toHaveLength(0);
  });

  it('đơn nhân viên tạo: tìm sản phẩm thấy tồn của kho đang chọn, thêm dòng giá từ Sapo, duyệt ra đơn chờ xác nhận đúng kho, có thẻ botHub, khoá chống trùng, tên người tạo', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { orderBot: false });
    const u = await mkUser('Tùng');
    const app = appFor(u, 'all', 'agent', 'Tùng');
    // Tìm: tồn "có thể bán" theo kho; sản phẩm không theo dõi tồn thì để trống
    sapo.stock['9002'] = null;
    const at226 = await search(app, conv, 'whey', '800006');
    expect(at226.products.map((p) => [p.id, p.price_vnd, p.stock_at_location])).toEqual([['9001', 1650000, 10], ['9002', 450000, null]]);
    expect(at226.products[0]).toMatchObject({ variant: 'Vị 9001', sku: 'WG-9001', image_url: 'https://bizweb.dktcdn.net/100/1/products/whey.jpg' });
    expect(at226.products[1]!.image_url).toBe('https://bizweb.dktcdn.net/100/1/products/whey2.jpg');
    const at227 = await search(app, conv, 'WG-9001', '800007');
    expect(at227.products.find((p) => p.id === '9001')).toMatchObject({ stock_at_location: 1 });
    // Chưa gõ gì: danh sách mặc định gồm sản phẩm còn hàng ở kho này, nhiều nhất trước, gộp theo sản phẩm: 9001 còn hàng kéo cả nhóm,
    // 9002 (cùng sản phẩm, không theo dõi tồn) đi sau trong nhóm
    expect((await search(app, conv, '', '800006')).products.map((p) => p.id)).toEqual(['9001', '9002']);
    // Sau khi nạp xong, tìm kiếm không gọi Sapo nữa (chạy trong bộ nhớ)
    sapo.calls = [];
    for (const q of ['w', 'wh', 'whey', 'whey iso']) await call(app, 'GET', `${base(conv)}/order/products?q=${q}&location_id=800006`);
    expect(sapo.calls).toEqual([]);
    // Tạo đơn (điền sẵn tên và số của hồ sơ hội thoại), thêm dòng: giá đọc từ Sapo lúc thêm, không tin giá do khách gửi
    const made = await call(app, 'POST', `${base(conv)}/order`, { location_id: '800006' });
    expect(made.status).toBe(201);
    const d0 = ((await made.json()) as { draft: DraftView }).draft;
    expect(d0).toMatchObject({ source: 'staff', location_id: '800006', customer_name: 'Lan', customer_phone: '0901234567', lines: [] });
    const put = await call(app, 'PUT', `${base(conv)}/order/${d0.id}`, { ...FORM, lines: [{ variant_id: '9001', qty: 2 }, { variant_id: '9002', qty: 1 }] });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { draft: DraftView }).draft).toMatchObject({ total_vnd: 3750000, lines: expect.arrayContaining([expect.objectContaining({ variant_id: '9001', price_vnd: 1650000, qty: 2 })]) });
    // Sản phẩm không có trên Sapo: từ chối
    expect((await call(app, 'PUT', `${base(conv)}/order/${d0.id}`, { ...FORM, lines: [{ variant_id: '9001', qty: 2 }, { variant_id: '5555', qty: 1 }] })).status).toBe(400);
    // Đơn chưa đủ dòng: duyệt bị từ chối, chưa tạo đơn
    const empty = await mkWorld();
    const e = await call(appFor(u, 'all'), 'POST', `${base(empty.conv)}/order`, {});
    const ed = ((await e.json()) as { draft: DraftView }).draft;
    await call(appFor(u, 'all'), 'PUT', `${base(empty.conv)}/order/${ed.id}`, { ...FORM, lines: [] });
    const evw = (await getOrder(appFor(u, 'all'), empty.conv)).draft!;
    expect((await call(appFor(u, 'all'), 'POST', `${base(empty.conv)}/order/${ed.id}/approve`, { version: evw.version })).status).toBe(400);
    expect(postedOrders()).toHaveLength(0);
    // Duyệt
    const d = (await getOrder(app, conv)).draft!;
    const r = await call(app, 'POST', `${base(conv)}/order/${d0.id}/approve`, { version: d.version });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, sapo_order_name: 'SON360001', draft: { status: 'approved', location_id: '800006' } });
    const key = (await db.one<{ idempotency_key: string }>('SELECT idempotency_key FROM draft_orders WHERE id=$1', [d0.id]))!.idempotency_key;
    const body = postedOrders()[0]!.body as { order: Record<string, unknown> };
    // Nguồn đơn theo kênh của gian, mã tham chiếu là mã hội thoại kèm link mở hội thoại, thẻ có botHub và tên gian
    expect(body.order).toMatchObject({
      confirm: false, location_id: 800006, tags: expect.stringMatching(new RegExp(`^botHub, (channel_user_id_[^,]+, )?page_Gymplaza\\.vn, (page_id_[^,]+, )?bothub-${key.replace(/-/g, '')}$`)), source_name: 'facebook', financial_status: 'pending',
      source_identifier: `botHub-${conv}`, source_url: expect.stringMatching(new RegExp(`/admin/p/\\d+\\?c=${conv}$`)),
    });
    const sapoId = (await db.one<{ s: string }>('SELECT sapo_user_id::text AS s FROM users WHERE id=$1', [u]))!.s;
    expect(body.order.assignee_id).toBe(Number(sapoId));
    // Ghi chú chỉ còn chữ nhân viên gõ; người tạo đã là nhân viên phụ trách nên không thành thẻ
    expect(body.order.note).toBe('giao giờ hành chính');
    expect(String(body.order.tags)).not.toContain('Tạo bởi');
    const a = await db.one<{ user_id: number; after: Record<string, unknown> }>("SELECT user_id, after FROM audit_log WHERE action='DRAFT_ORDER_APPROVE'");
    expect(a).toMatchObject({ user_id: u, after: { location_id: '800006', source: 'staff', sapo_user_id: sapoId } });
    expect(JSON.stringify(a!.after)).not.toMatch(/Tùng|Lan|0901234567|Lê Lợi/);
    expect(await db.one("SELECT created_by, source, approved_by FROM draft_orders WHERE id=$1", [d0.id])).toMatchObject({ created_by: u, source: 'staff', approved_by: u });
    // Đã duyệt: tạo đơn mới cho hội thoại được (mỗi hội thoại một nháp đang mở)
    expect((await call(app, 'POST', `${base(conv)}/order`, {})).status).toBe(201);
  });

  it('tồn kiểm theo kho của đơn: kho 800007 chỉ còn 1, đặt 2 thì 409 kèm tồn kho đó; xác nhận tồn thấp thì tạo được', async () => {
    const { conv } = await mkWorld();
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const id = await staffDraft(app, conv, '800007');
    const v = (await getOrder(app, conv)).draft!.version;
    const r = await call(app, 'POST', `${base(conv)}/order/${id}/approve`, { version: v });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: 'changed', diff: [{ kind: 'stock', variant_id: '9001', qty: 2, stock: 1 }] });
    expect(postedOrders()).toHaveLength(0);
    const ok = await call(app, 'POST', `${base(conv)}/order/${id}/approve`, { version: v, allow_low_stock: true });
    expect(ok.status).toBe(200);
    expect(postedOrders()[0]!.body).toMatchObject({ order: { location_id: 800007 } });
  });

  it('bấm đúp, ba lần cùng lúc, hai người cùng bấm: chỉ một đơn Sapo', async () => {
    const { conv } = await mkWorld();
    const u1 = await mkUser('an');
    const u2 = await mkUser('bao');
    const id = await staffDraft(appFor(u1, 'all'), conv);
    sapo.orderMode = 'slow';
    const body = { version: (await getOrder(appFor(u1, 'all'), conv)).draft!.version };
    const rs = await Promise.all([appFor(u1, 'all'), appFor(u1, 'all'), appFor(u2, 'all')].map((a) => call(a, 'POST', `${base(conv)}/order/${id}/approve`, body)));
    expect(rs.map((x) => x.status).sort()).toEqual([200, 409, 409]);
    expect(postedOrders()).toHaveLength(1);
    expect(await db.one<{ n: string }>("SELECT count(*) AS n FROM draft_orders WHERE conversation_id=$1 AND status='approved'", [conv])).toMatchObject({ n: 1 });
  });

  it('đơn bot dựng chưa có kho: duyệt kèm kho được phép thì đơn vào kho đó; mỗi hội thoại một nháp đang mở (tạo lần hai trả lại nháp cũ)', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { orderBot: true, pageLocation: null });
    const u = await mkUser('an', { access: { locations: [800007, 800008] } });
    const app = appFor(u, 'all');
    const bot = (await db.one<{ id: number }>("INSERT INTO draft_orders (conversation_id, page_id, customer_name, customer_phone, address, idempotency_key) SELECT id, page_id, 'Lan', '0901234567', '12 Lê Lợi, Q1, TP.HCM', 'k-3' FROM conversations WHERE id=$1 RETURNING id", [conv]))!.id;
    await db.query("INSERT INTO draft_order_lines (draft_order_id, variant_id, title, price_vnd, qty) VALUES ($1,'9002','Whey',450000,1)", [bot]);
    const again = await call(app, 'POST', `${base(conv)}/order`, {});
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ created: false, draft: { id: bot, source: 'bot' } });
    const view = await getOrder(app, conv);
    expect(view).toMatchObject({ can_create: true, default_location_id: '800007', draft: { id: bot, location_id: null } });
    const r = await call(app, 'POST', `${base(conv)}/order/${bot}/approve`, { version: view.draft!.version, location_id: '800008' });
    expect(r.status).toBe(200);
    expect(postedOrders()[0]!.body).toMatchObject({ order: { location_id: 800008 } });
    expect(await db.one('SELECT location_id::text AS l FROM draft_orders WHERE id=$1', [bot])).toMatchObject({ l: '800008' });
  });

  it('ngoài phạm vi gian: 404 cho tạo đơn, tìm sản phẩm, sửa, duyệt, lịch sử mua; sàn không tạo đơn Sapo; Zalo cá nhân và Zalo OA tạo được', async () => {
    const { conv } = await mkWorld();
    const u = await mkUser('an');
    const out = appFor(u, ['SP·KHAC']);
    for (const [method, url, body] of [
      ['GET', `${base(conv)}/order`, undefined],
      ['POST', `${base(conv)}/order`, {}],
      ['GET', `${base(conv)}/order/products?q=whey`, undefined],
      ['GET', `${base(conv)}/purchase-history`, undefined],
      ['PUT', `${base(conv)}/order/1`, { ...FORM, lines: [] }],
      ['POST', `${base(conv)}/order/1/approve`, { version: 'a'.repeat(24) }],
    ] as const) expect((await call(out, method, url, body)).status, `${method} ${url}`).toBe(404);
    expect(sapo.calls).toEqual([]);
    // Sàn: không có nút, tạo đơn bị từ chối
    const shopee = await mkWorld('shopee', 'shopee', { orderBot: true });
    expect(await getOrder(appFor(u, 'all'), shopee.conv)).toMatchObject({ can_order: false, can_create: false, deny_reason: null });
    expect((await call(appFor(u, 'all'), 'POST', `${base(shopee.conv)}/order`, {})).status).toBe(400);
    // Zalo cá nhân, Zalo OA, Instagram: tạo được dù gian không bật order_bot
    for (const [channel, platform] of [['zalo', 'zalo_personal'], ['zalo', 'zalo_oa'], ['meta', 'instagram']] as const) {
      const w = await mkWorld(channel, platform, { orderBot: false });
      expect(await getOrder(appFor(u, 'all'), w.conv), `${channel}/${platform}`).toMatchObject({ can_order: true, can_create: true });
      expect((await call(appFor(u, 'all'), 'POST', `${base(w.conv)}/order`, {})).status, `${channel}/${platform}`).toBe(201);
    }
  });

  it('lịch sử mua: tổng và 10 đơn mới nhất, lọc lại theo khách, kho theo tên, sản phẩm; đệm 60 giây; không có số hoặc chưa có đơn báo rõ', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { phone: '0901234567' });
    const u = await mkUser('an', { access: { linked: false, locations: [] } }); // xem lịch sử không cần quyền tạo đơn
    const app = appFor(u, 'all');
    sapo.customers = [{ id: 55, phone: '+84 901 234 567' }];
    const mk = (i: number, customer: number, extra: Partial<FakeOrder> = {}): FakeOrder => ({
      id: i, name: `SON${i}`, customer: { id: customer }, status: 'closed', created_on: `2026-11-${String(i).padStart(2, '0')}T10:00:00Z`, total_price: `${i}00000.0`,
      financial_status: 'paid', fulfillment_status: 'fulfilled', location_id: 800006, line_items: [{ name: `Whey ${i}`, quantity: 2 }], ...extra,
    });
    sapo.orders = [
      ...Array.from({ length: 12 }, (_, i) => mk(i + 1, 55)),
      mk(20, 56), // đơn của khách khác lọt vào kết quả: phải bỏ
      mk(13, 55, { status: 'open', fulfillment_status: 'unfulfilled', location_id: 800007 }),
      mk(14, 55, { status: 'closed', cancelled_on: '2026-11-14T12:00:00Z' }),
    ];
    const r = await call(app, 'GET', `${base(conv)}/purchase-history`);
    expect(r.status).toBe(200);
    expect(r.headers.get('Cache-Control')).toBe('private, no-store');
    const j = (await r.json()) as { available: boolean; phone_known: boolean; customer: unknown; orders: { name: string; status: string; location_name: string | null; total_vnd: number; items: unknown[] }[] };
    // Sapo ghi 3 đơn, 5.400.000đ nhưng 9 đơn chưa huỷ đang hiện trong 10 đơn mới nhất (5…13 × 100.000đ): số hiện ra không thấp hơn các đơn đang hiện
    expect(j).toMatchObject({ available: true, phone_known: true, customer: { orders_count: 9, total_spent_vnd: 8_100_000 } });
    expect(j.orders).toHaveLength(10);
    expect(j.orders.map((o) => o.name)).toEqual(['SON14', 'SON13', 'SON12', 'SON11', 'SON10', 'SON9', 'SON8', 'SON7', 'SON6', 'SON5']);
    expect(j.orders[0]).toMatchObject({ status: 'cancelled', location_name: 'Warehouse Hà Nội' });
    expect(j.orders[1]).toMatchObject({ status: 'open', location_name: 'Gymplaza Xã Đàn', fulfillment_status: 'unfulfilled', items: [{ title: 'Whey 13', qty: 2 }] });
    expect(j.orders.some((o) => o.name === 'SON20')).toBe(false);
    expect(sapo.calls.every((c) => c.method === 'GET')).toBe(true);
    // Số đơn, tổng đã mua lấy từ kết quả tìm khách: không đọc riêng khách
    expect(sapo.calls.some((c) => c.path.startsWith('/admin/customers/'))).toBe(false);
    expect(sapo.calls.some((c) => c.path === '/admin/orders.json' && c.search.includes('status=any'))).toBe(false);
    // Lần hai trong 60 giây: dùng đệm, không gọi lại Sapo
    const callsBefore = sapo.calls.length;
    expect((await call(app, 'GET', `${base(conv)}/purchase-history`)).status).toBe(200);
    expect(sapo.calls.length).toBe(callsBefore);
    // Số nhập tay thay số của hồ sơ; số sai dạng 400; số chưa mua gì: chưa có đơn
    expect(await (await call(app, 'GET', `${base(conv)}/purchase-history?phone=0988888888`)).json()).toMatchObject({ phone_known: true, customer: null, orders: [] });
    expect((await call(app, 'GET', `${base(conv)}/purchase-history?phone=12`)).status).toBe(400);
    // Hội thoại chưa có số: hiện ô nhập
    const noPhone = await mkWorld('meta', 'facebook', { phone: null });
    expect(await (await call(app, 'GET', `${base(noPhone.conv)}/purchase-history`)).json()).toMatchObject({ available: true, phone_known: false, customer: null, orders: [] });
    // Bot chưa nối Sapo: không có khối lịch sử
    const none = await mkWorld('meta', 'facebook', { botSapo: false });
    expect(await (await call(app, 'GET', `${base(none.conv)}/purchase-history`)).json()).toMatchObject({ available: false, orders: [] });
  });

  it('Cài đặt › Nhân viên: danh sách tài khoản Sapo và kho; gắn tài khoản và kho kiểm với Sapo, nhật ký chỉ mã; chỉ Quản trị', async () => {
    await mkWorld();
    const admin = await mkUser('admin', { role: 'admin', access: { linked: false, locations: [] } });
    const staff = await mkUser('nv', { access: { linked: false, locations: [] } });
    const other = await mkUser('nv2', { access: { linked: false, locations: [] } });
    const app = appFor(admin, 'all', 'admin');
    expect((await call(appFor(staff, 'all'), 'GET', '/users/sapo-accounts')).status).toBe(403);
    expect((await call(appFor(staff, 'all'), 'PUT', `/users/${staff}/sapo`, { sapo_user_id: '111', location_ids: [] })).status).toBe(403);
    const list = (await (await call(app, 'GET', '/users/sapo-accounts')).json()) as { users: { id: string; name: string; active: boolean; can_create_orders: boolean }[]; locations: { id: string; name: string }[] };
    expect(list.users).toEqual([
      { id: '111', name: 'Nguyễn Tùng', active: true, can_create_orders: true, can_discount: true }, { id: '222', name: 'Đình Khánh', active: true, can_create_orders: false, can_discount: false },
      { id: '333', name: 'Cửa hàng Chủ', active: true, can_create_orders: true, can_discount: true }, { id: '444', name: 'Việc Nghỉ', active: false, can_create_orders: false, can_discount: false },
    ]);
    expect(list.locations).toHaveLength(3);
    // Mã không có trên Sapo
    expect((await call(app, 'PUT', `/users/${staff}/sapo`, { sapo_user_id: '999', location_ids: [] })).status).toBe(400);
    expect((await call(app, 'PUT', `/users/${staff}/sapo`, { sapo_user_id: '111', location_ids: ['123'] })).status).toBe(400);
    expect((await call(app, 'PUT', `/users/${staff}/sapo`, { sapo_user_id: '111', location_ids: ['x'] })).status).toBe(400);
    expect((await call(app, 'PUT', `/users/9999/sapo`, { sapo_user_id: '111', location_ids: [] })).status).toBe(404);
    // Gắn
    const ok = await call(app, 'PUT', `/users/${staff}/sapo`, { sapo_user_id: '111', location_ids: ['800007', '800006', '800006'] });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, can_create_orders: true });
    const users = (await (await call(app, 'GET', '/users')).json()) as { users: { id: number; sapo_user_id: string | null; sapo_user_name: string | null; sapo_can_create_orders: boolean; location_ids: string[] }[] };
    expect(users.users.find((x) => x.id === staff)).toMatchObject({ sapo_user_id: '111', sapo_user_name: 'Nguyễn Tùng', sapo_can_create_orders: true, sapo_can_discount: true, location_ids: ['800006', '800007'] });
    expect(users.users.find((x) => x.id === other)).toMatchObject({ sapo_user_id: null, location_ids: [] });
    const au = await db.one<{ before: unknown; after: Record<string, unknown> }>("SELECT before, after FROM audit_log WHERE action='USER_SAPO_LINK'");
    expect(au!.after).toEqual({ sapo_user_id: '111', location_ids: ['800006', '800007'], default_location_id: null, can_create_orders: true });
    expect(JSON.stringify(au)).not.toMatch(/Tùng/);
    // Người này tạo đơn được ngay
    const { conv } = await mkWorld();
    expect(await getOrder(appFor(staff, 'all'), conv)).toMatchObject({ can_create: true, locations: [{ id: '800006' }, { id: '800007' }] });
    // Một tài khoản Sapo chỉ gắn cho một người
    expect((await call(app, 'PUT', `/users/${other}/sapo`, { sapo_user_id: '111', location_ids: [] })).status).toBe(409);
    // Tài khoản Sapo không có quyền tạo đơn: gắn được nhưng không tạo đơn được
    expect(await (await call(app, 'PUT', `/users/${other}/sapo`, { sapo_user_id: '222', location_ids: ['800006'] })).json()).toMatchObject({ can_create_orders: false });
    expect(await getOrder(appFor(other, 'all'), conv)).toMatchObject({ can_create: false, deny_reason: 'no_create_right' });
    // Bỏ gắn
    // Lưu kho mà không chọn tài khoản Sapo: từ chối, không ghi gì
    expect((await call(app, 'PUT', `/users/${staff}/sapo`, { sapo_user_id: null, location_ids: ['800006'] })).status).toBe(400);
    expect((await call(app, 'PUT', `/users/${staff}/sapo`, { sapo_user_id: null, location_ids: [] })).status).toBe(200);
    expect(await getOrder(appFor(staff, 'all'), conv)).toMatchObject({ can_create: false, deny_reason: 'no_sapo_account' });
  });

  it('đồng bộ hằng ngày: tài khoản Sapo bị tắt, mất quyền hoặc bị xoá thì người gắn mất quyền tạo đơn; không gắn thì không đụng', async () => {
    await mkWorld();
    const { syncStaffSapo } = await import('../../src/worker/sapo-staff-sync.js');
    const { createSapoClient } = await import('../../src/lib/sapo/client.js');
    const client = () => Promise.resolve(createSapoClient(() => ({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' }), sapoFetch));
    const a = await mkUser('a');
    const b = await mkUser('b');
    const c = await mkUser('c');
    const free = await mkUser('free', { access: { linked: false, locations: [] } });
    await db.query('UPDATE users SET sapo_user_id=111 WHERE id=$1', [a]); // còn quyền
    await db.query('UPDATE users SET sapo_user_id=444 WHERE id=$1', [b]); // tài khoản Sapo đã tắt
    await db.query('UPDATE users SET sapo_user_id=555 WHERE id=$1', [c]); // không còn trong Sapo
    expect(await syncStaffSapo({ client })).toBe(3);
    const rows = await db.query<{ id: number; sapo_can_create_orders: boolean; sapo_can_discount: boolean; sapo_user_name: string | null; synced: boolean }>('SELECT id, sapo_can_create_orders, sapo_can_discount, sapo_user_name, (sapo_synced_at IS NOT NULL) AS synced FROM users ORDER BY id');
    const by = (id: number) => rows.find((r) => r.id === id)!;
    expect(by(a)).toMatchObject({ sapo_can_create_orders: true, sapo_can_discount: true, sapo_user_name: 'Nguyễn Tùng', synced: true });
    expect(by(b)).toMatchObject({ sapo_can_create_orders: false, synced: true });
    expect(by(c)).toMatchObject({ sapo_can_create_orders: false, synced: true });
    expect(by(free)).toMatchObject({ sapo_can_create_orders: false, synced: false });
    expect(sapo.calls.filter((x) => x.path === '/admin/users.json')).toHaveLength(1);
  });

  it('tra số điện thoại nhập tay: người không có quyền trả lời bị 403; có quyền thì ghi nhật ký không kèm số; tối đa 60 lần mỗi giờ', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { phone: null });
    const holder = await mkUser('giu');
    const viewer = await mkUser('xem');
    sapo.customers = [{ id: 55, phone: '0901234567' }];
    // Người khác đang giữ hội thoại: không trả lời được nên không được tra số khác; số đã lưu ở hồ sơ thì vẫn xem được
    await db.query("UPDATE conversations SET status='staff', assignee_user_id=$2, assigned_at=now() WHERE id=$1", [conv, holder]);
    const denied = await call(appFor(viewer, 'all'), 'GET', `${base(conv)}/purchase-history?phone=0901234567`);
    expect(denied.status).toBe(403);
    expect(await db.one("SELECT 1 FROM audit_log WHERE action='PURCHASE_HISTORY_LOOKUP'")).toBeNull();
    expect(sapo.calls).toEqual([]);
    expect((await call(appFor(viewer, 'all'), 'GET', `${base(conv)}/purchase-history`)).status).toBe(200);
    // Người đang giữ tra được; nhật ký chỉ có mã hội thoại
    const ok = await call(appFor(holder, 'all'), 'GET', `${base(conv)}/purchase-history?phone=0901234567`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ phone_known: true, customer: { orders_count: 3 } });
    const row = await db.one<{ user_id: number; after: Record<string, unknown> }>("SELECT user_id, after FROM audit_log WHERE action='PURCHASE_HISTORY_LOOKUP'");
    expect(row).toMatchObject({ user_id: holder, after: { conversation_id: conv } });
    expect(JSON.stringify(row)).not.toMatch(/0901234567/);
    // Đã tra 1 lần; thêm 59 lần nữa vẫn được, lần 61 bị 429
    for (let i = 0; i < 59; i++) expect((await call(appFor(holder, 'all'), 'GET', `${base(conv)}/purchase-history?phone=0901234567`)).status).toBe(200);
    const over = await call(appFor(holder, 'all'), 'GET', `${base(conv)}/purchase-history?phone=0901234567`);
    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: string }).error).toContain('60 lần');
  });

  it('mỗi tài khoản Sapo chỉ gắn cho một người: chỉ mục duy nhất chặn, hai yêu cầu cùng lúc chỉ một thắng (409)', async () => {
    await mkWorld();
    const admin = await mkUser('admin', { role: 'admin', access: { linked: false, locations: [] } });
    const a = await mkUser('a', { access: { linked: false, locations: [] } });
    const b = await mkUser('b', { access: { linked: false, locations: [] } });
    await db.query('UPDATE users SET sapo_user_id=111 WHERE id=$1', [a]);
    await expect(db.query('UPDATE users SET sapo_user_id=111 WHERE id=$1', [b])).rejects.toMatchObject({ code: '23505' });
    await db.query('UPDATE users SET sapo_user_id=NULL WHERE id=$1', [a]);
    const app = appFor(admin, 'all', 'admin');
    const rs = await Promise.all([a, b].map((u) => call(app, 'PUT', `/users/${u}/sapo`, { sapo_user_id: '222', location_ids: [] })));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = (await Promise.all(rs.map((r) => r.clone().json()))).find((j) => (j as { error?: string }).error) as { error: string };
    expect(loser.error).toContain('đã gắn cho người khác');
  });

  it('đồng bộ quyền: danh sách Sapo rỗng hoặc sai dạng thì giữ nguyên quyền hiện có', async () => {
    await mkWorld();
    const { syncStaffSapo } = await import('../../src/worker/sapo-staff-sync.js');
    const { syncStaffSapoRights } = await import('../../src/server/sapo-order-access.js');
    const { createSapoClient } = await import('../../src/lib/sapo/client.js');
    const a = await mkUser('a');
    await db.query('UPDATE users SET sapo_user_id=111 WHERE id=$1', [a]);
    expect(await syncStaffSapoRights([])).toBe(0);
    const emptyFetch = (async () => json(200, { users: [] })) as unknown as typeof fetch;
    expect(await syncStaffSapo({ client: () => Promise.resolve(createSapoClient(() => ({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' }), emptyFetch)) })).toBe(0);
    const badFetch = (async () => json(200, { users: 'lỗi' })) as unknown as typeof fetch;
    await expect(syncStaffSapo({ client: () => Promise.resolve(createSapoClient(() => ({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' }), badFetch)) })).rejects.toBeDefined();
    expect(await db.one('SELECT sapo_can_create_orders AS c, sapo_synced_at IS NULL AS never FROM users WHERE id=$1', [a])).toMatchObject({ c: true, never: true });
  });

  it('giảm giá và phí giao hàng: không có quyền giảm giá thì 403 và không có lệnh ghi; có quyền thì đúng dạng thân đơn, dấu phiên bản đổi, tổng Sapo kiểm với tiền hàng − giảm + phí', async () => {
    const { conv } = await mkWorld();
    const plain = await mkUser('thuong');
    const boss = await mkUser('chu', { access: { discount: true } });
    const app = appFor(plain, 'all');
    const id = await staffDraft(app, conv);
    const v0 = (await getOrder(app, conv)).draft!;
    expect(await getOrder(app, conv)).toMatchObject({ can_discount: false });
    const put = (a: Hono<AppEnv>, extra: Record<string, unknown>) => call(a, 'PUT', `${base(conv)}/order/${id}`, { ...FORM, lines: [{ variant_id: '9001', qty: 2 }], ...extra });
    // Không có quyền giảm giá: 403; phí giao hàng không cần quyền riêng
    expect((await put(app, { discount_vnd: 5000 })).status).toBe(403);
    expect((await put(app, { shipping_fee_vnd: 1_000_001 })).status).toBe(400);
    expect((await put(app, { shipping_fee_vnd: 30000.5 })).status).toBe(400);
    expect((await put(app, { discount_vnd: -1 })).status).toBe(400);
    const ship = await put(app, { shipping_fee_vnd: 30000 });
    expect(ship.status).toBe(200);
    const v1 = ((await ship.json()) as { draft: DraftView }).draft;
    expect(v1.version).not.toBe(v0.version);
    // Người có quyền: giảm giá không vượt tiền hàng (3.300.000), đổi giảm giá thì dấu phiên bản đổi
    const bossApp = appFor(boss, 'all');
    expect((await put(bossApp, { discount_vnd: 3_300_001 })).status).toBe(400);
    const ok = await put(bossApp, { discount_vnd: 5000, shipping_fee_vnd: 30000 });
    expect(ok.status).toBe(200);
    const v2 = ((await ok.json()) as { draft: DraftView & { discount_vnd: number; shipping_fee_vnd: number; payable_vnd: number } }).draft;
    expect(v2).toMatchObject({ discount_vnd: 5000, shipping_fee_vnd: 30000, total_vnd: 3_300_000, payable_vnd: 3_325_000 });
    expect(v2.version).not.toBe(v1.version);
    expect(await getOrder(bossApp, conv)).toMatchObject({ can_discount: true });
    // Người không có quyền không duyệt được đơn đang có giảm giá (không lệnh ghi); sửa số lượng khi giữ nguyên giảm giá thì không bị chặn
    sapo.calls = [];
    expect((await call(app, 'POST', `${base(conv)}/order/${id}/approve`, { version: v2.version })).status).toBe(403);
    expect(sapo.calls).toEqual([]);
    expect((await put(app, { discount_vnd: 5000 })).status).toBe(200);
    // Người có quyền duyệt: thân đơn có discount_codes và shipping_lines, tổng khớp nên không báo kiểm
    const cur = (await getOrder(bossApp, conv)).draft!;
    const r = await call(bossApp, 'POST', `${base(conv)}/order/${id}/approve`, { version: cur.version });
    expect(r.status).toBe(200);
    expect(postedOrders()[0]!.body).toMatchObject({ order: {
      discount_codes: [{ code: 'botHub', amount: 5000, type: 'fixed_amount' }], shipping_lines: [{ title: 'Phí giao hàng', price: 30000, code: 'custom' }], confirm: false,
    } });
    expect(await r.json()).toMatchObject({ draft: { status: 'approved', sapo_total_vnd: 3_325_000, payable_vnd: 3_325_000, total_mismatch: false } });
    const a = await db.one<{ after: Record<string, unknown> }>("SELECT after FROM audit_log WHERE action='DRAFT_ORDER_APPROVE'");
    expect(a!.after).toMatchObject({ discount_vnd: 5000, shipping_fee_vnd: 30000, payable_vnd: 3_325_000 });
    // Sapo tính khác (khuyến mãi): báo kiểm
    const w2 = await mkWorld();
    const id2 = await staffDraft(bossApp, w2.conv);
    await call(bossApp, 'PUT', `${base(w2.conv)}/order/${id2}`, { ...FORM, lines: [{ variant_id: '9001', qty: 2 }], discount_vnd: 1000 });
    sapo.orderTotalDelta = -200_000;
    const d2 = (await getOrder(bossApp, w2.conv)).draft!;
    expect(await (await call(bossApp, 'POST', `${base(w2.conv)}/order/${id2}/approve`, { version: d2.version })).json()).toMatchObject({ draft: { total_mismatch: true, sapo_total_vnd: 3_099_000, payable_vnd: 3_299_000 } });
  });

  it('đơn không giảm giá, không phí: thân đơn không có discount_codes, shipping_lines', async () => {
    const { conv } = await mkWorld();
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const id = await staffDraft(app, conv);
    expect((await call(app, 'POST', `${base(conv)}/order/${id}/approve`, { version: (await getOrder(app, conv)).draft!.version })).status).toBe(200);
    const o = (postedOrders()[0]!.body as { order: Record<string, unknown> }).order;
    expect(o).not.toHaveProperty('discount_codes');
    expect(o).not.toHaveProperty('shipping_lines');
  });

  it('tìm sản phẩm: bản đồ tồn đang tải lần đầu thì stock_ready=false rồi true; tồn theo kho đang chọn; chỉ kho được phân', async () => {
    const { conv } = await mkWorld();
    const u = await mkUser('an', { access: { locations: [800006] } });
    const app = appFor(u, 'all');
    sapo.inventorySlow = 150;
    const first = (await (await call(app, 'GET', `${base(conv)}/order/products?q=whey&location_id=800006`)).json()) as { stock_ready: boolean; products: Found[] };
    expect(first.stock_ready).toBe(false);
    expect(first.products.every((p) => p.stock_at_location === null)).toBe(true);
    const ready = await search(app, conv, 'whey', '800006');
    expect(ready.products.find((p) => p.id === '9001')!.stock_at_location).toBe(10);
    // Tải đồng thời chỉ một lần đọc cả kho
    expect(sapo.calls.filter((c) => c.path === '/admin/inventory_levels.json')).toHaveLength(1);
    expect((await call(app, 'GET', `${base(conv)}/order/products?q=whey&location_id=800007`)).status).toBe(403);
    // Mở màn tạo đơn (warm=1) nạp sẵn danh mục và tồn kho mặc định
    clearStockMaps();
    clearSapoCache();
    sapo.calls = [];
    sapo.inventorySlow = 0;
    expect((await call(app, 'GET', `${base(conv)}/order?warm=1`)).status).toBe(200);
    await new Promise((x) => setTimeout(x, 100));
    expect(sapo.calls.some((c) => c.path === '/admin/inventory_levels.json' && c.search.includes('location_ids=800006'))).toBe(true);
    expect(sapo.calls.some((c) => c.path === '/admin/products.json')).toBe(true);
  });

  it('Đồng bộ Sapo: tự gắn theo email hoặc tên khi khớp duy nhất, người mơ hồ để chọn tay, không đổi liên kết có sẵn, nhật ký ghi tự động; không gửi email Sapo ra ngoài', async () => {
    await mkWorld();
    const admin = await mkUser('admin', { role: 'admin', access: { linked: false, locations: [] } });
    const byEmail = await mkUser('Ai Do', { access: { linked: false, locations: [] }, email: 'A@X.vn' });
    const byName = await mkUser('Nguyễn Đình Khánh', { access: { linked: false, locations: [] } });
    const nobody = await mkUser('Không Ai', { access: { linked: false, locations: [] } });
    const already = await mkUser('Có Sẵn', { access: { linked: false, locations: [] } });
    await db.query('UPDATE users SET sapo_user_id=333 WHERE id=$1', [already]);
    const inactive = await mkUser('Việc Nghỉ', { access: { linked: false, locations: [] }, active: undefined });
    await db.query('UPDATE users SET active=false WHERE id=$1', [inactive]);
    const app = appFor(admin, 'all', 'admin');
    expect((await call(appFor(byEmail, 'all'), 'POST', '/users/sapo-sync')).status).toBe(403);
    const r = await call(app, 'POST', '/users/sapo-sync');
    expect(r.status).toBe(200);
    const j = (await r.json()) as { linked: number; already_linked: number; ambiguous: number; no_match: number; results: { user_id: number; status: string; sapo?: { id: string }; candidates?: unknown[] }[] };
    expect(JSON.stringify(j)).not.toMatch(/@x\.vn/i);
    const st = (id: number) => j.results.find((x) => x.user_id === id);
    expect(st(byEmail)).toMatchObject({ status: 'linked', sapo: { id: '111' } });
    expect(st(byName)).toMatchObject({ status: 'linked', sapo: { id: '222' } });
    expect(st(nobody)!.status).toBe('no_match');
    expect(st(already)!.status).toBe('already_linked');
    expect(st(inactive)).toBeUndefined();
    expect(j).toMatchObject({ linked: 2, already_linked: 1 });
    expect(await db.one('SELECT sapo_user_id::text AS s, sapo_can_create_orders AS c, sapo_can_discount AS d FROM users WHERE id=$1', [byEmail])).toMatchObject({ s: '111', c: true, d: true });
    expect(await db.one('SELECT sapo_user_id::text AS s, sapo_can_create_orders AS c FROM users WHERE id=$1', [byName])).toMatchObject({ s: '222', c: false });
    const logs = await db.query<{ entity_id: string; after: Record<string, unknown> }>("SELECT entity_id, after FROM audit_log WHERE action='USER_SAPO_LINK' ORDER BY id");
    expect(logs).toHaveLength(2);
    expect(logs[0]!.after).toMatchObject({ auto: true });
    // Lần hai: không còn gì để gắn, không đổi liên kết cũ
    const again = (await (await call(app, 'POST', '/users/sapo-sync')).json()) as { linked: number };
    expect(again.linked).toBe(0);
    // Hai người cùng khớp một tài khoản Sapo: không gắn ai
    await db.query('UPDATE users SET sapo_user_id=NULL WHERE id=ANY($1)', [[byEmail, byName]]);
    await db.query("UPDATE users SET display_name='Nguyễn Khánh Đình', lark_email=NULL WHERE id=$1", [byEmail]);
    await db.query("UPDATE users SET display_name='Đình Khánh Nguyễn' WHERE id=$1", [byName]);
    sapo.users = sapo.users.map((u) => (u.id === 222 ? { ...u, first_name: 'Khánh', last_name: 'Nguyễn Đình' } : u));
    const amb = (await (await call(app, 'POST', '/users/sapo-sync')).json()) as { ambiguous: number; results: { user_id: number; status: string; candidates?: { id: string; name: string }[] }[] };
    expect(amb.results.filter((x) => x.status === 'ambiguous').map((x) => x.user_id).sort()).toEqual([byEmail, byName].sort());
    expect(amb.results.find((x) => x.user_id === byName)!.candidates).toEqual([{ id: '222', name: 'Nguyễn Đình Khánh' }]);
  });

  it('nhân viên tạo đơn xong: dòng đơn Sapo của hội thoại có ngay (Meta khớp theo PSID, kênh khác theo số điện thoại), giỏ hàng hiện liền', async () => {
    const meta = await mkWorld();
    const zalo = await mkWorld('zalo', 'zalo_oa');
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    for (const w of [meta, zalo]) {
      const id = await staffDraft(app, w.conv);
      expect((await call(app, 'POST', `${base(w.conv)}/order/${id}/approve`, { version: (await getOrder(app, w.conv)).draft!.version })).status).toBe(200);
    }
    const rows = await db.query<{ conversation_id: string; name: string; matched_by: string; status: string; total_vnd: string; items: { qty: number }[]; location_id: string }>(
      'SELECT conversation_id::text, name, matched_by, status, total_vnd::text, items, location_id::text FROM conversation_sapo_orders ORDER BY conversation_id',
    );
    expect(rows.map((r) => [Number(r.conversation_id), r.matched_by])).toEqual([[meta.conv, 'psid'], [zalo.conv, 'phone']]);
    expect(rows[0]).toMatchObject({ name: 'SON360001', status: 'open', total_vnd: '3300000', location_id: '800006' });
    expect(rows[0]!.items).toEqual([{ title: expect.any(String), qty: 2 }]);
  });

  it('lịch sử mua từ bảng đồng bộ: không gọi Sapo, tổng không tính đơn huỷ, tên kho từ bảng, giờ cập nhật; số nhập tay hoặc live=1 vẫn hỏi Sapo', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { phone: '0901234567' });
    const u = await mkUser('an', { access: { linked: false, locations: [] } });
    const app = appFor(u, 'all');
    await db.query("INSERT INTO sapo_order_sync (store, locations, locations_at) VALUES ('gymplaza', '{\"800006\": \"Warehouse Hà Nội\"}'::jsonb, now())");
    const ins = (id: number, daysAgo: number, total: number, cancelled = false): Promise<unknown> => db.query(
      `INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, total_vnd, status, cancelled, financial_status, location_id, items, matched_by)
       VALUES ($1,$2,$3, now() - make_interval(days => $4), $5, $6, $7, 'paid', 800006, '[{"title":"Whey","qty":2}]'::jsonb, 'psid')`,
      [conv, id, `SON${id}`, daysAgo, total, cancelled ? 'cancelled' : 'closed', cancelled],
    );
    for (let i = 1; i <= 12; i++) await ins(i, i, 1_000_000);
    await ins(100, 0, 9_000_000, true);
    sapo.calls = [];
    const r = await call(app, 'GET', `${base(conv)}/purchase-history`);
    expect(r.status).toBe(200);
    const j = (await r.json()) as { source: string; synced_at: string; customer: { orders_count: number; total_spent_vnd: number }; orders: { name: string; status: string; location_name: string | null; items: unknown[] }[] };
    expect(sapo.calls).toEqual([]);
    expect(j).toMatchObject({ available: true, phone_known: true, source: 'synced', customer: { orders_count: 12, total_spent_vnd: 12_000_000 } });
    expect(Number.isNaN(Date.parse(j.synced_at))).toBe(false);
    expect(j.orders).toHaveLength(10);
    expect(j.orders[0]).toMatchObject({ name: 'SON100', status: 'cancelled', location_name: 'Warehouse Hà Nội', items: [{ title: 'Whey', qty: 2 }] });
    // "Làm mới" và số nhập tay hỏi Sapo trực tiếp
    sapo.customers = [{ id: 55, phone: '0901234567' }];
    const live = (await (await call(app, 'GET', `${base(conv)}/purchase-history?live=1`)).json()) as { source: string };
    expect(live.source).toBe('live');
    expect(sapo.calls.some((c) => c.path === '/admin/customers.json')).toBe(true);
    sapo.calls = [];
    expect(((await (await call(app, 'GET', `${base(conv)}/purchase-history?phone=0988888888`)).json()) as { source?: string }).source).toBe('live');
    expect(sapo.calls.some((c) => c.path === '/admin/customers.json')).toBe(true);
    // Hội thoại có số nhưng chưa có dòng nào: hỏi Sapo như trước
    const other = await mkWorld('meta', 'facebook', { phone: '0901234567' });
    clearHistoryCache();
    clearSapoCache();
    sapo.calls = [];
    expect(((await (await call(app, 'GET', `${base(other.conv)}/purchase-history`)).json()) as { source: string }).source).toBe('live');
    expect(sapo.calls.length).toBeGreaterThan(0);
  });

  /** Duyệt đơn nháp 2 sản phẩm của nhân viên rồi trả phản hồi duyệt */
  const approveStaff = async (app: Hono<AppEnv>, conv: number, body: Record<string, unknown> = {}): Promise<{ id: number; res: Response }> => {
    const id = await staffDraft(app, conv);
    const version = (await getOrder(app, conv)).draft!.version;
    // Màn tạo đơn gửi rõ send_card theo ô tích (mặc định bật); máy chủ mặc định không gửi
    return { id, res: await call(app, 'POST', `${base(conv)}/order/${id}/approve`, { version, send_card: true, ...body }) };
  };
  interface CardRow { sender: string; text: string; send_status: string | null; staff_user_id: number | null; idempotency_key: string; meta: { order_card?: { order_name: string; items: unknown[]; total_vnd: number }; message_type?: string } | null }
  const cardRows = (conv: number): Promise<CardRow[]> => db.query<CardRow>("SELECT sender, text, send_status, staff_user_id, idempotency_key, meta FROM messages WHERE conversation_id=$1 AND idempotency_key LIKE 'ordercard:%' ORDER BY id", [conv]);

  it('thẻ đơn hàng Messenger: thẻ hoá đơn đúng mã đơn, món, tổng Sapo rồi tin xác nhận theo mẫu mặc định; tin lưu với tên người gửi và dữ liệu thẻ; nhật ký không có thông tin khách', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const u = await mkUser('Tùng');
    const app = appFor(u, 'all');
    sapo.stock['9001'] = 10;
    const { id, res } = await approveStaff(app, conv);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ draft: { status: 'approved', card_status: 'sent' } });
    expect(sent).toHaveLength(2);
    const [card, text] = sent;
    expect(card!.metaTemplate).toMatchObject({
      template_type: 'receipt', recipient_name: 'Nguyễn Thị Lan', order_number: 'SON360001', currency: 'VND', payment_method: 'Thanh toán khi nhận hàng',
      elements: [{ title: expect.stringContaining('9001'), quantity: 2, price: 1650000, currency: 'VND', subtitle: 'SKU: SKU9001 | Vị 9001' }], summary: { subtotal: 3300000, total_cost: 3300000 },
    });
    expect(card!.metaTemplate).not.toHaveProperty('address');
    expect(card).toMatchObject({ channel: 'meta', platform: 'facebook', conversationExternalId: 'm:PSID9', sentBy: 'staff', text: '' });
    expect(text!.metaTemplate).toBeUndefined();
    expect(text!.text).toBe('Gymplaza.vn gửi anh/chị Nguyễn Thị Lan đơn hàng SON360001, tổng 3.300.000đ. Giao đến: 12 Lê Lợi, Bến Nghé, Q1, TP.HCM. Anh/chị kiểm tra lại thông tin và xác nhận giúp shop nhé!');
    const rows = await cardRows(conv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ sender: 'staff', send_status: 'sent', staff_user_id: u, meta: { message_type: 'order_card', order_card: { order_name: 'SON360001', total_vnd: 3300000 } } });
    expect(rows[0]!.meta!.order_card!.items).toHaveLength(1);
    expect(rows[1]).toMatchObject({ sender: 'staff', send_status: 'sent', meta: null });
    expect(await db.one('SELECT card_status, card_error, card_sent_at IS NOT NULL AS at FROM draft_orders WHERE id=$1', [id])).toMatchObject({ card_status: 'sent', card_error: null, at: true });
    const a = await db.one<{ after: Record<string, unknown> }>("SELECT after FROM audit_log WHERE action='ORDER_CARD_SEND'");
    expect(a!.after).toEqual({ conversation_id: conv, ok: true });
  });

  it('thẻ đơn hàng: giảm giá và phí giao đúng trong thẻ hoá đơn; tổng lấy từ số Sapo tính, không tự cộng lại', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const boss = await mkUser('chu', { access: { discount: true } });
    const app = appFor(boss, 'all');
    const id = await staffDraft(app, conv);
    await call(app, 'PUT', `${base(conv)}/order/${id}`, { ...FORM, lines: [{ variant_id: '9001', qty: 2 }], discount_vnd: 5000, shipping_fee_vnd: 30000 });
    sapo.orderTotalDelta = -1000; // Sapo tính 3.324.000 chứ không phải 3.325.000
    const version = (await getOrder(app, conv)).draft!.version;
    expect((await call(app, 'POST', `${base(conv)}/order/${id}/approve`, { version, send_card: true })).status).toBe(200);
    expect(sent[0]!.metaTemplate).toMatchObject({ summary: { subtotal: 3300000, shipping_cost: 30000, total_cost: 3324000 }, adjustments: [{ name: 'Giảm giá', amount: 5000 }] });
  });

  it('kênh khác Messenger (Instagram, Zalo OA): một tin chữ tóm tắt đơn (không có thẻ hoá đơn) rồi tin xác nhận', async () => {
    const u = await mkUser('an');
    for (const [channel, platform, ext] of [['meta', 'instagram', 'm:IG1'], ['zalo', 'zalo_oa', 'zl-1']] as const) {
      sent.length = 0;
      const { conv } = await mkWorld(channel, platform, { extId: ext });
      const { res } = await approveStaff(appFor(u, 'all'), conv);
      expect(res.status, platform).toBe(200);
      expect(sent, platform).toHaveLength(2);
      expect(sent[0]!.metaTemplate).toBeUndefined();
      expect(sent[0]!.text).toContain('Đơn hàng SON360001');
      expect(sent[0]!.text).toContain('× 2');
      expect(sent[0]!.text).toContain('Tổng cộng: 3.300.000đ');
      expect(sent[1]!.text).toContain('xác nhận giúp shop nhé');
      const rows = await cardRows(conv);
      expect(rows[0]!.meta!.order_card!.order_name).toBe('SON360001');
    }
  });

  it('mẫu tin xác nhận theo gian: điền {ten} {ma_don} {tong_tien} {dia_chi} {ten_gian}, chỗ điền lạ giữ nguyên; đơn không địa chỉ dùng mẫu mặc định bỏ câu "Giao đến"', async () => {
    const { page, conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const u = await mkUser('an');
    await db.query("UPDATE pages SET order_confirm_text='Cảm ơn {ten} ({ten_gian}): đơn {ma_don} {tong_tien} giao {dia_chi} {chua_co} {ten}' WHERE id=$1", [page]);
    expect((await approveStaff(appFor(u, 'all'), conv)).res.status).toBe(200);
    expect(sent[1]!.text).toBe('Cảm ơn Nguyễn Thị Lan (Gymplaza.vn): đơn SON360001 3.300.000đ giao 12 Lê Lợi, Bến Nghé, Q1, TP.HCM {chua_co} Nguyễn Thị Lan');
    // Đơn bot dựng không có địa chỉ: mẫu mặc định không có câu "Giao đến"
    const w2 = await mkWorld('meta', 'facebook', { extId: 'm:PSID8' });
    const bot = (await db.one<{ id: number }>("INSERT INTO draft_orders (conversation_id, page_id, customer_name, customer_phone, address, idempotency_key) SELECT id, page_id, 'Lan', '0901234567', NULL, 'k-card' FROM conversations WHERE id=$1 RETURNING id", [w2.conv]))!.id;
    await db.query("INSERT INTO draft_order_lines (draft_order_id, variant_id, title, price_vnd, qty) VALUES ($1,'9001','Whey',1650000,1)", [bot]);
    sent.length = 0;
    const v = (await getOrder(appFor(u, 'all'), w2.conv)).draft!.version;
    expect((await call(appFor(u, 'all'), 'POST', `${base(w2.conv)}/order/${bot}/approve`, { version: v, send_card: true })).status).toBe(200);
    expect(sent[1]!.text).toBe('Gymplaza.vn gửi anh/chị Lan đơn hàng SON360001, tổng 1.650.000đ. Anh/chị kiểm tra lại thông tin và xác nhận giúp shop nhé!');
  });

  it('lời duyệt không kèm send_card (tab còn chạy giao diện cũ): đơn vẫn tạo, không tin nào gửi cho khách', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID8' });
    const app = appFor(await mkUser('an'), 'all');
    const id = await staffDraft(app, conv);
    const version = (await getOrder(app, conv)).draft!.version;
    const res = await call(app, 'POST', `${base(conv)}/order/${id}/approve`, { version });
    expect(res.status).toBe(200);
    expect(sent).toEqual([]);
    expect(await cardRows(conv)).toEqual([]);
    expect(await db.one<{ s: string | null }>('SELECT card_status AS s FROM draft_orders WHERE id=$1', [id])).toEqual({ s: 'skipped' });
  });

  it('bỏ tích (send_card=false): không tin nào gửi, đơn vẫn tạo; gửi sau bằng send-card, lần hai bị chặn vì đã gửi', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const app = appFor(await mkUser('an'), 'all');
    const { id, res } = await approveStaff(app, conv, { send_card: false });
    expect(res.status).toBe(200);
    expect(sent).toEqual([]);
    expect(await cardRows(conv)).toEqual([]);
    expect(await res.json()).toMatchObject({ draft: { status: 'approved', card_status: 'skipped' } });
    const r = await call(app, 'POST', `${base(conv)}/order/${id}/send-card`);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, draft: { card_status: 'sent' } });
    expect(sent).toHaveLength(2);
    const again = await call(app, 'POST', `${base(conv)}/order/${id}/send-card`);
    expect(again.status).toBe(409);
    expect(sent).toHaveLength(2);
    // Đơn nháp chưa tạo trên Sapo: không có thẻ để gửi
    const w2 = await mkWorld();
    const d2 = await staffDraft(app, w2.conv);
    expect((await call(app, 'POST', `${base(w2.conv)}/order/${d2}/send-card`)).status).toBe(409);
  });

  it('gửi thẻ lỗi (quá 24 giờ): đơn vẫn tạo, card_status failed kèm lý do, gửi lại được; gửi lại chỉ gửi phần chưa tới khách', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const app = appFor(await mkUser('an'), 'all');
    sendMode.fail = () => ({ error: 'meta_outside_window' });
    const { id, res } = await approveStaff(app, conv);
    expect(res.status).toBe(200);
    const j = (await res.json()) as { sapo_order_name: string; draft: { status: string; card_status: string; card_error: string } };
    expect(j).toMatchObject({ sapo_order_name: 'SON360001', draft: { status: 'approved', card_status: 'failed' } });
    expect(j.draft.card_error).toContain('quá 24 giờ');
    expect(postedOrders()).toHaveLength(1);
    expect((await cardRows(conv))[0]).toMatchObject({ send_status: 'failed' });
    // Gửi lại: thẻ tới được, tin xác nhận lỗi lần này
    sendMode.fail = (r) => (r.metaTemplate ? null : { error: 'meta_rate_limit' });
    const r2 = await (await call(app, 'POST', `${base(conv)}/order/${id}/send-card`)).json() as { ok: boolean; draft: { card_status: string; card_error: string } };
    expect(r2).toMatchObject({ ok: false, draft: { card_status: 'failed' } });
    expect(r2.draft.card_error).toContain('Tin xác nhận');
    expect(sent).toHaveLength(1);
    // Gửi lại lần nữa: thẻ đã tới nên chỉ gửi tin xác nhận, không gửi trùng thẻ
    sendMode.fail = null;
    expect(await (await call(app, 'POST', `${base(conv)}/order/${id}/send-card`)).json()).toMatchObject({ ok: true, draft: { card_status: 'sent' } });
    expect(sent).toHaveLength(2);
    expect(sent.filter((r) => r.metaTemplate)).toHaveLength(1);
    expect(Number((await db.one<{ n: string }>("SELECT count(*) AS n FROM messages WHERE conversation_id=$1 AND send_status='sent' AND idempotency_key LIKE 'ordercard:%'", [conv]))!.n)).toBe(2);
  });

  it('bấm đúp "Gửi lại" và hai người cùng bấm: chỉ một lần gửi; hội thoại bình luận không gửi thẻ', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const u1 = await mkUser('an');
    const u2 = await mkUser('bao');
    const { id } = await approveStaff(appFor(u1, 'all'), conv, { send_card: false });
    sendMode.slow = 100;
    const rs = await Promise.all([appFor(u1, 'all'), appFor(u1, 'all'), appFor(u2, 'all')].map((a) => call(a, 'POST', `${base(conv)}/order/${id}/send-card`)));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(sent).toHaveLength(2);
    // Hội thoại bình luận (c:...): tin gửi vào sẽ thành bình luận công khai, không gửi
    sendMode.slow = 0;
    sent.length = 0;
    const cm = await mkWorld('meta', 'facebook', { extId: 'c:555' });
    const { res } = await approveStaff(appFor(u1, 'all'), cm.conv);
    expect(await res.json()).toMatchObject({ draft: { status: 'approved', card_status: 'skipped' } });
    expect(sent).toEqual([]);
  });

  it('hộp "Gửi sản phẩm": cần quyền trả lời, không cần quyền tạo đơn; link theo tên miền cửa hàng; chưa đăng web thì url null; gian không nối Sapo 404', async () => {
    sapo.unpublished = true;
    sapo.stock['9100'] = 5;
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const noRights = await mkUser('xem', { access: { linked: false, locations: [] } });
    const app = appFor(noRights, 'all');
    const read = async (q: string) => (await (await call(app, 'GET', `${base(conv)}/products?q=${encodeURIComponent(q)}`)).json()) as { stock_ready: boolean; products: { id: string; url: string | null; stock_at_location: number | null; image_url: string | null; title: string }[] };
    let r = await read('whey');
    for (let i = 0; i < 20 && !r.stock_ready; i++) { await new Promise((x) => setTimeout(x, 25)); r = await read('whey'); }
    expect(r.products.map((p) => p.id)).toEqual(['9001', '9002']);
    expect(r.products[0]).toMatchObject({ url: 'https://gymplaza.vn/whey-gold', stock_at_location: 10, image_url: 'https://bizweb.dktcdn.net/100/1/products/whey.jpg' });
    const gift = (await read('hop qua')).products.find((p) => p.id === '9100');
    expect(gift).toBeDefined();
    expect(gift!.url).toBeNull();
    // Người ngoài phạm vi gian: 404; gian có bot không nối Sapo: 404 kèm lời rõ ràng
    expect((await call(appFor(noRights, ['SP·KHAC']), 'GET', `${base(conv)}/products?q=whey`)).status).toBe(404);
    const none = await mkWorld('meta', 'facebook', { botSapo: false, extId: 'm:PSID7' });
    const miss = await call(app, 'GET', `${base(none.conv)}/products?q=whey`);
    expect(miss.status).toBe(404);
    expect(((await miss.json()) as { error: string }).error).toContain('chưa nối Sapo');
    // Người khác đang giữ hội thoại (không có quyền trả lời): bị chặn như gửi tin
    const holder = await mkUser('giu');
    await db.query("UPDATE conversations SET status='staff', assignee_user_id=$2, assigned_at=now() WHERE id=$1", [conv, holder]);
    expect([403, 409]).toContain((await call(app, 'GET', `${base(conv)}/products?q=whey`)).status);
  });

  it('kho chính: nhân viên nhiều kho ở gian không gắn kho của mình xem tồn, gửi sản phẩm, tạo đơn ở kho chính thay vì kho mã nhỏ nhất', async () => {
    // Kho 800006 (mã nhỏ nhất) không còn hàng, kho chính 800007 còn: trước đây hộp Gửi sản phẩm lấy tồn của 800006 nên báo hết hàng
    sapo.stock['9001'] = 0;
    sapo.stock2['9001'] = 7;
    const { conv } = await mkWorld('meta', 'facebook', { pageLocation: null, extId: 'm:PSIDKC' });
    const admin = await mkUser('admin', { role: 'admin', access: { linked: false, locations: [] } });
    const staff = await mkUser('nvsg', { access: { linked: false, locations: [] } });
    const adm = appFor(admin, 'all', 'admin');
    // Kho chính phải nằm trong các kho đã chọn
    expect((await call(adm, 'PUT', `/users/${staff}/sapo`, { sapo_user_id: '111', location_ids: ['800006'], default_location_id: '800007' })).status).toBe(400);
    expect((await call(adm, 'PUT', `/users/${staff}/sapo`, { sapo_user_id: '111', location_ids: ['800006', '800007'], default_location_id: '800007' })).status).toBe(200);
    const users = (await (await call(adm, 'GET', '/users')).json()) as { users: { id: number; default_location_id: string | null }[] };
    expect(users.users.find((x) => x.id === staff)!.default_location_id).toBe('800007');
    const app = appFor(staff, 'all');
    expect(await getOrder(app, conv)).toMatchObject({ can_create: true, default_location_id: '800007' });
    const read = async () => (await (await call(app, 'GET', `${base(conv)}/products?q=whey`)).json()) as { stock_ready: boolean; products: { id: string; stock_at_location: number | null }[] };
    let r = await read();
    for (let i = 0; i < 20 && !r.stock_ready; i++) { await new Promise((x) => setTimeout(x, 25)); r = await read(); }
    expect(r.products.find((p) => p.id === '9001')!.stock_at_location).toBe(7);
    // Lưu lại không kèm kho chính: giữ kho chính cũ; bỏ còn một kho: kho chính về trống
    expect((await call(adm, 'PUT', `/users/${staff}/sapo`, { sapo_user_id: '111', location_ids: ['800006', '800007'] })).status).toBe(200);
    expect((await db.one<{ d: string | null }>('SELECT sapo_default_location_id::text AS d FROM users WHERE id=$1', [staff]))!.d).toBe('800007');
    expect((await call(adm, 'PUT', `/users/${staff}/sapo`, { sapo_user_id: '111', location_ids: ['800006'] })).status).toBe(200);
    expect((await db.one<{ d: string | null }>('SELECT sapo_default_location_id::text AS d FROM users WHERE id=$1', [staff]))!.d).toBeNull();
  });

  it('tìm sản phẩm: một sản phẩm nhiều biến thể thì hàng còn ở kho đang xem lên trước, không bị cắt ở 3 biến thể đầu', async () => {
    // 6 biến thể cùng sản phẩm, chỉ 2 biến thể cuối còn ở kho 800006
    for (const id of ['9201', '9202', '9203', '9204', '9205', '9206']) sapo.prices[id] = 300000;
    for (const id of ['9201', '9202', '9203', '9204']) sapo.stock[id] = 0;
    sapo.stock['9205'] = 4;
    sapo.stock['9206'] = 9;
    const { conv } = await mkWorld('meta', 'facebook', { pageLocation: 800006, extId: 'm:PSIDVT' });
    const app = appFor(await mkUser('xem2', { access: { linked: false, locations: [] } }), 'all');
    const read = async () => (await (await call(app, 'GET', `${base(conv)}/products?q=whey`)).json()) as { stock_ready: boolean; products: { id: string; stock_at_location: number | null }[] };
    let r = await read();
    for (let i = 0; i < 20 && !r.stock_ready; i++) { await new Promise((x) => setTimeout(x, 25)); r = await read(); }
    const ids = r.products.map((p) => p.id);
    expect(ids).toContain('9205');
    expect(ids).toContain('9206');
    // Hàng còn ở kho đứng trước hàng hết ở kho
    expect(ids.indexOf('9206')).toBeLessThan(ids.indexOf('9201'));
  });

  it('hộp "Gửi sản phẩm": chọn kho xem tồn trong kho được phân; kho khác 403; Quản trị xem mọi kho của cửa hàng; trả danh sách kho và kho đang xem', async () => {
    sapo.stock['9001'] = 2;
    sapo.stock2['9001'] = 11;
    const { conv } = await mkWorld('meta', 'facebook', { pageLocation: null, extId: 'm:PSIDXK' });
    type R = { stock_ready: boolean; location_id: string | null; locations: { id: string; name: string }[]; products: { id: string; stock_at_location: number | null }[] };
    const read = async (app: Hono<AppEnv>, loc?: string): Promise<R> => {
      const url = `${base(conv)}/products?q=whey${loc ? `&location_id=${loc}` : ''}`;
      let r = (await (await call(app, 'GET', url)).json()) as R;
      for (let i = 0; i < 20 && !r.stock_ready; i++) { await new Promise((x) => setTimeout(x, 25)); r = (await (await call(app, 'GET', url)).json()) as R; }
      return r;
    };
    const staff = appFor(await mkUser('xk1', { access: { locations: [800006, 800007] } }), 'all');
    const def = await read(staff);
    expect(def.location_id).toBe('800006');
    expect(def.locations).toEqual([{ id: '800006', name: 'Warehouse Hà Nội' }, { id: '800007', name: 'Gymplaza Xã Đàn' }]);
    expect(def.products.find((p) => p.id === '9001')!.stock_at_location).toBe(2);
    const other = await read(staff, '800007');
    expect(other.location_id).toBe('800007');
    expect(other.products.find((p) => p.id === '9001')!.stock_at_location).toBe(11);
    // Kho không được phân: máy chủ chặn, không tin trình duyệt
    expect((await call(staff, 'GET', `${base(conv)}/products?q=whey&location_id=800008`)).status).toBe(403);
    // Quản trị chưa được phân kho nào vẫn xem được mọi kho của cửa hàng
    const admin = appFor(await mkUser('xkadm', { role: 'admin', access: { linked: false, locations: [] } }), 'all', 'admin');
    expect((await read(admin)).locations.map((l) => l.id)).toEqual(['800006', '800007', '800008']);
    expect((await call(admin, 'GET', `${base(conv)}/products?q=whey&location_id=800008`)).status).toBe(200);
  });

  it('tìm gộp theo sản phẩm: trả mọi biến thể của sản phẩm (hơn 8), kèm product_id, tên sản phẩm; gõ đúng SKU thì biến thể đó khớp riêng và đứng đầu nhóm', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => String(9301 + i));
    for (const id of ids) { sapo.prices[id] = 250000; sapo.stock[id] = id === '9312' ? 6 : 0; }
    const { conv } = await mkWorld('meta', 'facebook', { pageLocation: 800006, extId: 'm:PSIDGP' });
    const app = appFor(await mkUser('gp1', { access: { linked: false, locations: [] } }), 'all');
    type P = { id: string; product_id: string; product_title: string; hit: boolean; stock_at_location: number | null };
    const read = async (q: string): Promise<P[]> => {
      let r = (await (await call(app, 'GET', `${base(conv)}/products?q=${encodeURIComponent(q)}`)).json()) as { stock_ready: boolean; products: P[] };
      for (let i = 0; i < 20 && !r.stock_ready; i++) { await new Promise((x) => setTimeout(x, 25)); r = (await (await call(app, 'GET', `${base(conv)}/products?q=${encodeURIComponent(q)}`)).json()) as { stock_ready: boolean; products: P[] }; }
      return r.products;
    };
    const all = await read('whey');
    const whey = all.filter((p) => p.product_id === '501');
    for (const id of ids) expect(whey.map((p) => p.id)).toContain(id);
    expect(whey[0]).toMatchObject({ product_title: 'Whey Gold' });
    // Còn ở kho lên đầu nhóm; không biến thể nào khớp riêng khi từ khoá chỉ là tên sản phẩm
    expect(whey.findIndex((p) => p.id === '9312')).toBeLessThan(whey.findIndex((p) => p.id === '9301'));
    expect(whey.some((p) => p.hit)).toBe(false);
    const bySku = (await read('WG-9305')).filter((p) => p.product_id === '501');
    expect(bySku[0]).toMatchObject({ id: '9305', hit: true });
    expect(bySku.filter((p) => p.hit).map((p) => p.id)).toEqual(['9305']);
    // Màn tạo đơn dùng cùng kết quả gộp
    const order = appFor(await mkUser('gp2', { access: { locations: [800006] } }), 'all');
    const found = await search(order, conv, 'whey', '800006');
    expect((found.products as unknown as P[]).filter((p) => p.product_id === '501').length).toBeGreaterThanOrEqual(12);
  });

  it('thẻ xem trước link sản phẩm: tra nhiều link một lần, chỉ link của tên miền cửa hàng, ai thấy hội thoại cũng tra được', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const app = appFor(await mkUser('xem', { access: { linked: false, locations: [] } }), 'all');
    const r = (await (await call(app, 'GET', `${base(conv)}/product-links?links=${encodeURIComponent('gymplaza.vn/whey-gold,khac.vn/whey-gold,gymplaza.vn/khong-co,rác<>')}`)).json()) as { items: Record<string, { title: string; price_vnd: number; url: string }> };
    expect(Object.keys(r.items)).toEqual(['gymplaza.vn/whey-gold']);
    expect(r.items['gymplaza.vn/whey-gold']).toMatchObject({ title: 'Whey Gold', price_vnd: 450000, url: 'https://gymplaza.vn/whey-gold' });
    expect((await call(appFor(await mkUser('x2'), ['SP·KHAC']), 'GET', `${base(conv)}/product-links?links=gymplaza.vn/whey-gold`)).status).toBe(404);
  });

  const PCARD_KEY = 'pcards-key-0001';
  interface PCardRow { sender: string; text: string; send_status: string | null; staff_user_id: number | null; meta: { message_type?: string; product_cards?: { title: string; variant: string | null; price_vnd: number; url: string | null; image_url: string | null }[] } | null }
  const pcardRows = (conv: number): Promise<PCardRow[]> => db.query<PCardRow>("SELECT sender, text, send_status, staff_user_id, meta FROM messages WHERE conversation_id=$1 AND idempotency_key LIKE 'productcards:%' ORDER BY id", [conv]);
  const sendProducts = (app: Hono<AppEnv>, conv: number, ids: string[], key = PCARD_KEY) => call(app, 'POST', `${base(conv)}/products/send`, { variant_ids: ids, idempotency_key: key });

  it('gửi thẻ sản phẩm: Messenger nhận một tin mẫu generic, máy chủ tự tra tên, giá, ảnh, link; tin lưu dữ liệu thẻ và tên người gửi; nhật ký chỉ mã và số món', async () => {
    sapo.unpublished = true;
    sapo.stock['9100'] = 5;
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const u = await mkUser('xem', { access: { linked: false, locations: [] } });
    const res = await sendProducts(appFor(u, 'all'), conv, ['9001', '9002', '9100']);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, sent: 3 });
    expect(sent).toHaveLength(1);
    const payload = sent[0]!.metaTemplate as { template_type: string; elements: Record<string, unknown>[] };
    expect(payload.template_type).toBe('generic');
    expect(payload.elements).toHaveLength(3);
    expect(payload.elements[0]).toEqual({
      title: 'Whey Gold - Vị 9001', subtitle: 'Giá: 1.650.000đ', image_url: 'https://bizweb.dktcdn.net/100/1/products/whey.jpg',
      default_action: { type: 'web_url', url: 'https://gymplaza.vn/whey-gold' }, buttons: [{ type: 'web_url', title: 'Xem sản phẩm', url: 'https://gymplaza.vn/whey-gold' }],
    });
    // Sản phẩm chưa đăng web: thẻ không có nút
    expect(payload.elements[2]).not.toHaveProperty('buttons');
    expect(payload.elements[2]).not.toHaveProperty('default_action');
    expect(sent[0]).toMatchObject({ channel: 'meta', platform: 'facebook', conversationExternalId: 'm:PSID9', sentBy: 'staff', text: '' });
    const rows = await pcardRows(conv);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sender: 'staff', send_status: 'sent', staff_user_id: u, meta: { message_type: 'product_cards' } });
    expect(rows[0]!.meta!.product_cards).toHaveLength(3);
    expect(rows[0]!.meta!.product_cards![0]).toMatchObject({ title: 'Whey Gold', variant: 'Vị 9001', price_vnd: 1650000, url: 'https://gymplaza.vn/whey-gold' });
    const a = await db.one<{ after: Record<string, unknown> }>("SELECT after FROM audit_log WHERE action='PRODUCT_CARDS_SEND'");
    expect(a!.after).toEqual({ conversation_id: conv, count: 3, ok: true });
  });

  it('gửi thẻ sản phẩm: Instagram nhận thẻ, kênh khác (Zalo OA) nhận tin chữ mỗi món hai dòng; bình luận từ chối 409', async () => {
    const u = await mkUser('an');
    const ig = await mkWorld('meta', 'instagram', { extId: 'm:IG1' });
    expect((await sendProducts(appFor(u, 'all'), ig.conv, ['9001'])).status).toBe(200);
    expect(sent[0]!.metaTemplate).toMatchObject({ template_type: 'generic' });
    sent.length = 0;
    const zalo = await mkWorld('zalo', 'zalo_oa', { extId: 'zl-1' });
    expect((await sendProducts(appFor(u, 'all'), zalo.conv, ['9001', '9002'], 'pcards-key-0002')).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.metaTemplate).toBeUndefined();
    expect(sent[0]!.text).toBe('Whey Gold (Vị 9001) - Giá: 1.650.000đ\nhttps://gymplaza.vn/whey-gold\n\nWhey Gold (Vị 9002) - Giá: 450.000đ\nhttps://gymplaza.vn/whey-gold');
    sent.length = 0;
    const cm = await mkWorld('meta', 'facebook', { extId: 'c:77' });
    const r = await sendProducts(appFor(u, 'all'), cm.conv, ['9001'], 'pcards-key-0003');
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: string }).error).toBe('Hội thoại bình luận: nhắn riêng cho khách rồi gửi sản phẩm');
    expect(sent).toEqual([]);
    expect(await pcardRows(cm.conv)).toEqual([]);
  });

  it('gửi thẻ sản phẩm: bấm đúp và hai người cùng bấm chung khoá chỉ gửi một lần; món lạ 400, hơn 10 món 400, thiếu khoá 400, không gửi gì; ngoài phạm vi 404', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const u1 = await mkUser('an');
    const u2 = await mkUser('bao');
    sendMode.slow = 80;
    const rs = await Promise.all([appFor(u1, 'all'), appFor(u1, 'all'), appFor(u2, 'all')].map((a) => sendProducts(a, conv, ['9001', '9002'])));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(sent).toHaveLength(1);
    expect(await pcardRows(conv)).toHaveLength(1);
    sendMode.slow = 0;
    sent.length = 0;
    const app = appFor(u1, 'all');
    expect((await sendProducts(app, conv, ['9001', '777777'], 'pcards-key-0004')).status).toBe(400);
    expect((await sendProducts(app, conv, Array.from({ length: 11 }, (_, i) => String(9000 + i)), 'pcards-key-0005')).status).toBe(400);
    expect((await sendProducts(app, conv, [], 'pcards-key-0006')).status).toBe(400);
    expect((await call(app, 'POST', `${base(conv)}/products/send`, { variant_ids: ['9001'] })).status).toBe(400);
    expect((await sendProducts(appFor(u1, ['SP·KHAC']), conv, ['9001'], 'pcards-key-0007')).status).toBe(404);
    expect(sent).toEqual([]);
  });

  it('gửi thẻ sản phẩm: cần quyền trả lời, không cần quyền tạo đơn; người khác đang giữ hội thoại bị chặn; gửi lỗi (quá 24 giờ) báo lý do và thử lại với khoá mới được', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const noRights = await mkUser('xem', { access: { linked: false, locations: [] } });
    const app = appFor(noRights, 'all');
    sendMode.fail = () => ({ error: 'meta_outside_window' });
    const r = await sendProducts(app, conv, ['9001']);
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toContain('quá 24 giờ');
    expect((await pcardRows(conv))[0]).toMatchObject({ send_status: 'failed' });
    sendMode.fail = null;
    expect((await sendProducts(app, conv, ['9001'], 'pcards-key-0009')).status).toBe(200);
    // Người khác giữ hội thoại
    const holder = await mkUser('giu');
    await db.query("UPDATE conversations SET status='staff', assignee_user_id=$2, assigned_at=now() WHERE id=$1", [conv, holder]);
    sent.length = 0;
    expect([403, 409]).toContain((await sendProducts(app, conv, ['9001'], 'pcards-key-0010')).status);
    expect(sent).toEqual([]);
  });

  it('khách cũ trên Sapo: lọc đúng hồ sơ theo số, nhiều hồ sơ trùng số, địa chỉ ghép dòng, đơn trong 24 giờ kèm người tạo; không email, mã khách, số điện thoại ra ngoài; đệm 5 phút', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const iso = (h: number): string => new Date(Date.now() - h * 3_600_000).toISOString();
    sapo.customers = [
      { id: 55, phone: '0901234567', email: 'a@x.vn', last_name: 'Nguyễn', first_name: 'Lan', orders_count: 4, total_spent: '7000000.0',
        default_address: { address1: '12 Lê Lợi', ward: 'Bến Nghé', district: 'Quận 1', province: 'TP.HCM', phone: '0901234567' }, addresses: [{ address1: '5 Hai Bà Trưng', district: 'Quận 3', province: 'TP.HCM' }] },
      { id: 56, phone: null, orders_count: 1, addresses: [{ phone: '+84 901 234 567', address1: 'Số 9' }] },
      { id: 57, phone: '0988888888', orders_count: 9 },
    ];
    const order = (id: number, h: number, extra: Record<string, unknown> = {}) => ({ id, name: `SON${id}`, customer: { id: 55 }, status: 'open', created_on: iso(h), total_price: '100.0', financial_status: 'pending', fulfillment_status: 'unfulfilled', location_id: 800006, line_items: [], ...extra }) as unknown as FakeOrder;
    sapo.orders = [order(1, 30), order(2, 5, { user: { first_name: 'Tùng', last_name: 'Nguyễn' } }), order(3, 2, { cancelled_on: iso(1) }), { ...order(4, 1), customer: { id: 56 } }];
    const get = async (phone: string) => call(app, 'GET', `${base(conv)}/order/customer?phone=${encodeURIComponent(phone)}`);
    const r = await get('0901 234 567');
    expect(r.status).toBe(200);
    const j = (await r.json()) as Record<string, unknown>;
    expect(j).toEqual({
      found: true, phone: '0901234567', source: 'input', profiles: 2, orders_count: 4, total_spent_vnd: 7_000_000, name: 'Nguyễn Lan', addresses: ['12 Lê Lợi, Bến Nghé, Quận 1, TP.HCM', '5 Hai Bà Trưng, Quận 3, TP.HCM'],
      recent_order: { name: 'SON2', created_on: expect.any(String), by: 'Nguyễn Tùng', sapo_order_url: 'https://gymplaza.mysapo.net/admin/orders/2' },
    });
    expect(JSON.stringify(j)).not.toMatch(/a@x\.vn|"id"|0988/);
    // Đệm: lần hai không gọi Sapo
    sapo.calls = [];
    expect(await (await get('0901234567')).json()).toEqual(j);
    expect(sapo.calls).toEqual([]);
    // Số chưa có trên Sapo: không có gì, không lỗi; số sai dạng 400
    expect(await (await get('0977777777')).json()).toEqual({ found: false, phone: '0977777777', source: 'input' });
    expect((await get('12')).status).toBe(400);
  });

  it('khách cũ trên Sapo: người tạo chỉ có mã tài khoản Sapo thì tra tên đã gắn trong botHub; Sapo lỗi thì found=false kèm error, không hỏng; không đủ quyền tạo đơn 403', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const u = await mkUser('an');
    const staff = await mkUser('Tùng');
    const sapoId = (await db.one<{ s: string }>('SELECT sapo_user_id::text AS s FROM users WHERE id=$1', [staff]))!.s;
    sapo.customers = [{ id: 55, phone: '0901234567', last_name: 'Nguyễn', first_name: 'Lan', orders_count: 2 }];
    sapo.orders = [{ id: 9, name: 'SON9', customer: { id: 55 }, status: 'open', created_on: new Date(Date.now() - 3_600_000).toISOString(), total_price: '1.0', financial_status: 'pending', fulfillment_status: 'unfulfilled', location_id: 800006, line_items: [], assignee_id: Number(sapoId) } as unknown as FakeOrder];
    const app = appFor(u, 'all');
    const j = (await (await call(app, 'GET', `${base(conv)}/order/customer?phone=0901234567`)).json()) as { recent_order: { by: string | null } };
    expect(j.recent_order.by).toBe('Sapo Tùng');
    sapo.customersFail = true;
    clearHistoryCache();
    clearSapoCache();
    expect(await (await call(app, 'GET', `${base(conv)}/order/customer?phone=0901234567`)).json()).toEqual({ found: false, error: true });
    const nobody = await mkUser('xem', { access: { linked: false, locations: [] } });
    expect((await call(appFor(nobody, 'all'), 'GET', `${base(conv)}/order/customer?phone=0901234567`)).status).toBe(403);
  });

  it('tin xác nhận dùng {ten_shop} = tên cửa hàng trên Sapo (viết hoa chữ đầu nếu Sapo trả toàn chữ hoa), không có thì tên gian; {ten_gian} vẫn là tên gian', async () => {
    sapo.storeName = 'GYMPLAZA';
    const { page, conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const u = await mkUser('an');
    expect((await approveStaff(appFor(u, 'all'), conv)).res.status).toBe(200);
    expect(sent[1]!.text.startsWith('Gymplaza gửi anh/chị Nguyễn Thị Lan đơn hàng SON360001')).toBe(true);
    await db.query("UPDATE pages SET order_confirm_text='{ten_shop} | {ten_gian}' WHERE id=$1", [page]);
    sent.length = 0;
    clearSapoCache();
    const w2 = await mkWorld('meta', 'facebook', { extId: 'm:PSID8' });
    await db.query("UPDATE pages SET order_confirm_text='{ten_shop} | {ten_gian}' WHERE id=$1", [w2.page]);
    expect((await approveStaff(appFor(u, 'all'), w2.conv)).res.status).toBe(200);
    expect(sent[1]!.text).toBe('Gymplaza | Gymplaza.vn');
    // Sapo không trả tên: dùng tên gian
    sapo.storeName = undefined;
    clearSapoCache();
    sent.length = 0;
    const w3 = await mkWorld('meta', 'facebook', { extId: 'm:PSID7' });
    await db.query("UPDATE pages SET order_confirm_text='{ten_shop}' WHERE id=$1", [w3.page]);
    expect((await approveStaff(appFor(u, 'all'), w3.conv)).res.status).toBe(200);
    expect(sent[1]!.text).toBe('Gymplaza.vn');
  });

  interface LineView { variant_id: string; qty: number; price_vnd: number; discount_vnd: number; discount_reason: string | null }
  interface DiscDraft { version: string; total_vnd: number; payable_vnd: number; line_discount_vnd: number; lines: LineView[]; total_mismatch: boolean; sapo_total_vnd: number | null }
  const putLines = (app: Hono<AppEnv>, conv: number, id: number, lines: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
    call(app, 'PUT', `${base(conv)}/order/${id}`, { ...FORM, lines, ...extra });

  it('giảm giá từng dòng: 1.250.000đ × 2 giảm 10% còn 1.125.000đ, thành tiền dòng 2.250.000đ, tổng giảm 250.000đ; Sapo nhận một khoản giảm cả đơn bằng tổng giảm, line_items không có trường lạ, lý do giảm không đưa lên Sapo; tổng Sapo khớp botHub', async () => {
    sapo.prices['9001'] = 1_250_000;
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const boss = await mkUser('chu', { access: { discount: true } });
    const app = appFor(boss, 'all');
    const id = await staffDraft(app, conv);
    const before = (await getOrder(app, conv)).draft as unknown as DiscDraft;
    const r = await putLines(app, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 125_000, discount_reason: '  Khách quen  ' }], { note: 'giao giờ hành chính' });
    expect(r.status).toBe(200);
    const d = ((await r.json()) as { draft: DiscDraft }).draft;
    expect(d.lines[0]).toMatchObject({ price_vnd: 1_250_000, discount_vnd: 125_000, discount_reason: 'Khách quen' });
    expect(d).toMatchObject({ total_vnd: 2_250_000, payable_vnd: 2_250_000, line_discount_vnd: 250_000 });
    expect(d.version).not.toBe(before.version);
    // Giảm thêm cả đơn 5.000đ: discount_codes chỉ mang khoản này, giảm dòng đi trên chính dòng
    const r2 = (await (await putLines(app, conv, id, [{ variant_id: '9001', qty: 2 }], { discount_vnd: 5_000, note: 'giao giờ hành chính' })).json()) as { draft: DiscDraft };
    expect(r2.draft.lines[0]!.discount_vnd).toBe(125_000);
    expect(r2.draft.payable_vnd).toBe(2_245_000);
    const approve = await call(app, 'POST', `${base(conv)}/order/${id}/approve`, { version: r2.draft.version, send_card: true });
    expect(approve.status).toBe(200);
    const body = (postedOrders()[0]!.body as { order: Record<string, unknown> }).order;
    expect(body.discount_codes).toEqual([{ code: 'botHub', amount: 5_000, type: 'fixed_amount' }]);
    expect(body.line_items).toEqual([{ variant_id: 9001, quantity: 2, total_discount: 125_000 }]);
    expect(body.note).toBe('giao giờ hành chính');
    expect(String(body.note ?? '')).not.toContain('Giảm');
    expect(String(body.note ?? '')).not.toContain('Khách quen');
    expect(await approve.json()).toMatchObject({ draft: { status: 'approved', sapo_total_vnd: 2_245_000, payable_vnd: 2_245_000, total_mismatch: false, line_discount_vnd: 250_000 } });
    // Thẻ hoá đơn: món ghi giá gốc, dòng giảm giá = giảm cả đơn + giảm các dòng, tổng là số Sapo
    expect(sent[0]!.metaTemplate).toMatchObject({
      elements: [{ quantity: 2, price: 1_250_000 }], summary: { subtotal: 2_500_000, total_cost: 2_245_000 }, adjustments: [{ name: 'Giảm giá', amount: 255_000 }],
    });
    const a = await db.one<{ after: Record<string, unknown> }>("SELECT after FROM audit_log WHERE action='DRAFT_ORDER_APPROVE'");
    expect(a!.after).toMatchObject({ line_discount_vnd: 250_000, discount_vnd: 5_000, total_vnd: 2_250_000 });
    expect(JSON.stringify(a!.after)).not.toContain('Khách quen');
  });

  it('giảm giá từng dòng: kênh chữ nhận dòng "Giảm giá" đúng tổng; "Đặt lại" (giảm 0) trả dòng về giá gốc và xoá lý do', async () => {
    sapo.prices['9001'] = 1_250_000;
    const { conv } = await mkWorld('zalo', 'zalo_oa', { extId: 'zl-1' });
    const boss = await mkUser('chu', { access: { discount: true } });
    const app = appFor(boss, 'all');
    const id = await staffDraft(app, conv);
    await putLines(app, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 125_000, discount_reason: 'Khách quen' }]);
    const reset = (await (await putLines(app, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 0 }])).json()) as { draft: DiscDraft };
    expect(reset.draft.lines[0]).toMatchObject({ discount_vnd: 0, discount_reason: null });
    expect(reset.draft).toMatchObject({ total_vnd: 2_500_000, line_discount_vnd: 0 });
    await putLines(app, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 125_000, discount_reason: 'Khách quen' }]);
    const v = (await getOrder(app, conv)).draft!.version;
    expect((await call(app, 'POST', `${base(conv)}/order/${id}/approve`, { version: v, send_card: true })).status).toBe(200);
    expect(sent[0]!.text).toContain('- Whey Gold');
    expect(sent[0]!.text).toContain('× 2: 2.500.000đ');
    expect(sent[0]!.text).toContain('Giảm giá: -250.000đ');
    expect(sent[0]!.text).toContain('Tổng cộng: 2.250.000đ');
  });

  it('giảm giá từng dòng: cần quyền giảm giá (403, không lưu, không gọi Sapo ghi); không vượt đơn giá, không âm, lý do tối đa 200; sửa số lượng giữ nguyên mức giảm của người khác', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const plain = await mkUser('thuong');
    const boss = await mkUser('chu', { access: { discount: true } });
    const app = appFor(plain, 'all');
    const bossApp = appFor(boss, 'all');
    const id = await staffDraft(app, conv);
    const reject = await putLines(app, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 1000 }]);
    expect(reject.status).toBe(403);
    expect(await reject.json()).toMatchObject({ code: 'no_discount_right' });
    expect(await db.one('SELECT discount_vnd FROM draft_order_lines WHERE draft_order_id=$1', [id])).toMatchObject({ discount_vnd: 0 });
    expect((await putLines(app, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 0 }])).status).toBe(200);
    // Người có quyền: kiểm giới hạn
    expect((await putLines(bossApp, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 1_650_001 }])).status).toBe(400);
    expect((await putLines(bossApp, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: -1 }])).status).toBe(400);
    expect((await putLines(bossApp, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 10.5 }])).status).toBe(400);
    expect((await putLines(bossApp, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 1000, discount_reason: 'x'.repeat(201) }])).status).toBe(400);
    expect((await putLines(bossApp, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 1_650_000, discount_reason: 'tặng' }])).status).toBe(200);
    // Người không có quyền sửa số lượng, gửi lại đúng mức giảm đang lưu hoặc bỏ trống: không bị chặn
    const keep = (await (await putLines(app, conv, id, [{ variant_id: '9001', qty: 3, discount_vnd: 1_650_000, discount_reason: 'tặng' }])).json()) as { draft: DiscDraft };
    expect(keep.draft.lines[0]).toMatchObject({ qty: 3, discount_vnd: 1_650_000, discount_reason: 'tặng' });
    expect(((await (await putLines(app, conv, id, [{ variant_id: '9001', qty: 2 }])).json()) as { draft: DiscDraft }).draft.lines[0]!.discount_vnd).toBe(1_650_000);
    // Duyệt đơn có giảm giá dòng khi không có quyền: 403, không lệnh ghi
    const v = (await getOrder(app, conv)).draft!.version;
    sapo.calls = [];
    expect((await call(app, 'POST', `${base(conv)}/order/${id}/approve`, { version: v })).status).toBe(403);
    expect(sapo.calls).toEqual([]);
    // Giảm cả đơn không vượt tiền hàng đã giảm theo dòng
    expect((await putLines(bossApp, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 1_000_000 }], { discount_vnd: 1_300_001 })).status).toBe(400);
    expect((await putLines(bossApp, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 1_000_000 }], { discount_vnd: 1_300_000 })).status).toBe(200);
  });

  it('giảm giá từng dòng: giá Sapo lúc duyệt đã thấp hơn mức giảm thì 400, không tạo đơn', async () => {
    sapo.prices['9001'] = 1_250_000;
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const boss = await mkUser('chu', { access: { discount: true } });
    const app = appFor(boss, 'all');
    const id = await staffDraft(app, conv);
    await putLines(app, conv, id, [{ variant_id: '9001', qty: 2, discount_vnd: 125_000, discount_reason: 'khách quen' }]);
    sapo.prices['9001'] = 100_000;
    // Lần đầu Sapo báo giá đổi (xác nhận lại), lần sau giá đã lưu thấp hơn mức giảm
    const first = await call(app, 'POST', `${base(conv)}/order/${id}/approve`, { version: (await getOrder(app, conv)).draft!.version });
    expect(first.status).toBe(409);
    const second = await call(app, 'POST', `${base(conv)}/order/${id}/approve`, { version: (await getOrder(app, conv)).draft!.version });
    expect(second.status).toBe(400);
    expect(await second.json()).toMatchObject({ code: 'line_discount_too_high' });
    expect(postedOrders()).toHaveLength(0);
    expect(await db.one('SELECT approve_started_at FROM draft_orders WHERE id=$1', [id])).toMatchObject({ approve_started_at: null });
  });

  it('khách cũ không gõ số: lấy số đã lưu ở hội thoại, không có thì số trên đơn Sapo mới nhất chưa huỷ đã khớp hội thoại (đọc đơn đó trên Sapo); trả phone và source; Sapo lỗi không làm hỏng', async () => {
    sapo.customers = [{ id: 55, phone: '0901234567', last_name: 'Nguyễn', first_name: 'Lan', orders_count: 3, default_address: { address1: '12 Lê Lợi', district: 'Quận 1', province: 'TP.HCM', phone: '0901234567' } }];
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const get = async (conv: number, qs = '') => (await call(app, 'GET', `${base(conv)}/order/customer${qs}`)).json() as Promise<Record<string, unknown>>;
    // 1) Hội thoại đã có số
    const withPhone = await mkWorld('meta', 'facebook', { extId: 'm:A1', phone: '0901234567' });
    expect(await get(withPhone.conv)).toMatchObject({ found: true, phone: '0901234567', source: 'conversation', orders_count: 3, addresses: ['12 Lê Lợi, Quận 1, TP.HCM'] });
    // Số nhân viên gõ thắng số của hội thoại
    expect(await get(withPhone.conv, '?phone=0977777777')).toMatchObject({ found: false, source: 'input' });
    // 2) Chưa có số, có đơn Sapo đã khớp hội thoại: đơn chưa huỷ mới nhất cho số
    const noPhone = await mkWorld('meta', 'facebook', { extId: 'm:A2', phone: null });
    const mk = (id: number, extra: Record<string, unknown>) => ({ id, name: `SON${id}`, customer: { id: 55 }, status: 'open', created_on: new Date(Date.now() - id * 1000).toISOString(), total_price: '1.0', financial_status: 'pending', fulfillment_status: 'unfulfilled', location_id: 800006, line_items: [], ...extra }) as unknown as FakeOrder;
    sapo.orders = [mk(7001, { cancelled_on: new Date().toISOString(), phone: '0966666666' }), mk(7002, { phone: '+84 901 234 567' }), mk(7003, { phone: '0955555555' })];
    for (const [oid, ago] of [[7001, '1 minute'], [7002, '2 minutes'], [7003, '3 days']] as const) {
      await db.query("INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, status, cancelled, matched_by) VALUES ($1,$2,$3, now() - $4::interval, 'open', $5, 'psid')", [noPhone.conv, oid, `SON${oid}`, ago, oid === 7001]);
    }
    sapo.calls = [];
    expect(await get(noPhone.conv)).toMatchObject({ found: true, phone: '0901234567', source: 'order', orders_count: 3 });
    expect(sapo.calls.filter((c) => c.path === '/admin/orders/7002.json')).toHaveLength(1);
    // 3) Không số, không đơn: không có gì, không gọi Sapo
    const nothing = await mkWorld('meta', 'facebook', { extId: 'm:A3', phone: null });
    sapo.calls = [];
    expect(await get(nothing.conv)).toEqual({ found: false });
    expect(sapo.calls).toEqual([]);
    // 4) Sapo lỗi khi đọc đơn: found=false kèm error
    const broken = await mkWorld('meta', 'facebook', { extId: 'm:A4', phone: null });
    await db.query("INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, status, matched_by) VALUES ($1, 7999, 'SON7999', now(), 'open', 'psid')", [broken.conv]);
    expect(await get(broken.conv)).toEqual({ found: false });
    sapo.orders = [mk(7999, { phone: null })];
    expect(await get(broken.conv)).toEqual({ found: false });
  });

  it('tạo đơn xong: hội thoại chưa có số được ghi số của đơn (nguồn sapo, có SĐT), số đang có không bị ghi đè', async () => {
    const a = await mkWorld('meta', 'facebook', { extId: 'm:B1', phone: null });
    const b = await mkWorld('meta', 'facebook', { extId: 'm:B2', phone: '0988888888' });
    const u = await mkUser('an');
    expect((await approveStaff(appFor(u, 'all'), a.conv)).res.status).toBe(200);
    expect((await approveStaff(appFor(u, 'all'), b.conv)).res.status).toBe(200);
    expect(await db.one('SELECT customer_phone, has_phone, customer_phone_source FROM conversations WHERE id=$1', [a.conv])).toEqual({ customer_phone: '0901234567', has_phone: true, customer_phone_source: 'sapo' });
    expect(await db.one('SELECT customer_phone, customer_phone_source FROM conversations WHERE id=$1', [b.conv])).toEqual({ customer_phone: '0988888888', customer_phone_source: null });
    // Địa chỉ của đơn cũng được ghi cho hội thoại chưa có địa chỉ; địa chỉ nhân viên đã nhập thì giữ nguyên
    expect((await db.one<{ customer_address: string }>('SELECT customer_address FROM conversations WHERE id=$1', [a.conv]))!.customer_address).toBe(FORM.address);
    await db.query("UPDATE conversations SET customer_address='Số 5 Trần Phú, Hà Đông, Hà Nội' WHERE id=$1", [b.conv]);
    expect((await approveStaff(appFor(u, 'all'), b.conv)).res.status).toBe(200);
    expect((await db.one<{ customer_address: string }>('SELECT customer_address FROM conversations WHERE id=$1', [b.conv]))!.customer_address).toBe('Số 5 Trần Phú, Hà Đông, Hà Nội');
  });

  it('gian sàn (Shopee, TikTok Shop, bình luận TikTok) có bot nối Sapo: không gửi thẻ sản phẩm web (409), không ghi dòng tin, hàm gửi không được gọi; gửi lại thẻ đơn hàng cũng bị chặn', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    for (const [channel, platform] of [['shopee', 'shopee'], ['tiktok', 'tiktok_shop'], ['tiktok', 'tiktok']] as const) {
      const w = await mkWorld(channel, platform, { extId: `conv-${platform}` });
      const r = await sendProducts(app, w.conv, ['9001'], `pcards-${platform}-key`);
      expect(r.status, platform).toBe(409);
      expect(await r.json()).toMatchObject({ code: 'marketplace_channel', error: 'Gian sàn chỉ gửi thẻ sản phẩm của sàn, không gửi sản phẩm của web vào chat sàn' });
      expect(await pcardRows(w.conv), platform).toEqual([]);
      expect(Number((await db.one<{ n: string }>('SELECT count(*) AS n FROM messages WHERE conversation_id=$1', [w.conv]))!.n), platform).toBe(0);
      // Thẻ đơn hàng: dù có đơn nháp đã duyệt (dựng thẳng trong DB), gửi lại bị chặn
      const d = (await db.one<{ id: number }>("INSERT INTO draft_orders (conversation_id, page_id, status, idempotency_key, sapo_order_name) SELECT id, page_id, 'approved', $2, 'SON1' FROM conversations WHERE id=$1 RETURNING id", [w.conv, `k-${platform}`]))!.id;
      const c = await call(app, 'POST', `${base(w.conv)}/order/${d}/send-card`);
      expect(c.status, platform).toBe(409);
      expect(await c.json()).toMatchObject({ code: 'marketplace_channel' });
    }
    expect(sent).toEqual([]);
  });

  it('nút xem đơn trên Sapo: địa chỉ do máy chủ dựng (https://<cửa hàng>.mysapo.net/admin/orders/<mã số>) ở đơn đã tạo, thẻ đơn trong khung chat (thẻ cũ không có mã thì không có địa chỉ), lịch sử mua và cảnh báo đơn vừa tạo; thẻ gửi khách không chứa địa chỉ', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const { id, res } = await approveStaff(app, conv, { send_card: true });
    expect(res.status).toBe(200);
    const j = (await res.json()) as { draft: { sapo_order_url: string | null } };
    expect(j.draft.sapo_order_url).toBe('https://gymplaza.mysapo.net/admin/orders/88001');
    expect((await getOrder(app, conv)).draft).toMatchObject({ sapo_order_url: 'https://gymplaza.mysapo.net/admin/orders/88001' });
    // Đơn chưa tạo: không có địa chỉ
    const w2 = await mkWorld();
    await staffDraft(app, w2.conv);
    expect((await getOrder(app, w2.conv)).draft).toMatchObject({ sapo_order_url: null });
    // Thẻ đơn trong khung chat nhân viên: địa chỉ có; tin cũ chưa lưu mã số đơn thì không
    await db.query("INSERT INTO messages (conversation_id, sender, text, meta, at) VALUES ($1,'staff','', $2::jsonb, now())", [conv, JSON.stringify({ message_type: 'order_card', order_card: { order_name: 'SON1', items: [], subtotal_vnd: 0, shipping_vnd: 0, discount_vnd: 0, total_vnd: 0 } })]);
    const detail = (await (await call(app, 'GET', `/pk/conversations/${conv}`)).json()) as { messages: { order_card: { order_name: string; sapo_order_url?: string } | null }[] };
    const cards = detail.messages.filter((m) => m.order_card);
    expect(cards.map((m) => m.order_card!.sapo_order_url ?? null)).toEqual(expect.arrayContaining(['https://gymplaza.mysapo.net/admin/orders/88001', null]));
    // Nội dung gửi khách không có địa chỉ quản trị Sapo
    expect(JSON.stringify(sent)).not.toContain('mysapo.net');
    expect(JSON.stringify(sent)).not.toContain('88001');
    expect(id).toBeGreaterThan(0);
    // Lịch sử mua (bảng đồng bộ) và cảnh báo đơn vừa tạo
    await db.query("INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, total_vnd, status, matched_by) VALUES ($1, 4242, 'SON4242', now(), 1000, 'open', 'psid')", [conv]);
    const hist = (await (await call(app, 'GET', `${base(conv)}/purchase-history`)).json()) as { orders: { name: string; sapo_order_url: string | null }[] };
    expect(hist.orders.find((o) => o.name === 'SON4242')!.sapo_order_url).toBe('https://gymplaza.mysapo.net/admin/orders/4242');
  });

  it('lịch sử mua trực tiếp: số trùng hai hồ sơ Sapo gộp đơn, đơn nằm ở hai danh sách chỉ hiện một lần (bỏ trùng theo mã), đơn huỷ giữ nhãn huỷ, số đơn và tổng không thấp hơn các đơn đang hiện; có địa chỉ xem đơn', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { phone: '0901234567' });
    const app = appFor(await mkUser('xem', { access: { linked: false, locations: [] } }), 'all');
    sapo.dupLists = true;
    sapo.customers = [
      { id: 55, phone: '0901234567', orders_count: 2, total_spent: '0.0' },
      { id: 56, phone: null, orders_count: 1, total_spent: '0.0', addresses: [{ phone: '+84 901 234 567', address1: 'x' }] },
    ];
    const mk = (id: number, owner: number, h: number, extra: Record<string, unknown> = {}) => ({ id, name: `SON${id}`, customer: { id: owner }, status: 'open', created_on: new Date(Date.now() - h * 3_600_000).toISOString(), total_price: '1000000.0', financial_status: 'pending', fulfillment_status: 'unfulfilled', location_id: 800006, line_items: [{ name: 'Whey', quantity: 1 }], ...extra }) as unknown as FakeOrder;
    sapo.orders = [mk(1, 55, 5), mk(2, 55, 4, { status: 'closed' }), mk(3, 55, 3, { cancelled_on: new Date().toISOString() }), mk(4, 56, 2), mk(5, 57, 1)];
    const j = (await (await call(app, 'GET', `${base(conv)}/purchase-history`)).json()) as { source: string; customer: { orders_count: number; total_spent_vnd: number; profiles: number }; orders: { name: string; status: string; sapo_order_url: string | null }[] };
    expect(j.source).toBe('live');
    expect(j.orders.map((o) => o.name)).toEqual(['SON4', 'SON3', 'SON2', 'SON1']);
    expect(j.orders.find((o) => o.name === 'SON3')!.status).toBe('cancelled');
    expect(j.orders[0]!.sapo_order_url).toBe('https://gymplaza.mysapo.net/admin/orders/4');
    // Sapo ghi 0đ (đơn chờ thu tiền): tổng hiện là giá trị đơn chưa huỷ (3 đơn), số đơn không thấp hơn số đơn đang hiện
    expect(j.customer).toMatchObject({ orders_count: 3, total_spent_vnd: 3_000_000, profiles: 2 });
  });

  it('cảnh báo đơn vừa tạo có địa chỉ xem đơn trên Sapo', async () => {
    const { conv } = await mkWorld('meta', 'facebook', { extId: 'm:PSID9' });
    const app = appFor(await mkUser('an'), 'all');
    sapo.customers = [{ id: 55, phone: '0901234567', last_name: 'Nguyễn', first_name: 'Lan', orders_count: 1 }];
    sapo.orders = [{ id: 3030, name: 'SON3030', customer: { id: 55 }, status: 'open', created_on: new Date(Date.now() - 3_600_000).toISOString(), total_price: '1.0', financial_status: 'pending', fulfillment_status: 'unfulfilled', location_id: 800006, line_items: [] } as unknown as FakeOrder];
    const j = (await (await call(app, 'GET', `${base(conv)}/order/customer?phone=0901234567`)).json()) as { recent_order: { name: string; sapo_order_url: string } };
    expect(j.recent_order).toMatchObject({ name: 'SON3030', sapo_order_url: 'https://gymplaza.mysapo.net/admin/orders/3030' });
  });
});
