// Nhân viên trả lời khách quá 24 giờ bằng thẻ Human Agent qua đường /reply thật trên Postgres thật (bản tạm tự dựng), bên gửi giả.
// Gian bật: tin cách 2 ngày đi kèm cờ thẻ; quá 7 ngày dừng, không gọi bên gửi. Gian tắt: như cũ. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReplyResult } from '../../src/channels/bridge/client.js';
import type { SendRequest } from '../../src/inbox/send.js';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { HttpError } from '../../src/server/util.js';

const sent: SendRequest[] = [];
let nextResult: ReplyResult = { ok: true, messageId: 'm_out_1' };
vi.mock('../../src/inbox/send.js', async (orig) => ({
  ...(await orig<typeof import('../../src/inbox/send.js')>()),
  sendToChannel: vi.fn(async (r: SendRequest): Promise<ReplyResult> => {
    sent.push(r);
    return nextResult;
  }),
}));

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
let routes: typeof import('../../src/server/api/inbox.js').inboxRoutes;
let dueSql: typeof import('../../src/inbox/reply-window.js').dueSql;
let n = 0;

async function mkUser(): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$2,$3) RETURNING id', [`nv-${++n}`, 'Nhân viên', 'agent']))!.id;
}
async function mkPage(platform: string, humanAgent: boolean | null): Promise<number> {
  const id = (await db.one<{ id: number }>(
    "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,'Gian thử',$2,'meta',$3,$4,true) RETURNING id",
    [`pg-${++n}`, platform, `acc-${n}`, `${platform === 'facebook' ? 'FB' : 'IG'}·T${n}`],
  ))!.id;
  if (humanAgent !== null) await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'human_agent_reply',$2::jsonb)", [id, JSON.stringify(humanAgent)]);
  return id;
}
async function mkConv(pageId: number, extId: string, hoursAgo: number): Promise<number> {
  return (await db.one<{ id: number }>(
    `INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at, last_customer_at)
     VALUES ($1,$2,'inbox','Khách','staff', now() - make_interval(hours => $3), now() - make_interval(hours => $3)) RETURNING id`,
    [pageId, extId, hoursAgo],
  ))!.id;
}
function appFor(id: number): Hono<AppEnv> {
  const user: AuthUser = { id, username: 'u', display_name: `u${id}`, role: 'lead', scopes: [{ role: 'lead', all: true, codes: [] }] };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/inbox', routes);
  return app;
}
const reply = (app: Hono<AppEnv>, conv: number, text: string, extra: Record<string, unknown> = {}) =>
  app.request(`/inbox/conversations/${conv}/reply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, ...extra }) });
const msgs = (conv: number) => db.query<{ text: string; send_status: string; meta: Record<string, unknown> | null }>('SELECT text, send_status, meta FROM messages WHERE conversation_id=$1 ORDER BY id', [conv]);

describe.skipIf(!bin)('nhân viên trả lời quá 24 giờ bằng thẻ Human Agent trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgha-'));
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
    routes = (await import('../../src/server/api/inbox.js')).inboxRoutes;
    dueSql = (await import('../../src/inbox/reply-window.js')).dueSql;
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
    await db.query('TRUNCATE users, pages, conversations, messages, audit_log, outgoing_attachments, page_settings RESTART IDENTITY CASCADE');
    sent.length = 0;
    nextResult = { ok: true, messageId: 'm_out_1' };
    n = 0;
  });

  it('gian bật, khách nhắn cách 2 ngày: gửi kèm thẻ, tin ghi dấu human_agent', async () => {
    const u = await mkUser();
    const c = await mkConv(await mkPage('facebook', true), 'm:psid-1', 48);
    const r = await reply(appFor(u), c, 'Dạ em còn hàng ạ');
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ sentBy: 'staff', humanAgent: true });
    expect(sent[0]!.messagingType).toBeUndefined();
    expect(await msgs(c)).toEqual([{ text: 'Dạ em còn hàng ạ', send_status: 'sent', meta: { human_agent: true } }]);
  });

  it('Instagram cũng gửi bằng thẻ', async () => {
    const u = await mkUser();
    const c = await mkConv(await mkPage('instagram', true), 'm:igsid-1', 72);
    expect((await reply(appFor(u), c, 'Dạ em chào')).status).toBe(200);
    expect(sent[0]).toMatchObject({ platform: 'instagram', humanAgent: true });
  });

  it('gian bật, trong 24 giờ: không thẻ, không dấu human_agent', async () => {
    const u = await mkUser();
    const c = await mkConv(await mkPage('facebook', true), 'm:psid-1', 3);
    expect((await reply(appFor(u), c, 'Dạ ạ')).status).toBe(200);
    expect(sent[0]!.humanAgent).toBeUndefined();
    expect((await msgs(c))[0]!.meta).toBeNull();
  });

  it('gian tắt (chưa lưu hoặc lưu false): không thẻ dù khách nhắn cách 2 ngày', async () => {
    const u = await mkUser();
    for (const setting of [null, false]) {
      sent.length = 0;
      const c = await mkConv(await mkPage('facebook', setting), `m:psid-${n}`, 48);
      expect((await reply(appFor(u), c, 'Dạ ạ')).status).toBe(200);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.humanAgent).toBeUndefined();
      expect((await msgs(c))[0]!.meta).toBeNull();
    }
  });

  it('gian bật, quá 7 ngày: dừng với lời báo rõ, không gọi bên gửi, không ghi tin, không nhận hội thoại', async () => {
    const u = await mkUser();
    const c = await mkConv(await mkPage('facebook', true), 'm:psid-1', 24 * 8);
    const r = await reply(appFor(u), c, 'Dạ ạ');
    expect(r.status).toBe(409);
    const body = (await r.json()) as { error: string; code: string };
    expect(body.code).toBe('meta_outside_human_window');
    expect(body.error).toContain('Quá 7 ngày từ tin cuối của khách');
    expect(sent).toHaveLength(0);
    expect(await msgs(c)).toHaveLength(0);
  });

  it('Meta từ chối thẻ: báo lỗi đọc được, tin đánh dấu thất bại (không phải không rõ), chỉ một lần gửi', async () => {
    const u = await mkUser();
    const c = await mkConv(await mkPage('facebook', true), 'm:psid-1', 48);
    nextResult = { ok: false, error: 'meta_human_agent_denied', retryable: false, unknownOutcome: false };
    const r = await reply(appFor(u), c, 'Dạ ạ');
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toContain('Human Agent');
    expect(sent).toHaveLength(1);
    expect((await msgs(c))[0]!.send_status).toBe('failed');
  });

  it('bộ lọc sát hoặc quá hạn: gian bật tính 7 ngày, gian tắt tính 24 giờ', async () => {
    const on = await mkConv(await mkPage('facebook', true), 'm:a', 48);
    const off = await mkConv(await mkPage('facebook', false), 'm:b', 48);
    const comment = await mkConv(await mkPage('facebook', true), 'c:1_2', 48);
    await db.query('UPDATE conversations SET last_message_at = last_customer_at - interval \'1 minute\'');
    const due = (await db.query<{ id: number }>(`SELECT c.id FROM conversations c JOIN pages p ON p.id = c.page_id WHERE ${dueSql('c', 'p')} ORDER BY c.id`)).map((r) => Number(r.id));
    expect(due).toEqual([off, comment]);
    expect(due).not.toContain(on);
  });
});
