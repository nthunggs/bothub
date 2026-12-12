// Đồng bộ đơn Sapo về conversation_sapo_orders (Postgres thật, Sapo giả): khớp PSID và số điện thoại, một đơn hai hội thoại, đơn huỷ không tính,
// mốc không đẩy khi lỗi, chồng lấn và bỏ trùng, cập nhật trạng thái và đọc lại đơn chưa xong, giỏ hàng và số đơn ở danh sách,
// xoá dữ liệu khách và dọn quá hạn. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { HttpError } from '../../src/server/util.js';
import type { SyncClient, SyncDeps } from '../../src/worker/sapo-orders-sync.js';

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

// ---- Sapo giả: danh sách đơn theo trạng thái, ghi lại tham số hỏi ----
interface FakeSapo { open: Record<string, unknown>[]; closed: Record<string, unknown>[]; cancelled: Record<string, unknown>[]; byId: Record<string, Record<string, unknown>>; failOn: string | null; failMin: string | null; slow: number; asked: { status: string; page: number; min: string | undefined }[]; getCalls: string[] }
const sapo: FakeSapo = { open: [], closed: [], cancelled: [], byId: {}, failOn: null, failMin: null, slow: 0, asked: [], getCalls: [] };
const client: SyncClient = {
  listOrdersPage: async (status, page, min) => {
    sapo.asked.push({ status, page, min });
    if (sapo.slow) await new Promise((r) => setTimeout(r, sapo.slow));
    if (sapo.failOn === status || sapo.failMin === min) throw Object.assign(new Error('sapo'), { kind: 'server' });
    return page === 1 ? sapo[status] : [];
  },
  getOrder: async (id) => {
    sapo.getCalls.push(id);
    return sapo.byId[id] ?? null;
  },
  listLocations: async () => [{ id: '800006', name: 'Warehouse Hà Nội' }],
};

const NOW = Date.parse('2026-12-05T10:00:00Z');
const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();
const order = (id: number, o: { tags?: string; phone?: string; minAgo?: number; status?: string; cancelled?: boolean; total?: number } = {}): Record<string, unknown> => ({
  id, name: `SON${id}`, created_on: ago(o.minAgo ?? 5), total_price: `${o.total ?? 1_000_000}.0`, status: o.status ?? 'open', cancelled_on: o.cancelled ? ago(1) : null,
  financial_status: 'pending', fulfillment_status: null, location_id: 800006, tags: o.tags ?? '', phone: o.phone ?? null,
  customer: { name: 'Không được lưu' }, shipping_address: { address1: 'Không được lưu', phone: null }, line_items: [{ name: `SP ${id}`, quantity: 2 }],
});
const chatTags = (psid: string, page: string): string => `ChatOmniAI, channel_user_id_${psid}, page_id_${page}, post_id_1`;

type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let mod: typeof import('../../src/worker/sapo-orders-sync.js');
let listRoutes: typeof import('../../src/server/api/pk/conversation.js').pkConversationRoutes;
let n = 0;

const deps = (storeBots: number[], store = 'gymplaza'): SyncDeps => ({
  stores: async () => [{ store, botIds: storeBots, client }], now: () => NOW, sleep: async () => undefined, pageDelayMs: 0,
});
async function mkBot(name = 'Bot Gymplaza', source = 'sapo'): Promise<number> {
  return (await db.one<{ id: number }>("INSERT INTO bots (name, brand, price_source) VALUES ($1,'Gymplaza',$2) RETURNING id", [name, source]))!.id;
}
async function mkPage(bot: number, external: string, platform = 'facebook', channel = 'meta', code = `FB·P${++n}`): Promise<number> {
  return (await db.one<{ id: number }>(
    "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled, bot_id, mode_inbox) VALUES ($1,'Gian',$2,$3,$4,$5,true,$6,'draft') RETURNING id",
    [`pp-${++n}`, platform, channel, external, code, bot],
  ))!.id;
}
async function mkConv(page: number, o: { psid?: string; phone?: string } = {}): Promise<number> {
  return (await db.one<{ id: number }>(
    `INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_phone, customer_name, status, last_message_at, last_customer_at)
     VALUES ($1,$2,'inbox',$3,$4,'Khách','bot', now(), now()) RETURNING id`,
    [page, `m:${++n}`, o.psid ?? null, o.phone ?? null],
  ))!.id;
}
const rowsOf = (conv: number) => db.query<{ sapo_order_id: string; status: string; cancelled: boolean; matched_by: string; name: string; total_vnd: string; items: unknown }>(
  'SELECT sapo_order_id::text, status, cancelled, matched_by, name, total_vnd::text, items FROM conversation_sapo_orders WHERE conversation_id=$1 ORDER BY sapo_order_id', [conv],
);
const watermark = async (): Promise<string | null> => {
  const r = await db.one<{ w: Date | null }>("SELECT watermark AS w FROM sapo_order_sync WHERE store='gymplaza'");
  return r?.w ? new Date(r.w).toISOString() : null;
};
function listApp(): Hono<AppEnv> {
  const user: AuthUser = { id: 1, username: 'u', display_name: 'u', role: 'lead', scopes: [{ role: 'lead', all: true, codes: [] }] };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/pk', listRoutes);
  return app;
}
interface ListRow { id: number; has_order: boolean; order_count: number; last_order_at: string | null }
const listRows = async (): Promise<ListRow[]> => ((await (await listApp().request('/pk/list')).json()) as { conversations: ListRow[] }).conversations;

