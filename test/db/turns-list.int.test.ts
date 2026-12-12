// Kiểm trang Hội thoại bot trên Postgres thật: lọc theo kết quả, nguồn tin, mốc thời gian, cách nhân viên xử lý; bảng đếm theo nhóm; phạm vi gian.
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
let routes: typeof import('../../src/server/api/turns.js').turnRoutes;
let n = 0;

async function mkPage(code: string): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO pages (pancake_page_id, name, platform, code) VALUES ($1,$2,$3,$4) RETURNING id', [`pg-${++n}`, `Gian ${code}`, 'facebook', code]))!.id;
}
async function mkTurn(pageId: number, t: { outcome: string; source?: string; staff_action?: string | null; msg?: string; daysAgo?: number }): Promise<number> {
  return (await db.one<{ id: number }>(
    `INSERT INTO turns (page_id, conversation_id, source, customer_message, route, outcome, staff_action, created_at)
     VALUES ($1,$2,$3,$4,'ai',$5,$6, now() - make_interval(days => $7::int)) RETURNING id`,
    [pageId, `c-${++n}`, t.source ?? 'inbox', t.msg ?? 'hỏi giá', t.outcome, t.staff_action ?? null, t.daysAgo ?? 0],
  ))!.id;
}

function asUser(role: AuthUser['role'], codes: string[] = []): Hono<AppEnv> {
  const a = new Hono<AppEnv>();
  a.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
  a.use('*', async (c, next) => {
    c.set('user', { id: 1, username: 'u', display_name: 'U', role, scopes: codes.length ? [{ role, all: false, codes }] : [] });
    await next();
  });
  a.route('/', routes);
  return a;
}
const ids = async (a: Hono<AppEnv>, qs: string): Promise<number[]> => ((await (await a.request(`/?${qs}`)).json()) as { items: { id: number }[] }).items.map((t) => t.id);
const counts = async (a: Hono<AppEnv>, qs = ''): Promise<Record<string, number>> => ((await (await a.request(`/counts?${qs}`)).json()) as { counts: Record<string, number> }).counts;

describe.skipIf(!bin)('Hội thoại bot trên Postgres thật', () => {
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
    await migrate();
    routes = (await import('../../src/server/api/turns.js')).turnRoutes;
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
    await db.query('TRUNCATE pages, turns RESTART IDENTITY CASCADE');
    n = 0;
  });

  it('lọc theo kết quả (cả Lỗi, Bỏ qua), nguồn tin, cách nhân viên xử lý, mốc thời gian và từ khoá', async () => {
    const p = await mkPage('SP·A');
    const handoff = await mkTurn(p, { outcome: 'handoff' });
    const error = await mkTurn(p, { outcome: 'error' });
    const skipped = await mkTurn(p, { outcome: 'skipped', source: 'comment' });
    const edited = await mkTurn(p, { outcome: 'drafted', staff_action: 'edited', msg: 'còn size 42 không' });
    const old = await mkTurn(p, { outcome: 'drafted', staff_action: 'discarded', daysAgo: 10 });
    const a = asUser('admin');
    expect(await ids(a, '')).toEqual([old, edited, skipped, error, handoff]);
    expect(await ids(a, 'status=error')).toEqual([error]);
    expect(await ids(a, 'status=skipped')).toEqual([skipped]);
    expect(await ids(a, 'source=comment')).toEqual([skipped]);
    expect(await ids(a, 'staff=edited')).toEqual([edited]);
    expect(await ids(a, 'staff=none')).toEqual([skipped, error, handoff]);
    expect(await ids(a, `from=${encodeURIComponent(new Date(Date.now() - 3 * 86400_000).toISOString())}`)).toEqual([edited, skipped, error, handoff]);
    expect(await ids(a, `q=${encodeURIComponent('size 42')}`)).toEqual([edited]);
    expect(await ids(a, `status=drafted&staff=discarded`)).toEqual([old]);
    // phân trang theo con trỏ vẫn chạy cùng bộ lọc
    const first = (await (await a.request('/?limit=2')).json()) as { items: { id: number }[]; next_cursor: number };
    expect(first.items.map((t) => t.id)).toEqual([old, edited]);
    expect(await ids(a, `limit=2&cursor=${first.next_cursor}`)).toEqual([skipped, error]);
    expect((await a.request('/?status=wat')).status).toBe(400);
  });

  it('bảng đếm theo nhóm cùng bộ lọc với danh sách, không phụ thuộc nhóm đang chọn', async () => {
    const p = await mkPage('SP·A');
    await mkTurn(p, { outcome: 'handoff' });
    await mkTurn(p, { outcome: 'blocked', source: 'comment' });
    await mkTurn(p, { outcome: 'drafted', staff_action: 'edited' });
    await mkTurn(p, { outcome: 'drafted', staff_action: 'discarded', daysAgo: 10 });
    await mkTurn(p, { outcome: 'sent' });
    const a = asUser('admin');
    expect(await counts(a)).toEqual({ all: 5, drafted: 2, sent: 1, handoff: 1, blocked: 1, skipped: 0, error: 0, edited: 1, discarded: 1 });
    expect(await counts(a, 'source=comment')).toMatchObject({ all: 1, blocked: 1, handoff: 0 });
    expect(await counts(a, `from=${encodeURIComponent(new Date(Date.now() - 86400_000).toISOString())}`)).toMatchObject({ all: 4, discarded: 0, edited: 1 });
    expect(await counts(a, 'staff=edited')).toMatchObject({ all: 5 });
  });

  it('Trưởng nhóm chỉ thấy và đếm lượt của gian mình', async () => {
    const mine = await mkPage('SP·A');
    const other = await mkPage('SP·B');
    const t1 = await mkTurn(mine, { outcome: 'handoff' });
    await mkTurn(other, { outcome: 'handoff' });
    const lead = asUser('lead', ['SP·A']);
    expect(await ids(lead, 'status=handoff')).toEqual([t1]);
    expect(await counts(lead)).toMatchObject({ all: 1, handoff: 1 });
  });
});
