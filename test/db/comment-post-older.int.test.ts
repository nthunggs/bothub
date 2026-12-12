// Bài viết của hội thoại bình luận và tải tin cũ hơn của Messenger/Instagram: Postgres thật (bản tạm tự dựng), Meta Graph giả qua fetch (không gọi mạng).
// Bài: trả nội dung và ảnh qua máy chủ, ngoài phạm vi gian 404, lỗi Graph thì post null kèm lý do, đệm chặn lần gọi thứ hai, hộp thư không gọi Graph.
// Tin cũ: lưu giờ gốc và đúng người gửi, không đổi chưa đọc/last_message_at/trạng thái/giờ chờ, không kích bot, chống trùng, kênh khác 400,
// quyền trả lời, giới hạn lượt. Chạy: npm run test:db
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

// ---- Meta Graph giả ----
interface GraphState {
  /** Trả cho GET /{post_id}: thân JSON và HTTP status */
  post: { status: number; body: unknown };
  /** Tin Graph của hội thoại khách (mới nhất trước); trang 1 lấy 100 tin đầu, còn lại ở paging.next */
  messages: Record<string, unknown>[];
  slow: number;
  calls: string[];
}
const graph: GraphState = { post: { status: 200, body: {} }, messages: [], slow: 0, calls: [] };
const jres = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const PNG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const NEXT = 'https://graph.facebook.com/v23.0/t_1/messages?after=CURSOR';
/** App TikTok giả: trả cho GET /internal/bot/post */
const tiktok: { status: number; body: unknown; calls: string[] } = { status: 200, body: {}, calls: [] };
const graphFetch = (async (url: URL | string, init: RequestInit = {}) => {
  const u = new URL(String(url));
  if (u.hostname === 'scontent.fbcdn.net' || u.hostname === 'p16-sign.tiktokcdn.com') return new Response(PNG, { status: 200, headers: { 'Content-Type': 'image/png' } });
  if (u.hostname === 'tiktok-bridge.test') {
    const h = init.headers as Record<string, string> | undefined;
    if (!h?.['X-Bot-Timestamp'] || !/^[0-9a-f]{64}$/.test(h['X-Bot-Signature'] ?? '')) throw new Error('thiếu chữ ký cầu nối');
    tiktok.calls.push(`${u.pathname}${u.search}`);
    return jres(tiktok.status, tiktok.body);
  }
  if (u.hostname !== 'graph.facebook.com') throw new Error(`host lạ ${u.hostname}`);
  if ((init.headers as Record<string, string> | undefined)?.Authorization !== 'Bearer tok-acc') throw new Error('thiếu token page');
  graph.calls.push(`${u.pathname}${u.search}`);
  if (graph.slow) await new Promise((r) => setTimeout(r, graph.slow));
  if (/\/conversations$/.test(u.pathname)) {
    return jres(200, { data: [{ id: 't_1', messages: { data: graph.messages.slice(0, 100), ...(graph.messages.length > 100 ? { paging: { next: NEXT } } : {}) } }] });
  }
  if (u.pathname === '/v23.0/t_1/messages') return jres(200, { data: graph.messages.slice(100), paging: {} });
  return jres(graph.post.status, graph.post.body);
}) as unknown as typeof fetch;
const credentialFor = async (account: string) => (account.startsWith('acc') ? { token: 'tok-acc', facebookPageId: account } : null);

type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let commentPostRoutes: typeof import('../../src/server/api/comment-post.js').commentPostRoutes;
let loadOlderRoutes: typeof import('../../src/server/api/load-older.js').loadOlderRoutes;
let clearPostCache: () => void;
let resetLimits: () => void;
let n = 0;

