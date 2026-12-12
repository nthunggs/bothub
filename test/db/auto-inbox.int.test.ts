// Auto inbox theo từng bài trên Postgres thật: bài không bật không chạy, quyền, Mẫu chung, mẫu và biến, mỗi khách một lần, từ khoá, thích và trả lời
// độc lập, ảnh, quá trần ngày thì dồn sang hôm sau (cũ trước), tắt công tắc, danh sách bài. Không gọi Meta thật. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReplyResult } from '../../src/channels/bridge/client.js';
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
let routes: typeof import('../../src/server/api/pk/index.js').pkRoutes;
let responder: typeof import('../../src/inbox/responder.js');
let inboxRepo: typeof import('../../src/inbox/repo.js').inboxRepo;
let workerRepo: typeof import('../../src/worker/repo.js');
let meta: typeof import('../../src/channels/meta/parse.js');
let queueInbound: typeof import('../../src/inbox/queue-inbound.js').queueInbound;
let rules: typeof import('../../src/inbox/comment-rules.js');
let ruleSender: typeof import('../../src/worker/comment-rule-sender.js');

const OWN_APP = '1677700000000001';
const scopes = (role: UserScope['role']): UserScope[] => [{ role, all: true, codes: [] }];
function as(id: number, sc: UserScope[]) {
  const user: AuthUser = { id, username: 'u', display_name: 'U', role: 'agent', scopes: sc };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/a', routes);
  return async (method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> => { // eslint-disable-line @typescript-eslint/no-explicit-any -- phản hồi JSON của bài kiểm
    const r = await app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
}

describe.skipIf(!bin)('Auto inbox theo từng bài trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-autoinbox-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    process.env.UPLOAD_DIR = path.join(dir, 'uploads');
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    const applied = await migrate();
    expect(applied).toContain('069_post_auto_inbox.sql');
    routes = (await import('../../src/server/api/pk/index.js')).pkRoutes;
    responder = await import('../../src/inbox/responder.js');
    inboxRepo = (await import('../../src/inbox/repo.js')).inboxRepo;
    workerRepo = await import('../../src/worker/repo.js');
    meta = await import('../../src/channels/meta/parse.js');
    queueInbound = (await import('../../src/inbox/queue-inbound.js')).queueInbound;
    rules = await import('../../src/inbox/comment-rules.js');
    ruleSender = await import('../../src/worker/comment-rule-sender.js');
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

  let pageId = 0;
  let lead = 0;
  let agent = 0;
  const calls: { fn: string; args: unknown[] }[] = [];
  let privateResult: (args: unknown[]) => ReplyResult = () => ({ ok: true, messageId: `m_${calls.length}` });
  let likeResult: () => ReplyResult = () => ({ ok: true, messageId: '' });
  const fakeApi = {
    privateReply: async (...args: unknown[]): Promise<ReplyResult> => (calls.push({ fn: 'private', args }), privateResult(args)),
    publicReply: async (...args: unknown[]): Promise<ReplyResult> => (calls.push({ fn: 'public', args }), { ok: true, messageId: `pub_${calls.length}` }),
    hide: async (...args: unknown[]): Promise<ReplyResult> => (calls.push({ fn: 'hide', args }), { ok: true, messageId: '' }),
    like: async (...args: unknown[]): Promise<ReplyResult> => (calls.push({ fn: 'like', args }), likeResult()),
  };
  const senderDeps = () => ({ api: fakeApi, inbox: inboxRepo, loadSettings: workerRepo.loadSettings, now: () => new Date() });
  const inboxDeps = () => ({
    repo: workerRepo.repo, inbox: inboxRepo, send: vi.fn() as never, runAi: (async () => { throw new Error('không gọi AI'); }) as never,
    priceSourceFor: () => null, now: () => new Date(), log: () => undefined, commentRules: rules.enqueueCommentRule,
  });
  const hook = (commentId: string, text: string, over: Record<string, unknown> = {}) => ({
    object: 'page',
    entry: [{ id: 'fbpage1', time: Math.floor(Date.now() / 1000), changes: [{ field: 'feed', value: {
      item: 'comment', verb: 'add', comment_id: commentId, post_id: '999_123', parent_id: '999_123', from: { id: `u-${commentId}`, name: 'Lan' }, message: text,
      created_time: Math.floor(Date.now() / 1000), ...over,
    } }] }],
  });
  async function deliver(body: unknown): Promise<string[]> {
    for (const e of meta.parseMetaWebhook(body, OWN_APP)) await queueInbound(meta.metaToInbound(e));
    const out: string[] = [];
    for (;;) {
      const ev = await workerRepo.claimNextEvent();
      if (!ev) return out;
      const r = await responder.processInboxEvent(ev, inboxDeps());
      await workerRepo.finishEvent(ev.id, r.status);
      out.push(r.reason ?? r.status);
    }
  }
  const actions = () => db.query<{ comment_id: string; status: string; private_status: string | null; public_status: string | null; hide_status: string | null; like_status: string | null; error: string | null }>(
    'SELECT comment_id, status, private_status, public_status, hide_status, like_status, error FROM comment_rule_actions ORDER BY id');
  const convOf = (ext: string) => db.one<{ status: string }>('SELECT status FROM conversations WHERE external_id=$1', [ext]);
  /** Cho gian "qua giãn cách" để lượt sau nhận được việc kế */
  const relax = () => db.query("UPDATE comment_rule_actions SET started_at = now() - interval '10 seconds' WHERE started_at IS NOT NULL");
  const pr = (id: number, sc: UserScope[], method: string, url: string, body?: unknown) => as(id, sc)(method, `/a/auto-inbox/${pageId}${url}`, body);
  const TEMPLATE = 'Chào #{GENDER} #{FULL_NAME}, #{PAGE_NAME} nhắn riêng nhé';
  const saveShared = (over: Record<string, unknown> = {}) => pr(lead, scopes('lead'), 'PUT', '/shared', { dm_templates: [TEMPLATE], ...over });
  const enable = (post: string, enabled = true) => pr(lead, scopes('lead'), 'PUT', `/posts/${post}/enabled`, { enabled });
  const savePost = (post: string, body: Record<string, unknown>) => pr(lead, scopes('lead'), 'PUT', `/posts/${post}`, body);
  const REPLY = { enabled: false, templates: ['Dạ #{GENDER} xem tin nhắn nhé'], closings: [], male: 'anh', female: 'chị', unknown: 'bạn', stickers: [] };

  beforeEach(async () => {
    await db.query('TRUNCATE users, pages, conversations, messages, events, audit_log, turns, page_settings, comment_rules, comment_rule_actions, post_auto_inbox, auto_inbox_files, comment_likes, private_replies RESTART IDENTITY CASCADE');
    await db.setSetting('global_kill', false);
    lead = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('tn','Trưởng nhóm','agent') RETURNING id"))!.id;
    agent = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('nv','Nhân viên','agent') RETURNING id"))!.id;
    pageId = (await db.one<{ id: number }>(
      "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ('meta:fbpage1','Gymplaza','facebook','meta','fbpage1','GS·FB',true) RETURNING id",
    ))!.id;
    calls.length = 0;
    privateResult = () => ({ ok: true, messageId: `m_${calls.length}` });
    likeResult = () => ({ ok: true, messageId: '' });
    // Bài A và bài B đã có bình luận từ trước (để màn Bài viết liệt kê được)
    await deliver(hook('0_A', 'bình luận cũ', { post_id: '999_A', parent_id: '999_A' }));
    await deliver(hook('0_B', 'bình luận cũ', { post_id: '999_B', parent_id: '999_B' }));
  });

  it('sau cài: không bài nào bật, không dòng nào trong hàng chờ, đường quản lý luật cũ không còn', async () => {
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM post_auto_inbox'))!.n).toBe(0);
    expect(await actions()).toEqual([]);
    const old = await as(lead, scopes('lead'))('GET', `/a/automation/comment-rules/${pageId}`);
    expect(old.status).toBe(404);
    const ov = (await pr(agent, scopes('agent'), 'GET', '')).json;
    expect(ov).toMatchObject({ supported: true, can_edit: false, limits: { gap_seconds: 1, daily_cap: 5000 }, counts: { enabled_posts: 0, pending: 0 }, shared: { saved: false, image: null } });
    expect(ov.defaults.shared.dm_templates.length).toBeGreaterThan(0);
  });

  it('quyền: người thường chỉ xem; Trưởng nhóm sửa; ngoài phạm vi gian 404; mọi lần sửa có nhật ký', async () => {
    expect((await pr(agent, scopes('agent'), 'PUT', '/shared', { dm_templates: [TEMPLATE] })).status).toBe(403);
    expect((await pr(agent, scopes('agent'), 'PUT', '/posts/999_A/enabled', { enabled: true })).status).toBe(403);
    expect((await pr(agent, scopes('agent'), 'GET', '/posts')).status).toBe(200);
    expect((await pr(lead, [{ role: 'lead', all: false, codes: ['KHAC'] }], 'GET', '')).status).toBe(404);
    expect((await saveShared()).status).toBe(200);
    expect((await enable('999_A')).status).toBe(200);
    const au = await db.query<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'AUTO_INBOX%' ORDER BY id");
    expect(au.map((r) => r.action)).toEqual(['AUTO_INBOX_SHARED_UPDATE', 'AUTO_INBOX_POST_UPDATE']);
  });

  it('Mẫu chung: biến lạ, biến kiểu cũ, nhãn dán, cụm cấm, quá dài, trần và giãn cách ngoài khoảng đều bị từ chối và nói rõ chỗ sai', async () => {
    const bad = async (over: Record<string, unknown>, text: string) => {
      const r = await saveShared(over);
      expect(r.status).toBe(400);
      expect(r.json.error).toContain(text);
    };
    await bad({ dm_templates: ['Chào #{TEN}'] }, 'biến lạ #{TEN}');
    await bad({ dm_templates: ['Chào {ten}'] }, '#{FULL_NAME}');
    await bad({ dm_templates: ['Chào #{STICKER}'] }, 'biến lạ #{STICKER}');
    // Giá tiền được phép: mẫu do nhân viên soạn cho bài khuyến mãi
    expect((await saveShared({ dm_templates: ['Giá chỉ 199.000đ'] })).status).toBe(200);
    await bad({ dm_templates: ['Sản phẩm chữa đau lưng'] }, 'cụm cấm');
    await bad({ dm_templates: ['#{PAGE_NAME} '.repeat(20) + 'x'.repeat(700)] }, 'dài tới');
    await bad({ dm_templates: [] }, 'ít nhất một mẫu');
    await bad({ dm_templates: Array.from({ length: 11 }, () => 'x') }, 'Tối đa 10');
    await bad({ limits: { gap_seconds: 0, daily_cap: 5000 } }, 'Giãn cách tối thiểu 1');
    await bad({ limits: { gap_seconds: 31, daily_cap: 5000 } }, 'Giãn cách tối đa 30');
    await bad({ limits: { gap_seconds: 1, daily_cap: 49 } }, 'tối thiểu 50');
    await bad({ limits: { gap_seconds: 1, daily_cap: 20001 } }, 'tối đa 20.000');
    expect((await saveShared({ limits: { gap_seconds: 30, daily_cap: 20000 } })).status).toBe(200);
    expect((await pr(lead, scopes('lead'), 'GET', '')).json.limits).toEqual({ gap_seconds: 30, daily_cap: 20000 });
    expect((await pr(lead, scopes('lead'), 'GET', '')).json.shared.saved).toBe(true);
  });

  it('bật bài khi gian chưa lưu Mẫu chung: 409, trừ khi bài có nội dung riêng; bài không có hội thoại bình luận: 404', async () => {
    expect((await enable('999_A')).status).toBe(409);
    expect((await savePost('999_A', { use_shared_dm: false, dm_templates: [TEMPLATE], enabled: true })).status).toBe(200);
    expect((await enable('999_NOPE')).status).toBe(404);
    expect((await savePost('999_B', { use_shared_dm: false, dm_templates: [] })).status).toBe(400);
    expect((await savePost('999_B', { match_all: false, keywords: [] })).status).toBe(400);
  });

  it('bài không bật không bao giờ chạy, dù gian có bài khác bật; bình luận có trước lúc bật không được nhắn', async () => {
    await saveShared();
    expect((await enable('999_A')).status).toBe(200);
    // Bình luận có trước lúc bật
    await deliver(hook('0_A2', 'bình luận lúc chưa bật', { post_id: '999_A', parent_id: '999_A', created_time: Math.floor(Date.now() / 1000) - 3600 }));
    expect(await actions()).toEqual([]);
    // Bài B: chưa có bản ghi, rồi có bản ghi nhưng tắt
    await deliver(hook('1_B', 'giá bao nhiêu', { post_id: '999_B', parent_id: '999_B' }));
    expect((await enable('999_B', false)).status).toBe(200);
    await deliver(hook('2_B', 'giá bao nhiêu', { post_id: '999_B', parent_id: '999_B' }));
    expect(await actions()).toEqual([]);
    // Dòng còn sót ở bảng luật cũ không chạy trên bài nào
    await db.query("INSERT INTO comment_rules (page_id, name, position, match_all, dm_text) VALUES ($1,'mọi',1,true,'chào')", [pageId]);
    await deliver(hook('3_B', 'giá', { post_id: '999_B', parent_id: '999_B' }));
    expect(await actions()).toEqual([]);
    // Bài A bật: chạy
    await deliver(hook('1_A', 'giá bao nhiêu', { post_id: '999_A', parent_id: '999_A' }));
    expect((await actions()).map((a) => [a.comment_id, a.status])).toEqual([['1_A', 'queued']]);
    expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
    expect(calls.map((c) => c.fn)).toEqual(['private']);
    expect(calls[0]!.args.slice(0, 3)).toEqual(['fbpage1', '1_A', 'Chào bạn Lan, Gymplaza nhắn riêng nhé']);
    const msg = await db.one<{ sender: string; text: string; kind: string; send_status: string }>(
      "SELECT m.sender, m.text, m.meta->>'message_type' AS kind, m.send_status FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.external_id='c:1_A' AND m.sender='bot'");
    expect(msg).toEqual({ sender: 'bot', text: 'Chào bạn Lan, Gymplaza nhắn riêng nhé', kind: 'private_reply', send_status: 'sent' });
  });

  it('thích và trả lời công khai độc lập: mỗi ô bật mới có việc đó; lỗi việc phụ không làm hỏng tin đã gửi', async () => {
    await saveShared({ reply: REPLY });
    const run = async (id: string, cfg: Record<string, unknown>) => {
      calls.length = 0;
      expect((await savePost('999_A', { once_per_customer: false, ...cfg })).status).toBe(200);
      if (!(await pr(lead, scopes('lead'), 'GET', '/posts/999_A')).json.enabled) expect((await enable('999_A')).status).toBe(200);
      await deliver(hook(id, 'cho hỏi', { post_id: '999_A', parent_id: '999_A' }));
      await relax();
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
      return calls.map((c) => c.fn);
    };
    expect(await run('a1', {})).toEqual(['private']);
    expect(await run('a2', { auto_like: true })).toEqual(['private', 'like']);
    expect(await run('a3', { auto_reply: true })).toEqual(['private', 'public']);
    expect(calls[1]!.args[4]).toBe('Dạ bạn xem tin nhắn nhé');
    expect(await run('a4', { auto_like: true, auto_reply: true, hide_comment: true })).toEqual(['private', 'like', 'public', 'hide']);
    expect(await actions()).toEqual([
      expect.objectContaining({ comment_id: 'a1', status: 'sent', like_status: null, public_status: null }),
      expect.objectContaining({ comment_id: 'a2', like_status: 'sent', public_status: null }),
      expect.objectContaining({ comment_id: 'a3', like_status: null, public_status: 'sent' }),
      expect.objectContaining({ comment_id: 'a4', like_status: 'sent', public_status: 'sent', hide_status: 'sent' }),
    ]);
    expect((await db.one<{ n: number }>("SELECT count(*)::int AS n FROM comment_likes"))!.n).toBe(2);
    // Bốc trong mẫu riêng của bài
    await run('a5', { auto_reply: true, reply_templates: ['Mẫu riêng cho bài'] });
    expect(calls[1]!.args[4]).toBe('Mẫu riêng cho bài');
    // Thích lỗi: tin đã gửi vẫn tính, trả lời công khai vẫn đi, lỗi ghi chú
    likeResult = () => ({ ok: false, error: 'meta_permission', retryable: false, unknownOutcome: false });
    expect(await run('a6', { auto_like: true, auto_reply: true })).toEqual(['private', 'like', 'public']);
    expect((await actions()).at(-1)).toMatchObject({ status: 'sent', private_status: 'sent', like_status: 'failed', public_status: 'sent', error: expect.stringContaining('thích bình luận lỗi') });
    // Instagram không có API thích bình luận
    await db.query("UPDATE pages SET platform='instagram'");
    expect((await savePost('999_A', { auto_like: true })).status).toBe(400);
  });

  it('mỗi khách một lần mỗi bài; tắt tuỳ chọn thì nhắn lại; bài khác vẫn nhắn', async () => {
    await saveShared();
    await enable('999_A');
    const same = { from: { id: 'u-lan', name: 'Lan' }, post_id: '999_A', parent_id: '999_A' };
    await deliver(hook('4_1', 'a', same));
    await deliver(hook('4_2', 'b', same));
    expect((await actions()).map((a) => [a.comment_id, a.status, a.error])).toEqual([['4_1', 'queued', null], ['4_2', 'skipped', 'da_nhan_tren_bai']]);
    await savePost('999_A', { once_per_customer: false });
    await deliver(hook('4_3', 'c', same));
    expect((await actions())[2]).toMatchObject({ comment_id: '4_3', status: 'queued' });
  });

  it('chỉ bình luận chứa từ khoá: khớp không phân biệt dấu, bình luận khác bỏ qua', async () => {
    await saveShared();
    expect((await savePost('999_A', { match_all: false, keywords: ['giá'], enabled: true })).status).toBe(200);
    await deliver(hook('5_1', 'đẹp quá shop', { post_id: '999_A', parent_id: '999_A' }));
    await deliver(hook('5_2', 'GIA bao nhieu', { post_id: '999_A', parent_id: '999_A' }));
    expect((await actions()).map((a) => a.comment_id)).toEqual(['5_2']);
  });

  it('nhiều mẫu và nhóm xoay vòng: 20 tin liên tiếp có ít nhất 3 câu khác nhau; cùng bình luận gửi lại ra đúng câu cũ', async () => {
    await saveShared({ dm_templates: ['Mẫu một #{GENDER}', 'Mẫu hai {a|b} #{GREETING}', 'Mẫu ba #{EMOJI}'] });
    await enable('999_A');
    for (let i = 0; i < 20; i++) await deliver(hook(`6_${i}`, 'hỏi', { post_id: '999_A', parent_id: '999_A' }));
    for (let i = 0; i < 20; i++) {
      await relax();
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
    }
    const texts = calls.filter((c) => c.fn === 'private').map((c) => c.args[2] as string);
    expect(texts).toHaveLength(20);
    expect(new Set(texts).size).toBeGreaterThanOrEqual(3);
    expect(texts.some((t) => /Mẫu hai (a|b) Chào buổi/.test(t))).toBe(true);
    // Cùng seed (mã bình luận) thì cùng câu
    const { seededRandom } = await import('../../src/inbox/text-template.js');
    expect(seededRandom(`${pageId}:6_0`)()).toBe(seededRandom(`${pageId}:6_0`)());
  });

  it('quá trần ngày: giữ lại trong hàng chờ, hội thoại vào "Chờ nhân viên", hôm sau gửi tiếp cũ trước; đếm được số đang chờ theo bài', async () => {
    await saveShared();
    await enable('999_A');
    await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'comment_rule_limits','{\"gap_seconds\":1,\"daily_cap\":1}'::jsonb)", [pageId]);
    for (const id of ['7_1', '7_2', '7_3']) await deliver(hook(id, 'hỏi', { post_id: '999_A', parent_id: '999_A' }));
    expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true); // 7_1 gửi
    await relax();
    expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true); // 7_2 quá trần: dồn cả 7_2, 7_3
    expect(calls).toHaveLength(1);
    expect((await actions()).map((a) => [a.comment_id, a.status])).toEqual([['7_1', 'sent'], ['7_2', 'queued'], ['7_3', 'queued']]);
    expect((await convOf('c:7_1'))!.status).toBe('bot');
    expect((await convOf('c:7_2'))!.status).toBe('staff');
    expect((await convOf('c:7_3'))!.status).toBe('staff');
    expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(false);
    // Số đang chờ theo bài, bộ lọc "Đang bật", số bài đang bật
    const list = await as(lead, scopes('lead'))('GET', `/a/posts?page_ids=${pageId}&auto_inbox=on`);
    expect(list.status).toBe(200);
    expect(list.json.items).toHaveLength(1);
    expect(list.json.items[0]).toMatchObject({ post_ref: '999_A', auto_inbox_enabled: true, auto_inbox_pending: 2 });
    expect(list.json.auto_inbox_on).toBe(1);
    expect((await as(lead, scopes('lead'))('GET', `/a/posts?page_ids=${pageId}&auto_inbox=off`)).json.items.map((i: { post_ref: string }) => i.post_ref)).toEqual(['999_B']);
    expect((await pr(lead, scopes('lead'), 'GET', '/posts')).json.items[0]).toMatchObject({ post_ref: '999_A', pending: 2 });
    // Sang hôm sau: 00:00 đã qua, lượt hôm qua không còn tính; bình luận mới đến sau cùng
    await deliver(hook('7_4', 'hỏi', { post_id: '999_A', parent_id: '999_A' }));
    await db.query("UPDATE comment_rule_actions SET started_at = started_at - interval '1 day' WHERE status='sent'");
    await db.query("UPDATE comment_rule_actions SET not_before = now() - interval '1 hour' WHERE status='queued' AND deferred_at IS NOT NULL");
    await db.query("UPDATE page_settings SET value='{\"gap_seconds\":1,\"daily_cap\":100}'::jsonb WHERE key='comment_rule_limits'");
    for (let i = 0; i < 3; i++) {
      await relax();
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
    }
    expect(calls.filter((c) => c.fn === 'private').map((c) => c.args[1])).toEqual(['7_1', '7_2', '7_3', '7_4']);
    expect((await pr(lead, scopes('lead'), 'GET', '/posts')).json.items[0].pending).toBe(0);
  });

  it('bình luận quá 7 ngày khi được gửi tiếp: bỏ qua kèm lý do, không gọi Meta', async () => {
    await saveShared();
    await enable('999_A');
    await deliver(hook('8_1', 'hỏi', { post_id: '999_A', parent_id: '999_A' }));
    await db.query("UPDATE comment_rule_actions SET comment_at = now() - interval '8 days'");
    expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
    expect((await actions())[0]).toMatchObject({ status: 'skipped', error: expect.stringContaining('quá 7 ngày') });
    expect(calls).toHaveLength(0);
  });

  it('tắt công tắc: việc đang chờ không còn gửi, hội thoại chuyển nhân viên; bật lại không nhắn bình luận cũ; dừng khẩn thì không gửi', async () => {
    await saveShared();
    await enable('999_A');
    await deliver(hook('9_1', 'hỏi', { post_id: '999_A', parent_id: '999_A' }));
    expect((await enable('999_A', false)).status).toBe(200);
    expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
    expect((await actions())[0]).toMatchObject({ status: 'skipped', error: 'Auto inbox của bài đã tắt' });
    expect((await convOf('c:9_1'))!.status).toBe('staff');
    expect(calls).toHaveLength(0);
    // Bật lại: bình luận 9_2 đã đến lúc tắt (có trước lúc bật) không được nhắn
    await deliver(hook('9_2', 'hỏi', { post_id: '999_A', parent_id: '999_A' }));
    expect((await actions()).map((a) => a.comment_id)).toEqual(['9_1']);
    await db.query("UPDATE post_auto_inbox SET enabled=true, enabled_at = now() + interval '1 minute'");
    await deliver(hook('9_3', 'hỏi', { post_id: '999_A', parent_id: '999_A' }));
    expect((await actions()).map((a) => a.comment_id)).toEqual(['9_1']);
    // Dừng khẩn: không nhắn
    await db.query("UPDATE post_auto_inbox SET enabled_at = now() - interval '1 hour'");
    await deliver(hook('9_4', 'hỏi', { post_id: '999_A', parent_id: '999_A' }));
    await db.setSetting('global_kill', true);
    await relax();
    expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
    expect((await actions()).at(-1)).toMatchObject({ comment_id: '9_4', status: 'skipped', error: 'không chạy: nút tạm dừng khẩn đang bật' });
    expect(calls).toHaveLength(0);
  });

  it('ảnh: tải lên đúng loại, vừa thẻ thì gửi kèm ảnh, câu dài thì gửi chữ và ghi "ảnh không gửi được", Meta từ chối thẻ thì gửi lại chữ; gỡ ảnh', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
    const app = new Hono<AppEnv>();
    app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
    app.use('*', async (c, next) => (c.set('user', { id: lead, username: 'u', display_name: 'U', role: 'agent', scopes: scopes('lead') }), next()));
    app.route('/a', routes);
    const upload = async (url: string, data: Buffer, name: string, type: string) => {
      const fd = new FormData();
      fd.append('file', new File([new Uint8Array(data)], name, { type }));
      const r = await app.request(`/a/auto-inbox/${pageId}${url}`, { method: 'PUT', body: fd });
      return { status: r.status, json: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- phản hồi JSON của bài kiểm
    };
    expect((await upload('/shared/image', Buffer.from('hello'), 'a.txt', 'text/plain')).status).toBe(400);
    expect((await upload('/shared/image', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(32)]), 'a.webp', 'image/webp')).status).toBe(400);
    const up = await upload('/shared/image', png, 'banner.png', 'image/png');
    expect(up.status).toBe(200);
    expect(up.json.image).toMatchObject({ name: 'banner.png', mime: 'image/png', url: expect.stringContaining('/api/pk/auto-inbox/files/') });
    // Thay ảnh: chỉ còn một dòng, tệp cũ bị xoá
    const again = await upload('/shared/image', png, 'banner2.png', 'image/png');
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM auto_inbox_files'))!.n).toBe(1);
    expect((await pr(agent, scopes('agent'), 'GET', '')).json.shared.image.id).toBe(again.json.image.id);
    const served = await app.request(again.json.image.url.replace('/api/pk', '/a'));
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/png');
    // Meta tải ảnh qua địa chỉ ký ngắn hạn
    const { signedFileRoutes } = await import('../../src/server/api/outgoing-files.js');
    const { signedFileUrl } = await import('../../src/inbox/attachments.js');
    const pub = new Hono().route('/files', signedFileRoutes);
    const u = new URL(signedFileUrl(again.json.image.id));
    expect((await pub.request(`/files${u.pathname.replace(/^\/files/, '')}${u.search}`)).status).toBe(200);
    expect((await pub.request(`/files/out/${again.json.image.id}?exp=9999999999&sig=${'0'.repeat(64)}`)).status).toBe(404);

    await saveShared({ dm_templates: ['Chào #{GENDER} nhé'] });
    await enable('999_A');
    await deliver(hook('10_1', 'hỏi', { post_id: '999_A', parent_id: '999_A' }));
    expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
    expect(calls[0]!.args[3]).toContain('/files/out/');
    expect((await actions())[0]).toMatchObject({ status: 'sent', error: null });

    // Câu dài hơn 160 ký tự: gửi chữ, ghi rõ ảnh không gửi được
    await saveShared({ dm_templates: ['Chào #{GENDER} ' + 'rất vui được hỗ trợ '.repeat(10)] });
    await deliver(hook('10_2', 'hỏi', { post_id: '999_A', parent_id: '999_A', from: { id: 'u-x2', name: 'Hà' } }));
    await savePost('999_A', { once_per_customer: false });
    await relax();
    expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
    expect(calls[1]!.args[3]).toBeUndefined();
    expect((await actions())[1]).toMatchObject({ status: 'sent', error: expect.stringContaining('ảnh không gửi được: câu dài quá 160') });

    // Meta từ chối thẻ ảnh (chắc chắn chưa gửi): gửi lại chữ một lần, vẫn tính đã gửi
    await saveShared({ dm_templates: ['Chào #{GENDER} nhé'] });
    privateResult = (args) => (args[3] ? { ok: false, error: 'meta_bad_request', retryable: false, unknownOutcome: false } : { ok: true, messageId: 'm_ok' });
    await deliver(hook('10_3', 'hỏi', { post_id: '999_A', parent_id: '999_A', from: { id: 'u-x3', name: 'Hà' } }));
    await relax();
    const before = calls.length;
    expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
    expect(calls.slice(before).map((c) => Boolean(c.args[3]))).toEqual([true, false]);
    expect((await actions())[2]).toMatchObject({ status: 'sent', private_status: 'sent', error: expect.stringContaining('ảnh không gửi được (meta_bad_request)') });

    // Gỡ ảnh
    expect((await app.request(`/a/auto-inbox/${pageId}/shared/image`, { method: 'DELETE' })).status).toBe(200);
    expect((await app.request(`/a/auto-inbox/${pageId}/shared/image`, { method: 'DELETE' })).status).toBe(404);
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM auto_inbox_files'))!.n).toBe(0);
  });

  it('xem trước câu với khách nam, nữ, chưa rõ; mẫu hỏng báo lỗi', async () => {
    const ok = await pr(agent, scopes('agent'), 'POST', '/preview', { kind: 'dm', templates: ['#{GENDER} #{FULL_NAME} ơi, #{GREETING}'], count: 2 });
    expect(ok.status).toBe(200);
    expect(ok.json.male[0]).toMatch(/^Anh Lan ơi, Chào buổi/);
    expect(ok.json.female[0]).toMatch(/^Chị Lan ơi/);
    expect(ok.json.unknown[0]).toMatch(/^Bạn ơi/);
    expect(ok.json.male).toHaveLength(2);
    const rep = await pr(agent, scopes('agent'), 'POST', '/preview', { kind: 'reply', templates: ['Dạ #{GENDER} #{EMOJI}'], variables: { emojis: ['🌸'], male: 'anh', female: 'chị', unknown: 'bạn' } });
    expect(rep.json.female[0]).toBe('Dạ chị 🌸');
    expect((await pr(agent, scopes('agent'), 'POST', '/preview', { kind: 'dm', templates: ['#{STICKER}'] })).status).toBe(400);
    expect((await pr(agent, scopes('agent'), 'POST', '/preview', { kind: 'reply', templates: ['#{STICKER} ok'] })).status).toBe(200);
  });

  it('bộ mẫu trả lời và ô tự thích của gian: lưu qua Mẫu chung đúng chỗ cũ, giữ hành vi nhân viên nhắn tay, có lịch sử cài đặt', async () => {
    await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'auto_like_comment','true'::jsonb)", [pageId]);
    const before = (await pr(lead, scopes('lead'), 'GET', '')).json;
    expect(before.auto_like_comment).toBe(true);
    expect((await saveShared({ reply: { ...REPLY, enabled: true }, auto_like_comment: false })).status).toBe(200);
    const stored = await db.query<{ key: string; value: unknown }>("SELECT key, value FROM page_settings WHERE key IN ('private_reply_comment','auto_like_comment') ORDER BY key");
    expect(stored).toEqual([{ key: 'auto_like_comment', value: false }, { key: 'private_reply_comment', value: { ...REPLY, enabled: true } }]);
    expect((await db.one<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action='PK_SETTING_UPDATE' AND entity='pk_setting:general'"))!.n).toBe(1);
    // Mẫu trả lời có biến lạ bị chặn như các mẫu khác
    expect((await saveShared({ reply: { ...REPLY, templates: ['Dạ #{TEN}'] } })).status).toBe(400);
  });
});
