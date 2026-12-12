// Threads vào hộp thư: Postgres thật (bản tạm tự dựng), Threads giả qua fetch (không gọi mạng).
// Nhập lần đầu (lịch sử, đã trả lời thì đóng, chưa trả lời thì chờ nhân viên không nhắc Lark), câu mới về "Chờ nhân viên" và tính chưa đọc,
// câu nhân viên gửi từ botHub không nhân đôi khi đồng bộ lại, trạng thái ẩn theo Threads, thiếu quyền nhắc tên không chặn phần còn lại,
// trả lời đúng câu mới nhất của khách, ẩn câu gốc, gia hạn mã sắp hết hạn. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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

const ACC = '17841400000000001';
const jres = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString().replace('Z', '+0000');
type R = { id: string; text: string; username: string; timestamp: string; replied_to: { id: string }; is_reply_owned_by_me?: boolean; hide_status?: string };
const r = (id: string, parent: string, h: number, extra: Partial<R> = {}): R => ({ id, text: `câu ${id}`, username: `khach_${id}`, timestamp: ago(h), replied_to: { id: parent }, ...extra });

// ---- Threads giả ----
const th: { posts: { id: string; timestamp: string }[]; replies: Record<string, R[]>; mentions: R[] | 'deny'; calls: { path: string; body: URLSearchParams | null }[] } = { posts: [], replies: {}, mentions: [], calls: [] };
const threadsFetch = (async (url: URL | string, init: RequestInit = {}) => {
  const u = new URL(String(url));
  if (u.hostname !== 'graph.threads.net') throw new Error(`host lạ ${u.hostname}`);
  const body = typeof init.body === 'string' ? new URLSearchParams(init.body) : null;
  th.calls.push({ path: u.pathname, body });
  const p = u.pathname;
  if (p === '/v1.0/me/threads') return jres(200, { data: th.posts.map((x) => ({ ...x, text: 'bài', is_reply: false })) });
  if (p === '/v1.0/me/mentions') return th.mentions === 'deny' ? jres(400, { error: { message: 'no', code: 10 } }) : jres(200, { data: th.mentions });
  const conv = /^\/v1\.0\/([^/]+)\/conversation$/.exec(p);
  if (conv) return jres(200, { data: th.replies[conv[1]!] ?? [] });
  if (p === `/v1.0/${ACC}/threads`) return jres(200, { id: 'BOX' });
  if (p === `/v1.0/${ACC}/threads_publish`) return jres(200, { id: 'PUB1' });
  if (/\/manage_reply$/.test(p)) return jres(200, { success: true });
  if (p === '/refresh_access_token') return jres(200, { access_token: 'tok-2', expires_in: 5_184_000 });
  throw new Error(`đường lạ ${p}`);
}) as typeof fetch;

let dir: string | null = null;
type Db = typeof import('../../src/db/index.js');
let db: Db;
let sync: typeof import('../../src/inbox/threads-sync.js');
let logins: typeof import('../../src/channels/threads/logins.js');
let actions: typeof import('../../src/channels/threads/actions.js');
let repo: typeof import('../../src/inbox/repo.js');
let pageId = 0;

const conv = (ext: string) => db.one<{ id: number; status: string; unread: number; alerted_at: string | null; handoff_note: string | null; customer_name: string | null }>(
  'SELECT id, status, unread, alerted_at, handoff_note, customer_name FROM conversations WHERE page_id=$1 AND external_id=$2', [pageId, ext],
);
const runSync = () => sync.syncThreadsPage({ id: pageId, account: ACC }, { fetchFn: threadsFetch });

