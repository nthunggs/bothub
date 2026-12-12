// Gợi ý bán thêm và CTKM sau khi duyệt đơn theo từng bot, chạy trên Postgres thật (bản tạm tự dựng) với Sapo, Lark và Google giả (không gọi mạng):
// chuyển dữ liệu cũ sang bot, nguồn riêng của từng bot (Lark Base, Google Sheets), đồng bộ (dòng lỗi, giữ dữ liệu cũ khi lỗi, không ghi khi không đổi),
// hai bot không lẫn nhau, route gợi ý theo quyền và nền tảng, ghi số liệu, thống kê, gộp dữ liệu cũ hơn 90 ngày. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { UserScope } from '../../src/server/access.js';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { HttpError } from '../../src/server/util.js';
import { PAIR_COLS, PROMO_COLS } from '../../src/lib/upsell/columns.js';
import type { BaseData } from '../../src/lib/upsell/lark-base.js';
import { UpsellSyncError } from '../../src/lib/upsell/lark-base.js';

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

// ---- Sapo giả: cửa hàng "gymplaza" ----
// 9001 Whey (có tồn), 9002 Creatine (tồn 5), 9003 Shaker (hết hàng ở kho 1), 9004 Bình nước (không theo dõi tồn), 9005 Hộp quà (tồn 7)
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const variant = (id: number, productId: number, sku: string, tracked: boolean) => ({ id, product_id: productId, title: 'Default Title', sku, price: `${100000 + id}.0`, inventory_quantity: 9, inventory_management: tracked ? 'bizweb' : '' });
const sapoCalls: string[] = [];
const sapoFetch = (async (url: URL) => {
  const u = new URL(String(url));
  if (u.hostname !== 'gymplaza.mysapo.net') throw new Error('host lạ');
  sapoCalls.push(u.pathname);
  if (u.pathname === '/admin/products.json') {
    const p = (id: number, title: string, sku: string, tracked = true) => ({ id: 500 + id, title, alias: `sp-${id}`, published_on: '2026-01-01T00:00:00Z', variants: [variant(9000 + id, 500 + id, sku, tracked)] });
    return json(200, { products: [p(1, 'Whey Gold', 'WHEY1'), p(2, 'Creatine Pro', 'CRE1'), p(3, 'Shaker Đen', 'SHK1'), p(4, 'Bình Nước', 'BIN1', false), p(5, 'Hộp Quà', 'BOX1')] });
  }
  if (u.pathname === '/admin/inventory_levels.json') {
    const row = (v: number, available: number) => ({ location_id: 1, variant_id: v, available });
    return json(200, { inventory_levels: [row(9001, 10), row(9002, 5), row(9003, 0), row(9005, 7)] });
  }
  return json(404, {});
}) as unknown as typeof fetch;

type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let upsellRoutes: typeof import('../../src/server/api/upsell.js').upsellRoutes;
let settingsRoutes: typeof import('../../src/server/api/upsell-settings.js').upsellSettingsRoutes;
let statsRoutes: typeof import('../../src/server/api/pk/statistics.js').pkStatisticsRoutes;
let sync: typeof import('../../src/lib/upsell/sync.js');
let events: typeof import('../../src/lib/upsell/events.js');
let tick: typeof import('../../src/worker/upsell-sync.js').upsellSyncTick;
let clearCaches: () => void;
let n = 0;

function as(id: number, role: AuthUser['role'], scopes: UserScope[], opts: { read?: () => Promise<BaseData> } = {}) {
  const user: AuthUser = { id, username: 'u', display_name: 'U', role, scopes };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/pk/conversation', upsellRoutes({ fetchFn: sapoFetch }));
  app.route('/upsell-settings', settingsRoutes({ fetchFn: sapoFetch, read: opts.read, known: undefined }));
  app.route('/stats', statsRoutes);
  return {
    json: async (method: string, url: string, body?: unknown) => {
      const r = await app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- phản hồi JSON của bài kiểm
    },
  };
}

const P = PAIR_COLS;
const C = PROMO_COLS;
const day = (offset: number): number => Date.parse(`2026-12-01T00:00:00+07:00`) + offset * 86_400_000;