async function mkUser(name: string): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$2,$3) RETURNING id', [`${name}-${++n}`, name, 'agent']))!.id;
}
async function mkPage(channel = 'meta', platform = 'facebook', code = 'FB·GVDD'): Promise<{ page: number; account: string }> {
  const account = `acc-${++n}`;
  const page = (await db.one<{ id: number }>(
    "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled, mode_inbox) VALUES ($1,'Gymplaza',$2,$3,$4,$5,true,'draft') RETURNING id",
    [`pg-${n}`, platform, channel, account, code],
  ))!.id;
  return { page, account };
}
async function mkConv(page: number, external: string, source: 'inbox' | 'comment', meta: object | null = null): Promise<number> {
  return (await db.one<{ id: number }>(
    `INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, status, unread, last_message_at, last_customer_at, waiting_since, meta)
     VALUES ($1,$2,$3,'PSID1','Lan','staff', 3, '2026-12-04T10:00:00Z','2026-12-04T09:00:00Z','2026-12-04T09:00:00Z',$4::jsonb) RETURNING id`,
    [page, external, source, meta ? JSON.stringify(meta) : null],
  ))!.id;
}
async function addMsg(conv: number, ext: string, sender: string, at: string, text: string): Promise<void> {
  await db.query('INSERT INTO messages (conversation_id, external_id, sender, text, at) VALUES ($1,$2,$3,$4,$5)', [conv, ext, sender, text, at]);
}
function appFor(id: number, codes: string[] | 'all'): Hono<AppEnv> {
  const user: AuthUser = { id, username: 'u', display_name: `u${id}`, role: 'agent', scopes: [{ role: 'agent', all: codes === 'all', codes: codes === 'all' ? [] : codes }] };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/pk/conversation', commentPostRoutes({ fetchFn: graphFetch, credentialFor }));
  app.route('/pk/conversation', loadOlderRoutes({ fetchFn: graphFetch, credentialFor }));
  return app;
}
const call = (app: Hono<AppEnv>, method: string, p: string) => app.request(p, { method, headers: { 'Content-Type': 'application/json' } });
const base = (id: number) => `/pk/conversation/conversations/${id}`;
const gmsg = (id: string, at: string, from: string, message: string, extra: Record<string, unknown> = {}) => ({ id, created_time: at, from: { id: from }, message, ...extra });

