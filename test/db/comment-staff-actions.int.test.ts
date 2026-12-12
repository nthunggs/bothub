// Nút "Thích", "Nhắn riêng" trên bình luận khách, chạy trên Postgres thật (bản tạm tự dựng) với Graph API giả:
// quyền như trả lời (ngoài gian 404, người khác giữ 409), chỉ bình luận Meta (400), mã bình luận phải thuộc hội thoại, thích / bỏ thích
// không gọi lại Meta khi đã đúng trạng thái và còn sau khi tải lại, nhắn riêng một lần (dùng chung với luật bình luận) trong 7 ngày,
// tin dội về không ra bong bóng thứ hai, lỗi thiếu quyền báo rõ. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboundMessage } from '../../src/inbox/types.js';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { HttpError } from '../../src/server/util.js';

vi.mock('../../src/channels/meta/send.js', async (orig) => ({
  ...(await orig<typeof import('../../src/channels/meta/send.js')>()),
  credentialFor: vi.fn(async (account: string) => ({ token: 'tok-test', facebookPageId: `fb-${account}` })),
}));

// Graph API giả: ghi lại lời gọi, trả lời theo hàng đợi (mặc định thành công)
interface GraphCall { method: string; path: string; body: unknown }
const calls: GraphCall[] = [];
let replies: (() => Response | Promise<Response>)[] = [];
const graphOk = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200 });
const graphErr = (code: number, sub?: number) => () => new Response(JSON.stringify({ error: { code, error_subcode: sub, message: 'x' } }), { status: 400 });
const fakeFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
  const u = new URL(String(url));
  calls.push({ method: init?.method ?? 'GET', path: u.pathname.replace(/^\/v[\d.]+\//, ''), body: init?.body ? JSON.parse(String(init.body)) : null });
  const next = replies.shift();
  if (next) return next();
  return u.pathname.endsWith('/messages') ? graphOk({ recipient_id: 'psid-9', message_id: 'mid.out-1' })() : graphOk({ success: true })();
});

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
let routes: Hono<AppEnv>;
let repo: typeof import('../../src/inbox/repo.js').inboxRepo;
let erase: typeof import('../../src/inbox/customer-erase.js').eraseCustomerData;
let n = 0;

async function mkUser(name: string): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$2,$3) RETURNING id', [`${name}-${++n}`, name, 'agent']))!.id;
}
async function mkPage(code: string, platform: string, channel = 'meta'): Promise<{ id: number; account: string }> {
  const r = await db.one<{ id: number; external_id: string }>(
    'INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id, external_id',
    [`pg-${++n}`, `Gian ${code}`, platform, channel, `acc${n}`, code],
  );
  return { id: Number(r!.id), account: r!.external_id };
}
async function mkConv(pageId: number, extId: string, source: 'inbox' | 'comment' = 'comment', customer = 'cust-1'): Promise<number> {
  return Number((await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, status, last_message_at, last_customer_at) VALUES ($1,$2,$3,$4,'Khách','bot', now(), now()) RETURNING id",
    [pageId, extId, source, customer],
  ))!.id);
}
async function mkComment(conv: number, extId: string, agoMs = 60_000, sender = 'customer'): Promise<number> {
  return Number((await db.one<{ id: number }>(
    "INSERT INTO messages (conversation_id, external_id, sender, text, at) VALUES ($1,$2,$3,'giá sao shop', now() - make_interval(secs => $4::double precision / 1000)) RETURNING id",
    [conv, extId, sender, agoMs],
  ))!.id);
}
function appFor(id: number, codes: string[] | 'all'): Hono<AppEnv> {
  const user: AuthUser = { id, username: 'u', display_name: `u${id}`, role: 'agent', scopes: [{ role: 'agent', all: codes === 'all', codes: codes === 'all' ? [] : codes }] };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/', routes);
  return app;
}
const like = (app: Hono<AppEnv>, conv: number, cid: string, method: 'POST' | 'DELETE' = 'POST') =>
  app.request(`/inbox/conversations/${conv}/comments/${encodeURIComponent(cid)}/like`, { method });
const pr = (app: Hono<AppEnv>, conv: number, cid: string, text = 'Dạ shop nhắn riêng giá cho mình nhé') =>
  app.request(`/inbox/conversations/${conv}/comments/${encodeURIComponent(cid)}/private-reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
const prAs = (app: Hono<AppEnv>, conv: number, cid: string, gender?: string) =>
  app.request(`/inbox/conversations/${conv}/comments/${encodeURIComponent(cid)}/private-reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Dạ shop nhắn riêng', ...(gender ? { gender } : {}) }) });
/** Bật "Trả lời bình luận khi nhắn riêng" cho gian với một mẫu câu, một lời kết (câu ra cố định) */
const enableAutoReply = (pageId: number, over: Record<string, unknown> = {}) =>
  db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'private_reply_comment',$2::jsonb) ON CONFLICT (page_id, key) DO UPDATE SET value = EXCLUDED.value", [pageId, JSON.stringify({
    enabled: true, templates: ['Dạ #{GENDER} kiểm tra tin nhắn giúp em nha. #{CLOSING}'], closings: ['Cảm ơn #{GENDER}!'], male: 'anh', female: 'chị', unknown: 'bạn', ...over,
  })]);
