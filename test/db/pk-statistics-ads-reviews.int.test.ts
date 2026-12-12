// Tab Quảng cáo và Đánh giá trên Postgres thật (bản tạm tự dựng): số liệu quảng cáo từ hộp thư, đồng bộ đánh giá bằng fetch giả.
// Không có `initdb` và `postgres` trên máy thì bỏ qua cả file. Chạy: npm run test:db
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

type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let routes: typeof import('../../src/server/api/pk/statistics.js').pkStatisticsRoutes;

const D = '2026-11-10';
const FROM = `${D}T00:00:00+07:00`;
const TO = '2026-11-11T00:00:00+07:00';
const qs = (pages: number[], extra = ''): string => `page_ids=${pages.join(',')}&from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}${extra}`;

let n = 0;
async function mkUser(name: string, role = 'agent'): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$2,$3) RETURNING id', [`${name}-${++n}`, name, role]))!.id;
}
async function mkPage(code: string): Promise<number> {
  return (await db.one<{ id: number }>(
    "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,$2,'shopee','shopee',$3,$4,true) RETURNING id",
    [`pg-${++n}`, `Gian ${code}`, `acc-${n}`, code],
  ))!.id;
}
async function mkConv(page: number, source: 'inbox' | 'comment', customer: string): Promise<number> {
  return (await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, status) VALUES ($1,$2,$3,$4,$5,'staff') RETURNING id",
    [page, `c-${++n}`, source, customer, `Khách ${customer}`],
  ))!.id;
}
const addMsg = (conv: number, sender: 'customer' | 'bot' | 'staff', at: string, text = 'x', staff: number | null = null) =>
  db.query('INSERT INTO messages (conversation_id, sender, staff_user_id, text, at) VALUES ($1,$2,$3,$4,$5)', [conv, sender, staff, text, `${at.replace(' ', 'T')}:00+07:00`]);

