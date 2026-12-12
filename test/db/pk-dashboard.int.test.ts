// Kiểm Bảng điều khiển trên Postgres thật (bản tạm tự dựng): phạm vi gian, ghim/ẩn riêng từng người, nhóm gộp trang.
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
let routes: typeof import('../../src/server/api/pk/dashboard.js').pkDashboardRoutes;
let n = 0;

async function mkUser(name: string): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$2,$3) RETURNING id', [`${name}-${++n}`, name, 'agent']))!.id;
}
async function mkPage(code: string | null, platform = 'facebook', name = `Gian ${code ?? n}`): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO pages (pancake_page_id, name, platform, code) VALUES ($1,$2,$3,$4) RETURNING id', [`pg-${++n}`, name, platform, code]))!.id;
}

function asUser(id: number, role: AuthUser['role'], codes: string[] = []): Hono<AppEnv> {
  const a = new Hono<AppEnv>();
  a.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
  a.use('*', async (c, next) => {
    c.set('user', { id, username: 'u', display_name: 'U', role, scopes: codes.length ? [{ role: 'agent', all: false, codes }] : [] });
    await next();
  });
  a.route('/', routes);
  return a;
}
const send = (method: string, body?: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const listIds = async (a: Hono<AppEnv>): Promise<number[]> => ((await (await a.request('/')).json()) as { pages: { id: number }[] }).pages.map((p) => p.id);

describe.skipIf(!bin)('Bảng điều khiển trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pg-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('009_pk_dashboard.sql');
    routes = (await import('../../src/server/api/pk/dashboard.js')).pkDashboardRoutes;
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
    await db.query('TRUNCATE users, pages, audit_log RESTART IDENTITY CASCADE');
    n = 0;
  });

  it('chỉ trả gian trong phạm vi: nhân viên thấy gian của mình, Quản trị thấy hết, gian chưa có ký hiệu chỉ Quản trị thấy', async () => {
    const u = await mkUser('an');
    const a = await mkPage('SP·AAA');
    const b = await mkPage('SP·BBB');
    const noCode = await mkPage(null);
    expect(await listIds(asUser(u, 'agent', ['SP·AAA']))).toEqual([a]);
    expect((await listIds(asUser(u, 'admin'))).sort()).toEqual([a, b, noCode].sort());
    expect(await listIds(asUser(u, 'agent'))).toEqual([]);
    expect(await (await asUser(u, 'agent', ['SP·AAA']).request('/')).json()).toMatchObject({ can_connect: false });
  });

  it('ghim và ẩn lưu riêng từng người; ghim lên đầu', async () => {
    const u1 = await mkUser('an');
    const u2 = await mkUser('binh');
    const p1 = await mkPage('SP·AAA', 'facebook', 'A gian');
    const p2 = await mkPage('SP·BBB', 'facebook', 'B gian');
    const one = asUser(u1, 'admin');
    const two = asUser(u2, 'admin');
    expect((await one.request(`/prefs/${p2}`, send('PUT', { pinned: true }))).status).toBe(200);
    expect((await one.request(`/prefs/${p1}`, send('PUT', { hidden: true }))).status).toBe(200);
    const mine = ((await (await one.request('/')).json()) as { pages: { id: number; pinned: boolean; hidden: boolean }[] }).pages;
    expect(mine.map((p) => [p.id, p.pinned, p.hidden])).toEqual([[p2, true, false], [p1, false, true]]);
    const theirs = ((await (await two.request('/')).json()) as { pages: { id: number; pinned: boolean; hidden: boolean }[] }).pages;
    expect(theirs.map((p) => [p.id, p.pinned, p.hidden])).toEqual([[p1, false, false], [p2, false, false]]);
    // Đổi một cờ không xoá cờ kia
    await one.request(`/prefs/${p2}`, send('PUT', { hidden: true }));
    expect(await db.one('SELECT pinned, hidden FROM user_page_prefs WHERE user_id=$1 AND page_id=$2', [u1, p2])).toMatchObject({ pinned: true, hidden: true });
    expect(await db.one("SELECT 1 FROM audit_log WHERE action='PK_PAGE_PREF'")).not.toBeNull();
  });

  it('không ghim được gian ngoài phạm vi (404)', async () => {
    const u = await mkUser('an');
    await mkPage('SP·AAA');
    const out = await mkPage('SP·BBB');
    const res = await asUser(u, 'agent', ['SP·AAA']).request(`/prefs/${out}`, send('PUT', { pinned: true }));
    expect(res.status).toBe(404);
    expect(await db.one('SELECT 1 FROM user_page_prefs')).toBeNull();
  });

  it('nhóm gộp trang: tạo, trùng tên 409, gian ngoài phạm vi 404, sửa, xoá; người khác không đụng được', async () => {
    const u1 = await mkUser('an');
    const u2 = await mkUser('binh');
    const a = await mkPage('SP·AAA');
    const b = await mkPage('SP·BBB');
    const c = await mkPage('SP·CCC');
    const one = asUser(u1, 'agent', ['SP·AAA', 'SP·BBB']);
    const created = await one.request('/groups', send('POST', { name: 'Nhóm 1', page_ids: [a, b, a] }));
    expect(created.status).toBe(200);
    const g = ((await created.json()) as { group: { id: number; page_ids: number[] } }).group;
    expect(g.page_ids).toEqual([a, b]);
    expect((await one.request('/groups', send('POST', { name: 'Nhóm 1', page_ids: [] }))).status).toBe(409);
    expect((await one.request('/groups', send('POST', { name: 'Nhóm 2', page_ids: [a, c] }))).status).toBe(404);
    expect((await one.request(`/groups/${g.id}`, send('PATCH', { page_ids: [b], name: 'Đổi tên' }))).status).toBe(200);
    const listed = (await (await one.request('/')).json()) as { groups: { name: string; page_ids: number[] }[] };
    expect(listed.groups).toEqual([expect.objectContaining({ name: 'Đổi tên', page_ids: [b] })]);
    // Người khác không thấy, không sửa, không xoá nhóm này
    const two = asUser(u2, 'admin');
    expect(((await (await two.request('/')).json()) as { groups: unknown[] }).groups).toEqual([]);
    expect((await two.request(`/groups/${g.id}`, send('PATCH', { name: 'X' }))).status).toBe(404);
    expect((await two.request(`/groups/${g.id}`, send('DELETE'))).status).toBe(404);
    expect((await one.request(`/groups/${g.id}`, send('DELETE'))).status).toBe(200);
    expect(await db.one('SELECT 1 FROM user_page_groups')).toBeNull();
  });

  it('phạm vi thu hẹp thì nhóm cũ chỉ còn gian còn thấy', async () => {
    const u = await mkUser('an');
    const a = await mkPage('SP·AAA');
    const b = await mkPage('SP·BBB');
    await asUser(u, 'agent', ['SP·AAA', 'SP·BBB']).request('/groups', send('POST', { name: 'Nhóm 1', page_ids: [a, b] }));
    const after = (await (await asUser(u, 'agent', ['SP·AAA']).request('/')).json()) as { groups: { page_ids: number[] }[] };
    expect(after.groups[0]!.page_ids).toEqual([a]);
  });

  it('xoá gian thì ghim và nhóm không để lại dòng treo; xoá người dùng thì sạch tuỳ chọn', async () => {
    const u = await mkUser('an');
    const a = await mkPage('SP·AAA');
    const app = asUser(u, 'admin');
    await app.request(`/prefs/${a}`, send('PUT', { pinned: true, color: '#0b9c69' }));
    expect(await db.one('SELECT color FROM user_page_prefs')).toMatchObject({ color: '#0b9c69' });
    await db.query('DELETE FROM pages WHERE id=$1', [a]);
    expect(await db.one('SELECT 1 FROM user_page_prefs')).toBeNull();
    const b = await mkPage('SP·BBB');
    await app.request('/groups', send('POST', { name: 'N', page_ids: [b] }));
    await db.query('DELETE FROM users WHERE id=$1', [u]);
    expect(await db.one('SELECT 1 FROM user_page_groups')).toBeNull();
  });

  it('giới hạn 20 nhóm mỗi người', async () => {
    const u = await mkUser('an');
    const app = asUser(u, 'admin');
    for (let i = 1; i <= 20; i++) expect((await app.request('/groups', send('POST', { name: `N${i}`, page_ids: [] }))).status).toBe(200);
    expect((await app.request('/groups', send('POST', { name: 'N21', page_ids: [] }))).status).toBe(409);
  });
});
