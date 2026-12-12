// Tự động hoá trên Postgres thật (bản tạm tự dựng): bình luận → nhắn riêng (một lần mỗi bình luận, webhook gửi lại không làm gì,
// tin lịch sử không chạy, giãn và trần theo gian, tin dội về không thành bong bóng mới) và gửi tin hàng loạt (khung theo nền tảng,
// bỏ trùng khách, xác nhận đúng số, giãn theo gian, nút dừng). Không gọi Meta hay cầu nối thật. Chạy: npm run test:db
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
let routes: typeof import('../../src/server/api/pk/automation.js').pkAutomationRoutes;
let responder: typeof import('../../src/inbox/responder.js');
let inboxRepo: typeof import('../../src/inbox/repo.js').inboxRepo;
let workerRepo: typeof import('../../src/worker/repo.js');
let meta: typeof import('../../src/channels/meta/parse.js');
let queueInbound: typeof import('../../src/inbox/queue-inbound.js').queueInbound;
let rules: typeof import('../../src/inbox/comment-rules.js');
let ruleSender: typeof import('../../src/worker/comment-rule-sender.js');
let bcSender: typeof import('../../src/worker/broadcast-sender.js');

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
    return { status: r.status, json: await r.json() };
  };
}

describe.skipIf(!bin)('tự động hoá trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-auto-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    const applied = await migrate();
    expect(applied).toContain('025_comment_rules.sql');
    expect(applied).toContain('026_broadcasts.sql');
    routes = (await import('../../src/server/api/pk/automation.js')).pkAutomationRoutes;
    responder = await import('../../src/inbox/responder.js');
    inboxRepo = (await import('../../src/inbox/repo.js')).inboxRepo;
    workerRepo = await import('../../src/worker/repo.js');
    meta = await import('../../src/channels/meta/parse.js');
    queueInbound = (await import('../../src/inbox/queue-inbound.js')).queueInbound;
    rules = await import('../../src/inbox/comment-rules.js');
    ruleSender = await import('../../src/worker/comment-rule-sender.js');
    bcSender = await import('../../src/worker/broadcast-sender.js');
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

  let manager = 0;
  let lead = 0;
  beforeEach(async () => {
    await db.query('TRUNCATE users, pages, conversations, messages, events, audit_log, turns, page_settings, comment_rules, comment_rule_actions, post_auto_inbox, auto_inbox_files, private_replies, broadcasts, broadcast_recipients, broadcast_uploads RESTART IDENTITY CASCADE');
    await db.setSetting('global_kill', false);
    manager = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('ql','Quản lý','agent') RETURNING id"))!.id;
    lead = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('tn','Trưởng nhóm','agent') RETURNING id"))!.id;
  });

  describe('Auto inbox: nhắn riêng khi khách bình luận', () => {
    let pageId = 0;
    const api = vi.fn();
    const calls: { fn: string; args: unknown[] }[] = [];
    const fakeApi = {
      privateReply: async (...args: unknown[]): Promise<ReplyResult> => (calls.push({ fn: 'private', args }), { ok: true, messageId: `m_${calls.length}` }),
      publicReply: async (...args: unknown[]): Promise<ReplyResult> => (calls.push({ fn: 'public', args }), { ok: true, messageId: `pub_${calls.length}` }),
      hide: async (...args: unknown[]): Promise<ReplyResult> => (calls.push({ fn: 'hide', args }), { ok: true, messageId: '' }),
      like: async (...args: unknown[]): Promise<ReplyResult> => (calls.push({ fn: 'like', args }), { ok: true, messageId: '' }),
    };
    const senderDeps = () => ({ api: fakeApi, inbox: inboxRepo, loadSettings: workerRepo.loadSettings, now: () => new Date() });
    const inboxDeps = () => ({
      repo: workerRepo.repo, inbox: inboxRepo, send: api as never, runAi: (async () => { throw new Error('không gọi AI'); }) as never,
      priceSourceFor: () => null, now: () => new Date(), log: () => undefined, commentRules: rules.enqueueCommentRule,
    });
    const hook = (commentId: string, text: string, over: Record<string, unknown> = {}) => ({
      object: 'page',
      entry: [{ id: 'fbpage1', time: Math.floor(Date.now() / 1000), changes: [{ field: 'feed', value: {
        item: 'comment', verb: 'add', comment_id: commentId, post_id: '999_123', parent_id: '999_123', from: { id: `u-${commentId}`, name: 'Lan' }, message: text,
        created_time: Math.floor(Date.now() / 1000), ...over,
      } }] }],
    });
    /** Webhook Meta → hàng chờ → worker xử lý hết sự kiện đang chờ */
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
    /** Bật Auto inbox cho một bài bằng bản ghi trực tiếp (đã bật từ hôm qua), dùng mẫu riêng của bài */
    const autoOn = (over: { post?: string; match_all?: boolean; keywords?: string[]; once?: boolean; hide?: boolean; reply?: boolean } = {}) =>
      db.query(
        `INSERT INTO post_auto_inbox (page_id, post_ref, enabled, enabled_at, use_shared_dm, dm_templates, match_all, keywords, once_per_customer, hide_comment, auto_reply)
         VALUES ($1,$2,true, now() - interval '1 day', false, $3, $4, $5, $6, $7, $8)`,
        [pageId, over.post ?? '999_123', ['Chào #{FULL_NAME}, mình đã nhắn riêng nhé'], over.match_all ?? true, over.keywords ?? [], over.once ?? true, over.hide ?? false, over.reply ?? false],
      );
    const actions = () => db.query<{ comment_id: string; status: string; private_status: string | null; public_status: string | null; hide_status: string | null; error: string | null }>(
      'SELECT comment_id, status, private_status, public_status, hide_status, error FROM comment_rule_actions ORDER BY id');

    const convOf = (ext: string) => db.one<{ status: string; handoff_note: string | null; needs_check: boolean; waiting: boolean }>(
      'SELECT status, handoff_note, needs_check, waiting_since IS NOT NULL AS waiting FROM conversations WHERE external_id=$1', [ext]);

    beforeEach(async () => {
      calls.length = 0;
      api.mockReset();
      pageId = (await db.one<{ id: number }>(
        "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ('meta:fbpage1','Gymplaza','facebook','meta','fbpage1','GS·FB',true) RETURNING id",
      ))!.id;
    });

    it('bình luận trên bài đang bật được nhắn riêng đúng một lần và trả lời công khai, hiện trong botHub', async () => {
      await autoOn({ reply: true });
      const body = hook('123_456', 'Giá bao nhiêu shop ơi?');
      expect((await deliver(body))[0]).toContain('đã xếp nhắn riêng');
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
      expect(calls.map((c) => c.fn)).toEqual(['private', 'public']);
      expect(calls[0]!.args.slice(0, 3)).toEqual(['fbpage1', '123_456', 'Chào Lan, mình đã nhắn riêng nhé']);
      expect(await actions()).toEqual([{ comment_id: '123_456', status: 'sent', private_status: 'sent', public_status: 'sent', hide_status: null, error: null }]);

      // Khung chat của hội thoại bình luận: tin khách + hai tin bot (nhắn riêng, trả lời công khai)
      const msgs = await db.query<{ sender: string; text: string; kind: string | null; send_status: string | null }>(
        "SELECT m.sender, m.text, m.meta->>'message_type' AS kind, m.send_status FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.external_id='c:123_456' ORDER BY m.id");
      expect(msgs.map((m) => [m.sender, m.kind, m.send_status])).toEqual([['customer', null, null], ['bot', 'private_reply', 'sent'], ['bot', 'comment_reply', 'sent']]);
      expect(msgs[1]!.text).toBe('Chào Lan, mình đã nhắn riêng nhé');
      expect((await db.one<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action='COMMENT_RULE_FIRE'"))!.n).toBe(1);
      expect((await db.one<{ n: number }>("SELECT count(*)::int AS n FROM private_replies WHERE comment_id='123_456'"))!.n).toBe(1);

      // Meta gửi lại cùng webhook: hàng chờ bỏ trùng; xử lý lại cùng sự kiện cũng không xếp việc mới
      expect(await deliver(body)).toEqual([]);
      const again = meta.metaToInbound(meta.parseMetaWebhook(body, OWN_APP)[0]!);
      const r = await responder.processInboxEvent({ id: 99, dedupe_key: again.dedupeKey, pancake_page_id: 'meta:fbpage1', event_type: 'inbox', attempts: 1, payload: again }, inboxDeps());
      expect(r.status).toBe('skipped');
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(false);
      expect(calls).toHaveLength(2);
      expect(await actions()).toHaveLength(1);

      // Tin dội về của nhắn riêng (echo Messenger, app của bot) không thành bong bóng mới, hội thoại Messenger không sang nhân viên
      const echo = { object: 'page', entry: [{ id: 'fbpage1', time: Date.now(), messaging: [{ sender: { id: 'fbpage1' }, recipient: { id: 'psid-lan' }, timestamp: Date.now(), message: { mid: 'm_1', text: 'Chào Lan…', is_echo: true, app_id: Number(OWN_APP) } }] }] };
      await deliver(echo);
      const dm = await db.one<{ n: number; status: string }>("SELECT (SELECT count(*)::int FROM messages m WHERE m.conversation_id = c.id) AS n, c.status FROM conversations c WHERE c.external_id='m:psid-lan'");
      expect(dm).toEqual({ n: 0, status: 'bot' });
    });

    it('bài không có bản ghi Auto inbox không bao giờ chạy, dù bảng luật cũ còn dòng; việc cũ không thuộc Auto inbox nào bị bỏ qua, không gọi Meta', async () => {
      await db.query(`INSERT INTO comment_rules (page_id, name, position, match_all, dm_text) VALUES ($1,'mọi bình luận',1,true,'chào {ten}')`, [pageId]);
      await deliver(hook('0_1', 'giá bao nhiêu'));
      expect(await actions()).toEqual([]);
      await autoOn();
      await deliver(hook('0_2', 'giá bao nhiêu'));
      await db.query('UPDATE comment_rule_actions SET auto_inbox_id = NULL');
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
      expect((await actions())[0]).toMatchObject({ comment_id: '0_2', status: 'skipped', error: 'luật cũ đã gỡ, nay dùng Auto inbox của bài' });
      expect(calls).toHaveLength(0);
    });

    it('bình luận kéo lịch sử (meta.backfill), bình luận không thuộc từ khoá và lúc bot tạm dừng: không nhắn riêng', async () => {
      await autoOn();
      const m = meta.metaToInbound(meta.parseMetaWebhook(hook('1_1', 'đẹp quá'), OWN_APP)[0]!);
      const bf = { ...m, meta: { ...m.meta, backfill: true } };
      const r = await responder.processInboxEvent({ id: 1, dedupe_key: bf.dedupeKey, pancake_page_id: 'meta:fbpage1', event_type: 'inbox', attempts: 1, payload: bf }, inboxDeps());
      expect(r.reason).toContain('lịch sử');
      await db.setSetting('global_kill', true);
      await deliver(hook('1_2', 'giá?'));
      expect(await actions()).toEqual([]);
      await db.setSetting('global_kill', false);
      await db.query('UPDATE post_auto_inbox SET match_all=false, keywords=$1', [['ship']]);
      await deliver(hook('1_3', 'giá?'));
      expect(await actions()).toEqual([]);
    });

    it('giãn theo gian; quá trần mỗi ngày thì giữ lại gửi tiếp hôm sau; tắt Auto inbox lúc gửi: bỏ qua kèm lý do; ẩn bình luận khi bật', async () => {
      await autoOn({ hide: true });
      await deliver(hook('2_1', 'a'));
      await deliver(hook('2_2', 'b'));
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
      expect(calls.map((c) => c.fn)).toEqual(['private', 'hide']);
      // Cùng gian, chưa qua giãn cách: chưa tới lượt
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(false);
      await db.query("UPDATE comment_rule_actions SET started_at = now() - interval '10 seconds' WHERE started_at IS NOT NULL");
      // Trần 1 lượt/ngày: việc thứ hai không bị bỏ: giữ lại trong hàng chờ tới 00:00 hôm sau, không gọi Meta
      await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'comment_rule_limits','{\"gap_seconds\":1,\"daily_cap\":1}'::jsonb)", [pageId]);
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
      expect(calls).toHaveLength(2);
      expect((await actions())[1]).toMatchObject({ status: 'queued', error: expect.stringContaining('đủ 1 lượt') });
      // Hội thoại vào "Chờ nhân viên" để nhân viên nhắn tay sớm hơn nếu muốn
      expect(await convOf('c:2_2')).toMatchObject({ status: 'staff', waiting: true, handoff_note: expect.stringContaining('chờ gửi hôm sau') });
      expect((await convOf('c:2_1'))!.status).toBe('bot');
      const held = await db.one<{ later: boolean; attempts: number }>("SELECT not_before > now() AS later, attempts FROM comment_rule_actions WHERE comment_id='2_2'");
      expect(held).toEqual({ later: true, attempts: 0 });
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(false);
      // Tắt Auto inbox trước lúc gửi
      await db.query("UPDATE page_settings SET value='{\"gap_seconds\":1,\"daily_cap\":100}'::jsonb WHERE key='comment_rule_limits'");
      await deliver(hook('2_3', 'c'));
      await db.query('UPDATE post_auto_inbox SET enabled=false');
      await db.query("UPDATE comment_rule_actions SET started_at = now() - interval '10 seconds' WHERE started_at IS NOT NULL");
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
      expect((await actions())[2]).toMatchObject({ status: 'skipped', error: 'Auto inbox của bài đã tắt' });
    });

    it('Meta báo giới hạn tốc độ: hẹn lại, không thử dồn; lỗi hẳn thì ghi lý do và không trả lời công khai', async () => {
      await autoOn({ reply: true });
      await deliver(hook('3_1', 'a'));
      const failing = (error: string, retryable: boolean) => ({
        ...senderDeps(), api: { ...fakeApi, privateReply: async (): Promise<ReplyResult> => (calls.push({ fn: 'private', args: [] }), { ok: false, error, retryable, unknownOutcome: false }) },
      });
      expect(await ruleSender.processNextCommentAction(failing('meta_rate_limit', true))).toBe(true);
      const queued = await db.one<{ status: string; not_before_ok: boolean; attempts: number }>("SELECT status, not_before > now() + interval '50 seconds' AS not_before_ok, attempts FROM comment_rule_actions");
      expect(queued).toEqual({ status: 'queued', not_before_ok: true, attempts: 1 });
      expect(await ruleSender.processNextCommentAction(failing('meta_rate_limit', true))).toBe(false);
      await db.query("UPDATE comment_rule_actions SET not_before = now(), started_at = now() - interval '10 seconds'");
      expect(await ruleSender.processNextCommentAction(failing('meta_user_unavailable', false))).toBe(true);
      expect((await actions())[0]).toMatchObject({ status: 'failed', private_status: 'failed', public_status: 'skipped', error: expect.stringContaining('chặn page') });
      expect(calls.map((c) => c.fn)).toEqual(['private', 'private']);
      expect(await convOf('c:3_1')).toMatchObject({ status: 'staff', waiting: true, handoff_note: expect.stringContaining('không gửi được') });
      // Tin nhắn riêng trong khung chat: một dòng (dùng lại khi thử lại), trạng thái lỗi
      const rows = await db.query<{ send_status: string }>("SELECT send_status FROM messages WHERE meta->>'message_type' = 'private_reply'");
      expect(rows).toEqual([{ send_status: 'failed' }]);
    });

    it('lúc gửi: nút tạm dừng khẩn bật thì bỏ qua mà không chuyển nhân viên; bot của gian tắt thì Auto inbox vẫn gửi', async () => {
      await autoOn();
      await deliver(hook('5_1', 'a'));
      await deliver(hook('5_2', 'b'));
      await db.setSetting('global_kill', true);
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
      expect((await actions())[0]).toMatchObject({ status: 'skipped', error: 'không chạy: nút tạm dừng khẩn đang bật' });
      expect((await convOf('c:5_1'))!.status).toBe('bot');
      await db.setSetting('global_kill', false);
      await db.query('UPDATE pages SET enabled=false');
      await db.query("UPDATE comment_rule_actions SET started_at = now() - interval '10 seconds' WHERE started_at IS NOT NULL");
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
      expect((await actions())[1]).toMatchObject({ status: 'sent', private_status: 'sent', error: null });
      expect(calls.length).toBeGreaterThan(0);
      // Bình luận mới tới khi bot của gian đang tắt: vẫn được xếp nhắn riêng
      const off = await deliver(hook('5_3', 'c'));
      expect(off[0]).toContain('đã xếp nhắn riêng');
    });

    it('mỗi khách một lần mỗi bài (mặc định bật): bình luận sau trên cùng bài ghi bỏ qua da_nhan_tren_bai, bot xử lý như thường', async () => {
      await autoOn();
      await autoOn({ post: '999_777' });
      const same = { from: { id: 'u-lan', name: 'Lan' } };
      await deliver(hook('6_1', 'a', same));
      const second = await deliver(hook('6_2', 'b', same));
      // Bot xử lý như khi chưa có Auto inbox: chế độ bình luận của gian đang tắt nên vào "Chờ nhân viên" theo đường thường
      expect(second[0]).toBe('chế độ của kênh này đang tắt');
      expect(await convOf('c:6_2')).toMatchObject({ status: 'staff', handoff_note: 'Bot không trả lời: chế độ của kênh này đang tắt' });
      await deliver(hook('6_3', 'c', { ...same, post_id: '999_777', parent_id: '999_777' })); // bài khác: nhắn tiếp
      expect((await actions()).map((a) => [a.comment_id, a.status, a.error])).toEqual([['6_1', 'queued', null], ['6_2', 'skipped', 'da_nhan_tren_bai'], ['6_3', 'queued', null]]);
      expect(await ruleSender.processNextCommentAction(senderDeps())).toBe(true);
      expect(calls.map((c) => c.args[1])).toEqual(['6_1']);
      // Tắt tuỳ chọn: bình luận sau trên bài đầu cũng được nhắn
      await db.query('UPDATE post_auto_inbox SET once_per_customer=false');
      await deliver(hook('6_4', 'd', same));
      expect((await actions())[3]).toMatchObject({ comment_id: '6_4', status: 'queued' });
    });

    it('thu hồi việc kẹt: lúc khởi động việc chưa ghi tin thì xếp lại; việc đã ghi tin thì không gửi lại, ghi không rõ, cờ kiểm, chuyển nhân viên', async () => {
      await autoOn();
      await deliver(hook('7_1', 'a'));
      await deliver(hook('7_2', 'b'));
      const conv2 = (await db.one<{ id: number }>("SELECT id FROM conversations WHERE external_id='c:7_2'"))!.id;
      await db.query("UPDATE comment_rule_actions SET status='running', started_at=now() - interval '20 minutes'");
      await inboxRepo.insertOutgoing(conv2, 'bot', 'chào', `rule:pr:${pageId}:7_2`, null);
      expect(await ruleSender.reclaimStuckActions(true)).toBe(2);
      expect((await actions()).map((a) => [a.comment_id, a.status, a.private_status])).toEqual([['7_1', 'queued', null], ['7_2', 'failed', 'unknown']]);
      expect(await convOf('c:7_2')).toMatchObject({ status: 'staff', needs_check: true });
      // Đang chạy: việc kẹt quá 10 phút thành không rõ, không xếp lại
      await db.query("UPDATE comment_rule_actions SET status='running', started_at=now() - interval '11 minutes' WHERE comment_id='7_1'");
      expect(await ruleSender.reclaimStuckActions(false)).toBe(1);
      expect((await actions())[0]).toMatchObject({ status: 'failed', private_status: 'unknown' });
      expect(calls).toHaveLength(0);
    });
  });

  describe('gửi tin hàng loạt', () => {

    let fb = 0;
    let shop = 0;
    let zp = 0;
    let label = 0;
    const iso = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    async function conv(page: number, ext: string, cust: string, hoursAgo: number | null, opts: { label?: boolean; source?: string; unread?: number } = {}): Promise<number> {
      const id = (await db.one<{ id: number }>(
        `INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, last_customer_at, last_message_at, unread)
         VALUES ($1,$2,$3,$4,$5,$6,$6,$7) RETURNING id`,
        [page, ext, opts.source ?? 'inbox', cust, `Khách ${ext}`, hoursAgo === null ? null : iso(hoursAgo), opts.unread ?? 0],
      ))!.id;
      if (opts.label !== false) await db.query('INSERT INTO conversation_labels (conversation_id, label_id) VALUES ($1,$2)', [id, label]);
      return id;
    }
    type Sent = { channel: string; conversationExternalId: string; text: string; idempotencyKey: string; messagingType?: string };
    const sent: Sent[] = [];
    const bdeps = () => ({
      send: async (r: Sent): Promise<ReplyResult> => (sent.push(r), { ok: true, messageId: `out-${sent.length}` }),
      inbox: inboxRepo, loadSettings: workerRepo.loadSettings, now: () => new Date(),
    });

    beforeEach(async () => {
      sent.length = 0;
      const page = async (key: string, platform: string, kind: string, code: string) => (await db.one<{ id: number }>(
        'INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id',
        [key, `Gian ${platform}`, platform, kind, `acc-${key}`, code],
      ))!.id;
      fb = await page('meta:fb', 'facebook', 'meta', 'GS·FB');
      shop = await page('shopee:x', 'shopee', 'shopee', 'GS·SP');
      zp = await page('zalo:p', 'zalo_personal', 'zalo', 'GS·ZP');
      // TRUNCATE users … CASCADE xoá cả thẻ gieo sẵn (khoá ngoài created_by): tạo một thẻ riêng
      label = (await db.one<{ id: number }>("INSERT INTO labels (name, name_key, tone, color, position) VALUES ('Khách cũ','khach cu',0,'#009344',1) RETURNING id"))!.id;
    });

    it('xem trước đúng khung từng nền tảng và bỏ trùng khách; xác nhận đúng số; giãn theo gian; bấm Dừng thì khách còn chờ không nhận', async () => {
      const a = await conv(fb, 'm:a', 'psid-a', 1, { unread: 2 });
      await conv(fb, 'm:a-old', 'psid-a', 2);              // cùng khách trên cùng gian: chỉ một lần
      await conv(fb, 'm:h', 'psid-h', 1.5);
      await conv(fb, 'm:b', 'psid-b', 30);                 // quá 24 giờ
      await conv(shop, 'sp-d', 'buyer-d', 5);
      await conv(zp, 'zl-e', 'nick-e', 0.5);               // Zalo cá nhân: không bao giờ gửi
      await conv(fb, 'm:f', 'psid-f', 1, { label: false }); // không có thẻ: ngoài nhóm
      await conv(fb, 'c:g', 'psid-g', 1, { source: 'comment' }); // bình luận: ngoài nhóm

      const seg = { page_ids: [fb, shop, zp], label_ids: [label] };
      expect((await as(lead, scopes('lead'))('POST', '/a/broadcasts/preview', seg)).status).toBe(403);
      expect((await as(manager, scopes('manager'))('POST', '/a/broadcasts/preview', seg)).status).toBe(403);
      const call = as(manager, scopes('admin'));
      const p = await call('POST', '/a/broadcasts/preview', seg);
      expect(p.status).toBe(200);
      expect(p.json).toMatchObject({ total: 5, eligible: 3, skipped_count: 2 });
      expect(p.json.skipped.map((s: { reason: string }) => s.reason).sort()).toEqual(['Zalo cá nhân: bot không gửi tin', 'quá 24 giờ từ tin cuối của khách (Messenger)']);

      const hash = p.json.set_hash as string;
      const wrong = await call('POST', '/a/broadcasts', { ...seg, text: 'Shop có hàng mới', confirm_eligible: 2, confirm_hash: hash });
      expect(wrong.status).toBe(409);
      expect(wrong.json).toMatchObject({ code: 'count_changed', eligible: 3, set_hash: hash });
      // Cùng số khách nhưng khác người (dấu danh sách khác): cũng phải xem lại
      expect((await call('POST', '/a/broadcasts', { ...seg, text: 'Shop có hàng mới', confirm_eligible: 3, confirm_hash: 'f'.repeat(64) })).status).toBe(409);
      // Bấm đúp, hai tab: hai yêu cầu cùng lúc chỉ tạo một đợt
      const body = { ...seg, text: 'Shop có hàng mới', confirm_eligible: 3, confirm_hash: hash };
      const both = await Promise.all([call('POST', '/a/broadcasts', body), call('POST', '/a/broadcasts', body)]);
      expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
      const ok = both.find((x) => x.status === 200)!;
      expect((await call('POST', '/a/broadcasts', body)).status).toBe(409);
      expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM broadcasts'))!.n).toBe(1);
      const bid = ok.json.id as number;
      const rec = await db.query<{ status: string; n: number }>('SELECT status, count(*)::int AS n FROM broadcast_recipients WHERE broadcast_id=$1 GROUP BY status ORDER BY status', [bid]);
      expect(rec).toEqual([{ status: 'queued', n: 3 }, { status: 'skipped', n: 2 }]);
      // Không có hai dòng cho một khách trong một đợt (ràng buộc DB)
      await expect(db.query("INSERT INTO broadcast_recipients (broadcast_id, page_id, conversation_id, customer_key, status) VALUES ($1,$2,$3,'psid-a','queued')", [bid, fb, a])).rejects.toThrow();

      // Gửi: khách đầu (gian FB), rồi gian FB phải chờ 2 giây nên tới khách Shopee; còn khách FB thứ hai thì chưa tới lượt
      expect(await bcSender.processNextBroadcast(bdeps())).toBe(true);
      expect(await bcSender.processNextBroadcast(bdeps())).toBe(true);
      expect(await bcSender.processNextBroadcast(bdeps())).toBe(false);
      expect(sent.map((s) => s.conversationExternalId)).toEqual(['m:a', 'sp-d']);
      expect(sent[0]!.idempotencyKey).toMatch(/^bc:\d+:\d+$/);
      expect(sent[0]!.messagingType).toBe('UPDATE');
      const msg = await db.one<{ sender: string; kind: string; staff_user_id: number; send_status: string; unread: number; same_order: boolean; preview: string | null }>(
        `SELECT m.sender, m.meta->>'message_type' AS kind, m.staff_user_id, m.send_status, c.unread, c.last_message_at = c.last_customer_at AS same_order, c.last_preview AS preview
         FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.id=$1`, [a]);
      // Tin hiện trong khung chat nhưng không đẩy hội thoại lên đầu, không đổi dòng xem trước, giữ số chưa đọc
      expect(msg).toEqual({ sender: 'staff', kind: 'broadcast', staff_user_id: manager, send_status: 'sent', unread: 2, same_order: true, preview: null });

      // Dừng: khách FB còn chờ thành "Đã dừng", không gửi tiếp
      expect((await as(lead, scopes('lead'))('POST', `/a/broadcasts/${bid}/stop`)).status).toBe(403);
      const stop = await call('POST', `/a/broadcasts/${bid}/stop`);
      expect(stop.json).toMatchObject({ ok: true, cancelled: 1 });
      await db.query("UPDATE broadcast_recipients SET started_at = now() - interval '1 minute' WHERE started_at IS NOT NULL");
      expect(await bcSender.processNextBroadcast(bdeps())).toBe(false);
      expect(sent).toHaveLength(2);
      const detail = await call('GET', `/a/broadcasts/${bid}`);
      expect(detail.json.broadcast).toMatchObject({ status: 'stopped', counts: { sent: 2, skipped: 2, cancelled: 1 } });
      expect((await db.one<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action IN ('BROADCAST_CREATE','BROADCAST_STOP')"))!.n).toBe(2);
    });

    it('lúc gửi khách đã quá khung thì bỏ qua kèm lý do; đợt hết khách thì xong; nút khẩn giữ nguyên hàng chờ', async () => {
      await conv(fb, 'm:x', 'psid-x', 1);
      const call = as(manager, scopes('admin'));
      const seg = { page_ids: [fb], label_ids: [], text: 'Tin mới' };
      const p = await call('POST', '/a/broadcasts/preview', seg);
      const ok = await call('POST', '/a/broadcasts', { ...seg, confirm_eligible: 1, confirm_hash: p.json.set_hash });
      expect(ok.status).toBe(200);
      // Gian tắt bot: giữ khách của gian trong hàng chờ (không huỷ), bật lại thì gửi tiếp
      await db.query('UPDATE pages SET enabled=false WHERE id=$1', [fb]);
      expect(await bcSender.processNextBroadcast(bdeps())).toBe(false);
      await db.query('UPDATE pages SET enabled=true WHERE id=$1', [fb]);
      expect((await db.one<{ status: string }>('SELECT status FROM broadcast_recipients'))!.status).toBe('queued');
      await db.setSetting('global_kill', true);
      expect(await bcSender.processNextBroadcast(bdeps())).toBe(false);
      await db.setSetting('global_kill', false);
      await db.query("UPDATE conversations SET last_customer_at = now() - interval '25 hours'");
      // Dữ liệu cũ global_paused=true không còn chặn việc gửi
      await db.setSetting('global_paused', true);
      expect(Object.keys(await workerRepo.loadSettings())).not.toContain('global_paused');
      expect(await bcSender.processNextBroadcast(bdeps())).toBe(true);
      await db.setSetting('global_paused', false);
      expect(sent).toHaveLength(0);
      const r = await db.one<{ status: string; reason: string }>('SELECT status, reason FROM broadcast_recipients');
      expect(r).toEqual({ status: 'skipped', reason: 'lúc gửi: quá 24 giờ từ tin cuối của khách (Messenger)' });
      expect((await db.one<{ status: string }>('SELECT status FROM broadcasts'))!.status).toBe('done');
    });

    it('Instagram: tin kể cả chữ ký quá 1000 ký tự thì xem trước cảnh báo và khách Instagram bỏ qua kèm lý do', async () => {
      const ig = (await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ('meta:ig','IG','instagram','meta','acc-ig','GS·IG',true) RETURNING id"))!.id;
      await db.query(`INSERT INTO page_settings (page_id, key, value) VALUES ($1, 'signature', '{"enabled":true,"newline":true,"text":"Gymplaza Việt Nam"}'::jsonb)`, [ig]);
      await conv(ig, 'm:ig1', 'igsid-1', 1);
      await conv(fb, 'm:fb1', 'psid-1', 1);
      const call = as(manager, scopes('admin'));
      const p = await call('POST', '/a/broadcasts/preview', { page_ids: [ig, fb], label_ids: [], text: 'a'.repeat(990) });
      expect(p.json).toMatchObject({ eligible: 1, skipped_count: 1 });
      expect(p.json.skipped[0].reason).toContain('Instagram nhận tối đa 1.000');
      expect(p.json.warnings.join(' ')).toContain('Instagram');
      const short = await call('POST', '/a/broadcasts/preview', { page_ids: [ig, fb], label_ids: [], text: 'a'.repeat(900) });
      expect(short.json).toMatchObject({ eligible: 2, warnings: [] });
    });

    it('thu hồi khách kẹt: lúc khởi động chưa ghi tin thì xếp lại; kẹt quá 10 phút thì không rõ kèm cờ kiểm; đợt hết khách chờ thì xong', async () => {
      const x = await conv(fb, 'm:x', 'psid-x', 1);
      const y = await conv(shop, 'sp-y', 'buyer-y', 1);
      const call = as(manager, scopes('admin'));
      const seg = { page_ids: [fb, shop], label_ids: [], text: 'Tin mới' };
      const p = await call('POST', '/a/broadcasts/preview', seg);
      const bid = (await call('POST', '/a/broadcasts', { ...seg, confirm_eligible: 2, confirm_hash: p.json.set_hash })).json.id as number;
      await db.query("UPDATE broadcast_recipients SET status='sending', started_at=now() - interval '20 minutes'");
      const ry = (await db.one<{ id: number }>('SELECT id FROM broadcast_recipients WHERE conversation_id=$1', [y]))!.id;
      await inboxRepo.insertOutgoing(y, 'staff', 'Tin mới', `bc:${bid}:${ry}`, manager);
      expect(await bcSender.reclaimStuckRecipients(true)).toBe(2);
      const st = await db.query<{ conversation_id: number; status: string }>('SELECT conversation_id, status FROM broadcast_recipients ORDER BY conversation_id');
      expect(st.map((r) => [Number(r.conversation_id), r.status])).toEqual([[x, 'queued'], [y, 'unknown']]);
      expect((await db.one<{ needs_check: boolean }>('SELECT needs_check FROM conversations WHERE id=$1', [y]))!.needs_check).toBe(true);
      await db.query("UPDATE broadcast_recipients SET status='sending', started_at=now() - interval '11 minutes' WHERE conversation_id=$1", [x]);
      expect(await bcSender.reclaimStuckRecipients(false)).toBe(1);
      expect(sent).toHaveLength(0);
      expect((await db.one<{ status: string }>('SELECT status FROM broadcasts'))!.status).toBe('done');
    });
  });
});
