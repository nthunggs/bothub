// Cài đặt kiểu Pancake trên Postgres thật (bản tạm tự dựng): lưu và đọc tuỳ chọn, thẻ, mẫu, cấu hình xoay vòng,
// gắn thẻ hàng loạt, đánh dấu đã đọc toàn bộ, lịch sử, quyền 403/404. Bỏ qua nếu máy không có Postgres. Chạy: npm run test:db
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

type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let settings: typeof import('../../src/server/api/pk/settings.js').pkSettingsRoutes;
let tools: typeof import('../../src/server/api/inbox-tools.js').inboxToolRoutes;
let pages: typeof import('../../src/server/api/pages.js').pageRoutes;

let seeded: { labels: number; replies: number } | null = null;
let SEED_SQL = '';
let n = 0;
const GVN = 'SP·GVN';
const XYZ = 'SP·XYZ';

async function mkUser(name: string, role = 'agent'): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$2,$3) RETURNING id', [`${name}-${++n}`, name, role]))!.id;
}
async function mkPage(code: string, platform = 'shopee'): Promise<number> {
  return (await db.one<{ id: number }>(
    "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,$2,$3,'shopee',$4,$5,true) RETURNING id",
    [`pg-${++n}`, `Gian ${code}`, platform, `acc-${n}`, code],
  ))!.id;
}
async function mkConv(pageId: number, source = 'inbox', assignee: number | null = null): Promise<number> {
  return (await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_name, status, assignee_user_id, last_message_at, last_customer_at) VALUES ($1,$2,$3,'Khách','staff',$4, now(), now()) RETURNING id",
    [pageId, `c-${++n}`, source, assignee],
  ))!.id;
}