describe.skipIf(!bin)('gợi ý bán thêm và CTKM', () => {
  const world: Record<string, { page: number; conv: number; bot: number }> = {};
  /** Bot chính (nối Sapo) của mọi gian trong bài kiểm, trừ gian "nosapo" có bot riêng chưa nối Sapo */
  let mainBot = 0;
  let admin: ReturnType<typeof as>;
  let agent: ReturnType<typeof as>;
  let manager: ReturnType<typeof as>;
  let outsider: ReturnType<typeof as>;
  let agentId = 0;
  let managerId = 0;
  let adminId = 0;

  async function ensureMainBot(): Promise<number> {
    if (!mainBot) {
      const { encrypt } = await import('../../src/lib/crypto.js');
      mainBot = Number((await db.one<{ id: number }>(
        'INSERT INTO bots (name, brand, price_source, price_config_enc) VALUES ($1,$1,$2,$3) RETURNING id',
        ['Bot Gymplaza', 'sapo', encrypt(JSON.stringify({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' }))],
      ))!.id);
    }
    return mainBot;
  }

  async function mkWorld(key: string, o: { channel: string; platform: string; code: string; store?: boolean; ext: string; bot?: number }): Promise<void> {
    const bot = o.store === false
      ? Number((await db.one<{ id: number }>("INSERT INTO bots (name, brand, price_source) VALUES ($1,$1,'none') RETURNING id", [`Bot ${key}`]))!.id)
      : (o.bot ?? (await ensureMainBot()));
    const page = (await db.one<{ id: number }>(
      "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled, bot_id) VALUES ($1,$2,$3,$4,$5,$6,true,$7) RETURNING id",
      [`pg-${++n}`, `Gian ${key}`, o.platform, o.channel, `acc-${n}`, o.code, bot],
    ))!.id;
    const conv = (await db.one<{ id: number }>(
      "INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at, last_customer_at) VALUES ($1,$2,'inbox','Lan','staff', now(), now()) RETURNING id",
      [page, o.ext],
    ))!.id;
    world[key] = { page: Number(page), conv: Number(conv), bot: Number(bot) };
  }

  /** Đơn đã duyệt của hội thoại, duyệt cách đây `ago` (khoảng thời gian SQL), kho 1 */
  async function approved(key: string, variants: string[], ago = '1 hour', status = 'approved'): Promise<number> {
    const w = world[key]!;
    const d = (await db.one<{ id: number }>(
      `INSERT INTO draft_orders (conversation_id, page_id, status, idempotency_key, location_id, approved_at, approved_by, customer_phone)
       VALUES ($1,$2,$3,$4,1, now() - $5::interval, $6, '0901234567') RETURNING id`,
      [w.conv, w.page, status, `k-${++n}`, ago, agentId],
    ))!.id;
    for (const v of variants) await db.query("INSERT INTO draft_order_lines (draft_order_id, variant_id, title, price_vnd, qty) VALUES ($1,$2,$3,100000,1)", [d, v, `SP ${v}`]);
    return Number(d);
  }
  const pairRow = (trigger: string, suggest: string, kind: string, priority: number, enabled = true, bot = mainBot) =>
    db.query("INSERT INTO upsell_pairs (bot_id, trigger_variant_id, suggest_variant_id, kind, pitch, priority, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7)", [bot, trigger, suggest, kind, `Mời ${suggest}`, priority, enabled]);
  const promoRow = (o: { name?: string; from?: string; to?: string; channels?: string[]; stores?: string[]; variants?: string[]; enabled?: boolean; bot?: number } = {}) =>
    db.query(
      "INSERT INTO upsell_promos (bot_id, name, pitch, offer, variant_ids, date_from, date_to, channels, stores, enabled) VALUES ($1,$2,'Đang giảm giá','Giảm 10%',$3,$4,$5,$6,$7,$8)",
      [o.bot ?? mainBot, o.name ?? 'Xả kho', o.variants ?? [], o.from ?? '2020-01-01', o.to ?? '2999-12-31', o.channels ?? ['facebook', 'instagram', 'zalo'], o.stores ?? [], o.enabled ?? true],
    );
  const upsell = (who: ReturnType<typeof as>, key: string) => who.json('GET', `/pk/conversation/conversations/${world[key]!.conv}/upsell`);

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgups-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('071_upsell_per_bot.sql');
    expect(await migrate()).not.toContain('071_upsell_per_bot.sql');
    upsellRoutes = (await import('../../src/server/api/upsell.js')).upsellRoutes;
    settingsRoutes = (await import('../../src/server/api/upsell-settings.js')).upsellSettingsRoutes;
    statsRoutes = (await import('../../src/server/api/pk/statistics.js')).pkStatisticsRoutes;
    sync = await import('../../src/lib/upsell/sync.js');
    events = await import('../../src/lib/upsell/events.js');
    tick = (await import('../../src/worker/upsell-sync.js')).upsellSyncTick;
    const { clearSapoCache } = await import('../../src/lib/sapo/client.js');
    const { stockMaps } = await import('../../src/lib/sapo/stock-map.js');
    clearCaches = () => { clearSapoCache(); stockMaps.clear(); };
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
    await db.query('TRUNCATE users, pages, bots, conversations, messages, audit_log, settings, sapo_connections, bot_upsell_sources, upsell_pairs, upsell_promos, upsell_events, upsell_wins, upsell_daily RESTART IDENTITY CASCADE');
    mainBot = 0;
    clearCaches();
    sapoCalls.length = 0;
    const mk = async (name: string): Promise<number> => Number((await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ($1,$1,'agent') RETURNING id", [name]))!.id);
    const all = (role: UserScope['role']): UserScope[] => [{ role, all: true, codes: [] }];
    agentId = await mk('nhanvien');
    managerId = await mk('quanly');
    adminId = await mk('admin');
    admin = as(adminId, 'admin', all('admin'));
    manager = as(managerId, 'manager', all('manager'));
    agent = as(agentId, 'agent', all('agent'));
    outsider = as(await mk('ngoai'), 'agent', []);
    await mkWorld('fb', { channel: 'meta', platform: 'facebook', code: 'FB·A', ext: 'm:1' });
    await mkWorld('ig', { channel: 'meta', platform: 'instagram', code: 'IG·A', ext: 'm:2' });
    await mkWorld('zalo', { channel: 'zalo', platform: 'zalo_oa', code: 'ZL·A', ext: 'z-1' });
    await mkWorld('zp', { channel: 'zalo', platform: 'zalo_personal', code: 'ZP·A', ext: 'z-2' });
    await mkWorld('shopee', { channel: 'shopee', platform: 'shopee', code: 'SP·A', ext: 's-1' });
    await mkWorld('tiktok', { channel: 'tiktok', platform: 'tiktok_shop', code: 'TT·A', ext: 't-1' });
    await mkWorld('nosapo', { channel: 'meta', platform: 'facebook', code: 'FB·B', store: false, ext: 'm:3' });
  });

  // ---------- Đồng bộ ----------
  const rawOf = (pairs: Record<string, unknown>[], promos: Record<string, unknown>[]): BaseData => ({
    pairs: pairs.map((cells, i) => ({ row: i + 1, cells })),
    promos: promos.map((cells, i) => ({ row: i + 1, cells })),
  });
  const goodPair = { [P.trigger]: 'WHEY1', [P.suggest]: 'CRE1', [P.kind]: 'Upsell', [P.pitch]: 'Lấy thêm creatine nhé', [P.priority]: 1, [P.enabled]: true };
  const goodPromo = { [C.name]: 'Xả kho', [C.pitch]: 'Giảm 10%', [C.from]: day(0), [C.to]: day(30), [C.channels]: ['Facebook'], [C.enabled]: true };
  const LINK = 'https://example.sg.larksuite.com/base/BaseTokenMauChoTest00000001?table=tblx';
  const store = async (bot?: number): Promise<{ pairs: unknown[]; promos: unknown[] }> => ({
    pairs: await db.query(`SELECT trigger_variant_id, suggest_variant_id, kind, priority, enabled FROM upsell_pairs ${bot ? `WHERE bot_id=${Number(bot)}` : ''} ORDER BY id`),
    promos: await db.query(`SELECT name, date_from::text AS date_from, date_to::text AS date_to, channels, variant_ids, stores, enabled FROM upsell_promos ${bot ? `WHERE bot_id=${Number(bot)}` : ''} ORDER BY id`),
  });
  const seedSource = (bot: number, kind: 'lark_base' | 'google_sheets' = 'lark_base', id = 'BaseTokenMauChoTest00000001') =>
    db.query(
      'INSERT INTO bot_upsell_sources (bot_id, kind, url, source_id) VALUES ($1,$2,$3,$4) ON CONFLICT (bot_id) DO NOTHING',
      [bot, kind, kind === 'lark_base' ? `https://example.sg.larksuite.com/base/${id}` : `https://docs.google.com/spreadsheets/d/${id}`, id],
    );
  const urlOf = (bot: number): string => `/upsell-settings/bots/${bot}`;
  /** Bot thứ hai (nguồn riêng) có gian Facebook riêng; world "fb2" */
  async function secondBot(): Promise<number> {
    const { encrypt } = await import('../../src/lib/crypto.js');
    const bot = Number((await db.one<{ id: number }>(
      "INSERT INTO bots (name, brand, price_source, price_config_enc) VALUES ('Bot Hai','Hai','sapo',$1) RETURNING id",
      [encrypt(JSON.stringify({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' }))],
    ))!.id);
    await mkWorld('fb2', { channel: 'meta', platform: 'facebook', code: 'FB·C', ext: 'm:9', bot });
    return bot;
  }

  it('cài đặt chỉ Quản trị; link sai bị từ chối; dán link thì đồng bộ ngay, chỉ dòng hợp lệ được lưu và gắn đúng bot, dòng lỗi hiện lý do', async () => {
    const data = rawOf(
      [goodPair, { ...goodPair, [P.suggest]: 'MA-LA' }, { ...goodPair, [P.trigger]: 'CRE1', [P.suggest]: 'BIN1', [P.kind]: 'Cross-sell', [P.enabled]: false }, { ...goodPair }],
      [goodPromo, { ...goodPromo, [C.name]: 'Hết ngày', [C.to]: day(-5), [C.from]: day(3) }, { ...goodPromo, [C.name]: 'Kênh lạ', [C.channels]: ['Lazada'] }, { ...goodPromo, [C.name]: 'Shopee', [C.channels]: ['Shopee', 'TikTok Shop'] }],
    );
    const a = as(adminId, 'admin', [{ role: 'admin', all: true, codes: [] }], { read: async () => data });
    const u = urlOf(mainBot);
    expect((await agent.json('GET', u)).status).toBe(403);
    expect((await manager.json('PUT', `${u}/link`, { url: LINK })).status).toBe(403);
    expect((await agent.json('GET', '/upsell-settings/summary')).status).toBe(403);
    expect((await a.json('GET', '/upsell-settings/bots/9999')).status).toBe(404);
    expect((await a.json('PUT', `${u}/link`, { url: 'https://evil.example.com/base/BaseTokenMauChoTest00000001' })).status).toBe(400);
    expect((await a.json('PUT', `${u}/link`, { url: 'http://127.0.0.1:3410/spreadsheets/d/SheetIdMauChoTest000000000000000000000000000' })).status).toBe(400);
    expect((await a.json('POST', `${u}/sync`)).status).toBe(400);

    const put = await a.json('PUT', `${u}/link`, { url: LINK });
    expect(put.status).toBe(200);
    expect(put.body.link).toBe('https://example.sg.larksuite.com/base/BaseTokenMauChoTest00000001');
    expect(put.body.kind).toBe('lark_base');
    expect(put.body.template.sheets.map((x: { name: string }) => x.name)).toEqual(['Gợi ý bán thêm', 'CTKM', 'Hướng dẫn']);
    const st = put.body.state;
    expect(st).toMatchObject({ ok: true, error: null, pairs: { rows: 4, valid: 2, enabled: 1 }, promos: { rows: 4, valid: 2, enabled: 2 } });
    expect(st.at).toEqual(expect.any(String));
    expect(st.errors.map((e: { table: string; row: number }) => `${e.table}#${e.row}`)).toEqual(['Gợi ý bán thêm#2', 'Gợi ý bán thêm#4', 'CTKM#2', 'CTKM#3']);
    expect(st.errors[0].reasons[0]).toContain('không có trong dữ liệu sản phẩm botHub biết');
    expect(st.errors[1].reasons[0]).toContain('trùng cặp sản phẩm với dòng 1');
    expect(st.errors[2].reasons).toEqual(['ngày kết thúc trước ngày bắt đầu']);
    expect(st.errors[3].reasons[0]).toContain('kênh “Lazada” không hợp lệ');
    // Chỉ dòng hợp lệ nằm trong DB, gắn đúng bot; ngày CTKM theo ngày của Base; nhãn Shopee, TikTok Shop được nhận
    const s = await store();
    expect(s.pairs).toEqual([
      { trigger_variant_id: '9001', suggest_variant_id: '9002', kind: 'upsell', priority: 1, enabled: true },
      { trigger_variant_id: '9002', suggest_variant_id: '9004', kind: 'cross_sell', priority: 1, enabled: false },
    ]);
    expect(s.promos).toEqual([
      { name: 'Xả kho', date_from: '2026-12-01', date_to: '2026-12-31', channels: ['facebook'], variant_ids: [], stores: [], enabled: true },
      { name: 'Shopee', date_from: '2026-12-01', date_to: '2026-12-31', channels: ['shopee', 'tiktok_shop'], variant_ids: [], stores: [], enabled: true },
    ]);
    expect(await db.query('SELECT DISTINCT bot_id::int AS b FROM (SELECT bot_id FROM upsell_pairs UNION ALL SELECT bot_id FROM upsell_promos) x')).toEqual([{ b: mainBot }]);
    expect((await a.json('GET', u)).body.lark_ready).toEqual(expect.any(Boolean));
    expect(await db.query("SELECT entity, entity_id FROM audit_log WHERE action='UPSELL_LINK_SET'")).toEqual([{ entity: 'bot', entity_id: String(mainBot) }]);
  });

  it('chuyển dữ liệu cũ sang bot nhiều gian Facebook, Instagram, Zalo nhất; không xoá gì; chạy lại không đổi', async () => {
    const { readFileSync } = await import('node:fs');
    const migration = readFileSync(path.resolve('db/migrations/071_upsell_per_bot.sql'), 'utf8');
    const bot = async (name: string): Promise<number> => Number((await db.one<{ id: number }>("INSERT INTO bots (name, brand) VALUES ($1,$1) RETURNING id", [name]))!.id);
    let seq = 0;
    const gianOf = async (b: number, count: number, platform = 'facebook'): Promise<void> => {
      for (let i = 0; i < count; i++) await db.query("INSERT INTO pages (pancake_page_id, name, platform, page_token_enc, bot_id) VALUES ($1,$2,$3,'x',$4)", [`mg-${++seq}`, `G${seq}`, platform, b]);
    };
    const seedOld = async (): Promise<void> => {
      await db.query('TRUNCATE upsell_pairs, upsell_promos, bot_upsell_sources, settings RESTART IDENTITY');
      await db.query("INSERT INTO upsell_pairs (trigger_variant_id, suggest_variant_id, kind, pitch, priority, enabled) VALUES ('1','2','upsell','m',1,true),('1','3','cross_sell','m',2,false)");
      await db.query("INSERT INTO upsell_promos (name, pitch, offer, variant_ids, date_from, date_to, channels, stores, bot_ids, enabled) VALUES ('Cũ','p','o','{}','2026-01-01','2026-12-31','{facebook,instagram,zalo}','{}','{1}',false)");
      await db.query("INSERT INTO settings (key, value) VALUES ('upsell_base', $1), ('upsell_sync', $2)", [
        JSON.stringify({ url: 'https://example.sg.larksuite.com/base/BaseTokenMauChoTest00000001', appToken: 'BaseTokenMauChoTest00000001' }),
        JSON.stringify({ ok: true, okAt: '2026-12-11T10:00:00.000Z', at: '2026-12-11T10:00:00.000Z', rawHash: 'abc', dataHash: 'def', catalogAt: 1, pairs: { rows: 2, valid: 2, enabled: 1 }, promos: { rows: 1, valid: 1, enabled: 0, withBot: 0 }, errors: [], errorsTruncated: false, botColumn: true }),
      ]);
    };
    await db.query('TRUNCATE bots, pages RESTART IDENTITY CASCADE');
    const small = await bot('Bot ít gian');
    const main = await bot('Bot nhiều gian');
    const shopee = await bot('Bot Shopee');
    await gianOf(small, 1);
    await gianOf(main, 3);
    await gianOf(shopee, 5, 'shopee');

    await seedOld();
    await db.query(migration);
    expect(await db.query('SELECT DISTINCT bot_id::int AS b FROM upsell_pairs')).toEqual([{ b: main }]);
    expect(await db.query('SELECT bot_id::int AS b, bot_ids FROM upsell_promos')).toEqual([{ b: main, bot_ids: [1] }]);
    const src = await db.query('SELECT bot_id::int AS b, kind, url, source_id, state FROM bot_upsell_sources');
    expect(src).toHaveLength(1);
    expect(src[0]).toMatchObject({ b: main, kind: 'lark_base', url: 'https://example.sg.larksuite.com/base/BaseTokenMauChoTest00000001', source_id: 'BaseTokenMauChoTest00000001' });
    // Giữ kết quả đồng bộ cũ nhưng bỏ mã băm để lượt đầu tiên kiểm lại và ghi theo quy ước mới
    expect(src[0]!.state).toMatchObject({ ok: true, pairs: { valid: 2 } });
    expect(src[0]!.state).not.toHaveProperty('rawHash');
    expect(src[0]!.state).not.toHaveProperty('dataHash');
    // Khoá cũ để nguyên, không dòng nào bị xoá
    expect(await db.query("SELECT key FROM settings WHERE key IN ('upsell_base','upsell_sync') ORDER BY key")).toEqual([{ key: 'upsell_base' }, { key: 'upsell_sync' }]);
    expect(await db.query('SELECT count(*)::int AS n FROM upsell_pairs')).toEqual([{ n: 2 }]);
    // Chạy lại không đổi (bot khác không có nguồn)
    await db.query(migration);
    expect(await db.query('SELECT count(*)::int AS n FROM bot_upsell_sources')).toEqual([{ n: 1 }]);

    // Gian Shopee không tính: bot Shopee có nhiều gian hơn vẫn không được chọn. Dữ liệu đã có bot thì không bị gán lại
    await db.query(migration);
    expect(await db.query('SELECT DISTINCT bot_id::int AS b FROM upsell_pairs')).toEqual([{ b: main }]);

    // Chưa có link thì chỉ gán dữ liệu, không tạo nguồn; chưa có bot nào thì giữ nguyên
    await seedOld();
    await db.query("DELETE FROM settings WHERE key='upsell_base'");
    await db.query(migration);
    expect(await db.query('SELECT count(*)::int AS n FROM bot_upsell_sources')).toEqual([{ n: 0 }]);
    await seedOld();
    await db.query('TRUNCATE bots, pages RESTART IDENTITY CASCADE');
    await seedOld();
    await db.query(migration);
    expect(await db.query('SELECT bot_id FROM upsell_pairs')).toEqual([{ bot_id: null }, { bot_id: null }]);
  });

  it('cài đặt hiện phần đang áp dụng của riêng bot: số cặp đang bật, CTKM đang bật còn hạn hôm nay (giờ Việt Nam), số chưa tới ngày và đã hết hạn', async () => {
    const u = urlOf(mainBot);
    const empty = (await admin.json('GET', u)).body;
    expect(empty).toMatchObject({ link: null, kind: null, no_permission: false });
    expect(empty.applied).toEqual({ pairs_enabled: 0, promos_live: [], promos_live_count: 0, promos_upcoming: 0, promos_expired: 0 });

    const other = await secondBot();
    await pairRow('9001', '9002', 'upsell', 1);
    await pairRow('9001', '9004', 'cross_sell', 2);
    await pairRow('9002', '9005', 'cross_sell', 1, false);
    await pairRow('9001', '9002', 'upsell', 1, true, other); // cùng cặp ở bot khác: không tính vào bot này
    await promoRow({ name: 'Hết cuối tháng', to: '2999-12-31', channels: ['facebook', 'zalo'] });
    await promoRow({ name: 'Sắp hết', to: '2999-01-01', channels: ['instagram'] });
    await promoRow({ name: 'Chưa tới ngày', from: '2998-01-01' });
    await promoRow({ name: 'Đã hết hạn', to: '2021-01-01' });
    await promoRow({ name: 'Đang tắt', enabled: false });
    await promoRow({ name: 'Của bot khác', bot: other });
    const v = (await admin.json('GET', u)).body;
    expect(v.applied).toEqual({
      pairs_enabled: 2,
      // Sắp hết hạn đứng trước
      promos_live: [{ name: 'Sắp hết', date_to: '2999-01-01', channels: ['instagram'] }, { name: 'Hết cuối tháng', date_to: '2999-12-31', channels: ['facebook', 'zalo'] }],
      promos_live_count: 2, promos_upcoming: 1, promos_expired: 1,
    });
    expect((await admin.json('GET', urlOf(other))).body.applied).toMatchObject({ pairs_enabled: 1, promos_live_count: 1 });

    // Thiếu quyền đọc nguồn: cài đặt báo riêng để giao diện hiện cách chia sẻ
    await seedSource(mainBot);
    const denied = as(adminId, 'admin', [{ role: 'admin', all: true, codes: [] }], { read: async () => { throw new UpsellSyncError('no_permission', 'botHub chưa được cấp quyền đọc Base này'); } });
    const after = (await denied.json('POST', `${u}/sync`)).body;
    expect(after.no_permission).toBe(true);
    expect(after.state).toMatchObject({ ok: false, errorKind: 'no_permission' });
    expect(after.applied.pairs_enabled).toBe(2);

    // Tóm tắt cho danh sách bot: mỗi bot một dòng
    const sum = (await admin.json('GET', '/upsell-settings/summary')).body.bots;
    expect(sum[String(mainBot)]).toMatchObject({ kind: 'lark_base', ok: false, synced: false, pairs_enabled: 2, promos_enabled: 3 });
    expect(sum[String(other)]).toMatchObject({ kind: null, pairs_enabled: 1, promos_enabled: 1 });
  });

  it('hai bot hai nguồn không lẫn nhau: đồng bộ, gợi ý của nhân viên, ghi nhận doanh số và CTKM của bot báo giá; lỗi bot này không chặn bot kia', async () => {
    const other = await secondBot();
    await seedSource(mainBot);
    await seedSource(other, 'google_sheets', '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
    const forever = Date.parse('2999-12-31T00:00:00+07:00');
    const dataA = rawOf([goodPair], [{ ...goodPromo, [C.name]: 'CTKM A', [C.to]: forever, [C.products]: 'CRE1', [C.channels]: [] }]);
    const dataB = rawOf([{ ...goodPair, [P.trigger]: 'CRE1', [P.suggest]: 'BIN1', [P.pitch]: 'Lấy thêm bình nhé' }], [{ ...goodPromo, [C.name]: 'CTKM B', [C.to]: forever, [C.products]: 'CRE1', [C.channels]: ['Facebook'] }]);
    const now = () => Date.parse('2026-12-09T10:00:00+07:00');
    const reads: Record<string, BaseData> = { [String(mainBot)]: dataA, [String(other)]: dataB };
    const deps = { read: async (s: { botId: number }) => reads[String(s.botId)] ?? Promise.reject(new UpsellSyncError('lark', 'nguồn tạm hỏng')), fetchFn: sapoFetch, now };

    const results = await tick(deps);
    expect([...results.keys()]).toEqual([mainBot, other]);
    expect(results.get(mainBot)).toMatchObject({ ok: true, pairs: { valid: 1 }, promos: { valid: 1 } });
    expect(results.get(other)).toMatchObject({ ok: true, pairs: { valid: 1 }, promos: { valid: 1 } });
    expect((await store(mainBot)).pairs).toEqual([{ trigger_variant_id: '9001', suggest_variant_id: '9002', kind: 'upsell', priority: 1, enabled: true }]);
    expect((await store(other)).pairs).toEqual([{ trigger_variant_id: '9002', suggest_variant_id: '9004', kind: 'upsell', priority: 1, enabled: true }]);
    // Cùng một cặp được phép nằm ở hai bot (khoá duy nhất theo bot)
    reads[String(other)] = rawOf([goodPair], [goodPromo]);
    expect((await sync.syncUpsell(other, { force: true }, deps)).ok).toBe(true);
    expect(await db.query('SELECT bot_id::int AS b FROM upsell_pairs WHERE trigger_variant_id=\'9001\' ORDER BY bot_id')).toEqual([{ b: mainBot }, { b: other }]);
    reads[String(other)] = dataB;
    expect((await sync.syncUpsell(other, { force: true }, deps)).ok).toBe(true);

    // Thẻ gợi ý của nhân viên: mỗi gian thấy dữ liệu của bot mình
    const o1 = await approved('fb', ['9001']);
    const o2a = await approved('fb2', ['9001']);
    const o2 = await approved('fb2', ['9002'], '30 minutes');
    const a1 = (await upsell(agent, 'fb')).body;
    expect(a1.items.map((i: { variant_id: string }) => i.variant_id)).toEqual(['9002']);
    expect(a1.promo.name).toBe('CTKM A');
    // Gian của bot hai: đơn gần nhất có 9002, nên chỉ có cặp của bot hai (9002 → 9004); cặp 9001 → 9002 của bot chính không lọt sang
    const b1 = (await upsell(agent, 'fb2')).body;
    expect(b1.items.map((i: { variant_id: string }) => i.variant_id)).toEqual(['9004']);
    expect(b1.promo.name).toBe('CTKM B');

    // Ghi nhận doanh số: lần bấm chỉ hợp lệ với gợi ý của bot sở hữu gian
    expect((await evt(agent, 'fb', { draft_order_id: o1, kind: 'insert', variant_id: '9002' })).body.recorded).toBe(true);
    expect((await evt(agent, 'fb', { draft_order_id: o1, kind: 'insert', variant_id: '9004' })).status).toBe(404);
    expect((await evt(agent, 'fb', { draft_order_id: o1, kind: 'insert', promo_name: 'CTKM B' })).status).toBe(404);
    expect((await evt(agent, 'fb2', { draft_order_id: o2, kind: 'insert', variant_id: '9004' })).body.recorded).toBe(true);
    expect((await evt(agent, 'fb2', { draft_order_id: o2a, kind: 'insert', variant_id: '9002' })).status).toBe(404);
    expect((await evt(agent, 'fb2', { draft_order_id: o2, kind: 'insert', promo_name: 'CTKM A' })).status).toBe(404);
    expect((await evt(agent, 'fb2', { draft_order_id: o2, kind: 'insert', promo_name: 'CTKM B' })).body.recorded).toBe(true);

    // CTKM của bot báo giá: mỗi bot chỉ thấy CTKM của chính nó
    const { loadPromoRows, clearPromoCache, promosFor } = await import('../../src/inbox/promo-pricing.js');
    clearPromoCache();
    const rows = await loadPromoRows();
    const at = Date.parse('2026-12-09T10:00:00+07:00');
    const gian = (botId: number) => ({ botId, platform: 'facebook', storeNames: ['gymplaza'] });
    expect(promosFor(rows, gian(mainBot), '9002', at).map((r) => r.name)).toEqual(['CTKM A']);
    expect(promosFor(rows, gian(other), '9002', at).map((r) => r.name)).toEqual(['CTKM B']);

    // Lỗi của bot này không chặn bot kia: nguồn của bot chính hỏng, bot hai vẫn đồng bộ được và dữ liệu cũ của cả hai còn nguyên
    const before = await store();
    delete reads[String(mainBot)];
    const mixed = await tick(deps);
    expect(mixed.get(mainBot)).toMatchObject({ ok: false });
    expect(mixed.get(other)).toMatchObject({ ok: true });
    expect(await store()).toEqual(before);
  });

  it('gian chưa gắn bot không có Up AOV: không thẻ, không ghi sự kiện', async () => {
    await pairRow('9001', '9002', 'upsell', 1);
    await promoRow();
    const o = await approved('fb', ['9001']);
    expect((await upsell(agent, 'fb')).body.items).toHaveLength(1);
    await db.query('UPDATE pages SET bot_id = NULL WHERE id = $1', [world.fb!.page]);
    expect((await upsell(agent, 'fb')).body).toEqual({ order_id: null, items: [], promo: null });
    expect((await agent.json('POST', `/pk/conversation/conversations/${world.fb!.conv}/upsell/events`, { draft_order_id: o, kind: 'shown', variant_ids: [] })).status).toBe(400);
    expect(await db.query('SELECT 1 FROM upsell_events')).toEqual([]);
  });

  it('đồng bộ lại khi nguồn không đổi: không ghi lại DB, không gọi Sapo; ép đồng bộ thì kiểm lại; nguồn đổi thì cập nhật', async () => {
    await seedSource(mainBot);
    let data = rawOf([goodPair], [goodPromo]);
    const deps = { read: async () => data, fetchFn: sapoFetch, now: () => Date.parse('2026-12-09T10:00:00+07:00') };
    const first = await sync.syncUpsell(mainBot, {}, deps);
    expect(first).toMatchObject({ ok: true, pairs: { valid: 1 }, promos: { valid: 1 } });
    const ids1 = await db.query('SELECT id FROM upsell_pairs');
    const catalogCalls = sapoCalls.length;
    expect(catalogCalls).toBeGreaterThan(0);

    const second = await sync.syncUpsell(mainBot, {}, { ...deps, now: () => Date.parse('2026-12-09T10:30:00+07:00') });
    expect(second.at).not.toBe(first.at);
    expect(sapoCalls.length).toBe(catalogCalls);
    expect(await db.query('SELECT id FROM upsell_pairs')).toEqual(ids1);

    const forced = await sync.syncUpsell(mainBot, { force: true }, { ...deps, now: () => Date.parse('2026-12-09T10:31:00+07:00') });
    expect(forced.ok).toBe(true);
    expect(await db.query('SELECT id FROM upsell_pairs')).toEqual(ids1); // dữ liệu hợp lệ không đổi nên không ghi lại

    data = rawOf([goodPair, { ...goodPair, [P.trigger]: 'CRE1', [P.suggest]: 'WHEY1' }], [goodPromo]);
    const third = await sync.syncUpsell(mainBot, {}, { ...deps, now: () => Date.parse('2026-12-09T11:00:00+07:00') });
    expect(third.pairs.valid).toBe(2);
    expect((await store()).pairs).toHaveLength(2);
    // Quá 6 giờ thì kiểm lại mã sản phẩm với Sapo dù nguồn không đổi
    clearCaches();
    const before = sapoCalls.length;
    await sync.syncUpsell(mainBot, {}, { ...deps, now: () => Date.parse('2026-12-09T18:00:00+07:00') });
    expect(sapoCalls.length).toBeGreaterThan(before);
  });

  it('nguồn lỗi hoặc thiếu quyền: giữ dữ liệu lần trước, ghi lỗi dễ hiểu; lần sau thành công thì hết lỗi', async () => {
    await seedSource(mainBot);
    const good = rawOf([goodPair], [goodPromo]);
    await sync.syncUpsell(mainBot, {}, { read: async () => good, fetchFn: sapoFetch });
    const before = await store();
    const failed = await sync.syncUpsell(mainBot, { force: true }, { read: async () => { throw new UpsellSyncError('no_permission', 'botHub chưa được cấp quyền đọc Base này'); } });
    expect(failed).toMatchObject({ ok: false, error: 'botHub chưa được cấp quyền đọc Base này', errorKind: 'no_permission', pairs: { valid: 1 }, promos: { valid: 1 } });
    expect(failed.okAt).not.toBeNull();
    expect(await store()).toEqual(before);
    // Lỗi không lường trước không lộ chi tiết kỹ thuật
    const odd = await sync.syncUpsell(mainBot, { force: true }, { read: async () => { throw new Error('ECONNRESET secret-token-xyz'); } });
    expect(odd.error).toBe('Đồng bộ lỗi không rõ nguyên nhân, thử lại sau');
    expect(JSON.stringify(odd)).not.toContain('secret-token-xyz');
    const back = await sync.syncUpsell(mainBot, { force: true }, { read: async () => good, fetchFn: sapoFetch });
    expect(back).toMatchObject({ ok: true, error: null, errorKind: null });
  });

  it('thiếu bảng hoặc cột: báo trong hộp Up AOV, dữ liệu cũ vẫn dùng', async () => {
    await seedSource(mainBot);
    await sync.syncUpsell(mainBot, {}, { read: async () => rawOf([goodPair], []), fetchFn: sapoFetch });
    const r = await sync.syncUpsell(mainBot, { force: true }, { read: async () => { throw new UpsellSyncError('missing_column', 'Bảng “CTKM” thiếu cột: “Từ ngày”'); } });
    expect(r.error).toBe('Bảng “CTKM” thiếu cột: “Từ ngày”');
    expect((await store()).pairs).toHaveLength(1);
  });

  it('chưa nối Sapo thì chưa kiểm được mã: báo lỗi, không lưu gì', async () => {
    await seedSource(mainBot);
    await db.query('TRUNCATE sapo_connections');
    await db.query("UPDATE bots SET price_config_enc = NULL, price_source = 'none'");
    const r = await sync.syncUpsell(mainBot, {}, { read: async () => rawOf([goodPair], []), fetchFn: sapoFetch });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('Chưa nối Sapo');
    expect((await store()).pairs).toHaveLength(0);
  });

  it('nút Đồng bộ ngay: hai lần bấm sát nhau thì lần sau 429; gỡ link chỉ xoá dữ liệu của đúng bot; vòng worker không làm gì khi chưa bot nào có nguồn', async () => {
    expect((await tick()).size).toBe(0);
    const other = await secondBot();
    await pairRow('9001', '9003', 'upsell', 1, true, other);
    await promoRow({ name: 'Của bot hai', bot: other });
    const a = as(adminId, 'admin', [{ role: 'admin', all: true, codes: [] }], { read: async () => rawOf([goodPair], [goodPromo]) });
    const u = urlOf(mainBot);
    expect((await a.json('PUT', `${u}/link`, { url: LINK })).status).toBe(200);
    expect((await a.json('POST', `${u}/sync`)).status).toBe(429);
    expect((await store(mainBot)).pairs).toHaveLength(1);
    expect((await tick({ read: async () => rawOf([goodPair], [goodPromo]), fetchFn: sapoFetch })).get(mainBot)?.ok).toBe(true);
    const gone = await a.json('PUT', `${u}/link`, { url: '' });
    expect(gone.body.link).toBeNull();
    expect(gone.body.state.pairs.valid).toBe(0);
    expect(await store(mainBot)).toEqual({ pairs: [], promos: [] });
    // Dữ liệu của bot khác còn nguyên
    expect((await store(other)).pairs).toHaveLength(1);
    expect((await store(other)).promos).toHaveLength(1);
    expect((await tick()).size).toBe(0);
    expect(await db.query("SELECT action FROM audit_log WHERE action LIKE 'UPSELL%' ORDER BY id")).toEqual([{ action: 'UPSELL_LINK_SET' }, { action: 'UPSELL_LINK_REMOVE' }]);
  });

  it('đổi sang nguồn khác thì dữ liệu của nguồn cũ bị xoá, nguồn mới đồng bộ lại từ đầu; dán lại đúng link cũ thì giữ nguyên', async () => {
    const a = as(adminId, 'admin', [{ role: 'admin', all: true, codes: [] }], { read: async () => rawOf([goodPair], [goodPromo]) });
    const u = urlOf(mainBot);
    await a.json('PUT', `${u}/link`, { url: LINK });
    const ids = await db.query('SELECT id FROM upsell_pairs');
    await a.json('PUT', `${u}/link`, { url: `${LINK}&x=1` });
    expect(await db.query('SELECT id FROM upsell_pairs')).toEqual(ids);
    const b = as(adminId, 'admin', [{ role: 'admin', all: true, codes: [] }], { read: async () => rawOf([], []) });
    const r = await b.json('PUT', `${u}/link`, { url: 'https://docs.google.com/spreadsheets/d/SheetIdMauChoTest000000000000000000000000000/edit' });
    expect(r.body).toMatchObject({ kind: 'google_sheets', link: 'https://docs.google.com/spreadsheets/d/SheetIdMauChoTest000000000000000000000000000' });
    expect(await store()).toEqual({ pairs: [], promos: [] });
  });

  // ---------- Nguồn Google Sheets ----------
  const SHEET_ID = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';
  const cells = (rows: string[][]): string => rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
  const SHEET_PAIRS = cells([Object.values(P), ['WHEY1', 'CRE1', 'Upsell', 'Lấy thêm creatine nhé', '1', 'TRUE'], ['CRE1', 'KHONG-CO', 'Cross-sell', 'x', '', '']]);
  const SHEET_PROMOS = cells([Object.values(C), ['Xả kho', 'Giảm 10%', 'CRE1', 'Giảm 10%', '01/12/2026', '2999-12-31', 'Facebook, Shopee', '', 'x']]);
  /** fetch giả: Google trả CSV theo bảng, mọi địa chỉ khác đi tới Sapo giả; ghi lại các địa chỉ Google đã gọi */
  const routed = (reply: (sheet: string) => Response, seen: string[] = []): typeof fetch =>
    (async (input: unknown, init?: unknown) => {
      const u = new URL(String(input));
      if (u.hostname === 'docs.google.com') {
        seen.push(u.pathname + u.search);
        return reply(u.searchParams.get('sheet') ?? '');
      }
      return (sapoFetch as unknown as (i: unknown, o?: unknown) => Promise<Response>)(input, init);
    }) as unknown as typeof fetch;
  const csvRes = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8' } });

  it('nguồn Google Sheets: dán link thì đồng bộ qua đường xuất CSV, lưu đúng bot; chưa chia sẻ, sai tên trang tính, thiếu cột thì báo bằng lời thường và giữ dữ liệu cũ', async () => {
    const seen: string[] = [];
    let mode: 'ok' | 'private' | 'wrongTab' | 'missingCol' = 'ok';
    const reply = (sheet: string): Response => {
      if (mode === 'private') return new Response('', { status: 302, headers: { location: 'https://accounts.google.com/ServiceLogin' } });
      if (mode === 'wrongTab' && sheet === 'CTKM') return csvRes(SHEET_PAIRS);
      if (mode === 'missingCol' && sheet === 'CTKM') return csvRes(cells([Object.values(C).filter((c) => c !== 'Kênh'), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']]));
      return csvRes(sheet === 'CTKM' ? SHEET_PROMOS : SHEET_PAIRS);
    };
    // Mỗi lần gọi dựng route mới (mỗi route nhớ lần bấm gần nhất để chặn hai lần bấm sát nhau)
    const call = async (method: string, url: string, body?: unknown) => {
      const app = new Hono<AppEnv>();
      app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
      app.use('*', async (c, next) => (c.set('user', { id: adminId, username: 'a', display_name: 'A', role: 'admin', scopes: [{ role: 'admin', all: true, codes: [] }] }), next()));
      app.route('/upsell-settings', settingsRoutes({ fetchFn: routed(reply, seen) }));
      const r = await app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- phản hồi JSON của bài kiểm
    };
    const u = urlOf(mainBot);
    const put = await call('PUT', `${u}/link`, { url: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0` });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ kind: 'google_sheets', link: `https://docs.google.com/spreadsheets/d/${SHEET_ID}` });
    expect(put.body.state).toMatchObject({ ok: true, pairs: { rows: 2, valid: 1, enabled: 1 }, promos: { rows: 1, valid: 1, enabled: 1 } });
    expect(put.body.state.errors).toEqual([expect.objectContaining({ table: 'Gợi ý bán thêm', row: 3 })]);
    expect(seen.every((x) => x.startsWith(`/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out%3Acsv`) || x.startsWith(`/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv`))).toBe(true);
    expect((await store(mainBot)).promos).toEqual([{ name: 'Xả kho', date_from: '2026-12-01', date_to: '2999-12-31', channels: ['facebook', 'shopee'], variant_ids: ['9002'], stores: [], enabled: true }]);
    const kept = await store(mainBot);

    mode = 'private';
    clearCaches();
    const priv = await call('POST', `${u}/sync`);
    expect(priv.body.state).toMatchObject({ ok: false, errorKind: 'no_permission' });
    expect(priv.body.state.error).toContain('Bất kỳ ai có đường liên kết');
    expect(priv.body.no_permission).toBe(true);
    expect(await store(mainBot)).toEqual(kept);

    mode = 'wrongTab';
    const tab = await call('POST', `${u}/sync`);
    expect(tab.body.state.error).toContain('chưa có trang tính “CTKM”');
    mode = 'missingCol';
    const col = await call('POST', `${u}/sync`);
    expect(col.body.state.error).toBe('Trang tính “CTKM” thiếu cột: “Kênh”');
    expect(await store(mainBot)).toEqual(kept);
    expect(col.body.no_permission).toBe(false);
  });

  // ---------- Gợi ý theo hội thoại ----------
  it('hội thoại Facebook sau khi duyệt đơn: tối đa 2 gợi ý đúng ưu tiên (bỏ hết hàng), kèm giá và CTKM; đơn bot dựng rồi duyệt cũng vậy', async () => {
    await approved('fb', ['9001']);
    await pairRow('9001', '9003', 'cross_sell', 1); // hết hàng ở kho 1
    await pairRow('9001', '9002', 'upsell', 2);
    await pairRow('9001', '9004', 'cross_sell', 3); // không theo dõi tồn
    await pairRow('9001', '9005', 'upsell', 4); // vượt 2 gợi ý
    await promoRow();
    const r = await upsell(agent, 'fb');
    expect(r.status).toBe(200);
    expect(r.body.items.map((i: { variant_id: string }) => i.variant_id)).toEqual(['9002', '9004']);
    expect(r.body.items[0]).toEqual({ variant_id: '9002', title: 'Creatine Pro', image_url: null, price_vnd: 109002, kind: 'upsell', pitch: 'Mời 9002' });
    expect(r.body.promo).toMatchObject({ name: 'Xả kho', offer: 'Giảm 10%', pitch: 'Đang giảm giá' });
    expect(r.body.order_id).toEqual(expect.any(Number));
    // Mở lại hội thoại (tải lại) vẫn thấy: không phụ thuộc phiên hay lần xem trước
    expect((await upsell(agent, 'fb')).body.items).toHaveLength(2);
  });

  it('sản phẩm đã có trong đơn (hoặc đơn khác gần đây, hoặc đơn đang soạn) không gợi lại', async () => {
    await approved('fb', ['9001', '9002']);
    await approved('fb', ['9004'], '2 days');
    await db.query("INSERT INTO draft_orders (conversation_id, page_id, status, idempotency_key, location_id) VALUES ($1,$2,'draft','k-open',1)", [world.fb!.conv, world.fb!.page]);
    await db.query("INSERT INTO draft_order_lines (draft_order_id, variant_id, title, price_vnd, qty) SELECT id,'9005','SP',1,1 FROM draft_orders WHERE idempotency_key='k-open'");
    await pairRow('9001', '9002', 'upsell', 1);
    await pairRow('9001', '9004', 'cross_sell', 2);
    await pairRow('9001', '9005', 'cross_sell', 3);
    await pairRow('9001', '9003', 'cross_sell', 4);
    const r = await upsell(agent, 'fb');
    // Đơn gần nhất là đơn có 9001, 9002 (cách đây 1 giờ)
    expect(r.body.items).toEqual([]);
    expect(r.body.promo).toBeNull();
    expect(r.body.order_id).toBeNull();
  });

  it('lọc: dòng tắt, CTKM tắt, ngoài ngày, sai kênh, sai cửa hàng; không có gì phù hợp thì không có thẻ', async () => {
    await approved('fb', ['9001']);
    await pairRow('9001', '9002', 'upsell', 1, false);
    await promoRow({ name: 'tắt', enabled: false });
    await promoRow({ name: 'hết hạn', to: '2020-02-02' });
    await promoRow({ name: 'chưa tới', from: '2999-01-01' });
    await promoRow({ name: 'chỉ Zalo', channels: ['zalo'] });
    await promoRow({ name: 'cửa hàng khác', stores: ['cuahangkhac'] });
    await promoRow({ name: 'sản phẩm khác', variants: ['9005'] });
    expect((await upsell(agent, 'fb')).body).toEqual({ order_id: null, items: [], promo: null });
    await promoRow({ name: 'đúng gian', stores: ['gianfb'] });
    expect((await upsell(agent, 'fb')).body.promo.name).toBe('đúng gian');
    await promoRow({ name: 'đúng cửa hàng Sapo', stores: ['gymplaza'], to: '2998-01-01' });
    expect((await upsell(agent, 'fb')).body.promo.name).toBe('đúng cửa hàng Sapo');
    // Zalo: CTKM chỉ Zalo hiện được
    await db.query("DELETE FROM upsell_promos WHERE name <> 'chỉ Zalo'");
    await approved('zalo', ['9001']);
    expect((await upsell(agent, 'zalo')).body.promo.name).toBe('chỉ Zalo');
  });

  it('Instagram, Zalo OA, Zalo cá nhân có gợi ý; Shopee, TikTok không có dù có đơn và dữ liệu', async () => {
    await pairRow('9001', '9002', 'upsell', 1);
    for (const k of ['fb', 'ig', 'zalo', 'zp', 'shopee', 'tiktok']) await approved(k, ['9001']);
    for (const k of ['fb', 'ig', 'zalo', 'zp']) expect((await upsell(agent, k)).body.items.map((i: { variant_id: string }) => i.variant_id)).toEqual(['9002']);
    for (const k of ['shopee', 'tiktok']) expect((await upsell(agent, k)).body).toEqual({ order_id: null, items: [], promo: null });
    // Sự kiện ở kênh sàn bị từ chối
    const o = await db.one<{ id: number }>('SELECT id FROM draft_orders WHERE conversation_id=$1', [world.shopee!.conv]);
    expect((await agent.json('POST', `/pk/conversation/conversations/${world.shopee!.conv}/upsell/events`, { draft_order_id: Number(o!.id), kind: 'shown', variant_ids: [] })).status).toBe(400);
  });

  it('quyền: người ngoài phạm vi gian thì 404; đơn nháp, đơn huỷ, đơn duyệt quá 7 ngày thì không có thẻ', async () => {
    await pairRow('9001', '9002', 'upsell', 1);
    await approved('fb', ['9001']);
    expect((await upsell(outsider, 'fb')).status).toBe(404);
    await approved('ig', ['9001'], '1 hour', 'cancelled');
    await approved('zalo', ['9001'], '8 days');
    for (const k of ['ig', 'zalo']) expect((await upsell(agent, k)).body.items).toEqual([]);
    await approved('zp', ['9001'], '6 days');
    expect((await upsell(agent, 'zp')).body.items).toHaveLength(1);
  });

  it('chỉ có CTKM (không có cặp gợi ý) vẫn hiện thẻ; gian chưa nối Sapo thì không có gợi ý sản phẩm; hội thoại không có Sapo cũng không gọi Sapo', async () => {
    const bot = world.nosapo!.bot;
    await promoRow({ bot });
    await pairRow('9001', '9002', 'upsell', 1, true, bot);
    await approved('nosapo', ['9001']);
    const r = await upsell(agent, 'nosapo');
    expect(r.body.items).toEqual([]);
    expect(r.body.promo.name).toBe('Xả kho');
    expect(sapoCalls).toEqual([]);
  });

  it('không có dữ liệu bán thêm thì không gọi Sapo; có dữ liệu thì chỉ dùng bộ đệm danh mục và tồn, lần hiện thứ hai không gọi Sapo thêm', async () => {
    await approved('fb', ['9001']);
    expect((await upsell(agent, 'fb')).body.order_id).toBeNull();
    expect(sapoCalls).toEqual([]);
    await pairRow('9001', '9002', 'upsell', 1);
    await upsell(agent, 'fb');
    const calls = sapoCalls.length;
    expect(calls).toBeGreaterThan(0);
    await upsell(agent, 'fb');
    await upsell(manager, 'fb');
    expect(sapoCalls.length).toBe(calls);
  });

  // ---------- Số liệu ----------
  const evt = (who: ReturnType<typeof as>, key: string, body: Record<string, unknown>) => who.json('POST', `/pk/conversation/conversations/${world[key]!.conv}/upsell/events`, body);
  const range = () => `from=${encodeURIComponent(new Date(Date.now() - 5 * 86_400_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}`;
  const stats = (who: ReturnType<typeof as>, extra = '', r = range()) => who.json('GET', `/stats/upsell?page_ids=${world.fb!.page},${world.zalo!.page}&${r}${extra}`);

  it('ghi lần hiện (mỗi đơn một lần), lần chèn và lần thêm vào đơn; loại do máy chủ tra từ bảng; mục không có trong bảng, CTKM hết hạn, mã sai bị từ chối', async () => {
    const o = await approved('fb', ['9001']);
    await pairRow('9001', '9002', 'upsell', 1);
    await pairRow('9001', '9004', 'cross_sell', 2);
    await pairRow('9001', '9005', 'cross_sell', 3, false); // dòng tắt
    await pairRow('9009', '9003', 'cross_sell', 1); // điều kiện không có trong đơn
    await promoRow({ name: 'Xả kho', variants: ['9004', '9005'] });
    await promoRow({ name: 'Hết hạn', to: '2020-02-01' });
    const draftOnly = Number((await db.one<{ id: number }>("INSERT INTO draft_orders (conversation_id, page_id, status, idempotency_key) VALUES ($1,$2,'draft','k-d') RETURNING id", [world.zalo!.conv, world.zalo!.page]))!.id);
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'shown', variant_ids: ['9002', '9004'] })).body).toEqual({ ok: true, recorded: true });
    expect((await evt(manager, 'fb', { draft_order_id: o, kind: 'shown', variant_ids: ['9002'] })).body).toEqual({ ok: true, recorded: false });
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'insert', variant_id: '9002' })).body.recorded).toBe(true);
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'insert', variant_id: '9002' })).body.recorded).toBe(true);
    expect((await evt(manager, 'fb', { draft_order_id: o, kind: 'add', variant_id: '9004' })).status).toBe(200);
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'insert', promo_name: 'Xả kho' })).status).toBe(200);
    // Mục không còn dùng được: dòng tắt, dòng của sản phẩm không có trong đơn, CTKM hết hạn, CTKM không có
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'insert', variant_id: '9005' })).status).toBe(404);
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'insert', variant_id: '9003' })).status).toBe(404);
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'insert', promo_name: 'Hết hạn' })).status).toBe(404);
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'insert', promo_name: 'Không có' })).status).toBe(404);
    // Thiếu mục, hoặc "thêm vào đơn" cho CTKM
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'insert' })).status).toBe(400);
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'add', promo_name: 'Xả kho' })).status).toBe(400);
    expect((await evt(agent, 'zalo', { draft_order_id: draftOnly, kind: 'shown', variant_ids: [] })).status).toBe(404);
    expect((await evt(agent, 'fb', { draft_order_id: draftOnly, kind: 'shown', variant_ids: [] })).status).toBe(404);
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'khac', variant_ids: [] })).status).toBe(400);
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'insert', variant_id: 'abc' })).status).toBe(400);
    expect((await evt(agent, 'fb', { draft_order_id: o, kind: 'shown', variant_ids: ['1', '2', '3'] })).status).toBe(400);
    expect((await evt(outsider, 'fb', { draft_order_id: o, kind: 'shown', variant_ids: [] })).status).toBe(404);
    expect(await db.query('SELECT trigger_variant_id AS t FROM upsell_events ORDER BY id')).toEqual([{ t: null }, { t: '9001' }, { t: '9001' }, { t: '9001' }, { t: null }]);
    expect(await db.query('SELECT kind, item, promo_name, variant_ids, user_id::int AS u FROM upsell_events ORDER BY id')).toEqual([
      { kind: 'shown', item: null, promo_name: null, variant_ids: ['9002', '9004'], u: agentId },
      { kind: 'insert', item: 'upsell', promo_name: null, variant_ids: ['9002'], u: agentId },
      { kind: 'insert', item: 'upsell', promo_name: null, variant_ids: ['9002'], u: agentId },
      { kind: 'add', item: 'cross_sell', promo_name: null, variant_ids: ['9004'], u: managerId },
      { kind: 'insert', item: 'promo', promo_name: 'Xả kho', variant_ids: ['9004', '9005'], u: agentId },
    ]);
  });

  const line = (order: number, variant: string, price: number, qty = 1, discount = 0) =>
    db.query('INSERT INTO draft_order_lines (draft_order_id, variant_id, title, price_vnd, qty, discount_vnd) VALUES ($1,$2,$3,$4,$5,$6)', [order, variant, `SP ${variant}`, price, qty, discount]);

  it('thống kê doanh số theo nhân viên: upsell (chỉ phần chênh so với sản phẩm đã đặt), cross-sell, CTKM tách riêng; trừ giảm giá; bỏ đơn huỷ, đơn hội thoại khác, đơn quá 7 ngày; lọc nhân viên', async () => {
    await pairRow('9001', '9002', 'upsell', 1);
    await pairRow('9001', '9004', 'cross_sell', 2);
    await promoRow({ name: 'Xả kho', variants: ['9004', '9005'] });
    const o1 = await approved('fb', ['9001'], '3 days');
    await evt(agent, 'fb', { draft_order_id: o1, kind: 'shown', variant_ids: ['9002', '9004'] });
    await evt(agent, 'fb', { draft_order_id: o1, kind: 'insert', variant_id: '9002' });
    await evt(agent, 'fb', { draft_order_id: o1, kind: 'insert', promo_name: 'Xả kho' });
    await evt(manager, 'fb', { draft_order_id: o1, kind: 'add', variant_id: '9004' });
    await db.query("UPDATE upsell_events SET at = now() - interval '3 days' + interval '1 minute'");
    // Hội thoại Zalo: chèn lời mời cách đây 10 ngày, khách mua sau 9 ngày: quá 7 ngày nên không tính
    const z1 = await approved('zalo', ['9001'], '10 days');
    await evt(manager, 'zalo', { draft_order_id: z1, kind: 'insert', variant_id: '9002' });
    await db.query("UPDATE upsell_events SET at = now() - interval '10 days' + interval '1 minute' WHERE conversation_id = $1", [world.zalo!.conv]);
    await approved('zalo', ['9002'], '1 day');
    // Đơn sau đó của hội thoại Facebook: 9002 (upsell của nhân viên), 9004 (cross-sell của quản lý, dù cũng thuộc CTKM nhân viên giới thiệu),
    // 9005 (CTKM của nhân viên), 9003 (không ai mời). Giảm giá dòng 10.000 đ mỗi hũ 9002, giảm cả đơn 48.000 đ trên 480.000 đ tiền hàng (10%).
    const o2 = await approved('fb', [], '1 day');
    await line(o2, '9002', 100000, 2, 10000);
    await line(o2, '9004', 100000);
    await line(o2, '9005', 100000);
    await line(o2, '9003', 100000);
    await db.query("UPDATE draft_orders SET discount_vnd = 48000, sapo_order_id = '555', sapo_order_name = 'SON555' WHERE id = $1", [o2]);
    // Đơn có sản phẩm đã mời nhưng đã huỷ trên Sapo, và đơn nháp bị huỷ: không tính
    const o3 = await approved('fb', ['9002'], '2 days');
    await db.query("UPDATE draft_orders SET sapo_order_id = '777', sapo_order_name = 'SON777' WHERE id = $1", [o3]);
    await db.query("INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, status, cancelled, matched_by) VALUES ($1, 777, 'SON777', now(), 'cancelled', true, 'phone')", [world.fb!.conv]);
    await approved('fb', ['9002'], '12 hours', 'cancelled');

    const r = await stats(manager);
    expect(r.status).toBe(200);
    expect(r.body.attribution_days).toBe(7);
    expect(r.body.data.total).toEqual({
      shown: 1, inserted: 2, upsell_orders: 1, upsell_vnd: 62000, cross_orders: 1, cross_vnd: 90000, promo_orders: 1, promo_vnd: 90000, orders: 1, total_vnd: 242000,
    });
    // Xếp theo doanh số ghi nhận
    expect(r.body.data.byStaff.map((s: { name: string }) => s.name)).toEqual(['nhanvien', 'quanly']);
    expect(r.body.data.byStaff[0]).toMatchObject({ staff: agentId, shown: 1, inserted: 2, upsell_vnd: 62000, cross_vnd: 0, promo_vnd: 90000, orders: 1, total_vnd: 152000 });
    expect(r.body.data.byStaff[1]).toMatchObject({ staff: managerId, shown: 0, inserted: 0, upsell_vnd: 0, cross_vnd: 90000, cross_orders: 1, promo_vnd: 0, total_vnd: 90000 });
    expect(r.body.data.byDay.reduce((t: number, d: { total_vnd: number }) => t + d.total_vnd, 0)).toBe(242000);
    expect(r.body.wins.map((w: { title: string; item: string; name: string; amount_vnd: number; order_name: string; qty: number }) => [w.title, w.item, w.name, w.amount_vnd, w.order_name, w.qty]).sort()).toEqual([
      ['SP 9002', 'upsell', 'nhanvien', 62000, 'SON555', 2],
      ['SP 9004', 'cross_sell', 'quanly', 90000, 'SON555', 1],
      ['SP 9005', 'promo', 'nhanvien', 90000, 'SON555', 1],
    ]);
    expect(r.body.wins.find((w: { item: string }) => w.item === 'upsell')).toMatchObject({ base_vnd: 100000, source: 'order' });
    expect(r.body.wins_more).toBe(0);
    expect(r.body.staff.map((s: { name: string }) => s.name)).toEqual(['nhanvien', 'quanly']);
    // Đơn đã huỷ trên Sapo vẫn nằm trong bảng đã chốt (4 dòng) nhưng không vào số liệu; xem lại không ghi trùng
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM upsell_wins'))!.n).toBe(4);
    await stats(manager);
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM upsell_wins'))!.n).toBe(4);
    // Lọc nhân viên: số và dòng đối chiếu chỉ còn của người đó, danh sách chọn vẫn đủ
    const f = await stats(manager, `&user_ids=${agentId}`);
    expect(f.body.data.total).toMatchObject({ shown: 1, inserted: 2, total_vnd: 152000, orders: 1 });
    expect(f.body.wins).toHaveLength(2);
    expect(f.body.staff).toHaveLength(2);
    // Chăm sóc khách không xem được Thống kê
    expect((await stats(agent)).status).toBe(403);
    // Khoảng ngày không có gì thì toàn số 0
    const empty = await stats(manager, '', `from=${encodeURIComponent('2020-01-01T00:00:00+07:00')}&to=${encodeURIComponent('2020-01-31T00:00:00+07:00')}`);
    expect(empty.body.data.total).toEqual({ shown: 0, inserted: 0, upsell_orders: 0, upsell_vnd: 0, cross_orders: 0, cross_vnd: 0, promo_orders: 0, promo_vnd: 0, orders: 0, total_vnd: 0 });
    expect(empty.body.data.byStaff).toEqual([]);
    expect(empty.body.wins).toEqual([]);
  });

  it('doanh số tính cho lần bấm gần nhất trước khi đơn duyệt; bấm sau khi đơn đã duyệt không tính; chốt lại không ghi trùng; xoá hội thoại vẫn giữ dòng đã chốt', async () => {
    await pairRow('9001', '9002', 'cross_sell', 1);
    const o1 = await approved('fb', ['9001'], '3 days');
    await evt(agent, 'fb', { draft_order_id: o1, kind: 'insert', variant_id: '9002' });
    await db.query("UPDATE upsell_events SET at = now() - interval '2 days'");
    await evt(manager, 'fb', { draft_order_id: o1, kind: 'insert', variant_id: '9002' });
    await db.query("UPDATE upsell_events SET at = now() - interval '1 day' WHERE user_id = $1", [managerId]);
    const o2 = await approved('fb', ['9002'], '1 hour');
    await evt(agent, 'fb', { draft_order_id: o1, kind: 'insert', variant_id: '9002' }); // sau khi đơn o2 đã duyệt
    expect(await events.settleUpsellWins()).toBe(1);
    expect(await events.settleUpsellWins()).toBe(0);
    expect(await db.query('SELECT user_id::int AS u, item, variant_id, qty, amount_vnd::int AS amount, draft_order_id::int AS o FROM upsell_wins')).toEqual([
      { u: managerId, item: 'cross_sell', variant_id: '9002', qty: 1, amount: 100000, o: o2 },
    ]);
    // Xoá hội thoại (đơn nháp bị xoá theo): dòng đã chốt còn nguyên, chỉ mất liên kết
    await db.query('DELETE FROM conversations WHERE id = $1', [world.fb!.conv]);
    expect(await db.query('SELECT user_id::int AS u, amount_vnd::int AS amount, draft_order_id AS o, conversation_id AS c FROM upsell_wins')).toEqual([{ u: managerId, amount: 100000, o: null, c: null }]);
  });

  it('sản phẩm thêm thẳng vào đơn trên Sapo: tính cho lần bấm trên thẻ của đơn đó; upsell trừ sản phẩm đã đặt; đổi số lượng, bỏ sản phẩm, huỷ đơn thì cập nhật hoặc gỡ', async () => {
    await pairRow('9001', '9002', 'upsell', 1);
    await pairRow('9001', '9004', 'cross_sell', 2);
    const o = await approved('fb', ['9001'], '2 days');
    await db.query("UPDATE draft_orders SET sapo_order_id = '900', sapo_order_name = 'SON900' WHERE id = $1", [o]);
    await evt(agent, 'fb', { draft_order_id: o, kind: 'insert', variant_id: '9004' });
    await evt(agent, 'fb', { draft_order_id: o, kind: 'insert', variant_id: '9002' });
    await db.query("UPDATE upsell_events SET at = now() - interval '1 day'");
    const snap = (items: unknown[], o2: { synced?: string; cancelled?: boolean } = {}) => db.query(
      `INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, status, cancelled, items, matched_by, synced_at)
       VALUES ($1, 900, 'SON900', now() - interval '2 days', 'open', $3, $2::jsonb, 'phone', now() - $4::interval)
       ON CONFLICT (conversation_id, sapo_order_id) DO UPDATE SET items = EXCLUDED.items, cancelled = EXCLUDED.cancelled, synced_at = EXCLUDED.synced_at`,
      [world.fb!.conv, JSON.stringify(items), o2.cancelled ?? false, o2.synced ?? '0 seconds'],
    );
    const wins = () => db.query('SELECT variant_id AS v, item, qty, amount_vnd::int AS amount, base_vnd::int AS base, source, user_id::int AS u FROM upsell_wins ORDER BY variant_id');
    // Bản đơn Sapo kiểu cũ (chưa có mã sản phẩm ở dòng hàng): chưa tính gì
    await snap([{ title: 'SP 9001', qty: 1 }, { title: 'Lạ', qty: 1 }]);
    expect(await events.settleSapoEdits()).toBe(0);
    // Trên Sapo: bỏ 9001, thêm 9002 (upsell), 9004 x2 (cross-sell), 9005 (không ai mời)
    const edited = [
      { title: 'SP 9001', qty: 1, variant_id: '9001', live_qty: 0, net_vnd: 0 },
      { title: 'Whey lớn', qty: 1, variant_id: '9002', live_qty: 1, net_vnd: 250000 },
      { title: 'Creatine', qty: 2, variant_id: '9004', live_qty: 2, net_vnd: 180000 },
      { title: 'Quà', qty: 1, variant_id: '9005', live_qty: 1, net_vnd: 50000 },
    ];
    // Bản đơn đọc TRƯỚC lúc nhân viên bấm thì chưa tính (sản phẩm có sẵn từ trước lời mời)
    await snap(edited, { synced: '36 hours' });
    expect(await events.settleSapoEdits()).toBe(0);
    await snap(edited);
    expect(await events.settleSapoEdits()).toBe(2);
    expect(await wins()).toEqual([
      { v: '9002', item: 'upsell', qty: 1, amount: 150000, base: 100000, source: 'sapo_edit', u: agentId },
      { v: '9004', item: 'cross_sell', qty: 2, amount: 180000, base: 0, source: 'sapo_edit', u: agentId },
    ]);
    expect(await events.settleSapoEdits()).toBe(0);
    // Sản phẩm vốn có trong đơn lúc tạo (9001) không bao giờ bị coi là thêm sau; chốt đơn mới cũng không đụng dòng này
    expect(await events.settleUpsell()).toBe(0);
    const r = await stats(manager);
    expect(r.body.data.total).toMatchObject({ upsell_vnd: 150000, cross_vnd: 180000, orders: 1, total_vnd: 330000 });
    expect(r.body.wins.map((w: { source: string }) => w.source)).toEqual(['sapo_edit', 'sapo_edit']);
    // Khách bỏ whey lớn, creatine còn 1 hũ
    await snap([{ ...edited[1], live_qty: 0, net_vnd: 0 }, { ...edited[2], live_qty: 1, net_vnd: 90000 }]);
    expect(await events.settleSapoEdits()).toBe(1);
    expect(await wins()).toEqual([{ v: '9004', item: 'cross_sell', qty: 1, amount: 90000, base: 0, source: 'sapo_edit', u: agentId }]);
    // Đơn bị huỷ trên Sapo: gỡ hết
    await snap([{ ...edited[2], live_qty: 1, net_vnd: 90000 }], { cancelled: true });
    await events.settleSapoEdits();
    expect(await wins()).toEqual([]);
  });

  it('gộp sự kiện cũ hơn 90 ngày theo ngày: chạy lại không đếm trùng, doanh số đã chốt giữ nguyên, thống kê gộp cả phần đã gộp và phần mới', async () => {
    // Mốc theo đầu ngày Việt Nam để ba sự kiện luôn cùng một ngày, bất kể giờ chạy test
    const old = await approved('fb', ['9001'], '100 days');
    await db.query("INSERT INTO upsell_events (at, kind, page_id, user_id, conversation_id, draft_order_id, variant_ids) VALUES ((date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh' - interval '100 days') + interval '1 hour','shown',$1,$2,$3,$4,'{9002}')", [world.fb!.page, agentId, world.fb!.conv, old]);
    await db.query("INSERT INTO upsell_events (at, kind, item, page_id, user_id, conversation_id, draft_order_id, variant_ids) VALUES ((date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh' - interval '100 days') + interval '2 hour','insert','upsell',$1,$2,$3,$4,'{9002}')", [world.fb!.page, agentId, world.fb!.conv, old]);
    await db.query("INSERT INTO upsell_events (at, kind, item, page_id, user_id, conversation_id, draft_order_id, variant_ids) VALUES ((date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh' - interval '100 days') + interval '3 hour','add','upsell',$1,$2,$3,$4,'{9002}')", [world.fb!.page, agentId, world.fb!.conv, old]);
    // Doanh số của đơn 97 ngày trước đã được chốt từ hồi đó
    await db.query(
      "INSERT INTO upsell_wins (at, page_id, user_id, item, conversation_id, variant_id, title, qty, amount_vnd, event_at) VALUES (now() - interval '97 days',$1,$2,'upsell',$3,'9002','SP 9002',1,100000, now() - interval '100 days')",
      [world.fb!.page, agentId, world.fb!.conv],
    );
    // Một thẻ gần đây không bị gộp
    const recent = await approved('zalo', ['9001'], '2 days');
    await db.query("INSERT INTO upsell_events (at, kind, page_id, user_id, conversation_id, draft_order_id, variant_ids) VALUES (now() - interval '2 days','shown',$1,$2,$3,$4,'{9002}')", [world.zalo!.page, agentId, world.zalo!.conv, recent]);
    expect(await events.rollupUpsellEvents()).toBe(3);
    expect((await db.query('SELECT shown, inserted FROM upsell_daily'))).toEqual([{ shown: 1, inserted: 1 }]);
    expect((await db.query('SELECT 1 FROM upsell_events'))).toHaveLength(1);
    expect(await events.rollupUpsellEvents()).toBe(0);
    expect((await db.query('SELECT shown FROM upsell_daily'))).toEqual([{ shown: 1 }]);
    expect((await db.query('SELECT 1 FROM upsell_wins'))).toHaveLength(1);
    // Thống kê một kỳ dài cả cũ lẫn mới
    const wide = `from=${encodeURIComponent(new Date(Date.now() - 120 * 86_400_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}`;
    const r = await stats(manager, '', wide);
    expect(r.body.data.total).toMatchObject({ shown: 2, inserted: 1, upsell_orders: 1, upsell_vnd: 100000, orders: 1, total_vnd: 100000 });
    // Việc dọn dữ liệu hằng giờ của worker gọi hàm gộp
    const { runRetention } = await import('../../src/worker/retention.js');
    expect((await runRetention()).upsellEventsRolledUp).toBe(0);
  });
});