describe.skipIf(!bin)('đồng bộ đơn Sapo cho giỏ hàng và lịch sử mua (Postgres thật)', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgsync-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    await (await import('../../src/db/migrate.js')).migrate();
    mod = await import('../../src/worker/sapo-orders-sync.js');
    listRoutes = (await import('../../src/server/api/pk/conversation.js')).pkConversationRoutes;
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
    await db.query('TRUNCATE users, bots, pages, conversations, messages, audit_log, turns, sapo_order_sync, sapo_social_orders RESTART IDENTITY CASCADE');
    Object.assign(sapo, { open: [], closed: [], cancelled: [], byId: {}, failOn: null, failMin: null, slow: 0, asked: [], getCalls: [] });
    n = 0;
  });

  it('khớp theo thẻ PSID + mã page, và theo số điện thoại; chỉ lưu đơn khớp, không lưu tên, số điện thoại, địa chỉ', async () => {
    const bot = await mkBot();
    const fb = await mkPage(bot, '1122334455');
    const byPsid = await mkConv(fb, { psid: '9988776655' });
    const byPhone = await mkConv(fb, { phone: '0900000009' });
    const other = await mkConv(fb, { psid: '1111' });
    sapo.open = [
      order(1, { tags: chatTags('9988776655', '1122334455') }),
      { ...order(2), shipping_address: { phone: '0900 000 009' } },
      order(3, { tags: chatTags('9988776655', '9999') }), // sai page: không khớp
      order(4), // không khớp ai
    ];
    const r = await mod.syncSapoOrders(deps([bot]));
    expect(r).toHaveLength(1);
    expect(r![0]).toMatchObject({ fetched: 4, matched: 2, rows: 2, backfill: true });
    expect(await rowsOf(byPsid)).toEqual([expect.objectContaining({ sapo_order_id: '1', matched_by: 'psid', name: 'SON1', status: 'open', cancelled: false, total_vnd: '1000000', items: [{ title: 'SP 1', qty: 2 }] })]);
    expect(await rowsOf(byPhone)).toEqual([expect.objectContaining({ sapo_order_id: '2', matched_by: 'phone' })]);
    expect(await rowsOf(other)).toEqual([]);
    const all = JSON.stringify(await db.query('SELECT * FROM conversation_sapo_orders'));
    expect(all).not.toMatch(/Không được lưu|0903|9988776655/);
  });

  it('một đơn khớp hai hội thoại (cùng số ở Facebook và Zalo): mỗi hội thoại một dòng; PSID thắng khi khớp cả hai cách; gian của bot cửa hàng khác không khớp', async () => {
    const bot = await mkBot();
    const otherBot = await mkBot('Bot cửa hàng khác');
    const fb = await mkPage(bot, '1122334455');
    const zalo = await mkPage(bot, 'zalo-1', 'zalo_oa', 'zalo');
    const stranger = await mkPage(otherBot, 'other-page');
    const fbConv = await mkConv(fb, { psid: '9988776655', phone: '0901234567' });
    const zaloConv = await mkConv(zalo, { phone: '0901234567' });
    const strangerConv = await mkConv(stranger, { phone: '0901234567' });
    sapo.open = [order(1, { tags: chatTags('9988776655', '1122334455'), phone: '0901234567' })];
    await mod.syncSapoOrders(deps([bot]));
    expect(await rowsOf(fbConv)).toEqual([expect.objectContaining({ matched_by: 'psid' })]);
    expect(await rowsOf(zaloConv)).toEqual([expect.objectContaining({ matched_by: 'phone' })]);
    expect(await rowsOf(strangerConv)).toEqual([]);
  });

  it('đơn huỷ không tính: giỏ hàng ở danh sách hiện khi có đơn chưa huỷ, mất khi đơn duy nhất bị huỷ (lượt sau nhận trạng thái mới)', async () => {
    const bot = await mkBot();
    const fb = await mkPage(bot, '1122334455');
    const conv = await mkConv(fb, { psid: '9988776655' });
    const none = await mkConv(fb, { psid: '5555' });
    sapo.open = [order(1, { tags: chatTags('9988776655', '1122334455'), total: 500_000 })];
    await mod.syncSapoOrders(deps([bot]));
    let rows = await listRows();
    expect(rows.find((r) => r.id === conv)).toMatchObject({ has_order: true, order_count: 1, last_order_at: expect.any(String) });
    expect(rows.find((r) => r.id === none)).toMatchObject({ has_order: false, order_count: 0, last_order_at: null });
    // Đơn bị huỷ trên Sapo: lần đồng bộ sau thấy trong danh sách "cancelled"
    sapo.open = [];
    sapo.cancelled = [order(1, { tags: chatTags('9988776655', '1122334455'), cancelled: true })];
    await mod.syncSapoOrders(deps([bot]));
    expect(await rowsOf(conv)).toEqual([expect.objectContaining({ status: 'cancelled', cancelled: true })]);
    rows = await listRows();
    expect(rows.find((r) => r.id === conv)).toMatchObject({ has_order: false, order_count: 0, last_order_at: null });
  });

  it('lượt lỗi không đẩy mốc và không ghi gì; lượt sau chạy lại đủ; lượt thành công đẩy mốc và đọc từ mốc trừ 30 phút', async () => {
    const bot = await mkBot();
    const fb = await mkPage(bot, '1122334455');
    const conv = await mkConv(fb, { psid: '9988776655' });
    sapo.open = [order(1, { tags: chatTags('9988776655', '1122334455') })];
    sapo.failOn = 'cancelled';
    await mod.syncSapoOrders(deps([bot]));
    expect(await watermark()).toBeNull();
    expect(await rowsOf(conv)).toEqual([]);
    sapo.failOn = null;
    sapo.asked = [];
    await mod.syncSapoOrders(deps([bot]));
    expect(await watermark()).toBe(new Date(NOW).toISOString());
    expect((await rowsOf(conv)).length).toBe(1);
    // Lần đầu kéo 30 ngày
    expect(sapo.asked[0]!.min).toBe(new Date(NOW - 30 * 86_400_000).toISOString());
    // Lượt sau: từ mốc trừ 30 phút; đơn đọc lại không tạo dòng trùng
    sapo.asked = [];
    await mod.syncSapoOrders({ ...deps([bot]), now: () => NOW + 15 * 60_000 });
    expect(sapo.asked.map((a) => a.min)).toEqual(Array(3).fill(new Date(NOW - 30 * 60_000).toISOString()));
    expect((await rowsOf(conv)).length).toBe(1);
    expect(await watermark()).toBe(new Date(NOW + 15 * 60_000).toISOString());
  });

  it('lần đầu đọc theo từng ngày, cũ trước; lỗi ở ngày thứ năm thì mốc dừng ở hết ngày thứ tư và lượt sau làm tiếp từ đó', async () => {
    const bot = await mkBot();
    await mkPage(bot, '1122334455');
    const day = 86_400_000;
    const start = NOW - 30 * day;
    sapo.failMin = new Date(start + 4 * day).toISOString();
    sapo.asked = [];
    await mod.syncSapoOrders(deps([bot]));
    expect(await watermark()).toBe(new Date(start + 4 * day).toISOString());
    expect([...new Set(sapo.asked.map((a) => a.min))]).toEqual([0, 1, 2, 3, 4].map((d) => new Date(start + d * day).toISOString()));
    sapo.failMin = null;
    sapo.asked = [];
    await mod.syncSapoOrders(deps([bot]));
    expect(sapo.asked[0]!.min).toBe(new Date(start + 4 * day - 30 * 60_000).toISOString());
    expect(await watermark()).toBe(new Date(NOW).toISOString());
  });

  it('đọc lại theo mã các đơn chưa xong để bắt huỷ; đơn đã xong, đã huỷ hoặc quá 14 ngày thì không đọc lại; tối đa 50 mỗi lượt', async () => {
    const bot = await mkBot();
    const fb = await mkPage(bot, '1122334455');
    const conv = await mkConv(fb, { psid: '9988776655' });
    const tags = chatTags('9988776655', '1122334455');
    sapo.open = [order(1, { tags, minAgo: 120 }), order(2, { tags, minAgo: 130 })];
    sapo.closed = [order(3, { tags, status: 'closed', minAgo: 140 })];
    await mod.syncSapoOrders(deps([bot]));
    await db.query("UPDATE conversation_sapo_orders SET created_on = now() - interval '20 days' WHERE sapo_order_id = 2");
    // Lượt sau: danh sách trống; đơn 1 bị huỷ bên Sapo
    sapo.open = [];
    sapo.closed = [];
    sapo.byId = { '1': order(1, { tags, cancelled: true, minAgo: 120 }) };
    sapo.getCalls = [];
    await mod.syncSapoOrders({ ...deps([bot]), now: () => NOW + 15 * 60_000 });
    expect(sapo.getCalls).toEqual(['1']);
    const rows = await rowsOf(conv);
    expect(rows.find((r) => r.sapo_order_id === '1')).toMatchObject({ status: 'cancelled', cancelled: true });
    expect(rows.find((r) => r.sapo_order_id === '3')).toMatchObject({ status: 'closed' });
    // Quá 50 đơn: chỉ đọc lại 50
    for (let i = 0; i < 60; i++) await db.query("INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, status, matched_by) VALUES ($1,$2,'x',now(),'open','psid')", [conv, 7000 + i]);
    sapo.getCalls = [];
    await mod.syncSapoOrders({ ...deps([bot]), now: () => NOW + 30 * 60_000 });
    expect(sapo.getCalls).toHaveLength(50);
  });

  it('hai lượt không chồng nhau; không có bot Sapo thì bỏ qua cả lượt', async () => {
    const bot = await mkBot();
    await mkBot('Bot không Sapo', 'none');
    sapo.slow = 80;
    const [a, b] = await Promise.all([mod.syncSapoOrders(deps([bot])), mod.syncSapoOrders(deps([bot]))]);
    expect([a === null, b === null].sort()).toEqual([false, true]);
    sapo.asked = [];
    expect(await mod.syncSapoOrders({ ...deps([bot]), stores: async () => [] })).toBeNull();
    expect(sapo.asked).toEqual([]);
  });

  it('xoá dữ liệu khách xoá luôn các dòng đơn; dọn quá hạn xoá dòng cũ hơn 12 tháng', async () => {
    const bot = await mkBot();
    const fb = await mkPage(bot, '1122334455');
    const conv = await mkConv(fb, { psid: '9988776655' });
    sapo.open = [order(1, { tags: chatTags('9988776655', '1122334455') })];
    await mod.syncSapoOrders(deps([bot]));
    await db.query("INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, status, matched_by) VALUES ($1, 99, 'cũ', now() - interval '13 months', 'closed', 'phone')", [conv]);
    const { runRetention } = await import('../../src/worker/retention.js');
    expect((await runRetention()).sapoOrders).toBe(1);
    expect((await rowsOf(conv)).map((r) => r.sapo_order_id)).toEqual(['1']);
    const { eraseCustomerData } = await import('../../src/inbox/customer-erase.js');
    const res = await eraseCustomerData(conv);
    expect(res).toMatchObject({ syncedOrders: 1 });
    expect(Number((await db.one<{ n: string }>('SELECT count(*) AS n FROM conversation_sapo_orders'))!.n)).toBe(0);
  });

  it('khớp theo PSID mà hội thoại chưa có số: điền số của đơn mới nhất chưa huỷ (nguồn sapo), không ghi đè số có sẵn, bỏ qua đơn huỷ, đơn nhiều số, khớp theo số điện thoại; quét tin nhắn không xoá số này', async () => {
    const bot = await mkBot();
    const fb = await mkPage(bot, '1122334455');
    const tags = (psid: string): string => chatTags(psid, '1122334455');
    const fresh = await mkConv(fb, { psid: '1001' });
    const has = await mkConv(fb, { psid: '1002', phone: '0988888888' });
    const cancelledOnly = await mkConv(fb, { psid: '1003' });
    const twoPhones = await mkConv(fb, { psid: '1004' });
    const byPhone = await mkConv(fb, { phone: '0900000009' });
    const newest = await mkConv(fb, { psid: '1005' });
    sapo.open = [
      order(1, { tags: tags('1001'), phone: '0901234567' }),
      order(2, { tags: tags('1002'), phone: '0901111111' }),
      { ...order(4, { tags: tags('1004'), phone: '0902222222' }), shipping_address: { phone: '0903333333' } },
      order(5, { tags: tags('1005'), phone: '0904000001', minAgo: 60 }),
      order(6, { tags: tags('1005'), phone: '0904000002', minAgo: 10 }),
      { ...order(7), shipping_address: { phone: '0900 000 009' } },
    ];
    sapo.cancelled = [order(3, { tags: tags('1003'), phone: '0905555555', cancelled: true })];
    await mod.syncSapoOrders(deps([bot]));
    const phone = async (c: number) => db.one<{ customer_phone: string | null; has_phone: boolean; customer_phone_source: string | null }>('SELECT customer_phone, has_phone, customer_phone_source FROM conversations WHERE id=$1', [c]);
    expect(await phone(fresh)).toEqual({ customer_phone: '0901234567', has_phone: true, customer_phone_source: 'sapo' });
    expect(await phone(has)).toMatchObject({ customer_phone: '0988888888', customer_phone_source: null });
    expect((await phone(cancelledOnly))!.customer_phone).toBeNull();
    expect((await phone(twoPhones))!.customer_phone).toBeNull();
    expect((await phone(byPhone))!.customer_phone).toBe('0900000009');
    expect((await phone(newest))!.customer_phone).toBe('0904000002');
    // Lần quét tin nhắn không thấy số trong tin: giữ số từ Sapo; thấy số trong tin thì số trong tin thắng
    await db.query("INSERT INTO messages (conversation_id, sender, text, at) VALUES ($1,'customer','chào shop', now())", [fresh]);
    const { syncContacts, resetContactSyncMarks } = await import('../../src/server/pk-conversation/contacts-sync.js');
    resetContactSyncMarks();
    await syncContacts({ scopeSql: 'TRUE', scopeParams: [], conversationId: fresh });
    expect(await phone(fresh)).toEqual({ customer_phone: '0901234567', has_phone: true, customer_phone_source: 'sapo' });
    await db.query("INSERT INTO messages (conversation_id, sender, text, at, created_at) VALUES ($1,'customer','số em 0910000006', now(), now() + interval '1 second')", [fresh]);
    await syncContacts({ scopeSql: 'TRUE', scopeParams: [], conversationId: fresh });
    expect(await phone(fresh)).toEqual({ customer_phone: '0910000006', has_phone: true, customer_phone_source: null });
  });

  describe('nhận ra khách cũ: chỉ mục đơn Sapo Social và kéo lùi đơn cũ', () => {
    const socialRows = () => db.query<{ id: string; page: string; psid: string; status: string; cancelled: boolean }>(
      'SELECT sapo_order_id::text AS id, page_external_id AS page, psid, status, cancelled FROM sapo_social_orders ORDER BY sapo_order_id');
    const phoneOf = async (conv: number) => (await db.one<{ p: string | null; s: string | null }>('SELECT customer_phone AS p, customer_phone_source AS s FROM conversations WHERE id=$1', [conv]))!;

    it('đơn Sapo Social vào chỉ mục dù khách chưa nhắn botHub; đơn thường thì không; bảng không có tên, số điện thoại, địa chỉ', async () => {
      const bot = await mkBot();
      await mkPage(bot, '1122334455');
      sapo.open = [order(1, { tags: chatTags('555001', '1122334455'), phone: '0900000009' }), order(2, { phone: '0900000009' }), order(3, { tags: 'ChatOmniAI, channel_user_id_555002' })];
      const r = await mod.syncSapoOrders(deps([bot]));
      expect(r![0]).toMatchObject({ fetched: 3, matched: 0, social: 1, linked: 0 });
      expect(await socialRows()).toEqual([{ id: '1', page: '1122334455', psid: '555001', status: 'open', cancelled: false }]);
      expect(JSON.stringify(await db.query('SELECT * FROM sapo_social_orders'))).not.toMatch(/Không được lưu|0903/);
      // Lượt sau đơn bị huỷ: chỉ mục nhận trạng thái mới, không thêm dòng
      sapo.open = [];
      sapo.cancelled = [order(1, { tags: chatTags('555001', '1122334455'), cancelled: true })];
      await mod.syncSapoOrders(deps([bot]));
      expect(await socialRows()).toEqual([{ id: '1', page: '1122334455', psid: '555001', status: 'cancelled', cancelled: true }]);
    });

    it('khách cũ nhắn lần đầu sau khi đơn đã vào chỉ mục: nối đủ đơn cũ vào hội thoại, điền số điện thoại từ đơn mới nhất chưa huỷ; chạy lại không nối trùng', async () => {
      const bot = await mkBot();
      const fb = await mkPage(bot, '1122334455');
      sapo.open = [
        order(11, { tags: chatTags('555001', '1122334455'), minAgo: 600 }),
        order(12, { tags: chatTags('555001', '1122334455'), minAgo: 300 }),
        order(13, { tags: chatTags('555001', '1122334455'), minAgo: 100, cancelled: true }),
        order(14, { tags: chatTags('555009', '1122334455') }),
      ];
      await mod.syncSapoOrders(deps([bot]));
      expect((await db.query('SELECT 1 FROM conversation_sapo_orders'))).toHaveLength(0);
      // Khách nhắn: hội thoại mới có đúng mã Page và mã khách của các đơn 11, 12, 13
      const conv = await mkConv(fb, { psid: '555001' });
      const other = await mkConv(fb, { psid: '555777' });
      sapo.byId = { '12': { ...order(12), phone: '0900 000 009' }, '11': { ...order(11), phone: '0910000006' } };
      sapo.getCalls.length = 0;
      expect(await mod.linkSocialOrdersAll(deps([bot]))).toBe(3);
      expect((await rowsOf(conv)).map((r) => [r.sapo_order_id, r.matched_by, r.cancelled])).toEqual([['11', 'psid', false], ['12', 'psid', false], ['13', 'psid', true]]);
      expect(await rowsOf(other)).toEqual([]);
      // Chỉ hỏi Sapo một đơn (mới nhất chưa huỷ) để lấy số điện thoại
      expect(sapo.getCalls).toEqual(['12']);
      expect(await phoneOf(conv)).toEqual({ p: '0900000009', s: 'sapo' });
      const row = (await listRows()).find((x) => Number(x.id) === conv)!;
      expect(row).toMatchObject({ has_order: true, order_count: 2 });
      sapo.getCalls.length = 0;
      expect(await mod.linkSocialOrdersAll(deps([bot]))).toBe(0);
      expect(sapo.getCalls).toEqual([]);
    });

    it('nối đơn cũ: hội thoại đã có số thì không ghi đè và không hỏi Sapo; Sapo không trả đơn thì đơn vẫn nối; khách cùng mã ở Page khác không nối', async () => {
      const bot = await mkBot();
      const otherBot = await mkBot('Bot khác');
      const fb = await mkPage(bot, '1122334455');
      const foreign = await mkPage(otherBot, '9999000111', 'facebook', 'meta', 'FB·KHAC');
      sapo.open = [order(21, { tags: chatTags('555001', '1122334455') }), order(22, { tags: chatTags('555002', '1122334455') })];
      await mod.syncSapoOrders(deps([bot]));
      const hasPhone = await mkConv(fb, { psid: '555001', phone: '0980000010' });
      const sapoDown = await mkConv(fb, { psid: '555002' });
      const wrongStore = await mkConv(foreign, { psid: '555001' });
      sapo.getCalls.length = 0;
      expect(await mod.linkSocialOrdersAll(deps([bot]))).toBe(2);
      expect(sapo.getCalls).toEqual(['22']); // đơn 22 không có trong Sapo giả: không có số để điền
      expect(await phoneOf(hasPhone)).toMatchObject({ p: '0980000010' });
      expect(await phoneOf(sapoDown)).toMatchObject({ p: null });
      expect((await rowsOf(sapoDown)).map((r) => r.sapo_order_id)).toEqual(['22']);
      expect(await rowsOf(wrongStore)).toEqual([]);
    });

    it('kéo lùi đơn cũ: từng ngày từ gần tới xa, ghi chỉ mục và nối hội thoại đang có, đẩy mốc sau mỗi ngày; dừng ở ngày lỗi và lượt sau làm tiếp; đủ số ngày thì thôi', async () => {
      const bot = await mkBot();
      const fb = await mkPage(bot, '1122334455');
      const conv = await mkConv(fb, { psid: '555001' });
      const store = { store: 'gymplaza', botIds: [bot], client };
      const DAY = 86_400_000;
      // Một đơn 36 giờ trước (ngày thứ hai tính lùi), một đơn 60 giờ trước (ngày thứ ba)
      sapo.closed = [order(31, { tags: chatTags('555001', '1122334455'), minAgo: 36 * 60 }), { ...order(32, { tags: chatTags('555003', '1122334455'), minAgo: 60 * 60 }) }];
      const historyFrom = async (): Promise<number | null> => {
        const r = await db.one<{ h: Date | null }>("SELECT history_from AS h FROM sapo_order_sync WHERE store='gymplaza'");
        return r?.h ? new Date(r.h).getTime() : null;
      };
      // Ngày thứ ba lỗi: hai ngày đầu đã ghi, mốc dừng ở hết ngày thứ hai
      sapo.failMin = new Date(NOW - 3 * DAY).toISOString();
      await expect(mod.backfillHistory(store, deps([bot]), 5)).rejects.toMatchObject({ kind: 'server' });
      expect(await historyFrom()).toBe(NOW - 2 * DAY);
      expect((await socialRows()).map((r) => r.id)).toEqual(['31']);
      expect((await rowsOf(conv)).map((r) => r.sapo_order_id)).toEqual(['31']);
      // Lượt sau: làm tiếp từ mốc, tới đủ 5 ngày
      sapo.failMin = null;
      sapo.asked.length = 0;
      const r = await mod.backfillHistory(store, deps([bot]), 5);
      expect(r).toMatchObject({ windows: 3, done: true });
      expect([...new Set(sapo.asked.map((a) => a.min))]).toEqual([3, 4, 5].map((d) => new Date(NOW - d * DAY).toISOString()));
      expect(await historyFrom()).toBe(NOW - 5 * DAY);
      expect((await socialRows()).map((r) => r.id)).toEqual(['31', '32']);
      // Đã đủ: không đọc Sapo nữa
      sapo.asked.length = 0;
      expect(await mod.backfillHistory(store, deps([bot]), 5)).toMatchObject({ windows: 0, done: true });
      expect(sapo.asked).toEqual([]);
    });

    it('ban đêm giờ Việt Nam là 23:00 đến trước 06:00', () => {
      const at = (hm: string): number => Date.parse(`2026-12-07T${hm}:00+07:00`);
      expect(['23:00', '00:30', '05:59'].map((t) => mod.isNight(at(t)))).toEqual([true, true, true]);
      expect(['06:00', '12:00', '22:59'].map((t) => mod.isNight(at(t)))).toEqual([false, false, false]);
    });

    it('dọn quá hạn bỏ đơn trong chỉ mục cũ hơn 12 tháng; xoá dữ liệu khách bỏ luôn đơn của khách đó trong chỉ mục', async () => {
      const bot = await mkBot();
      const fb = await mkPage(bot, '1122334455');
      const conv = await mkConv(fb, { psid: '555001' });
      sapo.open = [order(41, { tags: chatTags('555001', '1122334455') }), order(42, { tags: chatTags('555002', '1122334455') })];
      await mod.syncSapoOrders(deps([bot]));
      await db.query("INSERT INTO sapo_social_orders (store, sapo_order_id, page_external_id, psid, name, created_on, status) VALUES ('gymplaza', 40, '1122334455', '555002', 'cũ', now() - interval '13 months', 'closed')");
      const { runRetention } = await import('../../src/worker/retention.js');
      expect((await runRetention()).sapoSocialOrders).toBe(1);
      const { eraseCustomerData } = await import('../../src/inbox/customer-erase.js');
      await eraseCustomerData(conv);
      expect((await socialRows()).map((r) => r.id)).toEqual(['42']);
    });
  });

  describe('điền địa chỉ hội thoại từ hồ sơ khách Sapo theo số điện thoại', () => {
    const profile = (orders: number, addresses: string[]) => ({ id: String(orders), name: 'Lan', orders_count: orders, total_spent_vnd: 0, addresses });
    it('có số, chưa có địa chỉ: lấy địa chỉ mặc định của hồ sơ nhiều đơn nhất; không ghi đè địa chỉ đã có; mỗi hội thoại chỉ tra một lần; gian của bot khác không đụng', async () => {
      const { fillAddressesFromSapo } = await import('../../src/worker/sapo-address-fill.js');
      const bot = await mkBot();
      const page = await mkPage(bot, 'pg-addr');
      const otherPage = await mkPage(await mkBot('Bot khác'), 'pg-addr-2');
      const a = await mkConv(page, { phone: '0901111111' });
      const b = await mkConv(page, { phone: '0902222222' });
      const noProfile = await mkConv(page, { phone: '0903333333' });
      const noPhone = await mkConv(page);
      const outside = await mkConv(otherPage, { phone: '0901111111' });
      await db.query('UPDATE conversations SET has_phone = (customer_phone IS NOT NULL)');
      await db.query("UPDATE conversations SET customer_address='Số 5 Trần Phú, Hà Đông, Hà Nội' WHERE id=$1", [b]);
      const asked: string[] = [];
      const profiles = async (phone: string) => {
        asked.push(phone);
        return phone === '0901111111' ? [profile(1, ['Địa chỉ ít đơn']), profile(7, ['12 Lê Lợi, Bến Nghé, Q1, TP.HCM', 'Địa chỉ phụ'])] : [];
      };
      expect(await fillAddressesFromSapo([{ botIds: [bot], profiles }])).toEqual({ checked: 2, filled: 1 });
      expect(asked.sort()).toEqual(['0901111111', '0903333333']);
      const addr = async (id: number) => (await db.one<{ customer_address: string | null }>('SELECT customer_address FROM conversations WHERE id=$1', [id]))!.customer_address;
      expect(await addr(a)).toBe('12 Lê Lợi, Bến Nghé, Q1, TP.HCM');
      expect(await addr(b)).toBe('Số 5 Trần Phú, Hà Đông, Hà Nội');
      expect(await addr(noProfile)).toBeNull();
      expect(await addr(noPhone)).toBeNull();
      expect(await addr(outside)).toBeNull();
      // Lượt sau: không còn gì để tra, Sapo không bị hỏi lại
      asked.length = 0;
      expect(await fillAddressesFromSapo([{ botIds: [bot], profiles }])).toEqual({ checked: 0, filled: 0 });
      expect(asked).toEqual([]);
    });

    it('Sapo lỗi giữa chừng: ném lỗi, hội thoại đó chưa bị đánh dấu nên lượt sau tra lại', async () => {
      const { fillAddressesFromSapo } = await import('../../src/worker/sapo-address-fill.js');
      const bot = await mkBot();
      const c = await mkConv(await mkPage(bot, 'pg-addr-3'), { phone: '0904444444' });
      await db.query('UPDATE conversations SET has_phone = true WHERE id=$1', [c]);
      await expect(fillAddressesFromSapo([{ botIds: [bot], profiles: async () => { throw new Error('sapo'); } }])).rejects.toThrow('sapo');
      expect((await db.one<{ at: string | null }>('SELECT sapo_addr_checked_at AS at FROM conversations WHERE id=$1', [c]))!.at).toBeNull();
      expect(await fillAddressesFromSapo([{ botIds: [bot], profiles: async () => [profile(2, ['Kho Hà Nội, 1 Giải Phóng'])] }])).toEqual({ checked: 1, filled: 1 });
    });
  });
});