const scopes = (role: UserScope['role'], codes: string[] | 'all'): UserScope[] => [{ role, all: codes === 'all', codes: codes === 'all' ? [] : codes }];
/** Gọi API với một người dùng đã có sẵn trong DB */
function as(id: number, role: AuthUser['role'], sc: UserScope[], name = 'u') {
  const user: AuthUser = { id, username: 'u', display_name: name, role, scopes: sc };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/s', settings);
  app.route('/tools', tools);
  app.route('/pages', pages);
  const call = async (method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> => { // eslint-disable-line @typescript-eslint/no-explicit-any -- phản hồi JSON của bài kiểm
    const r = await app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };
  return { get: (u: string) => call('GET', u), put: (u: string, b: unknown) => call('PUT', u, b), post: (u: string, b: unknown) => call('POST', u, b), del: (u: string) => call('DELETE', u), patch: (u: string, b: unknown) => call('PATCH', u, b) };
}

describe.skipIf(!bin)('cài đặt kiểu Pancake trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgset-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('011_pk_settings.sql');
    seeded = await db.one<{ labels: number; replies: number }>('SELECT (SELECT count(*)::int FROM labels) AS labels, (SELECT count(*)::int FROM quick_replies) AS replies');
    settings = (await import('../../src/server/api/pk/settings.js')).pkSettingsRoutes;
    tools = (await import('../../src/server/api/inbox-tools.js')).inboxToolRoutes;
    pages = (await import('../../src/server/api/pages.js')).pageRoutes;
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
    // TRUNCATE users … CASCADE cũng xoá thẻ và mẫu (khoá ngoài created_by): gieo lại đúng đoạn gieo của migration
    SEED_SQL ||= (await import('node:fs')).readFileSync(path.resolve('db/migrations/011_pk_settings.sql'), 'utf8');
    await db.query('TRUNCATE users, pages, conversations, messages, conversation_reads, user_scopes, audit_log, page_settings, assign_rules, assign_staff, assign_groups, staff_shifts, staff_status RESTART IDENTITY CASCADE');
    await db.query(SEED_SQL.slice(SEED_SQL.indexOf('INSERT INTO labels')));
    n = 0;
  });

  it('migration gieo 9 thẻ và 7 mẫu có lời nguyên văn, không đụng thẻ đã có và chạy lại không nhân đôi', async () => {
    expect(seeded).toEqual({ labels: 9, replies: 7 });
    const labels = await db.query<{ name: string; position: number }>('SELECT name, position FROM labels ORDER BY position');
    expect(labels.map((l) => l.name)).toEqual(['Kiểm hàng', 'Câu hỏi', 'Mua hàng', 'Đã gửi', 'Hết hàng', 'Trả hàng', 'Khiếu nại', 'Hẹn nhắn lại', 'Mua sỉ']);
    const qr = await db.query<{ shortcut: string; page_groups: string[] }>('SELECT shortcut, page_groups FROM quick_replies ORDER BY shortcut');
    expect(qr.map((r) => r.shortcut)).toEqual(['chotdon', 'dathang', 'henlai', 'hethang', 'khieunai', 'kiemdon', 'kiemdonsdt']);
    expect(qr.find((r) => r.shortcut === 'chotdon')!.page_groups).toEqual(['facebook', 'instagram', 'zalo_oa']);
    expect(qr.find((r) => r.shortcut === 'lienhe')).toBeUndefined();
    await db.query("UPDATE labels SET color = '#000000' WHERE name = 'Mua sỉ'");
    await db.query(SEED_SQL.slice(SEED_SQL.indexOf('INSERT INTO labels')));
    expect((await db.one<{ color: string }>("SELECT color FROM labels WHERE name = 'Mua sỉ'"))!.color).toBe('#000000');
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM labels'))!.n).toBe(9);
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM quick_replies'))!.n).toBe(7);
  });

  it('lưu và đọc lại tuỳ chọn; mặc định giờ làm việc 08:00–22:00; nhật ký có trước → sau', async () => {
    const p = await mkPage(GVN);
    const lead = await mkUser('lead', 'agent');
    const leadApi = as(lead, 'agent', scopes('lead', [GVN]), 'lead');
    const api = as(lead, 'admin', [], 'lead');
    const first = await leadApi.get(`/s/${p}`);
    expect(first.status).toBe(200);
    expect(first.json.values.work_hours).toHaveLength(7);
    expect(first.json.values.work_hours[0]).toEqual({ start: 480, end: 1320 });
    expect(first.json.values.conversation_tasks).toBe(true);
    expect(first.json.can_edit).toBe(true);
    expect(first.json.can_system).toBe(false);
    expect(first.json.locked_keys).toEqual(expect.arrayContaining(['work_hours', 'signature', 'private_reply_comment']));
    expect(first.json.locked_keys).not.toContain('notify_sound');

    // Trưởng nhóm CS: tuỳ chọn cá nhân lưu được, cài đặt hệ thống 403 (không lưu nửa chừng)
    expect((await leadApi.put(`/s/${p}/values`, { values: { notify_sound: 'bell', push_unread_top: true, enter_twice_next_unread: 'enter_twice' } })).status).toBe(200);
    expect((await leadApi.put(`/s/${p}/values`, { values: { show_viewer: false, work_hours: Array.from({ length: 7 }, () => null) } })).status).toBe(403);
    expect((await leadApi.get(`/s/${p}`)).json.values.show_viewer).toBe(true);
    const hours = Array.from({ length: 7 }, (_, i) => (i < 5 ? { start: 480, end: 1050 } : null));
    const save = await api.put(`/s/${p}/values`, { values: { skip_sticker: false, work_hours: hours, timezone: 'Asia/Bangkok', signature: { enabled: true, newline: true, text: 'Sample Plus' }, auto_like_comment: true } });
    expect(save.status).toBe(200);
    expect(save.json.changed).toContain('work_hours');
    const again = await api.get(`/s/${p}`);
    expect(again.json.values).toMatchObject({ notify_sound: 'bell', push_unread_top: true, skip_sticker: false, timezone: 'Asia/Bangkok', auto_like_comment: true });
    expect(again.json.values.work_hours).toEqual(hours);
    expect(again.json.values.signature.text).toBe('Sample Plus');
    expect(again.json.supported.auto_like_comment).toBe(true);
    expect(again.json.supported.auto_save_birthday).toBe(true);
    expect(again.json.supported.meta_event_lead).toBe(false);
    expect(again.json.m_me_page_id).toBeNull(); // gian Shopee: không có đường dẫn m.me

    // Lưu lại đúng giá trị cũ: không ghi nhật ký thêm
    const before = (await db.one<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE entity LIKE 'pk_setting:%'"))!.n;
    expect((await api.put(`/s/${p}/values`, { values: { notify_sound: 'bell' } })).json.changed).toEqual([]);
    expect((await db.one<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE entity LIKE 'pk_setting:%'"))!.n).toBe(before);

    const hist = await api.get(`/s/${p}/history?tab=general`);
    const lines = hist.json.entries.flatMap((e: { changes: { label: string; before: string | null; after: string | null }[] }) => e.changes);
    expect(lines).toContainEqual({ label: 'Đẩy những hội thoại chưa đọc lên đầu danh sách hội thoại', before: 'Tắt', after: 'Bật' });
    expect(lines.find((l: { label: string }) => l.label === 'Thời gian làm việc trong ngày')?.after).toContain('T7 nghỉ');
    expect(hist.json.entries[0].user_name).toBe('lead');
  });

  it('endpoint gọn cho khu hội thoại', async () => {
    const p = await mkPage(GVN);
    const u = await mkUser('an');
    const api = as(u, 'admin', []);
    await api.put(`/s/${p}/values`, { values: { enter_twice_next_unread: 'enter_twice', show_viewer: false, signature: { enabled: true, newline: false, text: 'SP' } } });
    const e = await as(u, 'agent', scopes('agent', [GVN])).get(`/s/${p}/effective`);
    expect(e.status).toBe(200);
    expect(e.json).toMatchObject({ page_id: p, notify_browser: true, notify_sound: 'default', push_unread_top: false, enter_twice_next_unread: true, skip_sticker: true, show_assignee: true, show_viewer: false, signature: { enabled: true, newline: false, text: 'SP' } });
    expect(e.json.work_hours).toHaveLength(7);
  });

  it('quyền: ngoài gian 404, Chăm sóc khách xem được nhưng lưu 403, mục chỉ Quản trị thì Trưởng nhóm CS 403, khoá lạ 400, giá trị sai 400', async () => {
    const p = await mkPage(GVN);
    await mkPage(XYZ);
    const u = await mkUser('x');
    const outsider = as(u, 'agent', scopes('lead', [XYZ]));
    expect((await outsider.get(`/s/${p}`)).status).toBe(404);
    expect((await outsider.put(`/s/${p}/values`, { values: { push_unread_top: true } })).status).toBe(404);
    expect((await outsider.get(`/s/${p}/history`)).status).toBe(404);
    expect((await outsider.post(`/s/${p}/tools/mark-all-read`, { kind: 'all' })).status).toBe(404);
    expect((await as(u, 'agent', [] ).get(`/s/${p}`)).status).toBe(404);
    expect((await outsider.get('/s/99999')).status).toBe(404);

    const agent = as(u, 'agent', scopes('agent', [GVN]));
    const view = await agent.get(`/s/${p}`);
    expect(view.status).toBe(200);
    expect(view.json.can_edit).toBe(false);
    expect((await agent.put(`/s/${p}/values`, { values: { push_unread_top: true } })).status).toBe(403);
    expect((await agent.post(`/s/${p}/labels`, { name: 'Mới', color: '#1677ff' })).status).toBe(403);
    expect((await agent.post(`/s/${p}/quick-replies`, { shortcut: 'abc', blocks: ['x'] })).status).toBe(403);
    expect((await agent.put(`/s/${p}/rotation`, { mode: 'self', config: {} })).status).toBe(403);
    expect((await agent.post(`/s/${p}/tools/bulk-label`, { label_id: 1 })).status).toBe(403);
    expect(await db.one('SELECT 1 FROM page_settings')).toBeNull();

    const lead = as(u, 'agent', scopes('lead', [GVN]));
    expect((await lead.put(`/s/${p}/values`, { values: { cross_email_box: 'cs@example.vn' } })).status).toBe(403);
    expect((await lead.put(`/s/${p}/ip-allowlist`, { entries: [{ ip: '1.2.3.4' }] })).status).toBe(403);
    // Cài đặt hệ thống: Trưởng nhóm CS và Quản lý đều 403, chỉ Quản trị
    expect((await lead.put(`/s/${p}/values`, { values: { timezone: 'Asia/Bangkok' } })).status).toBe(403);
    expect((await as(u, 'manager', []).put(`/s/${p}/values`, { values: { private_reply_comment: { enabled: false, templates: ['x'], closings: [], male: 'anh', female: 'chị', unknown: 'bạn' } } })).status).toBe(403);
    expect((await as(u, 'manager', []).post(`/s/${p}/labels`, { name: 'Mới', color: '#1677ff' })).status).toBe(403);
    expect((await as(u, 'manager', []).post(`/s/${p}/tools/mark-all-read`, { kind: 'all' })).status).toBe(403);
    expect((await lead.put(`/s/${p}/values`, { values: { khong_co: true } })).status).toBe(400);
    expect((await as(u, 'admin', []).put(`/s/${p}/values`, { values: { timezone: 'Mars/Olympus' } })).status).toBe(400);
    expect((await lead.put(`/s/${p}/values`, { values: { push_unread_top: 'có' } })).status).toBe(400);
    expect((await lead.put(`/s/${p}/values`, { values: {} })).status).toBe(400);
    expect((await lead.put(`/s/${p}/values`, { values: { eco_country: 'Thái Lan' } })).status).toBe(400);
    expect((await as(u, 'admin', []).put(`/s/${p}/values`, { values: { cross_email_box: 'cs@example.vn' } })).status).toBe(200);
  });

  it('lịch sử: dòng cũ nhắc khoá đã gỡ vẫn tải được, hiện tên khoá thô', async () => {
    const p = await mkPage(GVN);
    const lead = await mkUser('lead');
    const api = as(lead, 'agent', scopes('lead', [GVN]), 'lead');
    await db.query("INSERT INTO audit_log (user_id, action, entity, entity_id, before, after) VALUES ($1,'update','pk_setting:general',$2,$3,$4)", [lead, String(p), JSON.stringify({ eco_country: 'Việt Nam' }), JSON.stringify({ eco_country: 'Thái Lan' })]);
    const res = await api.get(`/s/${p}/history?tab=general`);
    expect(res.status).toBe(200);
    expect(res.json.entries[0].changes).toEqual([{ label: 'eco_country', before: 'Việt Nam', after: 'Thái Lan' }]);
  });

  it('giới hạn IP: chỉ Quản trị, kiểm địa chỉ, giữ người và giờ của dòng không đổi', async () => {
    const p = await mkPage(GVN);
    const a = await mkUser('quantri', 'admin');
    const b = await mkUser('quanly', 'manager');
    const admin = as(a, 'admin', [], 'quantri');
    expect((await admin.put(`/s/${p}/ip-allowlist`, { entries: [{ ip: 'abc' }] })).status).toBe(400);
    expect((await admin.put(`/s/${p}/ip-allowlist`, { entries: [{ ip: '1.2.3.4' }, { ip: '1.2.3.4' }] })).status).toBe(400);
    const r1 = await admin.put(`/s/${p}/ip-allowlist`, { entries: [{ ip: '1.2.3.4', note: 'Văn phòng' }] });
    expect(r1.status).toBe(200);
    expect(r1.json.ip_allowlist[0]).toMatchObject({ ip: '1.2.3.4', note: 'Văn phòng', by: 'quantri' });
    const at = r1.json.ip_allowlist[0].at;
    const r2 = await admin.put(`/s/${p}/ip-allowlist`, { entries: [{ ip: '1.2.3.4', note: 'Văn phòng' }, { ip: '10.0.0.0/24', note: '' }] });
    expect(r2.json.ip_allowlist[0].at).toBe(at);
    expect((await as(b, 'manager', []).put(`/s/${p}/ip-allowlist`, { entries: [] })).status).toBe(403);
    expect((await admin.get(`/s/${p}`)).json.ip_allowlist).toHaveLength(2);
  });

  it('thẻ: thêm, sửa màu, sắp xếp kéo thả, ngưng và dùng lại; API cũ thấy cùng thẻ và mẫu', async () => {
    const p = await mkPage(GVN);
    const u = await mkUser('lead');
    expect((await as(u, 'agent', scopes('lead', [GVN])).post(`/s/${p}/labels`, { name: 'Khách VIP', color: '#F5222D' })).status).toBe(403);
    const api = as(u, 'admin', []);
    const made = await api.post(`/s/${p}/labels`, { name: 'Khách VIP', color: '#F5222D', description: '  Khách mua từ 3 đơn trở lên  ' });
    expect(made.status).toBe(200);
    expect((await api.post(`/s/${p}/labels`, { name: 'Dài', color: '#1677ff', description: 'x'.repeat(201) })).status).toBe(400);
    expect((await api.post(`/s/${p}/labels`, { name: 'khách vip', color: '#1677ff' })).status).toBe(409);
    expect((await api.post(`/s/${p}/labels`, { name: 'Xấu', color: 'đỏ' })).status).toBe(400);
    let list = (await api.get(`/s/${p}/labels`)).json.labels as { id: number; name: string; color: string; tone: number; archived_at: string | null }[];
    expect(list).toHaveLength(10);
    const vip = list.find((l) => l.id === made.json.id)!;
    expect(vip).toMatchObject({ color: '#f5222d', tone: 3, description: 'Khách mua từ 3 đơn trở lên' });
    // Sửa mô tả riêng, rồi bỏ mô tả; sửa tên không đụng mô tả
    expect((await api.put(`/s/${p}/labels/${vip.id}`, { description: 'Ưu tiên trả lời trước' })).status).toBe(200);
    expect((await api.put(`/s/${p}/labels/${vip.id}`, { name: 'Khách VIP' })).status).toBe(200);
    expect(((await api.get(`/s/${p}/labels`)).json.labels as { id: number; description: string | null }[]).find((l) => l.id === vip.id)!.description).toBe('Ưu tiên trả lời trước');
    expect((await api.put(`/s/${p}/labels/${vip.id}`, { description: '' })).status).toBe(200);
    expect(((await api.get(`/s/${p}/labels`)).json.labels as { id: number; description: string | null }[]).find((l) => l.id === vip.id)!.description).toBeNull();
    // Sửa tên và màu
    expect((await api.put(`/s/${p}/labels/${vip.id}`, { name: 'VIP', color: '#722ed1' })).status).toBe(200);
    // API cũ đọc ra đúng tên và tông
    const old = (await api.get('/tools/labels')).json.labels as { id: number; name: string; tone: number }[];
    expect(old.find((l) => l.id === vip.id)).toMatchObject({ name: 'VIP', tone: 4 });
    // Sắp xếp: đưa VIP lên đầu
    const ids = [vip.id, ...list.filter((l) => l.id !== vip.id).map((l) => l.id)];
    expect((await api.put(`/s/${p}/labels/order`, { ids })).status).toBe(200);
    list = (await api.get(`/s/${p}/labels`)).json.labels;
    expect(list[0]!.id).toBe(vip.id);
    // Ngưng sử dụng rồi dùng lại
    await api.put(`/s/${p}/labels/${vip.id}`, { archived: true });
    expect((await api.get(`/s/${p}/labels`)).json.labels.find((l: { id: number }) => l.id === vip.id).archived_at).not.toBeNull();
    await api.put(`/s/${p}/labels/${vip.id}`, { archived: false });
    expect((await api.get(`/s/${p}/labels`)).json.labels.find((l: { id: number }) => l.id === vip.id).archived_at).toBeNull();
    expect((await api.put(`/s/${p}/labels/99999`, { name: 'x' })).status).toBe(404);
    const hist = (await api.get(`/s/${p}/history?tab=tag`)).json.entries.flatMap((e: { changes: { label: string }[] }) => e.changes.map((c) => c.label));
    expect(hist).toEqual(expect.arrayContaining(['Đã thêm thẻ', 'Đã cập nhật thẻ', 'Đã ngưng sử dụng thẻ', 'Đã dùng lại thẻ', 'Đã sắp xếp lại thẻ']));
  });

  it('mẫu trả lời nhanh và chủ đề: tạo, lọc, sửa; API cũ vẫn đọc và sửa được', async () => {
    const p = await mkPage(GVN);
    const u = await mkUser('lead');
    const leadApi = as(u, 'agent', scopes('lead', [GVN]));
    expect((await leadApi.post(`/s/${p}/reply-topics`, { name: 'Chào hỏi', color: '#52c41a' })).status).toBe(403);
    expect((await leadApi.post(`/s/${p}/quick-replies`, { shortcut: 'Chao2', blocks: ['x'] })).status).toBe(403);
    const api = as(u, 'admin', []);
    const topic = await api.post(`/s/${p}/reply-topics`, { name: 'Chào hỏi', color: '#52c41a' });
    expect(topic.status).toBe(200);
    expect((await api.post(`/s/${p}/reply-topics`, { name: 'chào hỏi', color: '#52c41a' })).status).toBe(409);
    const made = await api.post(`/s/${p}/quick-replies`, { shortcut: 'Chao2', topic_id: topic.json.id, blocks: ['Dạ em chào #{FULL_NAME} ạ', 'Em hỗ trợ mình nhé'], page_groups: ['facebook'] });
    expect(made.status).toBe(200);
    expect((await api.post(`/s/${p}/quick-replies`, { shortcut: 'chao2', blocks: ['x'] })).status).toBe(409);
    expect((await api.post(`/s/${p}/quick-replies`, { shortcut: 'Sai!', blocks: ['x'] })).status).toBe(400);
    expect((await api.post(`/s/${p}/quick-replies`, { shortcut: 'abc', blocks: [] })).status).toBe(400);
    expect((await api.post(`/s/${p}/quick-replies`, { shortcut: 'abc', blocks: ['x'], topic_id: 99999 })).status).toBe(400);
    const items = (await api.get(`/s/${p}/quick-replies?topic_id=${topic.json.id}`)).json.items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ shortcut: 'chao2', topic_id: topic.json.id, blocks: ['Dạ em chào #{FULL_NAME} ạ', 'Em hỗ trợ mình nhé'], page_groups: ['facebook'] });
    expect((await api.get(`/s/${p}/quick-replies?q=hethang`)).json.items).toHaveLength(1);
    // API cũ đọc body đã nối khối; mẫu gieo sẵn (một khối) hiện đủ ở API mới
    const old = (await api.get('/tools/quick-replies')).json.items as { shortcut: string; body: string }[];
    expect(old.find((r) => r.shortcut === 'chao2')!.body).toBe('Dạ em chào #{FULL_NAME} ạ\nEm hỗ trợ mình nhé');
    expect((await api.get(`/s/${p}/quick-replies`)).json.items.find((r: { shortcut: string }) => r.shortcut === 'hethang').blocks).toHaveLength(1);
    // Sửa bằng API mới rồi sửa bằng API cũ: cả hai còn chạy
    expect((await api.put(`/s/${p}/quick-replies/${made.json.id}`, { shortcut: 'chao2', topic_id: null, blocks: ['Mới'], page_groups: [] })).status).toBe(200);
    expect((await api.put(`/tools/quick-replies/${made.json.id}`, { shortcut: 'chao2', body: 'Từ API cũ' })).status).toBe(200);
    expect((await api.get(`/s/${p}/quick-replies?q=chao2`)).json.items[0].blocks).toEqual(['Từ API cũ']);
    // Xoá chủ đề: mẫu không mất, chỉ hết chủ đề
    await api.put(`/s/${p}/quick-replies/${made.json.id}`, { shortcut: 'chao2', topic_id: topic.json.id, blocks: ['Mới'], page_groups: [] });
    expect((await api.del(`/s/${p}/reply-topics/${topic.json.id}`)).status).toBe(200);
    expect((await api.get(`/s/${p}/quick-replies?q=chao2`)).json.items[0].topic_id).toBeNull();
    expect((await api.del(`/s/${p}/quick-replies/${made.json.id}`)).status).toBe(200);
    expect((await api.del(`/s/${p}/quick-replies/${made.json.id}`)).status).toBe(404);
  });

  it('thông tin nhân viên cho biến: mỗi người một bản, Chăm sóc khách cũng lưu được phần của mình', async () => {
    const p = await mkPage(GVN);
    const [a, b] = [await mkUser('an'), await mkUser('binh')];
    const ua = as(a, 'agent', scopes('agent', [GVN]));
    expect((await ua.put(`/s/${p}/staff-info`, { text: 'An - 0900000000' })).status).toBe(200);
    expect((await ua.get(`/s/${p}/staff-info`)).json.text).toBe('An - 0900000000');
    expect((await as(b, 'agent', scopes('agent', [GVN])).get(`/s/${p}/staff-info`)).json.text).toBe('');
    expect((await ua.put(`/s/${p}/staff-info`, { text: 'x'.repeat(301) })).status).toBe(400);
    // Không lẫn vào bộ tuỳ chọn
    expect(Object.keys((await ua.get(`/s/${p}`)).json.updated).some((k) => k.startsWith('staff_info'))).toBe(false);
  });

  it('xoay vòng: mặc định theo loại gian; lưu và đọc lại danh sách, nhóm, ca; chỉ Quản trị sửa (cài đặt hệ thống)', async () => {
    const shopee = await mkPage(GVN, 'shopee');
    const zalo = await mkPage(XYZ, 'zalo_personal');
    const [an, binh] = [await mkUser('an'), await mkUser('binh')];
    const lead = await mkUser('lead');
    const mgr = await mkUser('quanly', 'manager');
    const adm = await mkUser('quantri', 'admin');
    await db.query("INSERT INTO user_scopes (user_id, role, all_pages, page_codes) VALUES ($1,'agent',false,$4), ($2,'agent',false,$4), ($3,'lead',false,$4)", [an, binh, lead, [GVN]]);
    const leadApi = as(lead, 'agent', scopes('lead', [GVN]));
    const admApi = as(adm, 'admin', []);
    const def = (await leadApi.get(`/s/${shopee}/rotation`)).json;
    expect(def).toMatchObject({ mode: 'self', saved: false, can: { edit_lists: false, change_mode: false, change_view: false } });
    expect((await admApi.get(`/s/${shopee}/rotation`)).json.can).toEqual({ edit_lists: true, change_mode: true, change_view: true });
    expect(def.config.auto_assign_first_replier).toBe(true);
    // Người có quyền với gian = đủ điều kiện vào danh sách (cả quản lý và quản trị thấy mọi gian)
    expect(def.candidates.map((c: { display_name: string }) => c.display_name).sort()).toEqual(['an', 'binh', 'lead', 'quanly', 'quantri'].sort());
    const zdef = (await as(adm, 'admin', []).get(`/s/${zalo}/rotation`)).json;
    expect(zdef).toMatchObject({ mode: 'off', saved: false });
    expect(zdef.config.view_own_only).toBe(true);

    // Trưởng nhóm CS không sửa được kể cả danh sách; Quản trị sửa
    const same = { mode: 'self', config: def.config, staff: [{ user_id: an, weight: 2, for_messages: true, for_comments: false }, { user_id: binh, weight: 1, for_messages: true, for_comments: true }] };
    expect((await leadApi.put(`/s/${shopee}/rotation`, same)).status).toBe(403);
    const ok = await admApi.put(`/s/${shopee}/rotation`, same);
    expect(ok.status).toBe(200);
    expect(ok.json.saved).toBe(true);
    expect(ok.json.staff).toEqual([{ user_id: an, weight: 2, for_messages: true, for_comments: false }, { user_id: binh, weight: 1, for_messages: true, for_comments: true }]);
    // Đổi chế độ: 403; đổi quyền xem: 403 cả với Quản lý
    expect((await leadApi.put(`/s/${shopee}/rotation`, { ...same, mode: 'custom' })).status).toBe(403);
    const mgrApi = as(mgr, 'manager', []);
    expect((await mgrApi.put(`/s/${shopee}/rotation`, { ...same, config: { ...def.config, view_own_only: true } })).status).toBe(403);
    // Người không có quyền với gian không vào danh sách được
    const stranger = await mkUser('la');
    expect((await admApi.put(`/s/${shopee}/rotation`, { ...same, mode: 'custom', staff: [{ user_id: stranger }] })).status).toBe(400);
    expect((await mgrApi.put(`/s/${shopee}/rotation`, { mode: 'custom', config: { ...def.config, view_include_unassigned: true, max_waiting: { enabled: true, limit: 5 } } })).status).toBe(403);
    expect((await as(adm, 'admin', []).put(`/s/${shopee}/rotation`, { mode: 'custom', config: { ...def.config, view_include_unassigned: true, max_waiting: { enabled: true, limit: 5 } } })).status).toBe(400);

    // Quản trị đổi chế độ sang "Tuỳ chọn tài khoản" kèm cấu hình chi tiết, nhóm và ca (Quản lý 403)
    const cfg = { ...def.config, split_mode: 'prefer_online', shuffle: true, primary_count: 1, extra_assign: { enabled: true, after_minutes: 10, retries: 1 }, max_waiting: { enabled: true, limit: 10 }, assign_time: 'work_hours', auto_shift: true };
    expect((await mgrApi.put(`/s/${shopee}/rotation`, { ...same, mode: 'custom' })).status).toBe(403);
    const full = await admApi.put(`/s/${shopee}/rotation`, {
      mode: 'custom', config: cfg, staff: same.staff,
      groups: [{ name: 'Nhóm #1', weight: 2, user_ids: [an] }, { name: 'Nhóm #2', weight: 1, user_ids: [binh, lead] }],
      shifts: [{ name: 'Ca ngày', weekdays: [0, 1, 2, 3, 4], start_min: 480, end_min: 1050, split_mode: 'even', members: [{ user_id: an, weight: 1, status: 'available' }] }, { name: 'Ca tối', weekdays: [0, 1, 2, 3, 4, 5, 6], start_min: 1050, end_min: 1320, split_mode: 'prefer_online', members: [{ user_id: binh, weight: 2, status: 'away' }] }],
    });
    expect(full.status).toBe(200);
    const read = (await leadApi.get(`/s/${shopee}/rotation`)).json;
    expect(read.mode).toBe('custom');
    expect(read.config).toMatchObject({ split_mode: 'prefer_online', shuffle: true, primary_count: 1, extra_assign: { enabled: true, after_minutes: 10, retries: 1 }, max_waiting: { enabled: true, limit: 10 }, assign_time: 'work_hours', auto_shift: true });
    expect(read.groups.map((g: { name: string; weight: number; user_ids: number[] }) => [g.name, g.weight, g.user_ids])).toEqual([['Nhóm #1', 2, [an]], ['Nhóm #2', 1, [binh, lead].sort((x, y) => x - y)]]);
    expect(read.shifts.map((s: { name: string; weekdays: number[]; start_min: number; members: unknown[] }) => [s.name, s.weekdays.length, s.start_min, s.members.length])).toEqual([['Ca ngày', 5, 480, 1], ['Ca tối', 7, 1050, 1]]);
    // Lưu lại với một nhóm, một ca: các dòng còn lại bị bỏ; nhóm cũ giữ id
    const keepGroup = read.groups[0];
    await admApi.put(`/s/${shopee}/rotation`, { mode: 'custom', config: cfg, groups: [{ id: keepGroup.id, name: 'Đổi tên', weight: 3, user_ids: [] }], shifts: [] });
    const read2 = (await leadApi.get(`/s/${shopee}/rotation`)).json;
    expect(read2.groups).toHaveLength(1);
    expect(read2.groups[0]).toMatchObject({ id: keepGroup.id, name: 'Đổi tên', weight: 3, user_ids: [] });
    expect(read2.shifts).toEqual([]);
    expect(read2.staff).toHaveLength(2); // không gửi staff thì không đụng
    // Nhóm của gian khác không sửa được qua id
    const other = await db.one<{ id: number }>('INSERT INTO assign_groups (page_id, name) VALUES ($1,$2) RETURNING id', [zalo, 'Nhóm gian khác']);
    expect((await admApi.put(`/s/${shopee}/rotation`, { mode: 'custom', config: cfg, groups: [{ id: other!.id, name: 'x', user_ids: [] }] })).status).toBe(400);
    expect((await db.one<{ name: string }>('SELECT name FROM assign_groups WHERE id=$1', [other!.id]))!.name).toBe('Nhóm gian khác');
    // Nhật ký xoay vòng
    const hist = (await leadApi.get(`/s/${shopee}/history?tab=rotation`)).json.entries.flatMap((e: { changes: { label: string }[] }) => e.changes.map((c) => c.label));
    expect(hist).toEqual(expect.arrayContaining(['Chế độ phân công', 'Danh sách tài khoản', 'Cách thức chia hội thoại']));
  });

  it('trạng thái nhận: tự đổi Đang nhận/Tạm vắng, Khoá nhận chỉ Trưởng nhóm CS trở lên', async () => {
    const p = await mkPage(GVN);
    const [an, binh, lead] = [await mkUser('an'), await mkUser('binh'), await mkUser('lead')];
    await db.query("INSERT INTO user_scopes (user_id, role, all_pages, page_codes) VALUES ($1,'agent',false,$3), ($2,'agent',false,$3)", [an, binh, [GVN]]);
    const a = as(an, 'agent', scopes('agent', [GVN]));
    const l = as(lead, 'agent', scopes('lead', [GVN]));
    expect((await a.put(`/s/${p}/rotation/status`, { user_id: an, status: 'away' })).status).toBe(200);
    expect((await a.put(`/s/${p}/rotation/status`, { user_id: an, status: 'lock' })).status).toBe(403);
    expect((await a.put(`/s/${p}/rotation/status`, { user_id: binh, status: 'away' })).status).toBe(403);
    expect((await l.put(`/s/${p}/rotation/status`, { user_id: an, status: 'lock' })).status).toBe(200);
    expect((await a.put(`/s/${p}/rotation/status`, { user_id: an, status: 'available' })).status).toBe(403); // khoá thì tự gỡ không được
    expect((await l.put(`/s/${p}/rotation/status`, { user_id: 99999, status: 'away' })).status).toBe(404);
    expect((await l.get(`/s/${p}/rotation`)).json.statuses).toEqual({ [an]: 'lock' });
    expect((await l.put(`/s/${p}/rotation/status`, { user_id: an, status: 'available' })).status).toBe(200);
  });

  it('đánh dấu đã đọc toàn bộ: làm thật cho người đang đăng nhập, đúng loại và đúng gian', async () => {
    const p = await mkPage(GVN);
    const p2 = await mkPage(XYZ);
    const [an, binh] = [await mkUser('an'), await mkUser('binh')];
    const msg = await mkConv(p, 'inbox');
    const cmt = await mkConv(p, 'comment');
    const other = await mkConv(p2, 'inbox');
    const reads = async (u: number): Promise<number[]> => (await db.query<{ conversation_id: number }>('SELECT conversation_id FROM conversation_reads WHERE user_id=$1 ORDER BY 1', [u])).map((r) => Number(r.conversation_id));
    // Áp dụng cho cả đội nên chỉ Quản trị bấm được
    expect((await as(binh, 'agent', scopes('lead', [GVN])).post(`/s/${p}/tools/mark-all-read`, { kind: 'message' })).status).toBe(403);
    const a = as(an, 'admin', []);
    const r1 = await a.post(`/s/${p}/tools/mark-all-read`, { kind: 'message' });
    expect(r1.json.count).toBe(1);
    expect(await reads(an)).toEqual([msg]);
    expect((await a.post(`/s/${p}/tools/mark-all-read`, { kind: 'all' })).json.count).toBe(2);
    expect(await reads(an)).toEqual([msg, cmt]);
    expect(await reads(binh)).toEqual([]);
    expect(await reads(an)).not.toContain(other);
    expect((await a.post(`/s/${p}/tools/mark-all-read`, { kind: 'xyz' })).status).toBe(400);
    // Tin khách đến sau đó vẫn là chưa đọc: mốc đọc là "bây giờ", không phải vô hạn
    const mark = (await db.one<{ t: string }>('SELECT last_read_at AS t FROM conversation_reads WHERE user_id=$1 AND conversation_id=$2', [an, msg]))!;
    expect(new Date(mark.t).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('công cụ làm mới xem trước link: Chăm sóc khách 403, link nội bộ 400 (không gọi đi đâu); tình trạng quảng cáo TikTok đọc từ bảng kết nối', async () => {
    const p = await mkPage(GVN);
    const lead = as(await mkUser('lead'), 'admin', []);
    const agent = as(await mkUser('an'), 'agent', scopes('agent', [GVN]));
    expect((await agent.post(`/s/${p}/tools/refresh-preview`, { url: 'https://example.com/' })).status).toBe(403);
    expect((await as(await mkUser('tn'), 'agent', scopes('lead', [GVN])).post(`/s/${p}/tools/refresh-preview`, { url: 'https://example.com/' })).status).toBe(403);
    expect((await lead.post(`/s/${p}/tools/refresh-preview`, { url: 'https://127.0.0.1/admin' })).status).toBe(400);
    expect((await lead.post(`/s/${p}/tools/refresh-preview`, { url: 'ftp://example.com/x' })).status).toBe(400);
    expect((await lead.post(`/s/${p}/tools/refresh-preview`, {})).status).toBe(400);

    await db.query('TRUNCATE ads_connections RESTART IDENTITY CASCADE');
    expect((await agent.get(`/s/${p}/tools/tiktok-ads`)).json).toEqual({ connected: false, ok: null });
    await db.query("INSERT INTO ads_connections (platform, label, server_url, token_enc, last_check_ok) VALUES ('meta','Meta','https://m.example.com','x',true)");
    expect((await agent.get(`/s/${p}/tools/tiktok-ads`)).json.connected).toBe(false);
    await db.query("INSERT INTO ads_connections (platform, label, server_url, token_enc, last_check_ok) VALUES ('tiktok','TikTok','https://t.example.com','x',true)");
    expect((await agent.get(`/s/${p}/tools/tiktok-ads`)).json).toEqual({ connected: true, ok: true });
    await db.query("UPDATE ads_connections SET last_check_ok=false WHERE platform='tiktok'");
    expect((await agent.get(`/s/${p}/tools/tiktok-ads`)).json).toEqual({ connected: false, ok: false });
  });

  it('gắn thẻ hàng loạt: lọc theo thời gian, nhân viên, thẻ hiện tại; bỏ qua hội thoại đã có thẻ; đếm trước; tôn trọng "Gắn nhiều thẻ"', async () => {
    const p = await mkPage(GVN);
    const p2 = await mkPage(XYZ);
    const lead = await mkUser('lead');
    const staff = await mkUser('an');
    expect((await as(lead, 'agent', scopes('lead', [GVN])).post(`/s/${p}/tools/bulk-label`, { label_id: 1, dry_run: true })).status).toBe(403);
    const api = as(lead, 'admin', []);
    const labelId = (name: string): Promise<number> => db.one<{ id: number }>('SELECT id FROM labels WHERE name=$1', [name]).then((r) => r!.id);
    const [khieuNai, cauHoi, muaHang] = [await labelId('Khiếu nại'), await labelId('Câu hỏi'), await labelId('Mua hàng')];
    const c1 = await mkConv(p, 'inbox', staff);
    const c2 = await mkConv(p, 'inbox', staff);
    const c3 = await mkConv(p, 'inbox', null);
    const c4 = await mkConv(p, 'inbox', staff);
    const far = await mkConv(p2, 'inbox', staff);
    await db.query("UPDATE conversations SET last_message_at = now() - interval '10 days' WHERE id=$1", [c4]);
    await db.query('INSERT INTO conversation_labels (conversation_id, label_id) VALUES ($1,$2), ($3,$4)', [c1, khieuNai, c2, cauHoi]);
    const has = async (c: number, l: number): Promise<boolean> => !!(await db.one('SELECT 1 FROM conversation_labels WHERE conversation_id=$1 AND label_id=$2', [c, l]));

    const dry = await api.post(`/s/${p}/tools/bulk-label`, { label_id: khieuNai, dry_run: true });
    expect(dry.json).toMatchObject({ matched: 3, tagged: 3, skipped: 0 }); // c1 đã có thẻ này nên không tính
    expect(await has(c2, khieuNai)).toBe(false);
    // Lọc nhân viên + trong 7 ngày gần đây
    const from = new Date(Date.now() - 7 * 86400_000).toISOString();
    const run = await api.post(`/s/${p}/tools/bulk-label`, { label_id: khieuNai, assignee_user_id: staff, from });
    expect(run.json).toMatchObject({ ok: true, matched: 1, tagged: 1 });
    expect([await has(c2, khieuNai), await has(c3, khieuNai), await has(c4, khieuNai), await has(far, khieuNai)]).toEqual([true, false, false, false]);
    // Chỉ hội thoại chưa ai phụ trách
    expect((await api.post(`/s/${p}/tools/bulk-label`, { label_id: muaHang, assignee_user_id: 0 })).json.tagged).toBe(1);
    expect(await has(c3, muaHang)).toBe(true);
    // Chỉ hội thoại đang có thẻ "Câu hỏi"
    expect((await api.post(`/s/${p}/tools/bulk-label`, { label_id: muaHang, has_label_id: cauHoi })).json.tagged).toBe(1);
    expect(await has(c2, muaHang)).toBe(true);
    // Tắt "Gắn nhiều thẻ": hội thoại đã có thẻ khác bị bỏ qua
    await api.put(`/s/${p}/values`, { values: { multi_label: false } });
    const single = await api.post(`/s/${p}/tools/bulk-label`, { label_id: await labelId('Hết hàng') });
    expect(single.json.tagged).toBe(1); // chỉ c4 chưa có thẻ nào
    expect(single.json.skipped).toBe(3);
    // Thẻ ngưng sử dụng, thẻ không có, khoảng thời gian ngược
    await api.put(`/s/${p}/labels/${khieuNai}`, { archived: true });
    expect((await api.post(`/s/${p}/tools/bulk-label`, { label_id: khieuNai })).status).toBe(409);
    expect((await api.post(`/s/${p}/tools/bulk-label`, { label_id: 99999 })).status).toBe(404);
    expect((await api.post(`/s/${p}/tools/bulk-label`, { label_id: cauHoi, from: new Date().toISOString(), to: from })).status).toBe(400);
  });

  it('phân quyền: bảng 12 ô, người xếp đúng hàng theo vai hiệu lực trên gian, chưa có vai thì Mất quyền', async () => {
    const p = await mkPage(GVN);
    const [adm, mgr, lead, agent, none, outside] = [await mkUser('qt', 'admin'), await mkUser('ql', 'manager'), await mkUser('tn'), await mkUser('cs'), await mkUser('chua'), await mkUser('gianban')];
    await db.query("INSERT INTO user_scopes (user_id, role, all_pages, page_codes) VALUES ($1,'lead',false,$4), ($2,'agent',false,$4), ($3,'lead',false,$5)", [lead, agent, outside, [GVN], [XYZ]]);
    const r = await as(agent, 'agent', scopes('agent', [GVN])).get(`/s/${p}/permissions`);
    expect(r.status).toBe(200);
    expect(r.json.columns).toHaveLength(12);
    const names = (role: string): string[] => r.json.rows.find((x: { role: string }) => x.role === role).people.map((x: { display_name: string }) => x.display_name).sort();
    expect(names('admin')).toEqual(['qt']);
    expect(names('manager')).toEqual(['ql']);
    expect(names('lead')).toEqual(['tn']);
    expect(names('agent')).toEqual(['cs']);
    expect(names('none')).toEqual(['chua', 'gianban']);
    expect([adm, mgr, none, outside].length).toBe(4);
    expect((await as(none, 'agent', []).get(`/s/${p}/permissions`)).status).toBe(404);
  });

  it('lịch sử: chỉ của đúng gian và đúng tab, mới nhất trước, phân trang', async () => {
    const p = await mkPage(GVN);
    const p2 = await mkPage(XYZ);
    const lead = await mkUser('lead');
    const api = as(lead, 'agent', scopes('lead', 'all'));
    for (let i = 0; i < 4; i++) await api.put(`/s/${p}/values`, { values: { push_unread_top: i % 2 === 0 } });
    await api.put(`/s/${p2}/values`, { values: { push_unread_top: true } });
    await api.put(`/s/${p}/values`, { values: { show_assignee: false } });
    const page1 = (await api.get(`/s/${p}/history?tab=general&limit=3`)).json;
    expect(page1.entries).toHaveLength(3);
    expect(page1.entries[0].changes[0].label).toBe('Hiển thị tài khoản được phân công chính');
    expect(page1.next_before).not.toBeNull();
    const page2 = (await api.get(`/s/${p}/history?tab=general&limit=3&before=${page1.next_before}`)).json;
    expect(page2.entries).toHaveLength(2);
    expect((await api.get(`/s/${p}/history?tab=tag`)).json.entries).toEqual([]);
    expect((await api.get(`/s/${p}/history?tab=sai`)).status).toBe(400);
  });

  it('khôi phục từ lịch sử: về giá trị trước, thêm dòng mới, lần hai không có gì để khôi phục, quyền và gian khác', async () => {
    const p = await mkPage(GVN);
    await mkPage(XYZ);
    // skip_sticker là cài đặt hệ thống: dùng Quản trị để có dòng lịch sử hai khoá
    const lead = as(await mkUser('lead'), 'admin', []);
    expect((await lead.put(`/s/${p}/values`, { values: { push_unread_top: true, skip_sticker: false } })).status).toBe(200);
    const entry = (await lead.get(`/s/${p}/history?tab=general`)).json.entries[0];
    expect(entry.restorable).toBe(true);
    const url = `/s/${p}/history/${entry.id}/restore`;

    const preview = await lead.post(url, { dry_run: true });
    expect(preview.status).toBe(200);
    expect(preview.json.plan.map((x: { key: string }) => x.key).sort()).toEqual(['push_unread_top', 'skip_sticker']);
    expect((await lead.get(`/s/${p}`)).json.values.push_unread_top).toBe(true); // xem trước không lưu gì

    const logs = async (): Promise<number> => (await db.one<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE entity LIKE 'pk_setting:%'"))!.n;
    const n0 = await logs();
    const r = await lead.post(url, {});
    expect(r.status).toBe(200);
    expect(r.json.changed.sort()).toEqual(['push_unread_top', 'skip_sticker']);
    const after = (await lead.get(`/s/${p}`)).json.values;
    expect(after.push_unread_top).toBe(false);
    expect(after.skip_sticker).toBe(true);
    expect(await logs()).toBe(n0 + 1);
    const top = (await lead.get(`/s/${p}/history?tab=general`)).json.entries[0];
    expect(top).toMatchObject({ code: 'PK_SETTING_RESTORE', restored_from: entry.id, user_name: 'lead' });
    expect(top.changes.map((c: { label: string }) => c.label)).not.toContain('restored_from');

    // Lần hai: không còn gì để khôi phục, không sinh dòng lịch sử
    const again = await lead.post(url, {});
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ changed: [], nothing_to_restore: true });
    expect(await logs()).toBe(n0 + 1);

    // Dòng khôi phục cũng khôi phục ngược lại được
    expect((await lead.post(`/s/${p}/history/${top.id}/restore`, {})).json.changed).toHaveLength(2);
    expect((await lead.get(`/s/${p}`)).json.values.push_unread_top).toBe(true);

    // Quyền và phạm vi
    const agent = as(await mkUser('cs'), 'agent', scopes('agent', [GVN]));
    expect((await agent.post(url, {})).status).toBe(403);
    const outsider = as(await mkUser('ngoai'), 'agent', scopes('lead', [XYZ]));
    expect((await outsider.post(url, {})).status).toBe(404);
    expect((await lead.post(`/s/${p}/history/99999999/restore`, {})).status).toBe(404);
    const p2 = await mkPage('SP·ABC');
    const lead2 = as(await mkUser('lead2'), 'agent', scopes('lead', ['SP·ABC']));
    expect((await lead2.post(`/s/${p2}/history/${entry.id}/restore`, {})).status).toBe(404); // dòng của gian khác

    // Dòng không phải đổi giá trị (thẻ) không khôi phục được
    expect((await lead.post(`/s/${p}/labels`, { name: `Thẻ thử khôi phục ${p}`, color: '#cf1322' })).status).toBe(200);
    const ev = (await lead.get(`/s/${p}/history?tab=tag`)).json.entries[0];
    expect(ev.restorable).toBe(false);
    expect((await lead.post(`/s/${p}/history/${ev.id}/restore`, {})).status).toBe(400);
  });

  it('khôi phục: thiếu quyền một khoá thì từ chối cả lần, khoá đã gỡ khỏi registry hay giá trị hỏng thì bỏ qua êm', async () => {
    const p = await mkPage(GVN);
    const lead = as(await mkUser('lead'), 'agent', scopes('lead', [GVN]));
    await lead.put(`/s/${p}/values`, { values: { push_unread_top: true } });
    const mk = async (before: Record<string, unknown>, after: Record<string, unknown>): Promise<number> =>
      (await db.one<{ id: number }>("INSERT INTO audit_log (action, entity, entity_id, before, after) VALUES ('PK_SETTING_UPDATE','pk_setting:general',$1,$2,$3) RETURNING id", [String(p), JSON.stringify(before), JSON.stringify(after)]))!.id;

    // Một khoá chỉ Quản trị sửa: Trưởng nhóm CS nhận 403 và khoá còn lại cũng không đổi
    const mixed = await mk({ push_unread_top: false, cross_email_box: 'a@b.vn' }, { push_unread_top: true, cross_email_box: 'c@d.vn' });
    expect((await lead.post(`/s/${p}/history/${mixed}/restore`, {})).status).toBe(403);
    expect((await lead.get(`/s/${p}`)).json.values.push_unread_top).toBe(true);
    const admin = as(await mkUser('qt', 'admin'), 'admin', scopes('admin', 'all'));
    expect((await admin.post(`/s/${p}/history/${mixed}/restore`, {})).json.changed.sort()).toEqual(['cross_email_box', 'push_unread_top']);

    // Khoá lạ (đã gỡ) và giá trị không còn hợp lệ: bỏ qua, khoá hợp lệ vẫn khôi phục
    await lead.put(`/s/${p}/values`, { values: { push_unread_top: true } });
    const stale = await mk({ khoa_da_go: 1, notify_sound: 'khong_co', push_unread_top: false }, { push_unread_top: true });
    const r = await lead.post(`/s/${p}/history/${stale}/restore`, {});
    expect(r.status).toBe(200);
    expect(r.json.changed).toEqual(['push_unread_top']);
    expect(r.json.skipped).toContain('khoa_da_go');
    expect(r.json.skipped).toHaveLength(2);
    expect((await lead.get(`/s/${p}`)).json.values.push_unread_top).toBe(false);

    // Dòng chỉ còn khoá đã gỡ: không có nút, gọi thẳng thì không có gì để khôi phục
    const dead = await mk({ khoa_da_go: 1 }, { khoa_da_go: 2 });
    expect((await lead.get(`/s/${p}/history?tab=general`)).json.entries.find((e: { id: number }) => e.id === dead).restorable).toBe(false);
    expect((await lead.post(`/s/${p}/history/${dead}/restore`, {})).json).toMatchObject({ changed: [], nothing_to_restore: true, skipped: ['khoa_da_go'] });
  });

  it('tự sửa câu chữ: công tắc theo gian mặc định tắt; danh sách từ gõ tắt dùng chung, chỉ Quản trị sửa; thử câu không gửi gì', async () => {
    await db.query("DELETE FROM settings WHERE key='text_fix_words'");
    const p = await mkPage(GVN);
    const lead = as(await mkUser('lead'), 'agent', scopes('lead', [GVN]));
    const admin = as(await mkUser('qt', 'admin'), 'admin', scopes('admin', 'all'));

    expect((await lead.get(`/s/${p}`)).json.values.text_fix).toBe(false);
    expect((await lead.put(`/s/${p}/values`, { values: { text_fix: true } })).status).toBe(403);
    expect((await admin.put(`/s/${p}/values`, { values: { text_fix: true } })).json.changed).toEqual(['text_fix']);

    const first = await lead.get(`/s/${p}/text-fix`);
    expect(first.json).toMatchObject({ custom: false, can_edit_words: false });
    expect(first.json.words).toContainEqual({ from: 'ko', to: 'không' });
    // Thử câu với danh sách đang lưu, rồi với danh sách đang sửa dở trên màn hình
    expect((await lead.post(`/s/${p}/text-fix/preview`, { text: 'ko có sp này ạ' })).json.text).toBe('Không có sản phẩm này ạ.');
    expect((await lead.post(`/s/${p}/text-fix/preview`, { text: 'dc ạ', words: [{ from: 'dc', to: 'được' }] })).json.text).toBe('Được ạ.');

    expect((await lead.put(`/s/${p}/text-fix/words`, { words: [{ from: 'dc', to: 'được' }] })).status).toBe(403);
    expect((await admin.put(`/s/${p}/text-fix/words`, { words: [{ from: 'k o', to: 'không' }] })).status).toBe(400);
    const saved = await admin.put(`/s/${p}/text-fix/words`, { words: [{ from: 'dc', to: 'được' }] });
    expect(saved.json).toMatchObject({ ok: true, custom: true, can_edit_words: true, words: [{ from: 'dc', to: 'được' }] });
    // Danh sách riêng thay hẳn danh sách ban đầu, và áp cho mọi gian
    const other = await mkPage(XYZ);
    const leadAll = as(await mkUser('lead2'), 'agent', scopes('lead', 'all'));
    expect((await leadAll.get(`/s/${other}/text-fix`)).json.words).toEqual([{ from: 'dc', to: 'được' }]);
    expect((await lead.post(`/s/${p}/text-fix/preview`, { text: 'ko dc ạ' })).json.text).toBe('Ko được ạ.');
    const log = await db.one<{ after: Record<string, unknown> }>("SELECT after FROM audit_log WHERE action='SETTINGS_UPDATE' ORDER BY id DESC LIMIT 1");
    expect(log?.after).toEqual({ text_fix_words: [{ from: 'dc', to: 'được' }] });
    await db.query("DELETE FROM settings WHERE key='text_fix_words'");
  });

  it('đổi ký hiệu gian: quyền của nhân viên đi theo ký hiệu mới, gian khác không đổi', async () => {
    const p = await mkPage(GVN);
    await mkPage(XYZ);
    const [an, binh] = [await mkUser('an'), await mkUser('binh')];
    await db.query("INSERT INTO user_scopes (user_id, role, all_pages, page_codes) VALUES ($1,'agent',false,$3), ($2,'lead',false,$4)", [an, binh, [GVN, XYZ], [XYZ]]);
    const admin = as(await mkUser('qt', 'admin'), 'admin', scopes('admin', 'all'));
    // Ký hiệu dài tới 10 ký tự sau dấu chấm; dài hơn thì từ chối
    expect((await admin.patch(`/pages/${p}`, { code: 'SP·GYMPLAZAVN1' })).status).toBe(400);
    expect((await admin.patch(`/pages/${p}`, { code: 'SP·GSOFFICAL1' })).json).toMatchObject({ ok: true, changed: true });
    const rows = await db.query<{ user_id: number; page_codes: string[] }>('SELECT user_id, page_codes FROM user_scopes ORDER BY user_id');
    expect(rows).toEqual([{ user_id: an, page_codes: ['SP·GSOFFICAL1', XYZ] }, { user_id: binh, page_codes: [XYZ] }]);
    // Trùng ký hiệu của gian khác: từ chối và quyền giữ nguyên
    expect((await admin.patch(`/pages/${p}`, { code: XYZ })).status).toBe(409);
    expect((await db.one<{ page_codes: string[] }>('SELECT page_codes FROM user_scopes WHERE user_id=$1', [an]))?.page_codes).toEqual(['SP·GSOFFICAL1', XYZ]);
  });
});