describe.skipIf(!bin)('bài viết của bình luận, tải tin cũ (Postgres thật)', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgolder-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    process.env.BRIDGE_TIKTOK_URL = 'https://tiktok-bridge.test';
    process.env.BRIDGE_TIKTOK_SECRET = 'khoa-cau-noi-tiktok-'.padEnd(40, 'x');
    db = await import('../../src/db/index.js');
    await (await import('../../src/db/migrate.js')).migrate();
    const post = await import('../../src/server/api/comment-post.js');
    commentPostRoutes = post.commentPostRoutes;
    clearPostCache = post.clearCommentPostCache;
    const older = await import('../../src/server/api/load-older.js');
    loadOlderRoutes = older.loadOlderRoutes;
    resetLimits = older.resetLoadOlderLimits;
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
    await db.query('TRUNCATE users, pages, conversations, messages, audit_log, turns RESTART IDENTITY CASCADE');
    Object.assign(graph, { post: { status: 200, body: {} }, messages: [], slow: 0, calls: [] });
    Object.assign(tiktok, { status: 200, body: {}, calls: [] });
    clearPostCache();
    resetLimits();
    n = 0;
  });

  it('bài viết: trả nội dung rút gọn, ngày, liên kết, loại và ảnh qua máy chủ; ngoài phạm vi gian 404; ảnh phục vụ qua máy chủ', async () => {
    const { page } = await mkPage();
    const conv = await mkConv(page, 'c:900', 'comment', { post_id: '1000_2000' });
    const u = await mkUser('an');
    graph.post = { status: 200, body: {
      message: 'x'.repeat(700), created_time: '2026-12-01T03:00:00+0000', permalink_url: 'https://www.facebook.com/1000/posts/2000',
      full_picture: 'https://scontent.fbcdn.net/v/t39/a.jpg', attachments: { data: [{ media_type: 'photo', url: 'https://www.facebook.com/photo' }] },
    } };
    const r = await call(appFor(u, 'all'), 'GET', `${base(conv)}/post`);
    expect(r.status).toBe(200);
    const j = (await r.json()) as { post: Record<string, unknown> };
    expect(j.post).toMatchObject({ post_id: '1000_2000', created_time: '2026-12-01T03:00:00+0000', permalink_url: 'https://www.facebook.com/1000/posts/2000', kind: 'photo', picture: `${base(conv)}/post-picture`.replace('/pk', '/api/pk') });
    expect((j.post.message as string).length).toBe(600);
    expect(JSON.stringify(j)).not.toContain('fbcdn');
    expect(graph.calls[0]).toContain('/1000_2000?fields=');
    expect(graph.calls[0]).toContain('full_picture');
    const pic = await call(appFor(u, 'all'), 'GET', `${base(conv)}/post-picture`);
    expect(pic.status).toBe(200);
    expect(pic.headers.get('Content-Type')).toBe('image/png');
    expect(new Uint8Array(await pic.arrayBuffer())).toEqual(PNG);
    // Ngoài phạm vi gian
    expect((await call(appFor(u, ['SP·KHAC']), 'GET', `${base(conv)}/post`)).status).toBe(404);
    expect((await call(appFor(u, ['SP·KHAC']), 'GET', `${base(conv)}/post-picture`)).status).toBe(404);
  });

  it('bài TikTok: hỏi app TikTok qua cầu nối có ký, trả chú thích, ngày, liên kết tiktok.com và ảnh qua máy chủ; đệm; bài không còn thì kèm lý do', async () => {
    const { page, account } = await mkPage('tiktok', 'tiktok', 'TT·GO');
    const conv = await mkConv(page, 'v100:c1', 'comment', { video_id: 'v100' });
    const u = await mkUser('an');
    tiktok.body = { ok: true, post: {
      id: 'v100', caption: 'Whey về hàng', created_at: 1796698800,
      thumbnail_url: 'https://p16-sign.tiktokcdn.com/cover.jpeg?x-expires=1', share_url: 'https://www.tiktok.com/@kenh/video/v100',
    } };
    const r = await call(appFor(u, 'all'), 'GET', `${base(conv)}/post`);
    const j = (await r.json()) as { post: Record<string, unknown> };
    expect(j.post).toEqual({
      post_id: 'v100', message: 'Whey về hàng', created_time: new Date(1796698800_000).toISOString(), permalink_url: 'https://www.tiktok.com/@kenh/video/v100',
      kind: 'video', picture: `${base(conv)}/post-picture`.replace('/pk', '/api/pk'),
    });
    expect(tiktok.calls).toEqual([`/internal/bot/post?source=tiktok_comment&account=${account}&post_id=v100`]);
    expect(graph.calls).toEqual([]);
    const pic = await call(appFor(u, 'all'), 'GET', `${base(conv)}/post-picture`);
    expect(pic.status).toBe(200);
    expect(new Uint8Array(await pic.arrayBuffer())).toEqual(PNG);
    expect(tiktok.calls).toHaveLength(1);
    // Liên kết ngoài tiktok.com bị bỏ; bài không còn trong danh sách thì nói lý do
    const other = await mkConv(page, 'v200:c1', 'comment', { video_id: 'v200' });
    tiktok.body = { ok: true, post: { id: 'v200', caption: '', created_at: null, thumbnail_url: '', share_url: 'https://tiktok.com.evil.test/x' } };
    const j2 = (await (await call(appFor(u, 'all'), 'GET', `${base(other)}/post`)).json()) as { post: Record<string, unknown> };
    expect(j2.post).toMatchObject({ permalink_url: null, picture: null, created_time: null, message: '' });
    const gone = await mkConv(page, 'v300:c1', 'comment', { video_id: 'v300' });
    tiktok.body = { ok: false, error: 'not_found', retryable: false };
    expect(await (await call(appFor(u, 'all'), 'GET', `${base(gone)}/post`)).json()).toEqual({ post: null, reason: 'bài đã bị xoá hoặc không còn công khai trên TikTok' });
    expect((await call(appFor(u, ['SP·KHAC']), 'GET', `${base(conv)}/post`)).status).toBe(404);
  });

  it('bài viết: đệm 30 phút chặn lần gọi Graph thứ hai; lỗi Graph thì post null kèm lý do và đệm ngắn; hộp thư không gọi Graph', async () => {
    const { page } = await mkPage();
    const conv = await mkConv(page, 'c:901', 'comment', { post_id: '1_1' });
    const gone = await mkConv(page, 'c:902', 'comment', { post_id: '1_gone' });
    const inbox = await mkConv(page, 'm:PSID1', 'inbox');
    const app = appFor(await mkUser('an'), 'all');
    graph.post = { status: 200, body: { message: 'Bài A', created_time: '2026-12-01T03:00:00+0000' } };
    await call(app, 'GET', `${base(conv)}/post`);
    await call(app, 'GET', `${base(conv)}/post`);
    expect(graph.calls).toHaveLength(1);
    // Bài đã xoá (Graph báo 100): post null, lý do bằng chữ thường, lần hai không gọi lại
    graph.post = { status: 400, body: { error: { code: 100, message: 'Unsupported get request' } } };
    graph.calls = [];
    const miss = await call(app, 'GET', `${base(gone)}/post`);
    expect(await miss.json()).toEqual({ post: null, reason: 'bài đã bị xoá hoặc không còn truy cập được' });
    await call(app, 'GET', `${base(gone)}/post`);
    expect(graph.calls).toHaveLength(1);
    // Token hỏng
    graph.post = { status: 400, body: { error: { code: 190, message: 'x' } } };
    const c2 = await mkConv(page, 'c:903', 'comment', { post_id: '1_tok' });
    expect(await (await call(app, 'GET', `${base(c2)}/post`)).json()).toMatchObject({ post: null, reason: expect.stringContaining('token') });
    // Hộp thư: không gọi Graph
    graph.calls = [];
    expect(await (await call(app, 'GET', `${base(inbox)}/post`)).json()).toMatchObject({ post: null });
    expect(graph.calls).toEqual([]);
  });

  it('tải tin cũ: lưu giờ gốc, đúng người gửi, tệp và sticker; không đổi chưa đọc, last_message_at, trạng thái, giờ chờ; không có việc cho bot; ghi nhật ký', async () => {
    const { page, account } = await mkPage();
    const conv = await mkConv(page, 'm:PSID1', 'inbox');
    await addMsg(conv, 'm_now', 'customer', '2026-12-04T09:00:00Z', 'mới nhất');
    await addMsg(conv, 'm_first', 'customer', '2026-12-03T00:00:00Z', 'tin đầu botHub có');
    const u = await mkUser('an');
    const before = await db.one<Record<string, unknown>>('SELECT status, unread, last_message_at, last_customer_at, waiting_since, assignee_user_id FROM conversations WHERE id=$1', [conv]);
    graph.messages = [
      gmsg('m_now', '2026-12-04T09:00:00+0000', 'PSID1', 'mới nhất'),
      gmsg('m_first', '2026-12-03T00:00:00+0000', 'PSID1', 'tin đầu botHub có'),
      gmsg('m_o3', '2026-12-02T10:00:00+0000', account, 'Dạ shop đây ạ'),
      gmsg('m_o2', '2026-12-02T09:00:00+0000', 'PSID1', '', { attachments: { data: [{ mime_type: 'image/jpeg', image_data: { url: 'https://scontent.fbcdn.net/a.jpg' } }, { mime_type: 'application/pdf', name: 'bao-gia.pdf', file_url: 'https://scontent.fbcdn.net/f.pdf' }] } }),
      gmsg('m_o1', '2026-11-30T08:30:00+0000', 'PSID1', 'Cho mình hỏi', { sticker: 'https://scontent.fbcdn.net/s.png' }),
    ];
    const r = await call(appFor(u, 'all'), 'POST', `${base(conv)}/load-older`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ added: 3, has_more: false, oldest_at: '2026-11-30T08:30:00.000Z' });
    const rows = await db.query<{ external_id: string; sender: string; text: string; at: Date; attachments: unknown; meta: unknown }>(
      "SELECT external_id, sender, text, at, attachments, meta FROM messages WHERE conversation_id=$1 AND external_id LIKE 'm_o%' ORDER BY at", [conv],
    );
    expect(rows.map((x) => [x.external_id, x.sender, new Date(x.at).toISOString()])).toEqual([
      ['m_o1', 'customer', '2026-11-30T08:30:00.000Z'], ['m_o2', 'customer', '2026-12-02T09:00:00.000Z'], ['m_o3', 'staff', '2026-12-02T10:00:00.000Z'],
    ]);
    expect(rows[0]!.attachments).toEqual([{ type: 'image', url: 'https://scontent.fbcdn.net/s.png' }]);
    expect(rows[1]!.attachments).toEqual([{ type: 'image', url: 'https://scontent.fbcdn.net/a.jpg' }, { type: 'file', url: 'https://scontent.fbcdn.net/f.pdf', name: 'bao-gia.pdf' }]);
    expect(rows[2]!.meta).toEqual({ backfill: true });
    // Hội thoại không đổi; không có sự kiện cho bot
    expect(await db.one('SELECT status, unread, last_message_at, last_customer_at, waiting_since, assignee_user_id FROM conversations WHERE id=$1', [conv])).toEqual(before);
    expect(Number((await db.one<{ n: string }>('SELECT count(*) AS n FROM events'))!.n)).toBe(0);
    expect(Number((await db.one<{ n: string }>('SELECT count(*) AS n FROM turns'))!.n)).toBe(0);
    const a = await db.one<{ after: Record<string, unknown> }>("SELECT after FROM audit_log WHERE action='CONVERSATION_LOAD_OLDER'");
    expect(a!.after).toEqual({ conversation_id: conv, added: 3, fetched: 3, has_more: false });
    // Graph được hỏi đúng cạnh, người dùng và trường
    expect(graph.calls[0]).toContain('/conversations?');
    expect(graph.calls[0]).toContain('platform=messenger');
    expect(graph.calls[0]).toContain('user_id=PSID1');
  });

  it('tải tin cũ: tin đã có (mã nền tảng trùng) bị bỏ qua; hơn 100 tin thì lấy 100 tin gần nhất, còn nữa; tải tiếp lấy phần còn lại', async () => {
    const { page, account } = await mkPage();
    const conv = await mkConv(page, 'm:PSID1', 'inbox');
    await addMsg(conv, 'm_first', 'customer', '2026-12-03T00:00:00Z', 'đầu');
    // Tin này đã có trong hộp thư (giờ lệch so với Graph): trùng mã thì không thêm
    await addMsg(conv, 'm_dup', 'customer', '2026-12-04T00:00:00Z', 'trùng');
    const u = await mkUser('an');
    const msgs = [gmsg('m_dup', '2026-12-02T23:00:00+0000', 'PSID1', 'trùng')];
    for (let i = 0; i < 119; i++) msgs.push(gmsg(`m_h${String(i).padStart(3, '0')}`, new Date(Date.parse('2026-12-02T22:00:00Z') - i * 60_000).toISOString(), i % 2 ? account : 'PSID1', `tin ${i}`));
    graph.messages = [gmsg('m_first', '2026-12-03T00:00:00+0000', 'PSID1', 'đầu'), ...msgs];
    const app = appFor(u, 'all');
    const r1 = (await (await call(app, 'POST', `${base(conv)}/load-older`)).json()) as { added: number; has_more: boolean };
    expect(r1).toMatchObject({ added: 99, has_more: true });
    expect(Number((await db.one<{ n: string }>("SELECT count(*) AS n FROM messages WHERE conversation_id=$1 AND external_id='m_dup'", [conv]))!.n)).toBe(1);
    // Lần hai: Graph vẫn trả cùng danh sách nhưng chỉ lấy những tin cũ hơn tin cũ nhất hiện có
    const r2 = (await (await call(app, 'POST', `${base(conv)}/load-older`)).json()) as { added: number; has_more: boolean };
    expect(r2).toMatchObject({ added: 20, has_more: false });
    const r3 = (await (await call(app, 'POST', `${base(conv)}/load-older`)).json()) as { added: number; has_more: boolean };
    expect(r3).toMatchObject({ added: 0, has_more: false });
  });

  it('tải tin cũ: kênh khác và hội thoại bình luận 400; ngoài phạm vi 404; người khác đang giữ hội thoại bị chặn như trả lời; không gọi Graph', async () => {
    const fb = await mkPage();
    const shopee = await mkPage('shopee', 'shopee', 'SP·ONE');
    const commentConv = await mkConv(fb.page, 'c:5', 'comment', { post_id: '1_1' });
    const shopeeConv = await mkConv(shopee.page, 'conv-1', 'inbox');
    const held = await mkConv(fb.page, 'm:PSID2', 'inbox');
    const holder = await mkUser('giu');
    const u = await mkUser('an');
    await db.query("UPDATE conversations SET assignee_user_id=$2, assigned_at=now() WHERE id=$1", [held, holder]);
    const app = appFor(u, 'all');
    for (const id of [commentConv, shopeeConv]) {
      const r = await call(app, 'POST', `${base(id)}/load-older`);
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: string }).error).toBe('Kênh này chưa hỗ trợ tải tin cũ');
    }
    expect((await call(appFor(u, ['SP·KHAC']), 'POST', `${base(held)}/load-older`)).status).toBe(404);
    expect([403, 409]).toContain((await call(app, 'POST', `${base(held)}/load-older`)).status);
    expect(graph.calls).toEqual([]);
  });

  it('tải tin cũ: giới hạn 20 lần mỗi 5 phút mỗi người (429); đang tải thì lần cùng lúc 409', async () => {
    const { page } = await mkPage();
    const conv = await mkConv(page, 'm:PSID1', 'inbox');
    await addMsg(conv, 'm_first', 'customer', '2026-12-03T00:00:00Z', 'đầu');
    const u = await mkUser('an');
    const other = await mkUser('bao');
    const app = appFor(u, 'all');
    for (let i = 0; i < 20; i++) expect((await call(app, 'POST', `${base(conv)}/load-older`)).status).toBe(200);
    const over = await call(app, 'POST', `${base(conv)}/load-older`);
    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: string }).error).toContain('20 lần');
    // Người khác không bị ảnh hưởng
    expect((await call(appFor(other, 'all'), 'POST', `${base(conv)}/load-older`)).status).toBe(200);
    resetLimits();
    graph.slow = 100;
    const rs = await Promise.all([call(app, 'POST', `${base(conv)}/load-older`), call(appFor(other, 'all'), 'POST', `${base(conv)}/load-older`)]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});