describe.skipIf(!bin)('Threads trong hộp thư (Postgres thật)', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgthreads-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    await (await import('../../src/db/migrate.js')).migrate();
    sync = await import('../../src/inbox/threads-sync.js');
    logins = await import('../../src/channels/threads/logins.js');
    actions = await import('../../src/channels/threads/actions.js');
    repo = await import('../../src/inbox/repo.js');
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
    await db.query('TRUNCATE users, pages, conversations, messages, audit_log, channel_credentials, page_settings, comment_hides RESTART IDENTITY CASCADE');
    Object.assign(th, { posts: [{ id: 'P', timestamp: ago(30) }], replies: {}, mentions: [], calls: [] });
    await logins.saveThreadsLogin(ACC, 'tok-1', new Date(Date.now() + 50 * 86_400_000), { username: 'cuahang' });
    pageId = (await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code) VALUES ($1,'@cuahang','threads','threads',$2,'TH·A') RETURNING id", [`threads:${ACC}`, ACC]))!.id;
  });

  it('nhập lần đầu: đã trả lời thì đóng, chưa trả lời thì chờ nhân viên không nhắc Lark, không chưa đọc; nhắc tên thành hội thoại riêng', async () => {
    th.replies.P = [r('A', 'P', 5), r('ME1', 'A', 4, { is_reply_owned_by_me: true }), r('B', 'P', 3), r('B2', 'B', 2)];
    th.mentions = [{ ...r('N', 'X', 1), is_reply_owned_by_me: undefined }];
    const res = await runSync();
    expect(res).toMatchObject({ status: 'ok', fetched: 5, fresh: 0, mentionsSkipped: false });
    expect(await conv('c:A')).toMatchObject({ status: 'closed', unread: 0, customer_name: '@khach_A' });
    const b = (await conv('c:B'))!;
    expect(b).toMatchObject({ status: 'staff', unread: 0, handoff_note: 'Threads chưa trả lời' });
    expect(b.alerted_at).not.toBeNull();
    expect(await conv('n:N')).toMatchObject({ status: 'staff', unread: 0 });
    const msgs = await db.query<{ sender: string; external_id: string }>('SELECT sender, external_id FROM messages WHERE conversation_id=$1 ORDER BY at', [(await conv('c:A'))!.id]);
    expect(msgs).toEqual([{ sender: 'customer', external_id: 'A' }, { sender: 'staff', external_id: 'ME1' }]);
    expect((await logins.threadsLogin(ACC))!.info.initial_done_at).toBeTruthy();
  });

  it('lần sau: câu khách mới về "Chờ nhân viên", tính chưa đọc; đồng bộ lại không nhân đôi', async () => {
    th.replies.P = [r('A', 'P', 5)];
    await runSync();
    th.replies.P.push(r('C', 'P', 0.1));
    const res = await runSync();
    expect(res).toMatchObject({ status: 'ok', fresh: 1 });
    expect(await conv('c:C')).toMatchObject({ status: 'staff', unread: 1, handoff_note: 'Trả lời Threads mới' });
    await runSync();
    expect(await db.one('SELECT count(*)::int AS n FROM messages')).toEqual({ n: 2 });
  });

  it('nhân viên trả lời từ botHub: gắn dưới câu mới nhất của khách; đồng bộ lại không tạo tin trùng', async () => {
    th.replies.P = [r('A', 'P', 5), r('A2', 'A', 1)];
    await runSync();
    const c = (await conv('c:A'))!;
    const res = await actions.threadsReply({ account: ACC, conversationExternalId: 'c:A', replyToMessageId: 'A2', text: 'Dạ shop gửi bạn' }, { fetchFn: threadsFetch, waitMs: 1 });
    expect(res).toEqual({ ok: true, messageId: 'PUB1' });
    expect(th.calls.find((x) => x.path === `/v1.0/${ACC}/threads`)!.body!.get('reply_to_id')).toBe('A2');
    const msgId = await repo.insertOutgoing(c.id, 'staff', 'Dạ shop gửi bạn', 'staff:t1', null, [], null);
    await repo.markOutgoing(msgId!, 'sent', 'PUB1', null, []);
    th.replies.P.push(r('PUB1', 'A2', 0, { is_reply_owned_by_me: true, text: 'Dạ shop gửi bạn' }));
    await runSync();
    expect(await db.one('SELECT count(*)::int AS n FROM messages WHERE conversation_id=$1', [c.id])).toEqual({ n: 3 });
  });

  it('câu gốc đang ẩn trên Threads thì hiện "Đã ẩn"; hiện lại trên Threads thì bỏ dấu', async () => {
    th.replies.P = [r('A', 'P', 5, { hide_status: 'HIDDEN' })];
    await runSync();
    expect(await db.one('SELECT count(*)::int AS n FROM comment_hides')).toEqual({ n: 1 });
    th.replies.P = [r('A', 'P', 5, { hide_status: 'NOT_HUSHED' })];
    await runSync();
    expect(await db.one('SELECT count(*)::int AS n FROM comment_hides')).toEqual({ n: 0 });
  });

  it('thiếu quyền nhắc tên: câu trả lời dưới bài vẫn về, ghi lời nhắc', async () => {
    th.replies.P = [r('A', 'P', 5)];
    th.mentions = 'deny';
    const res = await runSync();
    expect(res).toMatchObject({ status: 'ok', mentionsSkipped: true });
    expect(await conv('c:A')).not.toBeNull();
    expect((await logins.threadsLogin(ACC))!.info.sync_error).toMatch(/nhắc tên/);
  });

  it('ẩn câu gốc gọi manage_reply hide=true; mã sắp hết hạn được gia hạn trước khi gọi', async () => {
    await db.query("UPDATE channel_credentials SET expires_at = now() + interval '3 days', info = info || '{\"refreshed_at\":\"2026-01-01T00:00:00Z\"}'::jsonb WHERE kind='threads'");
    const res = await actions.threadsSetHidden(ACC, 'A', true, { fetchFn: threadsFetch });
    expect(res).toEqual({ ok: true, messageId: 'A' });
    const hide = th.calls.find((x) => x.path === '/v1.0/A/manage_reply')!;
    expect(hide.body!.get('hide')).toBe('true');
    expect(hide.body!.get('access_token')).toBe('tok-2');
    expect(th.calls[0]!.path).toBe('/refresh_access_token');
  });
});