const asUser = (user: AuthUser): Hono<AppEnv> => {
  const app = new Hono<AppEnv>();
  app.onError((e, ctx) => (e instanceof HttpError ? ctx.json({ error: e.message }, e.status) : ctx.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => {
    c.set('user', user);
    await next();
  });
  app.route('/', routes);
  return app;
};
const authUser = (id: number, role: AuthUser['role'], scopes: AuthUser['scopes'] = []): AuthUser => ({ id, username: `u${id}`, display_name: `U${id}`, role, scopes });
const get = async <T>(app: Hono<AppEnv>, p: string): Promise<{ status: number; body: T }> => {
  const r = await app.request(p);
  return { status: r.status, body: (await r.json()) as T };
};


describe.skipIf(!bin)('quảng cáo và đánh giá trên Postgres thật', () => {
  let p1 = 0;
  let p2 = 0;
  let p3 = 0;
  let staff = 0;
  let admin: Hono<AppEnv>;
  let sync: typeof import('../../src/worker/page-reviews.js').syncPageReviews;

  async function mkAdConv(page: number, customer: string, ref: { type?: string; id: string; title?: string; platform?: string } | null, meta: Record<string, unknown> = {}): Promise<number> {
    return (await db.one<{ id: number }>(
      "INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, status, source_ref, meta) VALUES ($1,$2,'inbox',$3,$4,'staff',$5::jsonb,$6::jsonb) RETURNING id",
      [page, `c-${++n}`, customer, `Khách ${customer}`, ref ? JSON.stringify({ type: 'ad', ...ref }) : null, JSON.stringify(meta)],
    ))!.id;
  }
  const fb = (items: unknown[][]): typeof fetch => {
    let i = 0;
    return (async () => {
      const data = items[i] ?? [];
      const more = ++i < items.length;
      return new Response(JSON.stringify({ data, paging: more ? { cursors: { after: `C${i}` }, next: 'https://x' } : { cursors: { after: 'END' } } }), { status: 200 });
    }) as typeof fetch;
  };
  const rv = (iso: string, rec: 'positive' | 'negative', who: string, text: string) => ({ created_time: iso, recommendation_type: rec, review_text: text, reviewer: { name: who } });

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgads-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('020_page_reviews.sql');
    routes = (await import('../../src/server/api/pk/statistics.js')).pkStatisticsRoutes;
    sync = (await import('../../src/worker/page-reviews.js')).syncPageReviews;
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
    await db.query('TRUNCATE users, pages, conversations, messages, labels, conversation_labels, user_scopes, audit_log, channel_credentials, page_reviews, page_review_sync RESTART IDENTITY CASCADE');
    n = 0;
    p1 = await mkPage('SP·GVN');
    p2 = await mkPage('SP·XYZ');
    p3 = await mkPage('SP·SHP');
    // p1, p2 là page Facebook nối app Meta; p3 là gian Shopee (mkPage mặc định)
    await db.query("UPDATE pages SET platform='facebook', channel_kind='meta', external_id=$2 WHERE id=$1", [p1, 'fb1']);
    await db.query("UPDATE pages SET platform='facebook', channel_kind='meta', external_id=$2 WHERE id=$1", [p2, 'fb2']);
    staff = await mkUser('An');
    admin = asUser(authUser(await mkUser('Quản trị', 'admin'), 'admin'));
  });

  it('Quảng cáo: đếm hội thoại, khách mới, SĐT, phản hồi đầu theo giờ làm việc, đã chốt; gom theo ngày, quảng cáo, gian', async () => {
    const chot = (await db.one<{ id: number }>("INSERT INTO labels (name, name_key) VALUES ('Đã chốt đơn','đã chốt đơn') RETURNING id"))!.id;
    await db.query("INSERT INTO labels (name, name_key) VALUES ('Chưa chốt','chưa chốt'), ('Hỏi giá','hỏi giá')");
    // AD1: khách X, mới, có SĐT, đã chốt, trả lời sau 10 phút
    const a1 = await mkAdConv(p1, 'X', { id: 'AD1', title: 'Giảm giá', platform: 'facebook' });
    await addMsg(a1, 'customer', `${D} 09:00`, 'giá bao nhiêu');
    await addMsg(a1, 'staff', `${D} 09:10`, 'dạ', staff);
    await addMsg(a1, 'customer', `${D} 09:20`, 'sdt 0912 345 678');
    await db.query('INSERT INTO conversation_labels (conversation_id, label_id) VALUES ($1,$2)', [a1, chot]);
    // Cùng AD1 nhưng chỉ có meta.ad_id: khách Y, mới, trả lời sau 30 phút, không SĐT
    const a2 = await mkAdConv(p1, 'Y', null, { ad_id: 'AD1' });
    await addMsg(a2, 'customer', `${D} 10:00`);
    await addMsg(a2, 'bot', `${D} 10:05`, 'bot');
    await addMsg(a2, 'staff', `${D} 10:30`, 'dạ', staff);
    // AD2: khách X nhắn lại từ quảng cáo khác (không còn là khách mới), chưa ai trả lời
    const a3 = await mkAdConv(p1, 'X', { id: 'AD2', title: 'Quảng cáo B', platform: 'instagram' });
    await addMsg(a3, 'customer', `${D} 11:00`);
    // AD2: khách Z đã nhắn từ tháng trước ở hội thoại thường
    const old = await mkConv(p1, 'inbox', 'Z');
    await addMsg(old, 'customer', '2026-11-01 10:00', 'hi');
    const a4 = await mkAdConv(p1, 'Z', { id: 'AD2' });
    await addMsg(a4, 'customer', `${D} 12:00`);
    // Ngoài kỳ, ngoài gian, không phải quảng cáo: đều không tính
    const before = await mkAdConv(p1, 'W', { id: 'AD1' });
    await addMsg(before, 'customer', '2026-11-05 10:00');
    await addMsg(before, 'customer', `${D} 13:00`);
    const other = await mkAdConv(p2, 'V', { id: 'AD1' });
    await addMsg(other, 'customer', `${D} 14:00`);
    const organic = await mkConv(p1, 'inbox', 'U');
    await addMsg(organic, 'customer', `${D} 15:00`);

    type Row = { key: string; name: string; platform?: string; conversations: number; newCust: number; phones: number; phoneRate: number | null; avgRespMs: number | null; closed: number; cost: null };
    const r = await get<{ data: { total: Row; byDay: Row[]; byAd: Row[]; byPage: Row[]; closeLabels: string[] }; unsupported: { cost: string } }>(admin, `/ads?${qs([p1])}`);
    expect(r.status).toBe(200);
    const { total, byDay, byAd, byPage, closeLabels } = r.body.data;
    expect(closeLabels).toEqual(['Đã chốt đơn']);
    expect(total).toMatchObject({ conversations: 4, newCust: 2, phones: 1, phoneRate: 0.25, closed: 1, cost: null });
    expect(total.avgRespMs).toBe(20 * 60_000);
    expect(byDay).toHaveLength(1);
    expect(byDay[0]).toMatchObject({ key: D, conversations: 4, newCust: 2 });
    expect(byAd.map((a) => [a.key, a.name, a.conversations, a.newCust, a.phones])).toEqual([['AD1', 'Giảm giá', 2, 2, 1], ['AD2', 'Quảng cáo B', 2, 0, 0]]);
    expect(byAd[0]!.avgRespMs).toBe(20 * 60_000);
    expect(byAd[1]!.avgRespMs).toBeNull();
    expect(byAd[1]!.platform).toMatch(/instagram/);
    expect(byPage).toHaveLength(1);
    expect(byPage[0]).toMatchObject({ name: 'Gian SP·GVN', conversations: 4 });
    expect(r.body.unsupported.cost).toMatch(/chi phí/);

    // Hai gian: cộng cả hai; ngoài kỳ không có gì
    const both = await get<{ data: { total: Row; byPage: Row[] } }>(admin, `/ads?${qs([p1, p2])}`);
    expect(both.body.data.total.conversations).toBe(5);
    expect(both.body.data.byPage).toHaveLength(2);
    const empty = await get<{ data: { total: Row; byAd: Row[] } }>(admin, `/ads?page_ids=${p1}&from=${encodeURIComponent('2026-10-01T00:00:00+07:00')}&to=${encodeURIComponent('2026-10-03T00:00:00+07:00')}`);
    expect(empty.body.data.total).toMatchObject({ conversations: 0, phoneRate: null, avgRespMs: null });
    expect(empty.body.data.byAd).toEqual([]);
  });

  it('Quảng cáo: tin máy trả lời không tính là phản hồi đầu, tới khi có người trả lời', async () => {
    type T = { data: { total: { conversations: number; responded: number; avgRespMs: number | null } } };
    const a = await mkAdConv(p1, 'X', { id: 'AD1' });
    // Tin trang không gửi từ botHub đến sau 4 giây: máy trả lời
    await db.query("INSERT INTO messages (conversation_id, sender, text, at) VALUES ($1,'customer','giá?',$2), ($1,'staff','Shop xin chào',$3)", [a, `${D}T09:00:00+07:00`, `${D}T09:00:04+07:00`]);
    const before = await get<T>(admin, `/ads?${qs([p1])}`);
    expect(before.body.data.total).toMatchObject({ conversations: 1, responded: 0, avgRespMs: null });
    // Tin có cờ tự động của Meta đến sau 5 phút cũng không phải người trả lời
    await db.query("INSERT INTO messages (conversation_id, sender, text, meta, at) VALUES ($1,'staff','Bạn cần gì thêm?',$2,$3)", [a, { auto: 'meta' }, `${D}T09:05:00+07:00`]);
    expect((await get<T>(admin, `/ads?${qs([p1])}`)).body.data.total).toMatchObject({ responded: 0, avgRespMs: null });
    await addMsg(a, 'staff', `${D} 09:15`, 'dạ', staff);
    const after = await get<T>(admin, `/ads?${qs([p1])}`);
    expect(after.body.data.total).toMatchObject({ conversations: 1, responded: 1, avgRespMs: 15 * 60_000 });
  });

  it('Quảng cáo: chưa có thẻ chốt thì closeLabels rỗng và số chốt là 0', async () => {
    const a = await mkAdConv(p1, 'X', { id: 'AD1' });
    await addMsg(a, 'customer', `${D} 09:00`);
    const r = await get<{ data: { total: { closed: number }; closeLabels: string[] } }>(admin, `/ads?${qs([p1])}`);
    expect(r.body.data.closeLabels).toEqual([]);
    expect(r.body.data.total.closed).toBe(0);
  });

  it('Đánh giá: đồng bộ phân trang, không nhân đôi khi đồng bộ lại, thống kê và danh sách; gian không token, gian sàn', async () => {
    const { encrypt } = await import('../../src/lib/crypto.js');
    await db.query("INSERT INTO channel_credentials (kind, account_id, token_enc, info) VALUES ('meta', 'fb1', $1, '{}'::jsonb)", [encrypt('page-token-1')]);
    const items = [
      [rv('2026-11-10T02:00:00+0000', 'positive', 'An', 'Tốt'), rv('2026-11-10T03:00:00+0000', 'negative', 'Bình', 'Giao chậm')],
      [rv('2026-11-10T04:00:00+0000', 'positive', 'Chi', 'Ổn'), rv('2026-11-09T05:00:00+0000', 'positive', 'Dũng', 'Kỳ trước')],
    ];
    const first = await sync({ minGapMs: 0, fetchFn: fb(items) });
    expect(first).toEqual([{ pageId: p1, status: 'ok', fetched: 4 }, { pageId: p2, status: 'no_token', fetched: 0 }]);
    await sync({ pageIds: [p1], minGapMs: 0, fetchFn: fb(items) });
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM page_reviews'))!.n).toBe(4);

    type Fb = { data: { total: { total: number; positive: number; negative: number; recommendRate: number }; prev: { total: number }; byDay: { key: string; total: number }[]; byPage: { name: string; total: number }[]; latest: { reviewer: string; page_name: string; recommendation: string; text: string }[]; sync: { page: number; status: string }[]; unsupported: { id: number; reason: string }[] } };
    const r = await get<Fb>(admin, `/feedback?${qs([p1, p2, p3])}`);
    expect(r.status).toBe(200);
    expect(r.body.data.total).toMatchObject({ total: 3, positive: 2, negative: 1 });
    expect(r.body.data.total.recommendRate).toBeCloseTo(2 / 3);
    expect(r.body.data.prev.total).toBe(1);
    expect(r.body.data.byDay).toEqual([expect.objectContaining({ key: D, total: 3 })]);
    expect(r.body.data.byPage).toEqual([expect.objectContaining({ name: 'Gian SP·GVN', total: 3 })]);
    expect(r.body.data.latest.map((x) => x.reviewer)).toEqual(['Chi', 'Bình', 'An']);
    expect(r.body.data.latest[0]).toMatchObject({ page_name: 'Gian SP·GVN', recommendation: 'positive', text: 'Ổn' });
    expect(r.body.data.sync.map((s) => [s.page, s.status])).toEqual([[p1, 'ok'], [p2, 'no_token']]);
    expect(r.body.data.unsupported).toEqual([expect.objectContaining({ id: p3, reason: 'marketplace' })]);
  });

  it('Đánh giá: page lâu năm có đánh giá cũ hơn hạn giữ dữ liệu thì kỳ xem bằng 0, nhưng trang báo rõ Meta trả về bao nhiêu và đang lưu bao nhiêu', async () => {
    const { encrypt } = await import('../../src/lib/crypto.js');
    await db.query("INSERT INTO channel_credentials (kind, account_id, token_enc, info) VALUES ('meta', 'fb1', $1, '{}'::jsonb)", [encrypt('page-token-1')]);
    // Ba đánh giá từ nhiều năm trước: Meta trả về đủ nhưng đều quá hạn giữ 90 ngày nên không lưu
    await sync({ pageIds: [p1], minGapMs: 0, fetchFn: fb([[rv('2019-03-01T02:00:00+0000', 'positive', 'An', 'Tốt'), rv('2020-06-01T02:00:00+0000', 'positive', 'Bình', 'Ổn'), rv('2021-01-01T02:00:00+0000', 'negative', 'Chi', 'Chậm')]]) });
    const r = await get<{ data: { total: { total: number }; retentionDays: number; sync: { status: string; fetched: number; stored: number }[] } }>(admin, `/feedback?${qs([p1])}`);
    expect(r.body.data.total.total).toBe(0);
    expect(r.body.data.sync[0]).toMatchObject({ status: 'ok', fetched: 3, stored: 0 });
    expect(r.body.data.retentionDays).toBe(90);
  });

  it('Đánh giá mọi thời gian: giữ số đếm của mọi đánh giá Meta trả về, không lưu tên và nội dung của đánh giá quá hạn; lần lỗi sau không xoá số', async () => {
    const { encrypt } = await import('../../src/lib/crypto.js');
    await db.query("INSERT INTO channel_credentials (kind, account_id, token_enc, info) VALUES ('meta', 'fb1', $1, '{}'::jsonb)", [encrypt('page-token-1')]);
    type All = { total: number; positive: number; negative: number; recommendRate: number | null; rated: number; avgRating: number | null; capped: boolean };
    type Fb = { data: { total: { total: number }; allTime: All | null; sync: { status: string; stored: number; allTime: All | null }[] } };
    // Chưa đồng bộ lần nào: chưa có số
    expect((await get<Fb>(admin, `/feedback?${qs([p1])}`)).body.data.allTime).toBeNull();
    // Page lâu năm: 2 đánh giá kiểu chấm sao (5 và 4 sao) từ nhiều năm trước, 2 đề xuất và 1 không đề xuất cũ, 1 đề xuất mới trong hạn giữ
    const star = (iso: string, rating: number, who: string) => ({ created_time: iso, rating, review_text: 'ok', reviewer: { name: who } });
    await sync({
      pageIds: [p1], minGapMs: 0,
      fetchFn: fb([[
        star('2016-03-01T02:00:00+0000', 5, 'An'), star('2017-06-01T02:00:00+0000', 4, 'Bình'),
        rv('2019-03-01T02:00:00+0000', 'positive', 'Chi', 'Tốt'), rv('2020-06-01T02:00:00+0000', 'positive', 'Dũng', 'Ổn'), rv('2021-01-01T02:00:00+0000', 'negative', 'Em', 'Chậm'),
        rv('2026-11-10T02:00:00+0000', 'positive', 'Giang', 'Mới'),
      ]]),
    });
    const r = await get<Fb>(admin, `/feedback?${qs([p1])}`);
    expect(r.body.data.allTime).toMatchObject({ total: 6, positive: 3, negative: 1, rated: 2, avgRating: 4.5, capped: false });
    expect(r.body.data.allTime!.recommendRate).toBeCloseTo(0.75);
    expect(r.body.data.sync[0]).toMatchObject({ stored: 1 }); // chỉ đánh giá còn trong hạn được lưu nguyên văn
    expect(r.body.data.sync[0]!.allTime).toMatchObject({ total: 6 });
    expect(r.body.data.total.total).toBe(1); // kỳ đang xem vẫn chỉ đếm đánh giá trong kỳ
    // Tên và nội dung của đánh giá cũ không nằm trong DB
    expect((await db.query<{ reviewer_name: string }>('SELECT reviewer_name FROM page_reviews ORDER BY 1')).map((x) => x.reviewer_name)).toEqual(['Giang']);
    // Lần sau Meta báo lỗi quyền: số đếm của lần thành công trước vẫn còn
    const denied = (async () => new Response(JSON.stringify({ error: { code: 200, message: 'Permissions error' } }), { status: 403 })) as typeof fetch;
    await sync({ pageIds: [p1], minGapMs: 0, fetchFn: denied });
    const after = await get<Fb>(admin, `/feedback?${qs([p1])}`);
    expect(after.body.data.sync[0]!.status).toBe('no_permission');
    expect(after.body.data.allTime).toMatchObject({ total: 6, positive: 3, negative: 1 });
  });

  it('Đánh giá: lỗi quyền chỉ ghi trạng thái, giữ đánh giá cũ, không ném lỗi', async () => {
    const { encrypt } = await import('../../src/lib/crypto.js');
    await db.query("INSERT INTO channel_credentials (kind, account_id, token_enc, info) VALUES ('meta', 'fb1', $1, '{}'::jsonb)", [encrypt('page-token-1')]);
    await sync({ pageIds: [p1], minGapMs: 0, fetchFn: fb([[rv('2026-11-10T02:00:00+0000', 'positive', 'An', 'Tốt')]]) });
    const denied = (async () => new Response(JSON.stringify({ error: { code: 200, message: 'Permissions error' } }), { status: 403 })) as typeof fetch;
    expect(await sync({ pageIds: [p1], minGapMs: 0, fetchFn: denied })).toEqual([{ pageId: p1, status: 'no_permission', fetched: 0 }]);
    const row = await db.one<{ status: string; detail: string; succeeded_at: Date | null }>('SELECT status, detail, succeeded_at FROM page_review_sync WHERE page_id=$1', [p1]);
    expect(row).toMatchObject({ status: 'no_permission' });
    expect(row!.detail).toMatch(/quyền/);
    expect(row!.succeeded_at).not.toBeNull();
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM page_reviews'))!.n).toBe(1);
    const r = await get<{ data: { total: { total: number }; sync: { status: string }[] } }>(admin, `/feedback?${qs([p1])}`);
    expect(r.body.data.total.total).toBe(1);
    expect(r.body.data.sync[0]!.status).toBe('no_permission');
  });

  it('Làm mới: chỉ gọi lại gian đã quá một phút kể từ lần thử trước; quyền theo phạm vi gian', async () => {
    const post = (app: Hono<AppEnv>, ids: number[]) => app.request('/feedback/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page_ids: ids }) });
    await sync({ pageIds: [p2], minGapMs: 0 }); // không token, không gọi mạng
    expect(await (await post(admin, [p2])).json()).toMatchObject({ synced: 0 });
    await db.query("UPDATE page_review_sync SET attempted_at = now() - interval '2 minutes' WHERE page_id=$1", [p2]);
    expect(await (await post(admin, [p2])).json()).toMatchObject({ synced: 1, results: [{ pageId: p2, status: 'no_token' }] });
    expect((await post(admin, [999])).status).toBe(404);
    // Quản lý chỉ của gian GVN: gian khác ngoài phạm vi là 404; Trưởng nhóm CS không xem Thống kê (403)
    const gvnManager = asUser(authUser(await mkUser('Quản lý GVN', 'lead'), 'lead', [{ role: 'manager', all: false, codes: ['SP·GVN'] }]));
    expect((await post(gvnManager, [p2])).status).toBe(404);
    expect((await get(gvnManager, `/feedback?${qs([p2])}`)).status).toBe(404);
    const lead = asUser(authUser(await mkUser('Trưởng nhóm', 'lead'), 'lead', [{ role: 'lead', all: false, codes: ['SP·GVN'] }]));
    expect((await post(lead, [p1])).status).toBe(403);
  });
});
