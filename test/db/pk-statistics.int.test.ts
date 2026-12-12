// Thống kê kiểu Pancake trên Postgres thật (bản tạm tự dựng): dựng tin, hội thoại, thẻ rồi so từng chỉ số; quyền; sao lưu; tốc độ.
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
/**
 * Tin mẫu được chèn với giờ gửi trong quá khứ, còn giờ lưu là lúc chạy bài kiểm. Mặc định coi chúng là tin botHub nhận trực tiếp
 * (giờ lưu = giờ gửi); `imported: true` giữ nguyên giờ lưu để thử tin nhập về làm lịch sử.
 */
const get = async <T>(app: Hono<AppEnv>, p: string, opts: { imported?: boolean } = {}): Promise<{ status: number; body: T }> => {
  if (!opts.imported) await db.query('UPDATE messages SET created_at = at WHERE created_at <> at');
  const r = await app.request(p);
  return { status: r.status, body: (await r.json()) as T };
};

describe.skipIf(!bin)('thống kê trên Postgres thật', () => {
  let p1 = 0;
  let p2 = 0;
  let s1 = 0;
  let s2 = 0;
  let admin: Hono<AppEnv>;
  let lead: Hono<AppEnv>;
  let gvnManager: Hono<AppEnv>;
  let agent: Hono<AppEnv>;
  let manager: Hono<AppEnv>;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgstat-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('012_pk_statistics.sql');
    routes = (await import('../../src/server/api/pk/statistics.js')).pkStatisticsRoutes;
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
    await db.query('TRUNCATE users, pages, conversations, messages, labels, conversation_labels, user_scopes, audit_log, pk_stat_exports RESTART IDENTITY CASCADE');
    n = 0;
    p1 = await mkPage('SP·GVN');
    p2 = await mkPage('SP·XYZ');
    s1 = await mkUser('An');
    s2 = await mkUser('Bình');
    const adminId = await mkUser('Quản trị', 'admin');
    admin = asUser(authUser(adminId, 'admin'));
    manager = asUser(authUser(await mkUser('Quản lý', 'manager'), 'manager'));
    // Quản lý chỉ của gian GVN (Thống kê cần Quản lý trở lên; gian khác ngoài phạm vi là 404)
    gvnManager = asUser(authUser(await mkUser('Quản lý GVN', 'lead'), 'lead', [{ role: 'manager', all: false, codes: ['SP·GVN'] }]));
    lead = asUser(authUser(await mkUser('Trưởng nhóm', 'lead'), 'lead', [{ role: 'lead', all: false, codes: ['SP·GVN'] }]));
    // Nhân viên s1 là người dùng Chăm sóc khách của gian GVN
    agent = asUser(authUser(s1, 'agent', [{ role: 'agent', all: false, codes: ['SP·GVN'] }]));

    // Ngày 10/11/2026 (giờ VN) ở gian 1
    const c1 = await mkConv(p1, 'inbox', 'A');
    await addMsg(c1, 'customer', `${D} 09:00`, 'mình cần tư vấn');
    await addMsg(c1, 'staff', `${D} 09:03`, 'dạ', s1);
    await addMsg(c1, 'customer', `${D} 09:10`, 'sdt 0912 345 678');
    await addMsg(c1, 'staff', `${D} 09:30`, 'dạ em nhận', s1);
    const c2 = await mkConv(p1, 'inbox', 'B');
    await addMsg(c2, 'customer', '2026-11-01 10:00', 'hi 0987654321');
    // Đã được trả lời ngay hôm đó, nên lượt hỏi ngày 10/11 là một phiên mới (không phải khách chờ từ 01/11)
    await addMsg(c2, 'staff', '2026-11-01 10:05', 'dạ', s2);
    await addMsg(c2, 'customer', `${D} 10:00`, 'số của mình 0987.654.321');
    await addMsg(c2, 'bot', `${D} 10:01`, 'bot trả lời');
    await addMsg(c2, 'staff', `${D} 10:20`, 'dạ', s2);
    const c3 = await mkConv(p1, 'comment', 'A');
    await addMsg(c3, 'customer', `${D} 11:00`, '=1+1');
    await addMsg(c3, 'staff', `${D} 11:10`, 'dạ ib ạ', s1);
    // Gian 2: một khách khác, không được lẫn vào gian 1
    const c4 = await mkConv(p2, 'inbox', 'Z');
    await addMsg(c4, 'customer', `${D} 12:00`, 'gian khác');
    await addMsg(c4, 'staff', `${D} 12:05`, 'dạ', s2);

    const l1 = (await db.one<{ id: number }>("INSERT INTO labels (name, name_key, tone) VALUES ('Mua hàng','mua hàng',1) RETURNING id"))!.id;
    const l2 = (await db.one<{ id: number }>("INSERT INTO labels (name, name_key, tone) VALUES ('Câu hỏi','câu hỏi',2) RETURNING id"))!.id;
    const sys = (await db.one<{ id: number }>("INSERT INTO labels (name, name_key, tone) VALUES ('Nháp bot','nháp bot',0) RETURNING id"))!.id;
    for (const [c, l, t] of [
      [c1, l1, '09:05'],
      [c2, l1, '10:30'],
      [c3, l2, '11:20'],
      [c1, sys, '09:06'],
    ] as const) {
      await db.query('INSERT INTO conversation_labels (conversation_id, label_id, added_at) VALUES ($1,$2,$3)', [c, l, `${D}T${t}:00+07:00`]);
      await db.query("INSERT INTO label_events (conversation_id, label_id, label_name, action, at) SELECT $1, id, name, 'add', $3 FROM labels WHERE id=$2", [c, l, `${D}T${t}:00+07:00`]);
    }
    // Gắn nhầm rồi gỡ: lượt gắn thực tế = gắn trừ gỡ
    await db.query("INSERT INTO label_events (conversation_id, label_id, label_name, action, at) VALUES ($1,$2,'Mua hàng','add',$3), ($1,$2,'Mua hàng','remove',$4)", [c3, l1, `${D}T14:00:00+07:00`, `${D}T14:01:00+07:00`]);
    // Gắn từ hôm trước (ngoài kỳ) không tính
    await db.query("INSERT INTO label_events (conversation_id, label_id, label_name, action, at) VALUES ($1,$2,'Câu hỏi','add','2026-11-08T09:00:00+07:00')", [c1, l2]);
  });

  it('Tổng quan: tương tác, khách mới, phản hồi trung bình, trả lời trong 5 phút, giờ cao điểm', async () => {
    const { status, body } = await get<{
      data: { totals: Record<string, number>; care: { avgRespMs: number; within5Rate: number; sessions: number }; byHour: number[]; topLabels: { name: string; net: number }[] };
      waiting: { waiting: number; due: number; waitMinutes: number };
      unsupported: Record<string, string>;
    }>(gvnManager, `/overview?${qs([p1])}`);
    expect(status).toBe(200);
    expect(body.data.totals).toMatchObject({ totalInter: 2, messages: 2, comments: 1, newCust: 1, newMsgConv: 1, custMessages: 3, custComments: 1 });
    expect(body.data.care.sessions).toBe(4);
    expect(body.data.care.within5Rate).toBeCloseTo(0.25);
    expect(body.data.care.avgRespMs).toBeCloseTo(((3 + 20 + 20 + 10) / 4) * 60_000, -2);
    expect(body.data.byHour[9]).toBe(2);
    expect(body.data.byHour[11]).toBe(1);
    expect(body.data.topLabels.map((l) => [l.name, l.net])).toEqual([['Mua hàng', 2], ['Câu hỏi', 1]]); // thẻ hệ thống không tính
    expect(body.waiting.waitMinutes).toBe(15);
    expect(body.unsupported.orders).toBeUndefined(); // số đơn chốt đã có số thật
    expect(body.unsupported.rating).toMatch(/Chưa hỗ trợ/);
  });

  it('Trang: khách mới, khách cũ nhắn lại, số điện thoại mới và trong ngày, tin theo bên', async () => {
    const { body } = await get<{ data: { total: Record<string, number>; rows: { key: string }[] } }>(gvnManager, `/page?${qs([p1])}`);
    expect(body.data.total).toMatchObject({ newCust: 1, returning: 1, newMsgConv: 1, phoneDay: 2, phoneNew: 1, custMessages: 3, custComments: 1, pageMessages: 4, pageComments: 1 });
    expect(body.data.rows.map((r) => r.key)).toEqual([D]);
    const hourly = await get<{ data: { rows: { key: string; custMessages: number }[] } }>(gvnManager, `/page?${qs([p1], '&mode=hour')}`);
    expect(hourly.body.data.rows).toHaveLength(24);
    expect(hourly.body.data.rows.find((r) => r.key === '09')!.custMessages).toBe(2);
  });

  it('Nhân viên: tin, phiên, thời gian phản hồi, số điện thoại mang về, tỉ lệ phản hồi, Top 5', async () => {
    const { body } = await get<{
      data: { byStaff: { staff: number; messages: number; comments: number; messageSessions: number; commentSessions: number; avgRespMs: number; phonesBrought: number; replyRatio: number }[]; top5Fastest: { staff: number }[]; names: Record<string, string> };
    }>(gvnManager, `/user?${qs([p1])}`);
    const a = body.data.byStaff.find((s) => s.staff === s1)!;
    const b = body.data.byStaff.find((s) => s.staff === s2)!;
    expect(a).toMatchObject({ messages: 2, comments: 1, messageSessions: 2, commentSessions: 1, phonesBrought: 1 });
    expect(a.avgRespMs).toBeCloseTo(((3 + 20 + 10) / 3) * 60_000, -2);
    expect(a.replyRatio).toBeCloseTo(3 / 4);
    // Khách B gửi số lúc 10:00 trước khi s2 trả lời trong ngày, nhưng s2 đã trò chuyện với khách này từ 01/11: số tính cho s2
    expect(b).toMatchObject({ messages: 1, messageSessions: 1, phonesBrought: 1 });
    expect(b.avgRespMs).toBeCloseTo(20 * 60_000, -2);
    expect(body.data.top5Fastest).toEqual([]); // chưa ai đủ 20 phiên để xếp hạng
    expect(body.data.names[String(s1)]).toBe('An');
    // lọc một tài khoản
    const only = await get<{ data: { byStaff: { staff: number }[] } }>(gvnManager, `/user?${qs([p1], `&user_ids=${s2}`)}`);
    expect(only.body.data.byStaff.map((s) => s.staff)).toEqual([s2]);
  });

  it('tin trang gửi ngoài botHub (không gắn tài khoản) hiện là "Trả lời ngoài botHub", không phải nhân viên đã xoá', async () => {
    const c = await mkConv(p1, 'inbox', 'NGOAI');
    await addMsg(c, 'customer', `${D} 15:00`, 'còn hàng không');
    await addMsg(c, 'staff', `${D} 15:02`, 'dạ còn', null);
    const user = await get<{ data: { byStaff: { staff: number; messages: number }[]; top5Fastest: { staff: number }[]; names: Record<string, string> } }>(gvnManager, `/user?${qs([p1])}`);
    expect(user.body.data.byStaff.find((x) => x.staff === 0)).toMatchObject({ messages: 1 });
    expect(user.body.data.names['0']).toBe('Trả lời ngoài botHub');
    expect(user.body.data.top5Fastest.map((x) => x.staff)).not.toContain(0);
    const ov = await get<{ top_staff: { staff: number; name: string }[] }>(gvnManager, `/overview?${qs([p1])}`);
    expect(ov.body.top_staff.find((x) => x.staff === 0)?.name).toBe('Trả lời ngoài botHub');
  });

  it('tin tự động (thẻ voucher của sàn, tin trang đến dưới 10 giây) nằm ở dòng "Tin tự động", không tính phiên', async () => {
    const c = await mkConv(p1, 'inbox', 'TUDONG');
    await db.query("INSERT INTO messages (conversation_id, sender, text, meta, at) VALUES ($1,'staff','',$2,$3)", [c, { message_type: 'voucher' }, `${D}T16:00:00+07:00`]);
    await db.query("INSERT INTO messages (conversation_id, sender, text, at) VALUES ($1,'customer','alo',$2), ($1,'staff','Shop xin chào',$3)", [c, `${D}T16:10:00+07:00`, `${D}T16:10:04+07:00`]);
    const before = await get<{ data: { care: { sessions: number } } }>(gvnManager, `/overview?${qs([p1])}`);
    expect(before.body.data.care.sessions).toBe(4); // không thêm phiên nào
    const user = await get<{ data: { byStaff: { staff: number; messages: number; messageSessions: number; avgRespMs: number | null }[]; names: Record<string, string> } }>(gvnManager, `/user?${qs([p1])}`);
    expect(user.body.data.byStaff.find((x) => x.staff === -1)).toMatchObject({ messages: 2, messageSessions: 0, avgRespMs: null });
    expect(user.body.data.names['-1']).toBe('Tin tự động');
  });

  it('lời chào quảng cáo và tin có cờ tự động của Meta là tin tự động; hội thoại chỉ có tin của trang chưa phải hội thoại mới', async () => {
    // Lời chào tự động của quảng cáo chỉ có ở kênh Meta: cho gian 1 thành page Facebook
    await db.query("UPDATE pages SET platform='facebook', channel_kind='meta' WHERE id=$1", [p1]);
    // Hội thoại CHAO: lời chào 13:00 (trang gửi, không gắn tài khoản, khách chưa nhắn) → khách đáp 13:10 → tin có cờ tự động 13:12 → nhân viên s2 trả lời 13:30
    const g = await mkConv(p1, 'inbox', 'CHAO');
    await addMsg(g, 'staff', `${D} 13:00`, 'Shop xin chào', null);
    await addMsg(g, 'customer', `${D} 13:10`, 'cho hỏi');
    await db.query("INSERT INTO messages (conversation_id, sender, text, meta, at) VALUES ($1,'staff','Bạn cần gì thêm?',$2,$3)", [g, { auto: 'meta' }, `${D}T13:12:00+07:00`]);
    await addMsg(g, 'staff', `${D} 13:30`, 'dạ', s2);
    // Hội thoại IMLANG: chỉ có lời chào, khách chưa nhắn câu nào
    const h = await mkConv(p1, 'inbox', 'IMLANG');
    await addMsg(h, 'staff', `${D} 13:05`, 'Shop xin chào', null);
    // Hội thoại PANCAKE: nhân viên nhắn trước từ công cụ khác (tin có mã app của công cụ) là người gửi, không phải máy
    const k = await mkConv(p1, 'inbox', 'PANCAKE');
    await db.query("INSERT INTO messages (conversation_id, sender, text, meta, at) VALUES ($1,'staff','Chào anh',$2,$3)", [k, { app_id: '1786900588087828' }, `${D}T13:20:00+07:00`]);

    const user = await get<{ data: { byStaff: { staff: number; messages: number; messageSessions: number }[] } }>(gvnManager, `/user?${qs([p1])}`);
    const row = (id: number) => user.body.data.byStaff.find((x) => x.staff === id);
    expect(row(-1)).toMatchObject({ messages: 3, messageSessions: 0 }); // hai lời chào và tin có cờ
    expect(row(0)).toMatchObject({ messages: 1, messageSessions: 0 }); // tin gửi từ Pancake
    const ov = await get<{ data: { care: { sessions: number; avgRespMs: number }; totals: Record<string, number> } }>(gvnManager, `/overview?${qs([p1])}`);
    // Thêm đúng một phiên: khách hỏi 13:10, người trả lời 13:30 (tin có cờ lúc 13:12 không đóng phiên)
    expect(ov.body.data.care.sessions).toBe(5);
    expect(ov.body.data.care.avgRespMs).toBeCloseTo(((3 + 20 + 20 + 10 + 20) / 5) * 60_000, -2);
    // Hội thoại mới: chỉ thêm CHAO (khách có nhắn); IMLANG và PANCAKE chưa có tin khách
    expect(ov.body.data.totals).toMatchObject({ newMsgConv: 2, custMessages: 4 });
    const eng = await get<{ data: { block: Record<string, number>; byStaff: { staff: number; total: number }[]; noStaffNewMsgConv: number } }>(gvnManager, `/engagement?${qs([p1])}`);
    // Tương tác: thêm CHAO (tính cho s2, không tính cho lời chào) và PANCAKE (ngoài botHub); IMLANG không có ai tương tác
    expect(eng.body.data.block).toMatchObject({ total: 4, newMsgConv: 2 });
    expect(eng.body.data.byStaff.find((x) => x.staff === 0)).toMatchObject({ total: 1 });
    expect(eng.body.data.byStaff.find((x) => x.staff === -1)).toBeUndefined();
    expect(eng.body.data.noStaffNewMsgConv).toBe(0);

    // Ở gian sàn (p2 là Shopee), nhân viên chủ động nhắn trước từ app của sàn là người nhắn: vẫn là "ngoài botHub", vẫn tính tương tác
    const sp = await mkConv(p2, 'inbox', 'SHOPEE');
    await addMsg(sp, 'staff', `${D} 13:00`, 'Shop gửi anh mã giảm giá', null);
    const u2 = await get<{ data: { byStaff: { staff: number; messages: number }[] } }>(admin, `/user?${qs([p2])}`);
    expect(u2.body.data.byStaff.find((x) => x.staff === 0)).toMatchObject({ messages: 1 });
    expect(u2.body.data.byStaff.find((x) => x.staff === -1)).toBeUndefined();
  });

  it('tin nhắn riêng từ bình luận nằm ở cả hội thoại bình luận và hộp thư: đếm một lần là tin nhắn, vẫn là một phiên trả lời bình luận', async () => {
    const cm = await mkConv(p1, 'comment', 'NHANRIENG');
    const ib = await mkConv(p1, 'inbox', 'NHANRIENG');
    await addMsg(cm, 'customer', `${D} 17:00`, 'giá bao nhiêu');
    for (const conv of [cm, ib]) {
      await db.query("INSERT INTO messages (conversation_id, external_id, sender, staff_user_id, text, meta, at) VALUES ($1,'mid.PR1','staff',$2,'em nhắn riêng nhé',$3,$4)", [conv, s1, { message_type: 'private_reply' }, `${D}T17:05:00+07:00`]);
    }
    const page = await get<{ data: { total: Record<string, number> } }>(gvnManager, `/page?${qs([p1])}`);
    expect(page.body.data.total).toMatchObject({ pageComments: 1, pageMessages: 5 }); // trước đó 1 và 4
    const user = await get<{ data: { byStaff: { staff: number; messages: number; comments: number; commentSessions: number }[] } }>(gvnManager, `/user?${qs([p1])}`);
    expect(user.body.data.byStaff.find((x) => x.staff === s1)).toMatchObject({ comments: 1, messages: 3, commentSessions: 2 });
  });

  it('số điện thoại mang về của một ngày không đổi theo kỳ đang xem: nhân viên nhắn từ nhiều ngày trước vẫn được tính', async () => {
    // Nhân viên s2 tư vấn ngày 05/11; ngày 10/11 khách quay lại gửi số, trước khi có ai nhắn trong ngày
    const c = await mkConv(p1, 'inbox', 'GUISO');
    await addMsg(c, 'customer', '2026-11-05 09:00', 'cho xin giá');
    await addMsg(c, 'staff', '2026-11-05 09:05', 'dạ giá 500k', s2);
    await addMsg(c, 'customer', `${D} 08:00`, 'chốt nhé, sdt 0930 000 007');
    // Khách tự gửi số khi chưa ai từng nhắn: không tính cho ai
    const self = await mkConv(p1, 'inbox', 'TUGUI');
    await addMsg(self, 'customer', `${D} 08:30`, 'gọi mình 0940 000 008');
    type U = { data: { byStaff: { staff: number; phonesBrought: number }[]; total: { phonesBrought: number }; byTime: { key: string; phonesBrought: number }[] } };
    const view = async (from: string): Promise<U['data']> => (await get<U>(gvnManager, `/user?page_ids=${p1}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(TO)}&mode=day`)).body.data;
    // Xem riêng ngày 10/11 (phần nạp bắt đầu từ 09/11, không có tin 05/11), xem 7 ngày và xem 30 ngày
    for (const from of [FROM, '2026-11-04T00:00:00+07:00', '2026-10-12T00:00:00+07:00']) {
      const d = await view(from);
      expect(d.byTime.find((x) => x.key === D)!.phonesBrought).toBe(3); // s1 (khách A 09:10), s2 (khách B 10:00, đã trò chuyện từ 01/11) và s2 (khách GUISO 08:00)
      expect(d.byStaff.find((x) => x.staff === s2)!.phonesBrought).toBe(2);
      expect(d.byTime.reduce((s, x) => s + x.phonesBrought, 0)).toBe(d.total.phonesBrought);
    }
  });

  it('số đơn chốt: đếm đơn đã duyệt cho người duyệt theo ngày duyệt giờ VN; nháp, huỷ, ngoài kỳ, gian khác không tính; tab Trang và Nhân viên cùng tổng', async () => {
    const conv = (await db.one<{ id: number }>('SELECT id FROM conversations WHERE page_id=$1 LIMIT 1', [p1]))!.id;
    const other = (await db.one<{ id: number }>('SELECT id FROM conversations WHERE page_id=$1 LIMIT 1', [p2]))!.id;
    const gone = await mkUser('Đã nghỉ');
    let k = 0;
    const add = (c: number, page: number, status: string, by: number | null, approvedAt: string | null, source = 'staff') =>
      db.query('INSERT INTO draft_orders (conversation_id, page_id, status, idempotency_key, source, approved_by, approved_at) VALUES ($1,$2,$3,$4,$5,$6,$7)', [c, page, status, `ko-${++k}`, source, by, approvedAt]);
    await add(conv, p1, 'approved', s1, `${D}T09:40:00+07:00`);
    await add(conv, p1, 'approved', s1, `${D}T23:30:00+07:00`);
    await add(conv, p1, 'approved', s2, `${D}T10:00:00+07:00`, 'bot'); // bot dựng nháp, s2 duyệt: tính cho s2
    await add(conv, p1, 'approved', s1, '2026-11-11T00:30:00+07:00'); // ngày sau
    await add(conv, p1, 'approved', s1, '2026-11-09T23:59:00+07:00'); // ngày trước
    await add(conv, p1, 'draft', null, null);
    await add(conv, p1, 'cancelled', s1, null);
    await add(conv, p1, 'failed', s1, null);
    await add(other, p2, 'approved', s2, `${D}T11:00:00+07:00`); // gian khác
    await add(conv, p1, 'approved', gone, `${D}T12:00:00+07:00`);
    await db.query('DELETE FROM users WHERE id=$1', [gone]); // approved_by về null
    type U = { data: { byStaff: { staff: number; orders: number }[]; total: { orders: number }; byTime: { key: string; orders: number }[] } };
    type P = { data: { rows: { key: string; orders: number }[]; total: { orders: number } } };
    const user = (await get<U & { data: { names: Record<string, string> } }>(gvnManager, `/user?${qs([p1])}&mode=hour`)).body.data;
    expect(user.byStaff.find((x) => x.staff === s1)!.orders).toBe(2);
    expect(user.byStaff.find((x) => x.staff === s2)!.orders).toBe(1);
    const unknown = user.byStaff.find((x) => x.staff < 0 && x.orders > 0)!;
    expect(unknown.orders).toBe(1);
    expect(user.names[String(unknown.staff)]).toBe('Nhân viên đã xoá');
    expect(user.total.orders).toBe(4);
    expect(user.byTime.find((x) => x.key === '23')!.orders).toBe(1);
    expect(user.byTime.reduce((s, x) => s + x.orders, 0)).toBe(user.total.orders);
    // Lọc tài khoản
    const only = (await get<U>(gvnManager, `/user?${qs([p1])}&user_ids=${s2}`)).body.data;
    expect(only.total.orders).toBe(1);
    const page = (await get<P>(gvnManager, `/page?${qs([p1])}`)).body.data;
    expect(page.total.orders).toBe(user.total.orders);
    expect(page.rows.map((r) => r.orders)).toEqual([4]);
    // Mốc ngày theo giờ VN: 23:30 ngày 10 và 00:30 ngày 11 rơi vào hai ngày khác nhau
    const two = await get<P>(gvnManager, `/page?page_ids=${p1}&from=${encodeURIComponent(FROM)}&to=${encodeURIComponent('2026-11-12T00:00:00+07:00')}`);
    expect(two.body.data.rows.map((r) => [r.key, r.orders])).toEqual([[D, 4], ['2026-11-11', 1]]);
    // Số trong kỳ xem hai ngày còn nguyên ở dòng ngày 10, và bảng Nhân viên khớp
    const userTwo = await get<U>(gvnManager, `/user?page_ids=${p1}&from=${encodeURIComponent(FROM)}&to=${encodeURIComponent('2026-11-12T00:00:00+07:00')}`);
    expect(userTwo.body.data.byTime.map((r) => r.orders)).toEqual([4, 1]);
    expect(userTwo.body.data.total.orders).toBe(two.body.data.total.orders);
    const ov = (await get<{ data: { series: { orders: number[] }; totals: { orders: number } } }>(gvnManager, `/overview?${qs([p1])}`)).body.data;
    expect(ov.series.orders).toEqual([4]);
    expect(ov.totals.orders).toBe(4);
  });

  it('tin cũ nhập về khi nối gian: trả lời sau lúc nhập tính từ lúc nhập; cả hai đều có từ trước thì đếm phiên, không tính thời gian', async () => {
    await db.query('DELETE FROM messages');
    // Nhập về lúc 17:35 ngày D: một đánh giá cũ đã có câu trả lời từ trước, một đánh giá cũ chưa ai trả lời
    const importedAt = `${D}T17:35:00+07:00`;
    const old = await mkConv(p1, 'comment', 'R1');
    await db.query("INSERT INTO messages (conversation_id, sender, text, at, created_at) VALUES ($1,'customer','ok',$2,$4), ($1,'staff','cảm ơn',$3,$4)", [old, '2026-10-31T12:59:00+07:00', `${D}T09:00:00+07:00`, importedAt]);
    const fresh = await mkConv(p1, 'comment', 'R2');
    await db.query("INSERT INTO messages (conversation_id, sender, text, at, created_at) VALUES ($1,'customer','tốt',$2,$3)", [fresh, '2026-09-30T10:00:00+07:00', importedAt]);
    await db.query("INSERT INTO messages (conversation_id, sender, staff_user_id, text, at, created_at) VALUES ($1,'staff',$2,'cảm ơn bạn',$3,$3)", [fresh, s1, `${D}T21:31:00+07:00`]);
    const r = await get<{ data: { byStaff: { staff: number; commentSessions: number; avgRespMs: number | null }[] } }>(gvnManager, `/user?${qs([p1])}`, { imported: true });
    expect(r.status).toBe(200);
    const row = (id: number) => r.body.data.byStaff.find((x) => x.staff === id)!;
    expect(row(s1)).toMatchObject({ commentSessions: 1, avgRespMs: (3 * 60 + 56) * 60_000 });
    expect(row(0)).toMatchObject({ commentSessions: 1, avgRespMs: null });
  });

  it('khách nhắn từ trước kỳ xem: phiên và thời gian phản hồi của một ngày không đổi theo kỳ đang xem', async () => {
    const H = 3_600_000;
    // Khách nhắn 06/11 10:00, nhân viên trả lời 10/11 09:00. Xem riêng ngày 10/11 thì tin khách nằm trước cả kỳ liền trước (09/11).
    const c = await mkConv(p1, 'inbox', 'CHOLAU');
    await addMsg(c, 'customer', '2026-11-06 10:00', 'shop ơi');
    await addMsg(c, 'customer', '2026-11-06 10:05', 'còn không');
    await addMsg(c, 'staff', `${D} 09:00`, 'dạ còn', s2);
    // Máy trả lời sau 3 giây không đóng lượt chờ: khách nhắn 05/11 20:00, người trả lời 10/11 08:30
    const a = await mkConv(p1, 'inbox', 'MAYTRALOI');
    await db.query("INSERT INTO messages (conversation_id, sender, text, at) VALUES ($1,'customer','alo',$2), ($1,'staff','Shop xin chào',$3)", [a, '2026-11-05T20:00:00+07:00', '2026-11-05T20:00:03+07:00']);
    await addMsg(a, 'staff', `${D} 08:30`, 'dạ', s2);
    // Đã được trả lời từ trước kỳ: nhân viên nhắn thêm trong ngày không tạo phiên
    const d = await mkConv(p1, 'inbox', 'DAXONG');
    await addMsg(d, 'customer', '2026-11-06 11:00', 'hỏi');
    await addMsg(d, 'staff', '2026-11-06 11:05', 'đáp', s1);
    await addMsg(d, 'staff', `${D} 14:00`, 'nhắn thêm', s1);

    // Giờ làm việc mặc định 08:00–22:00. CHOLAU: 12 giờ (06/11) + 3 ngày × 14 giờ + 1 giờ = 55 giờ. MAYTRALOI: 2 + 4 × 14 + 0,5 = 58,5 giờ.
    const expectAvg = ((3 + 20 + 20 + 10) * 60_000 + 55 * H + 58.5 * H) / 6;
    type Care = { data: { care: { sessions: number; avgRespMs: number } } };
    type ByTime = { data: { byTime: { key: string; messageSessions: number; commentSessions: number; avgRespMs: number | null }[] } };
    const oneDay = await get<Care>(gvnManager, `/overview?${qs([p1])}`);
    expect(oneDay.body.data.care.sessions).toBe(6);
    expect(oneDay.body.data.care.avgRespMs).toBeCloseTo(expectAvg, -2);
    // Cùng ngày 10/11 nhưng xem 7 ngày và 30 ngày: vẫn đúng số đó
    const dayRow = async (from: string): Promise<ByTime['data']['byTime'][number]> => {
      const r = await get<ByTime>(gvnManager, `/user?page_ids=${p1}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(TO)}&mode=day`);
      return r.body.data.byTime.find((x) => x.key === D)!;
    };
    for (const from of [FROM, '2026-11-04T00:00:00+07:00', '2026-10-12T00:00:00+07:00']) {
      const row = await dayRow(from);
      expect(row.messageSessions + row.commentSessions).toBe(6);
      expect(row.avgRespMs).toBeCloseTo(expectAvg, -2);
    }
    // Tin chờ nạp thêm không làm đổi số tin, khách mới, tương tác của ngày đang xem
    const ov = await get<{ data: { totals: Record<string, number> } }>(gvnManager, `/overview?${qs([p1])}`);
    expect(ov.body.data.totals).toMatchObject({ custMessages: 3, custComments: 1, newCust: 1, newMsgConv: 1 });
  });

  it('đang chờ quá ngưỡng: chỉ tính khách nhắn trong 24 giờ; cũ hơn là tồn chưa trả lời', async () => {
    const mk = async (cust: string, ago: string): Promise<void> => {
      const c = await mkConv(p2, 'inbox', cust);
      await db.query(`UPDATE conversations SET status='staff', waiting_since = now() - interval '${ago}', last_customer_at = now() - interval '${ago}' WHERE id=$1`, [c]);
    };
    await mk('MOI', '5 minutes'); // chưa quá 15 phút
    await mk('CHO1', '2 hours');
    await mk('CHO2', '23 hours');
    await mk('TON', '3 days');
    // Chờ từ 3 ngày trước nhưng khách vừa nhắn lại: vẫn là việc đang chờ
    const again = await mkConv(p2, 'inbox', 'NHANLAI');
    await db.query("UPDATE conversations SET status='staff', waiting_since = now() - interval '3 days', last_customer_at = now() - interval '1 hour' WHERE id=$1", [again]);
    const { body } = await get<{ waiting: { waiting: number; backlog: number; list: { customer_name: string }[] } }>(admin, `/overview?${qs([p2])}`);
    expect(body.waiting).toMatchObject({ waiting: 3, backlog: 1 });
    expect(body.waiting.list.map((w) => w.customer_name).sort()).toEqual(['Khách CHO1', 'Khách CHO2', 'Khách NHANLAI']);
  });

  it('đang chờ: bình luận đếm riêng; "sắp quá hạn" chỉ là tin nhắn còn dưới 4 giờ, đã quá hạn thì không tính', async () => {
    // p2 là gian Shopee: hạn trả lời 12 giờ, sắp quá hạn khi khách nhắn từ 8 tới 12 giờ trước
    const mk = async (source: 'inbox' | 'comment', cust: string, ago: string): Promise<void> => {
      const c = await mkConv(p2, source, cust);
      await db.query(`UPDATE conversations SET status='staff', waiting_since = now() - interval '${ago}', last_customer_at = now() - interval '${ago}' WHERE id=$1`, [c]);
    };
    await mk('inbox', 'MOI', '2 hours'); // đang chờ, còn xa hạn
    await mk('inbox', 'SAP', '10 hours'); // đang chờ, còn dưới 4 giờ là hết hạn
    await mk('inbox', 'QUA', '20 hours'); // đang chờ nhưng đã quá hạn 12 giờ: không còn là "sắp"
    await mk('inbox', 'TON', '3 days');
    await mk('comment', 'BL1', '2 hours');
    await mk('comment', 'BL2', '10 hours'); // bình luận không có hạn của sàn
    await mk('comment', 'BL3', '3 days');
    type W = { waiting: { waiting: number; backlog: number; commentWaiting: number; commentBacklog: number; due: number; list: { customer_name: string }[] } };
    const { body } = await get<W>(admin, `/overview?${qs([p2])}`);
    expect(body.waiting).toMatchObject({ waiting: 3, backlog: 1, commentWaiting: 2, commentBacklog: 1, due: 1 });
    // Danh sách bấm vào để mở chỉ gồm hội thoại tin nhắn
    expect(body.waiting.list.map((w) => w.customer_name).sort()).toEqual(['Khách MOI', 'Khách QUA', 'Khách SAP']);
  });

  it('mốc botHub bắt đầu ghi nhận gian: hội thoại đầu tiên được tạo; gian ngoài phạm vi 404', async () => {
    await db.query("UPDATE conversations SET created_at = '2026-11-09T08:00:00+07:00' WHERE page_id = $1", [p1]);
    const ok = await get<{ since: number | null }>(gvnManager, `/coverage?page_ids=${p1}`);
    expect(ok.body.since).toBe(Date.parse('2026-11-09T08:00:00+07:00'));
    const empty = await mkPage('SP·TRONG');
    expect((await get<{ since: number | null }>(admin, `/coverage?page_ids=${empty}`)).body.since).toBeNull();
    expect((await get(gvnManager, `/coverage?page_ids=${p2}`)).status).toBe(404);
  });

  it('Thống kê chỉ Quản lý trở lên: Chăm sóc khách và Trưởng nhóm CS nhận 403 ở mọi API của nhóm', async () => {
    const urls = [`/overview?${qs([p1])}`, `/user?${qs([p1])}`, `/engagement?${qs([p1])}`, `/ads-dashboard?${qs([p1])}`, `/coverage?page_ids=${p1}`, `/bot-scoreboard?page_ids=${p1}`, `/export?page_ids=${p1}`, `/feedback?${qs([p1])}`];
    for (const who of [agent, lead]) {
      for (const u of urls) expect((await who.request(u)).status, u).toBe(403);
      expect((await who.request('/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page_ids: [p1], kind: 'phones', from: '2026-11-10T00:00:00+07:00', to: '2026-11-11T00:00:00+07:00' }) })).status).toBe(403);
      expect((await who.request('/feedback/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page_ids: [p1] }) })).status).toBe(403);
    }
    // Quản lý một gian xem được gian đó; xem kèm gian không phải Quản lý thì 403 (quyền theo gian hẹp nhất)
    expect((await gvnManager.request(`/overview?${qs([p1])}`)).status).toBe(200);
    const mixed = asUser(authUser(await mkUser('Hai vai', 'lead'), 'lead', [{ role: 'manager', all: false, codes: ['SP·GVN'] }, { role: 'lead', all: false, codes: ['SP·XYZ'] }]));
    expect((await mixed.request(`/overview?${qs([p1, p2])}`)).status).toBe(403);
    expect((await manager.request(`/overview?${qs([p1, p2])}`)).status).toBe(200);
  });

  it('Tương tác: khách mới, khách cũ, tin nhắn, bình luận, hội thoại mới, theo nhân viên', async () => {
    const { body } = await get<{ data: { block: Record<string, number>; byStaff: { staff: number; name: string; total: number; comments: number }[]; byTime: { key: string }[] }; staff: { id: number; name: string }[] }>(
      gvnManager,
      `/engagement?${qs([p1])}`,
    );
    expect(body.data.block).toMatchObject({ total: 2, newCust: 1, oldCust: 1, messages: 2, comments: 1, newMsgConv: 1 });
    expect(body.data.byStaff.find((s) => s.staff === s1)).toMatchObject({ total: 1, comments: 1, name: 'An' });
    expect(body.staff.map((s) => s.name)).toEqual(['An', 'Bình']);
  });

  it('Thẻ hội thoại: lượt gắn thực tế = gắn trừ gỡ, top 5, tỉ lệ, theo giờ; thẻ hệ thống bị bỏ', async () => {
    const { body } = await get<{ data: { rows: { name: string; attach: number; detach: number; net: number; byBucket: Record<string, number> }[]; top5: { name: string }[]; totalNet: number; share: { name: string; share: number }[] } }>(gvnManager, `/tag?${qs([p1])}`);
    expect(body.data.rows.map((r) => [r.name, r.attach, r.detach, r.net])).toEqual([['Câu hỏi', 1, 0, 1], ['Mua hàng', 3, 1, 2]]);
    expect(body.data.top5.map((t) => t.name)).toEqual(['Mua hàng', 'Câu hỏi']);
    expect(body.data.totalNet).toBe(3);
    expect(body.data.share.find((s) => s.name === 'Mua hàng')!.share).toBeCloseTo(2 / 3);
    expect(body.data.rows.find((r) => r.name === 'Mua hàng')!.byBucket[D]).toBe(2);
    const hourly = await get<{ data: { rows: { name: string; byBucket: Record<string, number> }[] } }>(gvnManager, `/tag?${qs([p1], '&mode=hour')}`);
    expect(hourly.body.data.rows.find((r) => r.name === 'Mua hàng')!.byBucket['14']).toBe(0);
  });

  it('gộp nhiều gian cộng đủ; gian ngoài phạm vi 404; tab chưa hỗ trợ trả khung trống', async () => {
    const both = await get<{ data: { totals: { custMessages: number } } }>(admin, `/overview?${qs([p1, p2])}`);
    expect(both.body.data.totals.custMessages).toBe(4);
    expect((await get(gvnManager, `/overview?${qs([p2])}`)).status).toBe(404);
    expect((await get(gvnManager, `/overview?${qs([p1, p2])}`)).status).toBe(404);
    expect((await get(gvnManager, `/overview?${qs([999])}`)).status).toBe(404);
    expect((await get(gvnManager, `/export?page_ids=${p2}`)).status).toBe(404);
    expect((await get(gvnManager, `/khong-co?${qs([p1])}`)).status).toBe(404);
    const call = await get<{ unsupported: boolean; note: string }>(gvnManager, `/call-center?page_ids=${p1}`);
    expect(call).toMatchObject({ status: 200, body: { unsupported: true } });
    expect(call.body.note).toMatch(/Chưa hỗ trợ/);
    // Quảng cáo và Đánh giá có số liệu thật: cùng quy tắc phạm vi gian như các tab khác
    for (const t of ['ads', 'feedback']) {
      expect((await get(gvnManager, `/${t}?${qs([p1])}`)).status).toBe(200);
      expect((await get(gvnManager, `/${t}?${qs([p2])}`)).status).toBe(404);
      expect((await get(gvnManager, `/${t}?page_ids=${p1}&from=x&to=y`)).status).toBe(400);
    }
    expect((await get(gvnManager, `/overview?page_ids=${p1}&from=x&to=y`)).status).toBe(400);
    expect((await get(gvnManager, `/overview?page_ids=${p1}&from=2026-01-01T00:00:00Z&to=2026-12-01T00:00:00Z`)).status).toBe(400);
  });

  it('Sao lưu: chỉ Quản trị; CSV đúng cột, chặn công thức, lọc loại; txt số điện thoại không trùng; lịch sử; tải lại', async () => {
    const post = (app: Hono<AppEnv>, body: unknown) =>
      app.request('/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const base = { page_ids: [p1], from: FROM, to: TO };
    for (const who of [lead, agent, manager, gvnManager]) expect((await post(who, base)).status).toBe(403);
    expect((await get(gvnManager, `/export?page_ids=${p1}`)).status).toBe(403);
    expect((await post(gvnManager, { ...base, page_ids: [p2] })).status).toBe(404);

    const created = (await (await post(admin, base)).json()) as { id: number; row_count: number; file_name: string };
    expect(created.row_count).toBe(4); // chỉ tin của khách khi không chọn "Tin nhắn gửi bởi trang"
    const file = await admin.request(`/export/${created.id}/file`);
    expect(file.headers.get('content-disposition')).toContain('attachment');
    const bytes = new Uint8Array(await file.clone().arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // BOM để Excel mở đúng tiếng Việt
    const csv = await file.text();
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('Thời gian,Gian,Mã gian,Mã hội thoại,Loại hội thoại,Khách,Người gửi,Nhân viên,Nội dung,Thẻ hội thoại');
    expect(lines).toHaveLength(5);
    expect(csv).toContain("'=1+1");
    expect(csv).toContain('10/11/2026 09:00:00,Gian SP·GVN,SP·GVN');
    expect(csv).toContain('Mua hàng');

    const withPage = (await (await post(admin, { ...base, kinds: ['page_messages'] })).json()) as { row_count: number };
    expect(withPage.row_count).toBe(9);
    const commentsOnly = (await (await post(admin, { ...base, kinds: ['comment', 'page_messages'] })).json()) as { row_count: number };
    expect(commentsOnly.row_count).toBe(2);
    const phonesOnly = (await (await post(admin, { ...base, kinds: ['has_phone'] })).json()) as { row_count: number };
    expect(phonesOnly.row_count).toBe(3); // hội thoại 1 (2 tin) và 2 (1 tin trong ngày) có số; hội thoại 3 không
    const byLabel = await db.one<{ id: number }>("SELECT id FROM labels WHERE name='Câu hỏi'");
    const labelled = (await (await post(admin, { ...base, label_ids: [byLabel!.id] })).json()) as { row_count: number };
    expect(labelled.row_count).toBe(1);

    const txt = (await (await post(admin, { ...base, format: 'phones_txt' })).json()) as { id: number; row_count: number };
    expect(txt.row_count).toBe(2);
    const phones = await (await admin.request(`/export/${txt.id}/file`)).text();
    expect(phones).toBe('0912345678\n0987654321\n');

    const history = await get<{ exports: { id: number; row_count: number; requested_by: string }[] }>(admin, `/export?page_ids=${p1}`);
    expect(history.body.exports).toHaveLength(6);
    expect(history.body.exports[0]!.requested_by).toBe('Quản trị');
    expect(Number((await db.one<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action='STAT_EXPORT'"))!.n)).toBe(6);
    expect((await gvnManager.request(`/export/${created.id}/file`)).status).toBe(403);
    expect((await admin.request('/export/99999/file')).status).toBe(404);
    expect((await post(admin, { ...base, from: '2026-01-01T00:00:00Z', to: '2026-12-01T00:00:00Z' })).status).toBe(400);
  });

  it('giờ làm việc lấy từ cài đặt của gian: đổi lịch thì thời gian phản hồi đổi theo', async () => {
    // Gian 1 chỉ làm 09:00–09:30 mỗi ngày: phiên 09:00→09:03 (3p), 09:10→09:30 (20p); phiên 10:00→10:20 và 11:00→11:10 nằm ngoài giờ (0p)
    const day = { start: 540, end: 570 };
    await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'work_hours',$2::jsonb)", [p1, JSON.stringify(Array.from({ length: 7 }, () => day))]);
    const { body } = await get<{ data: { care: { avgRespMs: number; within5Rate: number } } }>(gvnManager, `/overview?${qs([p1])}`);
    expect(body.data.care.avgRespMs).toBeCloseTo(((3 + 20) / 4) * 60_000, -2);
    expect(body.data.care.within5Rate).toBeCloseTo(3 / 4);
  });

  it('tốc độ: mỗi tab dưới 1 giây trên khoảng 40 nghìn tin', async () => {
    const p3 = await mkPage('SP·BIG');
    await db.query(
      `INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, status)
       SELECT $1, 'big-' || g, CASE WHEN g % 5 = 0 THEN 'comment' ELSE 'inbox' END, 'cust-' || (g % 1500), 'K' || g, 'staff' FROM generate_series(1, 2000) g`,
      [p3],
    );
    await db.query(
      `INSERT INTO messages (conversation_id, sender, staff_user_id, text, at)
       SELECT c.id, CASE WHEN k % 2 = 1 THEN 'customer' ELSE 'staff' END, CASE WHEN k % 2 = 0 THEN $2::bigint END,
              CASE WHEN k % 7 = 1 THEN 'số em 09' || lpad((c.id * 7919 + k)::text, 8, '0') ELSE 'tin ' || k END,
              '2026-11-10T00:00:00+07:00'::timestamptz - make_interval(days => (c.id % 25)::int, mins => (k * 3 + c.id % 600)::int)
       FROM conversations c, generate_series(1, 20) k WHERE c.page_id = $1`,
      [p3, s1],
    );
    // Như máy thật (autovacuum tự cập nhật thống kê bảng sau khi ghi nhiều): không có bước này thì bộ lập kế hoạch đoán sai số dòng
    await db.query('ANALYZE conversations, messages');
    const big = asUser(authUser(await mkUser('Quản trị', 'admin'), 'admin'));
    const from = encodeURIComponent('2026-10-12T00:00:00+07:00');
    const to = encodeURIComponent(TO);
    for (const tab of ['overview', 'page', 'user', 'engagement', 'tag']) {
      const t0 = Date.now();
      const r = await big.request(`/${tab}?page_ids=${p3}&from=${from}&to=${to}`);
      const ms = Date.now() - t0;
      expect(r.status).toBe(200);
      expect(ms, `tab ${tab} mất ${ms}ms`).toBeLessThan(1000);
    }
    const t0 = Date.now();
    const exp = await big.request('/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page_ids: [p3], from: '2026-11-01T00:00:00+07:00', to: TO, kinds: ['page_messages'] }) });
    expect(exp.status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('bảng điểm bot: đọc lượt bot, tin khách và đơn nháp theo tuần giờ Việt Nam; Chăm sóc khách không xem được', async () => {
    const { weekKeys, weekStart } = await import('../../src/server/pk-statistics/bot-scoreboard.js');
    const cur = weekStart(Date.now());
    const iso = (ms: number): string => new Date(ms).toISOString();
    const conv = await mkConv(p1, 'inbox', 'BOT');
    const other = await mkConv(p2, 'inbox', 'KHAC');
    const addTurn = (page: number, convId: string, at: number, o: { outcome: string; reason?: string; draft?: string; customer?: string; ctx?: unknown[]; tools?: unknown[] }) =>
      db.query(
        `INSERT INTO turns (page_id, conversation_id, source, customer_message, route, outcome, outcome_reason, draft_text, tools_used, context_messages, created_at)
         VALUES ($1,$2,'inbox',$3,'ai',$4,$5,$6,$7::jsonb,$8::jsonb,$9)`,
        [page, convId, o.customer ?? 'tư vấn giúp mình', o.outcome, o.reason ?? null, o.draft ?? 'Dạ còn hàng ạ.', JSON.stringify(o.tools ?? []), JSON.stringify(o.ctx ?? []), iso(at)],
      );
    const priced = 'Dạ Whey Gold 5 Lbs giá 1.650.000đ ạ.';
    // Chủ nhật 23:59 giờ VN: còn thuộc tuần trước
    const sun = cur - 60_000;
    // Câu bot gửi từ thứ Bảy tuần trước (đã qua đủ 24 giờ dù hôm nay là thứ mấy), khách nhắn lại sau 30 giây
    const sat = cur - 2 * 86_400_000;
    await addTurn(p1, String(conv), sat, { outcome: 'sent', draft: priced, ctx: [{ from: 'customer', text: 'tư vấn giúp mình' }] });
    await db.query("INSERT INTO messages (conversation_id, sender, text, at) VALUES ($1,'customer','ok shop',$2)", [conv, iso(sat + 30_000)]);
    // Mã hội thoại không phải số (dữ liệu cũ) không làm hỏng truy vấn
    await addTurn(p1, 'pancake_abc', sun, { outcome: 'handoff', reason: 'khách gửi ảnh' });
    await addTurn(p1, String(conv), sun, { outcome: 'drafted', reason: 'Cần kiểm: giá 1.500.000đ không có trong kết quả công cụ' });
    // Thứ Hai 00:00 giờ VN: tuần này. Khách đã hỏi giá ở câu trước nên câu có giá không bị đếm
    await addTurn(p1, String(conv), cur + 1, { outcome: 'sent', draft: priced, customer: 'loại 5 lbs', ctx: [{ from: 'customer', text: 'giá bao nhiêu shop' }, { from: 'page', text: 'Dạ anh hỏi loại nào ạ' }, { from: 'customer', text: 'loại 5 lbs' }], tools: [{ name: 'tim_san_pham', args: {} }] });
    await addTurn(p1, String(conv), cur + 1, { outcome: 'skipped' });
    await addTurn(p2, String(other), cur + 1, { outcome: 'sent' });
    await db.query("INSERT INTO draft_orders (conversation_id, page_id, status, idempotency_key, source, created_at) VALUES ($1,$2,'approved','k-bot','bot',$3)", [conv, p1, iso(sun)]);
    await db.query("INSERT INTO draft_orders (conversation_id, page_id, status, idempotency_key, source, created_at) VALUES ($1,$2,'cancelled','k-staff','staff',$3)", [conv, p1, iso(sun)]);

    type Week = { week: string; turns: number; sent: number; handoff: number; drafted: number; held: number; price_unasked: number; replied: number; replied_base: number; order_convs: number; order_approved: number; handoff_reasons: { reason: string; count: number }[] };
    type Coverage = { selected: { id: number; has_bot: boolean; bot_on: boolean; mode_inbox: string; mode_comment: string }[]; others: { id: number; name: string; turns: number }[] };
    const r = await get<{ weeks: Week[]; coverage: Coverage }>(gvnManager, `/bot-scoreboard?page_ids=${p1}&weeks=2`);
    expect(r.status).toBe(200);
    const [prevKey, curKey] = weekKeys(Date.now(), 2);
    expect(r.body.weeks).toEqual([
      { week: prevKey, turns: 3, sent: 1, handoff: 1, drafted: 1, held: 1, price_unasked: 1, replied: 1, replied_base: 1, order_convs: 1, order_approved: 1, handoff_reasons: [{ reason: 'khách gửi ảnh', count: 1 }] },
      { week: curKey, turns: 1, sent: 1, handoff: 0, drafted: 0, held: 0, price_unasked: 0, replied: 0, replied_base: Date.now() - (cur + 1) >= 86_400_000 ? 1 : 0, order_convs: 0, order_approved: 0, handoff_reasons: [] },
    ]);
    // Gian đang xem: tình trạng bot; gian khác có lượt bot chỉ liệt kê khi người xem có quyền ở gian đó
    expect(r.body.coverage.selected).toMatchObject([{ id: p1, has_bot: false, mode_inbox: 'off', mode_comment: 'off' }]);
    expect(r.body.coverage.others).toEqual([]);
    const adminView = (await (await admin.request(`/bot-scoreboard?page_ids=${p1}&weeks=2`)).json()) as { coverage: Coverage };
    expect(adminView.coverage.others.map((o) => [o.id, o.turns])).toEqual([[p2, 1]]);
    const emptyGian = (await (await admin.request(`/bot-scoreboard?page_ids=${p2}&weeks=2`)).json()) as { weeks: Week[]; coverage: Coverage };
    expect(emptyGian.coverage.others.map((o) => [o.id, o.turns])).toEqual([[p1, 4]]);

    expect((await agent.request(`/bot-scoreboard?page_ids=${p1}`)).status).toBe(403);
    expect((await gvnManager.request(`/bot-scoreboard?page_ids=${p2}`)).status).toBe(404);
    expect((await admin.request(`/bot-scoreboard?page_ids=${p1}&weeks=99`)).status).toBe(400);
    expect(((await (await admin.request(`/bot-scoreboard?page_ids=${p1}`)).json()) as { weeks: Week[] }).weeks).toHaveLength(8);
  });
});