const errOf = async (r: Response): Promise<string> => ((await r.json()) as { error: string }).error;
const audits = (action: string) => db.query<{ user_id: number; entity_id: string; after: Record<string, unknown> }>('SELECT user_id, entity_id, after FROM audit_log WHERE action=$1 ORDER BY id', [action]);
const detailMsgs = async (app: Hono<AppEnv>, conv: number) =>
  ((await (await app.request(`/pk/conversation/conversations/${conv}`)).json()) as { messages: Record<string, unknown>[] }).messages;

describe.skipIf(!bin)('nút Thích, Nhắn riêng trên bình luận (Postgres thật)', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgcmt-'));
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
    routes = new Hono<AppEnv>();
    routes.route('/inbox', (await import('../../src/server/api/inbox-comments.js')).inboxCommentRoutes);
    routes.route('/pk/conversation', (await import('../../src/server/api/pk/conversation.js')).pkConversationRoutes);
    repo = (await import('../../src/inbox/repo.js')).inboxRepo;
    erase = (await import('../../src/inbox/customer-erase.js')).eraseCustomerData;
    vi.stubGlobal('fetch', fakeFetch);
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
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
    await db.query('TRUNCATE users, pages, conversations, messages, audit_log, page_settings, private_replies, comment_likes, outgoing_message_ids RESTART IDENTITY CASCADE');
    calls.length = 0;
    replies = [];
    n = 0;
  });

  it('thích rồi bỏ thích: gọi Graph POST/DELETE /{bình luận}/likes, bấm lại cùng trạng thái không gọi Meta, còn sau khi tải lại, có nhật ký', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const p = await mkPage('FB·GVDD', 'facebook');
    const c = await mkConv(p.id, 'c:111_222');
    const mid = await mkComment(c, '111_222');

    const r1 = await like(app, c, '111_222');
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ ok: true, liked: true });
    expect(calls).toEqual([{ method: 'POST', path: '111_222/likes', body: null }]);
    expect((await like(app, c, '111_222')).status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(await db.query('SELECT liked_by::int AS liked_by FROM comment_likes WHERE message_id=$1', [mid])).toEqual([{ liked_by: Number(u) }]);
    expect((await detailMsgs(app, c))[0]).toMatchObject({ comment_id: '111_222', comment_liked: true, private_replied_at: null });

    const r2 = await like(app, c, '111_222', 'DELETE');
    expect(await r2.json()).toEqual({ ok: true, liked: false });
    expect(calls[1]).toEqual({ method: 'DELETE', path: '111_222/likes', body: null });
    expect((await like(app, c, '111_222', 'DELETE')).status).toBe(200);
    expect(calls).toHaveLength(2);
    expect((await detailMsgs(app, c))[0]).toMatchObject({ comment_liked: false });
    expect((await audits('COMMENT_LIKE')).map((a) => a.after)).toEqual([{ comment_id: '111_222', ok: true }]);
    expect((await audits('COMMENT_UNLIKE')).map((a) => a.after)).toEqual([{ comment_id: '111_222', ok: true }]);
  });

  it('quyền như trả lời: ngoài gian 404, người khác đang giữ 409; không gọi Meta', async () => {
    const u = await mkUser('an');
    const other = await mkUser('bao');
    const p = await mkPage('FB·GVDD', 'facebook');
    const c = await mkConv(p.id, 'c:111_222');
    await mkComment(c, '111_222');
    expect((await like(appFor(u, ['FB·KHAC']), c, '111_222')).status).toBe(404);
    expect((await pr(appFor(u, ['FB·KHAC']), c, '111_222')).status).toBe(404);
    await db.query("UPDATE conversations SET status='staff', assignee_user_id=$2, assigned_at=now() WHERE id=$1", [c, other]);
    const held = await like(appFor(u, 'all'), c, '111_222');
    expect(held.status).toBe(409);
    expect(await held.json()).toMatchObject({ code: 'held' });
    expect((await pr(appFor(u, 'all'), c, '111_222')).status).toBe(409);
    // Người đang giữ thì làm được
    expect((await like(appFor(other, 'all'), c, '111_222')).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it('mã bình luận phải là bình luận của khách trong chính hội thoại: mã lạ, của hội thoại khác, tin của page đều 404', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const p = await mkPage('FB·GVDD', 'facebook');
    const c = await mkConv(p.id, 'c:111_222');
    await mkComment(c, '111_222');
    await mkComment(c, '111_333', 30_000, 'staff');
    const p2 = await mkPage('FB·KHAC', 'facebook');
    const c2 = await mkConv(p2.id, 'c:999_888');
    await mkComment(c2, '999_888');
    for (const cid of ['000_000', '999_888', '111_333', 'x y', 'a'.repeat(200)]) {
      expect((await like(app, c, cid)).status).toBe(404);
      expect((await pr(app, c, cid)).status).toBe(404);
    }
    expect(calls).toHaveLength(0);
    expect(await db.query('SELECT 1 FROM private_replies')).toHaveLength(0);
  });

  it('chỉ bình luận Facebook, Instagram qua Meta: tin nhắn thường, bình luận TikTok 400; Instagram không thích được (400), vẫn nhắn riêng được', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const fb = await mkPage('FB·GVDD', 'facebook');
    const inbox = await mkConv(fb.id, 'm:psid-1', 'inbox');
    await mkComment(inbox, 'mid.1');
    const tt = await mkPage('TT·GVN', 'tiktok', 'tiktok');
    const tc = await mkConv(tt.id, 'c:777');
    await mkComment(tc, '777');
    for (const [conv, cid] of [[inbox, 'mid.1'], [tc, '777']] as const) {
      expect((await like(app, conv, cid)).status).toBe(400);
      expect((await pr(app, conv, cid)).status).toBe(400);
    }
    const ig = await mkPage('IG·GVDD', 'instagram');
    const ic = await mkConv(ig.id, 'c:1789');
    await mkComment(ic, '1789');
    const r = await like(app, ic, '1789');
    expect(r.status).toBe(400);
    expect(await errOf(r)).toContain('Instagram');
    expect(calls).toHaveLength(0);
    // Instagram tối đa 1000 ký tự
    expect((await pr(app, ic, '1789', 'a'.repeat(1001))).status).toBe(400);
    expect((await pr(app, ic, '1789')).status).toBe(200);
    expect(calls).toEqual([{ method: 'POST', path: `fb-${ig.account}/messages`, body: { recipient: { comment_id: '1789' }, message: { text: 'Dạ shop nhắn riêng giá cho mình nhé' } } }]);
  });

  it('Meta báo thiếu quyền: lời báo "Page chưa cấp quyền …", không ghi đã thích, nhả chỗ nhắn riêng để thử lại', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const p = await mkPage('FB·GVDD', 'facebook');
    const c = await mkConv(p.id, 'c:111_222');
    await mkComment(c, '111_222');
    replies = [graphErr(200)];
    const r = await like(app, c, '111_222');
    expect(r.status).toBe(502);
    expect(await errOf(r)).toMatch(/^Page chưa cấp quyền .*pages_manage_engagement/);
    expect(await db.query('SELECT 1 FROM comment_likes')).toHaveLength(0);
    expect((await audits('COMMENT_LIKE'))[0]!.after).toEqual({ comment_id: '111_222', ok: false, error: 'meta_permission' });

    replies = [graphErr(10)];
    const r2 = await pr(app, c, '111_222');
    expect(r2.status).toBe(502);
    expect(await errOf(r2)).toMatch(/^Page chưa cấp quyền .*pages_messaging/);
    expect(await db.query('SELECT 1 FROM private_replies')).toHaveLength(0);
    // Lần sau gửi được
    expect((await pr(app, c, '111_222')).status).toBe(200);
  });

  it('nhắn riêng: gửi qua Meta, tin hiện trong khung bình luận, chỉ một lần, tin dội về không ra bong bóng thứ hai, có link hộp thư', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const p = await mkPage('FB·GVDD', 'facebook');
    await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'signature','{\"enabled\":true,\"text\":\"— Gymplaza\",\"newline\":false}')", [p.id]);
    const c = await mkConv(p.id, 'c:111_222');
    await mkComment(c, '111_222');
    const inboxConv = await mkConv(p.id, 'm:psid-9', 'inbox', 'psid-9');

    const r = await pr(app, c, '111_222');
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, inbox_conversation_id: inboxConv });
    expect(calls).toEqual([{ method: 'POST', path: `fb-${p.account}/messages`, body: { recipient: { comment_id: '111_222' }, message: { text: 'Dạ shop nhắn riêng giá cho mình nhé — Gymplaza' } } }]);
    const signed = 'Dạ shop nhắn riêng giá cho mình nhé — Gymplaza';
    const out = await db.query<Record<string, unknown>>(
      "SELECT sender, staff_user_id::int AS staff_user_id, text, send_status, external_id, meta->>'message_type' AS kind FROM messages WHERE conversation_id=$1 AND sender <> 'customer'", [c]);
    expect(out).toEqual([{ sender: 'staff', staff_user_id: Number(u), text: signed, send_status: 'sent', external_id: 'mid.out-1', kind: 'private_reply' }]);
    expect(await db.query("SELECT recipient_id FROM private_replies WHERE comment_id='111_222'")).toEqual([{ recipient_id: 'psid-9' }]);
    expect(await db.query("SELECT 1 FROM outgoing_message_ids WHERE external_id='mid.out-1'")).toHaveLength(1);
    // Nhật ký chỉ ghi mã và độ dài chữ
    expect((await audits('COMMENT_PRIVATE_REPLY'))[0]).toMatchObject({ user_id: expect.anything(), entity_id: String(c), after: { comment_id: '111_222', text_length: signed.length, ok: true } });
    expect(JSON.stringify((await audits('COMMENT_PRIVATE_REPLY'))[0]!.after)).not.toContain('nhắn riêng giá');
    // Khung chat thấy đã nhắn riêng và hộp thư của khách
    const cm = (await detailMsgs(app, c)).find((m) => m.comment_id === '111_222')!;
    expect(cm.private_replied_at).toBeTruthy();
    expect(Number(cm.private_reply_conversation_id)).toBe(inboxConv);

    // Lần hai: chặn, không gọi Meta
    const again = await pr(app, c, '111_222');
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: 'already_replied' });
    expect(await errOf(await pr(app, c, '111_222'))).toContain('đã được nhắn riêng lúc');
    expect(calls).toHaveLength(1);

    // Tin dội về từ Messenger (app của botHub) có mã đã biết: không thành bong bóng ở hộp thư
    const echo: InboundMessage = {
      channel: 'meta', account: p.account, platform: 'facebook', source: 'inbox', conversationId: 'm:psid-9', messageId: 'mid.out-1', sender: 'bot',
      text: signed, attachments: [], customerId: null, customerName: null, at: new Date().toISOString(), meta: {}, dedupeKey: 'meta:facebook:mid.out-1',
    } as InboundMessage;
    expect((await repo.ingest(p.id, echo)).inserted).toBe(false);
    // Hộp thư của khách có đúng một bong bóng: chính tin vừa nhắn riêng (để "Mở hộp thư" đọc được như hội thoại thường), tin dội về không thêm bản sao
    expect(await db.query<Record<string, unknown>>("SELECT sender, text, meta->>'message_type' AS kind FROM messages WHERE conversation_id=$1", [inboxConv]))
      .toEqual([{ sender: 'staff', text: signed, kind: 'private_reply' }]);
    // Hội thoại hộp thư đã có tin khách từ trước thì giữ nguyên trạng thái
    expect((await db.one<{ status: string }>('SELECT status FROM conversations WHERE id=$1', [inboxConv]))!.status).toBe('bot');
  });

  it('gian tích "Trả lời bình luận khi nhắn riêng": nhắn riêng xong thì trả lời công khai bình luận theo mẫu, xưng hô theo tên, nhân viên nhận hội thoại; chỉ một lần', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const p = await mkPage('FB·GVDD', 'facebook');
    await enableAutoReply(p.id);
    const c = await mkConv(p.id, 'c:111_222');
    await db.query("UPDATE conversations SET customer_name='Nguyễn Thị Lan' WHERE id=$1", [c]);
    await mkComment(c, '111_222');
    replies = [graphOk({ recipient_id: 'psid-9', message_id: 'mid.out-1' }), graphOk({ id: '111_999' })];

    // Khung chat biết gian đang bật và giới tính đoán theo tên
    const detail = (await (await app.request(`/pk/conversation/conversations/${c}`)).json()) as { conversation: { private_reply_comment: unknown } };
    expect(detail.conversation.private_reply_comment).toEqual({ male: 'anh', female: 'chị', unknown: 'bạn', gender: 'female' });

    const r = await prAs(app, c, '111_222');
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, comment_reply: { sent: true } });
    const said = 'Dạ chị kiểm tra tin nhắn giúp em nha. Cảm ơn chị!';
    expect(calls.map((x) => [x.method, x.path, x.body])).toEqual([
      ['POST', `fb-${p.account}/messages`, { recipient: { comment_id: '111_222' }, message: { text: 'Dạ shop nhắn riêng' } }],
      ['POST', '111_222/comments', { message: said }],
    ]);
    const out = await db.query<Record<string, unknown>>(
      "SELECT sender, staff_user_id::int AS staff_user_id, text, send_status, external_id, meta->>'message_type' AS kind FROM messages WHERE conversation_id=$1 AND sender <> 'customer' ORDER BY id", [c]);
    expect(out).toEqual([
      { sender: 'staff', staff_user_id: Number(u), text: 'Dạ shop nhắn riêng', send_status: 'sent', external_id: 'mid.out-1', kind: 'private_reply' },
      { sender: 'staff', staff_user_id: Number(u), text: said, send_status: 'sent', external_id: '111_999', kind: null },
    ]);
    // Như nhân viên tự trả lời: nhận hội thoại
    expect(await db.one('SELECT status, assignee_user_id::int AS who FROM conversations WHERE id=$1', [c])).toEqual({ status: 'staff', who: Number(u) });
    expect((await audits('COMMENT_REPLY_AUTO'))[0]!.after).toEqual({ comment_id: '111_222', ok: true, text_length: said.length, sticker: false });
    // Bình luận của chính page dội về qua webhook: không ra bong bóng thứ hai
    const echo = {
      channel: 'meta', account: p.account, platform: 'facebook', source: 'comment', conversationId: 'c:111_222', messageId: '111_999', sender: 'bot',
      text: said, attachments: [], customerId: null, customerName: null, at: new Date().toISOString(), meta: {}, dedupeKey: 'meta:facebook:111_999',
    } as InboundMessage;
    expect((await repo.ingest(p.id, echo)).inserted).toBe(false);
    // Bấm lại: Meta chỉ cho nhắn riêng một lần nên cũng không có câu trả lời thứ hai
    expect((await prAs(app, c, '111_222')).status).toBe(409);
    expect(calls).toHaveLength(2);
  });

  it('trả lời bình luận tự động: nhân viên chọn xưng hô thì theo đó và lưu lại; Instagram trả lời vào bình luận cấp 1; gian chưa tích thì không trả lời', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const fb = await mkPage('FB·GVDD', 'facebook');
    await enableAutoReply(fb.id);
    const c1 = await mkConv(fb.id, 'c:1_1');
    await db.query("UPDATE conversations SET customer_name='Sữa Đẹp Trai' WHERE id=$1", [c1]);
    await mkComment(c1, '1_1');
    await mkComment(c1, '1_2');
    // Tên không đoán được: nhân viên chọn nam, lần sau hội thoại nhớ
    expect(((await (await app.request(`/pk/conversation/conversations/${c1}`)).json()) as { conversation: { private_reply_comment: { gender: unknown } } }).conversation.private_reply_comment.gender).toBeNull();
    expect((await prAs(app, c1, '1_1', 'male')).status).toBe(200);
    expect(calls[1]).toMatchObject({ path: '1_1/comments', body: { message: 'Dạ anh kiểm tra tin nhắn giúp em nha. Cảm ơn anh!' } });
    expect((await db.one<{ g: string }>('SELECT customer_gender AS g FROM conversations WHERE id=$1', [c1]))!.g).toBe('male');
    expect(((await (await app.request(`/pk/conversation/conversations/${c1}`)).json()) as { conversation: { private_reply_comment: { gender: unknown } } }).conversation.private_reply_comment.gender).toBe('male');
    // Chọn "chưa rõ": dùng chữ chưa rõ của gian dù hội thoại đã lưu nam
    expect((await prAs(app, c1, '1_2', 'unknown')).status).toBe(200);
    expect(calls[3]).toMatchObject({ path: '1_2/comments', body: { message: 'Dạ bạn kiểm tra tin nhắn giúp em nha. Cảm ơn bạn!' } });

    // Instagram: bình luận trả lời nằm trong luồng của bình luận cấp 1
    calls.length = 0;
    const ig = await mkPage('IG·GVDD', 'instagram');
    await enableAutoReply(ig.id);
    const c2 = await mkConv(ig.id, 'c:top-1');
    await mkComment(c2, 'child-2');
    expect((await prAs(app, c2, 'child-2')).status).toBe(200);
    expect(calls[1]).toMatchObject({ path: 'top-1/replies' });

    // Gian chưa tích (mặc định) hoặc đã bỏ tích: chỉ nhắn riêng
    calls.length = 0;
    const off = await mkPage('FB·OFF', 'facebook');
    await enableAutoReply(off.id, { enabled: false });
    const c3 = await mkConv(off.id, 'c:3_1');
    await mkComment(c3, '3_1');
    const r3 = await prAs(app, c3, '3_1', 'male');
    expect(await r3.json()).not.toHaveProperty('comment_reply');
    const plain = await mkPage('FB·MOI', 'facebook');
    const c4 = await mkConv(plain.id, 'c:4_1');
    await mkComment(c4, '4_1');
    expect(await (await prAs(app, c4, '4_1')).json()).not.toHaveProperty('comment_reply');
    expect(calls.map((x) => x.path)).toEqual([`fb-${off.account}/messages`, `fb-${plain.account}/messages`]);
    expect(((await (await app.request(`/pk/conversation/conversations/${c4}`)).json()) as { conversation: { private_reply_comment: unknown } }).conversation.private_reply_comment).toBeNull();
    expect(await audits('COMMENT_REPLY_AUTO')).toHaveLength(3);
  });

  it('trả lời bình luận tự động lỗi: tin nhắn riêng vẫn tính là đã gửi, báo lý do để nhân viên trả lời tay, tin lỗi hiện trong khung chat', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const p = await mkPage('FB·GVDD', 'facebook');
    await enableAutoReply(p.id);
    const c = await mkConv(p.id, 'c:5_1');
    await mkComment(c, '5_1');
    replies = [graphOk({ recipient_id: 'psid-9', message_id: 'mid.out-5' }), graphErr(200)];
    const r = await prAs(app, c, '5_1');
    expect(r.status).toBe(200);
    const j = (await r.json()) as { ok: boolean; comment_reply: { sent: boolean; note: string } };
    expect(j.ok).toBe(true);
    expect(j.comment_reply.sent).toBe(false);
    expect(j.comment_reply.note).toBeTruthy();
    expect(await db.query("SELECT send_status FROM messages WHERE conversation_id=$1 AND sender='staff' ORDER BY id", [c])).toEqual([{ send_status: 'sent' }, { send_status: 'failed' }]);
    expect(await db.query("SELECT 1 FROM private_replies WHERE comment_id='5_1' AND sent_at IS NOT NULL")).toHaveLength(1);
    expect((await audits('COMMENT_REPLY_AUTO'))[0]!.after).toMatchObject({ comment_id: '5_1', ok: false });
  });

  it('trả lời bình luận tự động kèm nhãn dán: Facebook đính hình nhãn dán như ảnh; Meta từ chối hình thì gửi lại chỉ chữ; Instagram không kèm', async () => {
    const { replyCommentAfterPrivate } = await import('../../src/inbox/private-reply-comment-send.js');
    const u = await mkUser('an');
    const stickers = [{ id: '11111', pack: '99999', name: 'cảm ơn' }];
    const tpl = { templates: ['Dạ #{GENDER} xem tin nhắn nha #{STICKER}'], closings: [], stickers };
    const fb = await mkPage('FB·GVDD', 'facebook');
    await enableAutoReply(fb.id, tpl);
    const mk = async (pageId: number, ext: string) => {
      const c = await mkConv(pageId, `c:${ext}`);
      await mkComment(c, ext);
      return { id: c, page_id: pageId, channel_kind: 'meta', platform: pageId === fb.id ? 'facebook' : 'instagram', account: 'acc', external_id: `c:${ext}` };
    };
    const sent: { text: string; image?: string }[] = [];
    const urlAsked: string[] = [];
    const stickerUrl = async (id: string, pack: string) => (urlAsked.push(`${pack}/${id}`), 'https://scontent.xx.fbcdn.net/sticker-11111.png');
    const okReply = async (_p: string, _a: string, _c: string, _t: string | null, text: string, image?: string) => (sent.push({ text, image }), { ok: true as const, messageId: `cm-${sent.length}` });

    const c1 = await mk(fb.id, '7_1');
    expect(await replyCommentAfterPrivate(c1, '7_1', u, 'male', { reply: okReply, stickerUrl })).toEqual({ sent: true, text: 'Dạ anh xem tin nhắn nha', sticker: true });
    expect(sent).toEqual([{ text: 'Dạ anh xem tin nhắn nha', image: 'https://scontent.xx.fbcdn.net/sticker-11111.png' }]);
    expect(urlAsked).toEqual(['99999/11111']);
    expect(await db.one("SELECT send_status, attachments FROM messages WHERE conversation_id=$1 AND sender='staff'", [c1.id]))
      .toEqual({ send_status: 'sent', attachments: [{ type: 'sticker', url: 'https://scontent.xx.fbcdn.net/sticker-11111.png', sticker_id: '11111' }] });

    // Meta từ chối bản có hình: gửi lại đúng một lần chỉ có chữ, tin trong khung chat không còn hình
    const c2 = await mk(fb.id, '7_2');
    let n2 = 0;
    const rejectImage = async (_p: string, _a: string, _c: string, _t: string | null, _text: string, image?: string) =>
      (n2++, image ? { ok: false as const, error: 'meta_100', retryable: false, unknownOutcome: false } : { ok: true as const, messageId: 'cm-text' });
    expect(await replyCommentAfterPrivate(c2, '7_2', u, 'male', { reply: rejectImage, stickerUrl })).toMatchObject({ sent: true, sticker: false });
    expect(n2).toBe(2);
    expect(await db.one("SELECT send_status, attachments FROM messages WHERE conversation_id=$1 AND sender='staff'", [c2.id])).toEqual({ send_status: 'sent', attachments: null });

    // Không rõ kết quả thì không gửi lại
    const c3 = await mk(fb.id, '7_3');
    let n3 = 0;
    const unknown = async () => (n3++, { ok: false as const, error: 'outcome_unknown', retryable: false, unknownOutcome: true });
    expect(await replyCommentAfterPrivate(c3, '7_3', u, 'male', { reply: unknown, stickerUrl })).toMatchObject({ sent: false });
    expect(n3).toBe(1);

    // Instagram chỉ nhận chữ: không tra hình, không kèm
    const ig = await mkPage('IG·GVDD', 'instagram');
    await enableAutoReply(ig.id, tpl);
    const c4 = await mk(ig.id, 'top-9');
    urlAsked.length = 0;
    sent.length = 0;
    expect(await replyCommentAfterPrivate(c4, 'top-9', u, 'female', { reply: okReply, stickerUrl })).toEqual({ sent: true, text: 'Dạ chị xem tin nhắn nha', sticker: false });
    expect(urlAsked).toEqual([]);
    expect(sent).toEqual([{ text: 'Dạ chị xem tin nhắn nha', image: undefined }]);
  });

  it('nhắn riêng khi khách chưa có hội thoại hộp thư: tạo hội thoại có tên khách và tin vừa gửi, để "đã xong", khách trả lời thì mở lại; bù được dữ liệu cũ', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const p = await mkPage('FB·GVDD', 'facebook');
    const c = await mkConv(p.id, 'c:111_333');
    await db.query("UPDATE conversations SET customer_name='Bé Cún' WHERE id=$1", [c]);
    await mkComment(c, '111_333');
    const r = await pr(app, c, '111_333', 'Dạ em gửi giá ạ');
    expect(r.status).toBe(200);
    const inboxId = ((await r.json()) as { inbox_conversation_id: number }).inbox_conversation_id;
    expect(inboxId).toBeGreaterThan(0);
    const row = await db.one<Record<string, unknown>>('SELECT external_id, source, customer_name, customer_external_id, status, closed_from, last_preview FROM conversations WHERE id=$1', [inboxId]);
    expect(row).toEqual({ external_id: 'm:psid-9', source: 'inbox', customer_name: 'Bé Cún', customer_external_id: 'psid-9', status: 'closed', closed_from: 'staff', last_preview: 'Dạ em gửi giá ạ' });
    expect(await db.query<Record<string, unknown>>("SELECT sender, staff_user_id::int AS staff_user_id, text, send_status FROM messages WHERE conversation_id=$1", [inboxId]))
      .toEqual([{ sender: 'staff', staff_user_id: Number(u), text: 'Dạ em gửi giá ạ', send_status: 'sent' }]);

    // Dữ liệu cũ (hội thoại hộp thư trống tên, trống tin do tin dội về tạo ra): migration 043 bù tên, tin và đặt "đã xong"
    const c2 = await mkConv(p.id, 'c:111_444');
    await db.query("UPDATE conversations SET customer_name='Ho Tran' WHERE id=$1", [c2]);
    await mkComment(c2, '111_444');
    await db.query("INSERT INTO messages (conversation_id, external_id, sender, staff_user_id, text, meta, send_status, at) VALUES ($1,'mid.old-1','staff',$2,'Dạ shop inbox mình rồi ạ','{\"message_type\":\"private_reply\"}','sent', now())", [c2, u]);
    await db.query("INSERT INTO private_replies (comment_id, page_id, recipient_id) VALUES ('111_444', $1, 'psid-old')", [p.id]);
    const old = Number((await db.one<{ id: number }>("INSERT INTO conversations (page_id, external_id, source) VALUES ($1,'m:psid-old','inbox') RETURNING id", [p.id]))!.id);
    const sql = readFileSync(path.resolve('db/migrations/043_private_reply_inbox_backfill.sql'), 'utf8');
    await db.query(sql);
    await db.query(sql); // chạy lại không ghi trùng
    expect(await db.one<Record<string, unknown>>('SELECT customer_name, customer_external_id, status, closed_from, last_preview FROM conversations WHERE id=$1', [old]))
      .toEqual({ customer_name: 'Ho Tran', customer_external_id: 'psid-old', status: 'closed', closed_from: 'staff', last_preview: 'Dạ shop inbox mình rồi ạ' });
    expect(await db.query('SELECT 1 FROM messages WHERE conversation_id=$1', [old])).toHaveLength(1);
    // Hội thoại vừa tạo ở trên không bị ghi thêm tin
    expect(await db.query('SELECT 1 FROM messages WHERE conversation_id=$1', [inboxId])).toHaveLength(1);
  });

  it('dùng chung với luật bình luận: luật đã nhắn riêng thì nút bị chặn; Meta báo đã nhắn (10900) thì giữ chỗ', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const p = await mkPage('FB·GVDD', 'facebook');
    const c = await mkConv(p.id, 'c:111_222');
    await mkComment(c, '111_222');
    await mkComment(c, '111_444');
    await db.query("INSERT INTO private_replies (comment_id, page_id) VALUES ('111_222', $1)", [p.id]);
    expect((await pr(app, c, '111_222')).status).toBe(409);
    expect((await detailMsgs(app, c)).find((m) => m.comment_id === '111_222')).toMatchObject({ private_reply_conversation_id: null });
    expect((await detailMsgs(app, c)).find((m) => m.comment_id === '111_222')!.private_replied_at).toBeTruthy();

    replies = [graphErr(10900)];
    const r = await pr(app, c, '111_444');
    expect(r.status).toBe(409);
    expect(await errOf(r)).toContain('đã được nhắn riêng trước đó');
    expect(await db.query("SELECT 1 FROM private_replies WHERE comment_id='111_444'")).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it('bình luận đang chờ Auto inbox (kể cả bị dồn sang hôm sau) mà nhân viên nhắn tay: rút khỏi hàng chờ, việc đang chạy của bình luận khác giữ nguyên', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const p = await mkPage('FB·AUTOQ', 'facebook');
    const c = await mkConv(p.id, 'c:111_222');
    await mkComment(c, '111_222');
    await mkComment(c, '111_444');
    for (const id of ['111_222', '111_444']) {
      await db.query("INSERT INTO comment_rule_actions (page_id, conversation_id, comment_id, comment_at, status, not_before) VALUES ($1,$2,$3, now(), 'queued', now() + interval '5 hours')", [p.id, c, id]);
    }
    expect((await pr(app, c, '111_222')).status).toBe(200);
    expect(await db.query<{ comment_id: string; status: string; error: string | null }>('SELECT comment_id, status, error FROM comment_rule_actions ORDER BY id'))
      .toEqual([{ comment_id: '111_222', status: 'skipped', error: 'nhân viên đã nhắn riêng bằng tay' }, { comment_id: '111_444', status: 'queued', error: null }]);
  });

  it('quá 7 ngày: từ chối, không gọi Meta; không rõ kết quả: giữ chỗ, gắn cờ cần kiểm, không gửi lại', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const p = await mkPage('FB·GVDD', 'facebook');
    const c = await mkConv(p.id, 'c:111_222');
    await mkComment(c, '111_222', 8 * 86_400_000);
    await mkComment(c, '111_555');
    const old = await pr(app, c, '111_222');
    expect(old.status).toBe(400);
    expect(await errOf(old)).toContain('quá 7 ngày');
    expect(calls).toHaveLength(0);
    expect(await db.query('SELECT 1 FROM private_replies')).toHaveLength(0);

    replies = [() => { throw new TypeError('fetch failed'); }];
    const r = await pr(app, c, '111_555');
    expect(r.status).toBe(409);
    expect(await db.query("SELECT 1 FROM private_replies WHERE comment_id='111_555'")).toHaveLength(1);
    expect(await db.one('SELECT needs_check FROM conversations WHERE id=$1', [c])).toEqual({ needs_check: true });
    expect(await db.query("SELECT send_status FROM messages WHERE conversation_id=$1 AND sender='staff'", [c])).toEqual([{ send_status: 'unknown' }]);
    expect((await pr(app, c, '111_555')).status).toBe(409);
    expect(calls).toHaveLength(1);
  });

  it('xoá dữ liệu khách: bỏ dấu đã thích và dòng nhắn riêng (có mã khách trên Messenger)', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const p = await mkPage('FB·GVDD', 'facebook');
    const c = await mkConv(p.id, 'c:111_222');
    await mkComment(c, '111_222');
    expect((await like(app, c, '111_222')).status).toBe(200);
    expect((await pr(app, c, '111_222')).status).toBe(200);
    expect(await erase(c, u)).toMatchObject({ privateReplies: 1 });
    expect(await db.query('SELECT 1 FROM comment_likes')).toHaveLength(0);
    expect(await db.query('SELECT 1 FROM private_replies')).toHaveLength(0);
  });
});
