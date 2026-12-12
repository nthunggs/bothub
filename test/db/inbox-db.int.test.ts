// Kiểm trên Postgres thật (bản tạm tự dựng): migration 001–008, các câu UPDATE chia việc, báo chờ, đua nhận, chưa đọc theo người.
// Không có `initdb` và `postgres` trên máy thì bỏ qua cả file (nói rõ lý do). Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReplyResult } from '../../src/channels/bridge/client.js';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { HttpError } from '../../src/server/util.js';
import { aiRunner, makeFakes, PAGES } from '../helpers/fakes.js';

// Gửi tin ra nền tảng luôn lỗi (chính sách sàn) để thử đường duyệt nháp thất bại
vi.mock('../../src/inbox/send.js', async (orig) => ({
  ...(await orig<typeof import('../../src/inbox/send.js')>()),
  sendToChannel: vi.fn(async (): Promise<ReplyResult> => ({ ok: false, error: 'platform_policy', retryable: false, unknownOutcome: false })),
}));

/** Tìm thư mục chứa initdb, pg_ctl, postgres: PATH trước, rồi các chỗ cài thường gặp. */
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
let repo: typeof import('../../src/inbox/repo.js').inboxRepo;
let alert: typeof import('../../src/worker/wait-alert.js');
let routes: typeof import('../../src/server/api/inbox.js').inboxRoutes;
let responder: typeof import('../../src/inbox/responder.js');
let tools: typeof import('../../src/server/api/inbox-tools.js').inboxToolRoutes;

let n = 0;
async function mkUser(name: string, role = 'agent'): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$2,$3) RETURNING id', [`${name}-${++n}`, name, role]))!.id;
}
async function mkPage(): Promise<number> {
  return (await db.one<{ id: number }>(
    "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,'Gym VN','shopee','shopee',$2,'SP·GVN',true) RETURNING id",
    [`pg-${++n}`, `acc-${n}`],
  ))!.id;
}
async function mkConv(pageId: number, status: string): Promise<number> {
  return (await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at, last_customer_at) VALUES ($1,$2,'inbox','Khách',$3, now(), now()) RETURNING id",
    [pageId, `c-${++n}`, status],
  ))!.id;
}
const addMsg = (c: number, sender: string, ago = '0 seconds') =>
  db.query("INSERT INTO messages (conversation_id, sender, text, at, created_at) VALUES ($1,$2,'x', now() - $3::interval, now() - $3::interval)", [c, sender, ago]);
const state = (id: number) => db.one<Record<string, unknown>>('SELECT status, assignee_user_id, waiting_since, alerted_at, closed_from, assigned_at, draft_turn_id FROM conversations WHERE id=$1', [id]);

describe.skipIf(!bin)('hộp thư trên Postgres thật', () => {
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
    // Các khu giao diện kiểu Pancake thêm migration 009 trở đi: chỉ cần chắc 008 đã chạy
    expect(await migrate()).toContain('008_zalo_bridge.sql');
    repo = (await import('../../src/inbox/repo.js')).inboxRepo;
    alert = await import('../../src/worker/wait-alert.js');
    routes = (await import('../../src/server/api/inbox.js')).inboxRoutes;
    responder = await import('../../src/inbox/responder.js');
    tools = (await import('../../src/server/api/inbox-tools.js')).inboxToolRoutes;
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
    await db.query('TRUNCATE users, pages, conversations, messages, conversation_reads, user_scopes, audit_log, turns, labels, quick_replies, page_backfills RESTART IDENTITY CASCADE');
    n = 0;
  });

  it('migration 006 dọn phiên mật khẩu cũ: giữ phiên của tài khoản cứu hộ và tài khoản hub', async () => {
    // Chạy lại đoạn dọn phiên của migration trên dữ liệu mẫu
    const rescue = await mkUser('cuuho', 'admin');
    const hubUser = await mkUser('hubber');
    const old = await mkUser('cu');
    await db.query('UPDATE users SET allow_password = true WHERE id=$1', [rescue]);
    await db.query("UPDATE users SET hub_user_id = 'h1' WHERE id=$1", [hubUser]);
    for (const u of [rescue, hubUser, old]) await db.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2, now() + interval '1 hour')", [`s${u}`, u]);
    const sql = (await import('node:fs')).readFileSync(path.resolve('db/migrations/006_inbox_assignment.sql'), 'utf8');
    await db.query(sql.slice(sql.indexOf('DELETE FROM sessions')));
    const left = (await db.query<{ user_id: number }>('SELECT user_id FROM sessions ORDER BY user_id')).map((r) => Number(r.user_id));
    expect(left).toEqual([rescue, hubUser]);
  });

  it('ngữ cảnh cho bot: thẻ của sàn không có chữ chỉ được gắn khi bật đọc thẻ; tin có chữ, nhãn dán, ảnh không bị gắn', async () => {
    const p = await mkPage();
    const c = await mkConv(p, 'bot');
    const add = (sender: string, text: string, meta: Record<string, unknown>, ago: string) =>
      db.query('INSERT INTO messages (conversation_id, sender, text, meta, at, created_at) VALUES ($1,$2,$3,$4::jsonb, now() - $5::interval, now() - $5::interval)', [c, sender, text, JSON.stringify(meta), ago]);
    await add('customer', '', { message_type: 'item', product_id: '43563818109' }, '5 minutes');
    await add('customer', '', { message_type: 'order', order_id: '261208C0K2QCKH' }, '4 minutes');
    await add('customer', '', { message_type: 'sticker' }, '3 minutes');
    await add('customer', 'giá nhiêu shop', { product_id: '43563818109' }, '2 minutes');
    await add('customer', 'Lịch sử Hỏi - Đáp:\n- Khách: [Sản phẩm 26091625259]', { message_type: 'bundle_message', product_id: '26091625259' }, '1 minute');
    const off = await repo.context(c, 10);
    expect(off.some((m) => 'card' in m)).toBe(false);
    const on = await repo.context(c, 10, { cards: true });
    expect(on.map((m) => m.card)).toEqual([
      { kind: 'item', product_id: '43563818109' }, { kind: 'order', order_id: '261208C0K2QCKH' }, undefined, undefined, { kind: 'bundle_message', product_id: '26091625259' },
    ]);
  });

  it('ngữ cảnh cho bot: tin khách trích một tin cũ thì kèm tin cũ đó, kể cả khi tin cũ nằm ngoài số tin lấy; không lấy nhầm tin của hội thoại khác', async () => {
    const p = await mkPage();
    const c = await mkConv(p, 'bot');
    const other = await mkConv(p, 'bot');
    const add = (conv: number, sender: string, text: string, ext: string, ago: string, quote: string | null = null) =>
      db.query('INSERT INTO messages (conversation_id, sender, text, external_id, meta, at, created_at) VALUES ($1,$2,$3,$4,$5::jsonb, now() - $6::interval, now() - $6::interval)', [conv, sender, text, ext, quote ? JSON.stringify({ quote_msg_id: quote }) : null, ago]);
    await add(c, 'staff', 'https://gymplaza.vn/pvl-iso-gold-with-probiotic-5lbs', 'zl-link', '3 hours');
    await add(c, 'staff', 'https://gymplaza.vn/dymatize-iso-100-5-lbs-2-27-kg', 'zl-link2', '170 minutes');
    await add(c, 'customer', 'Cái này bao nhiêu serving', 'zl-1', '2 hours', 'zl-link');
    await add(c, 'customer', 'Còn loại này', 'zl-2', '1 hour', 'zl-la');
    await add(other, 'staff', 'tin của hội thoại khác', 'zl-la', '4 hours');

    const two = await repo.context(c, 2);
    expect(two.map((m) => m.text)).toEqual(['Cái này bao nhiêu serving', 'Còn loại này']);
    expect(two[0]!.quote).toEqual({ from: 'staff', text: 'https://gymplaza.vn/pvl-iso-gold-with-probiotic-5lbs' });
    expect(two[1]).not.toHaveProperty('quote');
    const all = await repo.context(c, 10);
    expect(all).toHaveLength(4);
    expect(all.filter((m) => m.quote)).toHaveLength(1);
    // Danh thiếp Zalo: bot đọc câu mô tả có tên và số điện thoại thay cho phần chữ chỉ có tên
    await db.query("INSERT INTO messages (conversation_id, sender, text, external_id, attachments, meta, at) VALUES ($1,'customer','Đức Jerry','zl-card','[{\"type\":\"link\",\"url\":\"https://zaloapp.com\"}]'::jsonb,'{\"message_type\":\"business_card\",\"card_phone\":\"84390000003\"}'::jsonb, now())", [c]);
    expect((await repo.context(c, 1))[0]!.text).toBe('[Khách gửi danh thiếp Zalo: tên Đức Jerry, số điện thoại 0390000003]');
    // Tin khách nhắn sau một tin (để bot biết câu trả lời đang soạn đã lỗi thời): chỉ tin của khách, cùng hội thoại, theo thứ tự
    expect((await repo.newerCustomerMessages(c, 'zl-1')).map((m) => m.text)).toEqual(['Còn loại này', 'Đức Jerry']);
    expect(await repo.newerCustomerMessages(c, 'zl-card')).toEqual([]);
    expect(await repo.newerCustomerMessages(c, 'khong-co')).toEqual([]);
  });

  it('setStatus: vào "Chờ nhân viên" có giờ chờ; nhận, đóng, giao bot thì xoá giờ chờ và dấu báo', async () => {
    const p = await mkPage();
    const u = await mkUser('an');
    const c = await mkConv(p, 'bot');
    await repo.setStatus(c, 'staff', { handoffNote: 'bot chuyển' });
    let s = (await state(c))!;
    expect(s).toMatchObject({ status: 'staff', assignee_user_id: null });
    expect(s.waiting_since).not.toBeNull();
    await db.query('UPDATE conversations SET alerted_at = now() WHERE id=$1', [c]);
    await repo.setStatus(c, 'staff', { assignee: u });
    s = (await state(c))!;
    expect(s).toMatchObject({ assignee_user_id: u, waiting_since: null, alerted_at: null });
    expect(s.assigned_at).not.toBeNull();
    await repo.setStatus(c, 'closed');
    expect(await state(c)).toMatchObject({ status: 'closed', assignee_user_id: u, closed_from: 'staff' });
    await repo.setStatus(c, 'bot');
    expect(await state(c)).toMatchObject({ status: 'bot', assignee_user_id: null, closed_from: null, assigned_at: null });
  });

  it('setStatus có expectAssignee: người giữ đã đổi thì không ghi đè', async () => {
    const p = await mkPage();
    const [a, b] = [await mkUser('an'), await mkUser('binh')];
    const c = await mkConv(p, 'staff');
    await db.query('UPDATE conversations SET assignee_user_id=$2 WHERE id=$1', [c, a]);
    expect(await repo.setStatus(c, 'staff', { assignee: b, expectAssignee: null })).toBe(false);
    expect((await state(c))!.assignee_user_id).toBe(a);
    expect(await repo.setStatus(c, 'staff', { assignee: b, expectAssignee: a })).toBe(true);
  });

  it('báo chờ chọn đúng hội thoại và không lặp; báo lại khi lượt chờ mới (nhân viên trả lời ngoài sàn rồi khách nhắn tiếp)', async () => {
    const p = await mkPage();
    const c = await mkConv(p, 'bot');
    const quiet = await mkConv(p, 'staff');
    await repo.setStatus(c, 'staff', { handoffNote: 'bot chuyển' });
    await db.query("UPDATE conversations SET waiting_since = now() - interval '20 minutes' WHERE id=$1", [c]);
    await db.query("UPDATE conversations SET waiting_since = now() - interval '5 minutes' WHERE id=$1", [quiet]);
    const first = await alert.claimWaiting(15, 10);
    expect(first.map((r) => r.id)).toEqual([c]);
    expect(first[0]).toMatchObject({ page_code: 'SP·GVN', customer_name: 'Khách' });
    expect(first[0]!.waited_minutes).toBeGreaterThanOrEqual(20);
    expect(await alert.claimWaiting(15, 10)).toEqual([]); // đã báo: không lặp
    // Hội thoại đã chờ quá lâu (tồn từ trước): không báo bù, để lúc bật cảnh báo không dồn tin
    const old = await mkConv(p, 'bot');
    await repo.setStatus(old, 'staff', { handoffNote: 'bot chuyển' });
    await db.query("UPDATE conversations SET waiting_since = now() - make_interval(mins => $2::int) WHERE id=$1", [old, 15 + alert.WAIT_ALERT_MAX_AGE_MINUTES + 5]);
    expect(await alert.claimWaiting(15, 10)).toEqual([]);
    expect((await state(old))!.alerted_at).toBeNull();
    await db.query("UPDATE conversations SET waiting_since = now() - make_interval(mins => $2::int) WHERE id=$1", [old, 15 + alert.WAIT_ALERT_MAX_AGE_MINUTES - 5]);
    expect((await alert.claimWaiting(15, 10)).map((r) => r.id)).toEqual([old]);
    // Nhân viên trả lời ngay trên app sàn: không còn chờ, dấu báo cũ phải xoá
    await repo.setStatus(c, 'staff', { handoffNote: 'nhân viên đã trả lời trên sàn', noWait: true });
    expect(await state(c)).toMatchObject({ waiting_since: null, alerted_at: null });
    // Khách nhắn tiếp: bắt đầu chờ lại, quá hạn thì báo lần nữa
    await repo.startWaiting(c);
    expect((await state(c))!.waiting_since).not.toBeNull();
    await db.query("UPDATE conversations SET waiting_since = now() - interval '16 minutes' WHERE id=$1", [c]);
    expect((await alert.claimWaiting(15, 10)).map((r) => r.id)).toEqual([c]);
    // Gửi báo lỗi thì bỏ dấu để thử lại
    await alert.unclaimWaiting([c]);
    expect((await alert.claimWaiting(15, 10)).map((r) => r.id)).toEqual([c]);
    // startWaiting cũng xoá dấu báo của lượt cũ
    await db.query('UPDATE conversations SET waiting_since = NULL WHERE id=$1', [c]);
    await repo.startWaiting(c);
    expect((await state(c))!.alerted_at).toBeNull();
  });

  it('cảnh báo Lark trong Cài đặt: mặc định chỉ báo máy chủ, đổi người nhận và bot nhóm, bật báo khách chờ không dồn tin phần đang tồn', async () => {
    await db.query("DELETE FROM settings WHERE key LIKE 'lark_alert_%'");
    const { larkAlertRoutes } = await import('../../src/server/api/lark-alert.js');
    const { loadLarkAlertState, LARK_ALERT_KEYS } = await import('../../src/lib/lark-alert-settings.js');
    const admin = await mkUser('Quản trị', 'admin');
    const lan = await mkUser('Lan', 'agent');
    const noLark = await mkUser('Chưa nối Lark', 'agent');
    await db.query("UPDATE users SET lark_open_id = 'ou_lan' WHERE id=$1", [lan]);
    const call = async (role: AuthUser['role'], method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> => { // eslint-disable-line @typescript-eslint/no-explicit-any -- phản hồi JSON của bài kiểm
      const app = new Hono<AppEnv>();
      app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
      app.use('*', async (c, next) => (c.set('user', { id: admin, username: 'u', display_name: 'Quản trị', role, scopes: [] } as AuthUser), next()));
      app.route('/la', larkAlertRoutes);
      const r = await app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: await r.json() };
    };
    expect((await call('manager', 'GET', '/la')).status).toBe(403);

    // Mặc định: báo máy chủ bật, báo khách chờ tắt, gửi tin riêng; không lộ open_id hay webhook
    const first = await call('admin', 'GET', '/la');
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ route: 'direct', server_watch: true, wait: false, webhook_set: false, recipient_user_id: null, recipients: [{ id: lan, name: 'Lan' }] });
    expect(JSON.stringify(first.json)).not.toContain('ou_lan');

    // Người nhận phải đã đăng nhập bằng Lark
    expect((await call('admin', 'PUT', '/la', { recipient_user_id: noLark })).status).toBe(400);
    const picked = await call('admin', 'PUT', '/la', { recipient_user_id: lan });
    expect(picked.json).toMatchObject({ recipient_user_id: lan, recipient_name: 'Lan' });
    expect((await loadLarkAlertState()).recipientOpenId).toBe('ou_lan');
    // Người nhận bị khoá: quay về người đặt trong .env (test không đặt), không giữ open_id cũ
    await db.query('UPDATE users SET active = false WHERE id=$1', [lan]);
    expect((await loadLarkAlertState()).recipientOpenId).toBe('');
    await db.query('UPDATE users SET active = true WHERE id=$1', [lan]);

    // Bot nhóm: chỉ nhận webhook của Lark, lưu mã hoá, chỉ trả 4 ký tự cuối
    expect((await call('admin', 'PUT', '/la', { route: 'webhook' })).status).toBe(400);
    expect((await call('admin', 'PUT', '/la', { webhook: 'https://evil.example/open-apis/bot/v2/hook/abcdefgh1234' })).status).toBe(400);
    const hook = 'https://open.larksuite.com/open-apis/bot/v2/hook/abcdefgh-1234-wxyz';
    const viaHook = await call('admin', 'PUT', '/la', { route: 'webhook', webhook: hook });
    expect(viaHook.json).toMatchObject({ route: 'webhook', webhook_set: true, webhook_tail: 'wxyz', can_send: true });
    expect(JSON.stringify(viaHook.json)).not.toContain(hook);
    const stored = await db.one<{ value: string }>('SELECT value FROM settings WHERE key=$1', [LARK_ALERT_KEYS.webhook]);
    expect(stored!.value).not.toContain('abcdefgh');
    expect((await loadLarkAlertState()).config).toEqual({ appId: '', appSecret: '', openId: '', webhook: hook });
    // Đang gửi qua bot nhóm thì không xoá được webhook
    expect((await call('admin', 'PUT', '/la', { webhook: '' })).status).toBe(400);
    const auditRows = await db.query<{ before: unknown; after: unknown }>("SELECT before, after FROM audit_log WHERE action = 'LARK_ALERT_UPDATE'");
    expect(JSON.stringify(auditRows)).not.toContain('abcdefgh');
    expect(JSON.stringify(auditRows)).not.toContain('ou_lan');

    // Nhóm nhận cảnh báo đánh giá: chỉ nhận webhook Lark, lưu mã hoá, không trả địa chỉ ra ngoài; chuỗi rỗng là bỏ nhóm
    expect((await call('admin', 'POST', '/la/test', { target: 'review_group' })).status).toBe(400);
    expect((await call('admin', 'PUT', '/la', { review_webhook: 'https://evil.example/open-apis/bot/v2/hook/abcdefgh1234' })).status).toBe(400);
    const groupHook = 'https://open.larksuite.com/open-apis/bot/v2/hook/nhom-quan-ly-5678';
    const withGroup = await call('admin', 'PUT', '/la', { review_webhook: groupHook });
    expect(withGroup.json).toMatchObject({ review_webhook_set: true, review_webhook_tail: '5678' });
    expect(JSON.stringify(withGroup.json)).not.toContain(groupHook);
    expect((await loadLarkAlertState()).reviewWebhook).toBe(groupHook);
    expect(JSON.stringify(await db.query("SELECT value FROM settings WHERE key = 'lark_alert_review_webhook_enc'"))).not.toContain('nhom-quan-ly');
    expect((await call('admin', 'PUT', '/la', { review_webhook: '' })).json.review_webhook_set).toBe(false);
    expect((await loadLarkAlertState()).reviewWebhook).toBe('');
    // Nhóm qua bot của app: máy chủ chưa cấu hình app Lark thì không có danh sách nhóm và không chọn được nhóm
    const chats = await call('admin', 'GET', '/la/chats');
    expect(chats.json.chats).toEqual([]);
    expect(String(chats.json.error)).toContain('chưa cấu hình app Lark');
    expect((await call('admin', 'PUT', '/la', { review_chat_id: 'oc_nhom' })).status).toBe(400);
    expect((await loadLarkAlertState()).reviewChatId).toBe('');

    // Tắt báo máy chủ; bật báo khách chờ: hội thoại đã quá ngưỡng từ trước lúc bật không báo, hội thoại quá ngưỡng sau đó mới báo
    expect((await call('admin', 'PUT', '/la', { server_watch: false })).json.server_watch).toBe(false);
    expect((await loadLarkAlertState()).serverWatchEnabled).toBe(false);
    const p = await mkPage();
    const stale = await mkConv(p, 'bot');
    await repo.setStatus(stale, 'staff', { handoffNote: 'bot chuyển' });
    await db.query("UPDATE conversations SET waiting_since = now() - interval '40 minutes' WHERE id=$1", [stale]);
    expect((await call('admin', 'PUT', '/la', { wait: true })).json.wait).toBe(true);
    const st = await loadLarkAlertState();
    expect(st.waitEnabled).toBe(true);
    expect(st.waitOnAt).not.toBeNull();
    expect(await alert.claimWaiting(15, 10, st.waitOnAt)).toEqual([]);
    const fresh = await mkConv(p, 'bot');
    await repo.setStatus(fresh, 'staff', { handoffNote: 'bot chuyển' });
    // Chờ từ 14 phút trước lúc bật: chạm ngưỡng 15 phút sau lúc bật
    await db.query("UPDATE conversations SET waiting_since = $2::timestamptz - interval '14 minutes' WHERE id=$1", [fresh, st.waitOnAt]);
    expect(await alert.claimWaiting(15, 10, st.waitOnAt)).toEqual([]); // chưa đủ 15 phút
    await db.query("UPDATE conversations SET waiting_since = now() - interval '15 minutes 5 seconds' WHERE id=$1", [fresh]);
    await db.query('UPDATE settings SET value = to_jsonb((now() - interval \'2 minutes\')::text) WHERE key=$1', [LARK_ALERT_KEYS.waitOnAt]);
    expect((await alert.claimWaiting(15, 10, (await loadLarkAlertState()).waitOnAt)).map((r) => r.id)).toEqual([fresh]);
    await db.query("DELETE FROM settings WHERE key LIKE 'lark_alert_%'");
  });

  it('kết nối dữ liệu: kết nối Sapo chép từ bot và ghi khoá mới về bot; số liệu quảng cáo và doanh thu theo ngày ghi đè khi đọc lại', async () => {
    await db.query('TRUNCATE sapo_connections, ads_connections, sapo_daily_sales RESTART IDENTITY CASCADE');
    const { encrypt, decrypt } = await import('../../src/lib/crypto.js');
    const conns = await import('../../src/lib/sapo/connections.js');
    const { dataConnectionRoutes } = await import('../../src/server/api/data-connections.js');
    const { syncAdsAccount } = await import('../../src/lib/ads/sync.js');
    const sales = await import('../../src/worker/sapo-daily-sales.js');
    const admin = await mkUser('Quản trị', 'admin');
    const call = async (role: AuthUser['role'], method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> => { // eslint-disable-line @typescript-eslint/no-explicit-any -- phản hồi JSON của bài kiểm
      const app = new Hono<AppEnv>();
      app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
      app.use('*', async (c, next) => (c.set('user', { id: admin, username: 'u', display_name: 'Quản trị', role, scopes: [] } as AuthUser), next()));
      app.route('/dc', dataConnectionRoutes);
      const r = await app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: await r.json() };
    };

    // Bot đang dùng một cửa hàng Sapo: trang Kết nối, mục Sapo thấy ngay một kết nối, không lộ khoá
    const cfg = (key: string) => encrypt(JSON.stringify({ store: 'cua-hang-thu', apiKey: key, apiPassword: 'mat-khau-1234' }));
    const bot = (await db.one<{ id: number }>("INSERT INTO bots (name, brand, price_source, price_config_enc) VALUES ('Bot','Hãng','sapo',$1) RETURNING id", [cfg('khoa-cu-abcd')]))!.id;
    expect((await call('manager', 'GET', '/dc')).status).toBe(403);
    const first = await call('admin', 'GET', '/dc');
    expect(first.json.sapo).toMatchObject([{ name: 'cua-hang-thu', store: 'cua-hang-thu', key_tail: 'abcd', bots: 1 }]);
    expect(JSON.stringify(first.json)).not.toContain('khoa-cu');
    await conns.ensureSapoConnections();
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM sapo_connections'))!.n).toBe(1);
    const sapoId = first.json.sapo[0].id as number;
    // Đổi tên không đụng khoá; còn bot dùng thì không xoá được; tên cửa hàng sai bị từ chối
    expect((await call('admin', 'PATCH', `/dc/sapo/${sapoId}`, { name: 'Cửa hàng chính' })).json.sapo[0].name).toBe('Cửa hàng chính');
    expect((await call('admin', 'PATCH', `/dc/sapo/${sapoId}`, { apiKey: 'chi-mot-nua' })).status).toBe(400);
    expect((await call('admin', 'DELETE', `/dc/sapo/${sapoId}`)).status).toBe(409);
    expect((await call('admin', 'POST', '/dc/sapo', { name: 'X', store: 'https://evil.example/admin', apiKey: 'aaaa', apiPassword: 'bbbb' })).status).toBe(400);
    // Khoá mới của kết nối được ghi về bot cùng cửa hàng
    expect(await conns.pushConfigToBots('cua-hang-thu', cfg('khoa-moi-wxyz'))).toBe(1);
    const botCfg = await db.one<{ price_config_enc: string }>('SELECT price_config_enc FROM bots WHERE id=$1', [bot]);
    expect(JSON.parse(decrypt(botCfg!.price_config_enc)).apiKey).toBe('khoa-moi-wxyz');

    // Quảng cáo: một kết nối, một tài khoản đã bật; đồng bộ ghi chỉ số theo ngày và mẫu quảng cáo, đọc lại thì ghi đè
    const conn = (await db.one<{ id: number }>("INSERT INTO ads_connections (label, server_url, token_enc) VALUES ('Kết nối thử','https://mcp.example.com/ads',$1) RETURNING id", [encrypt('token-thu-0123456789abcdef')]))!.id;
    const acc = Number((await db.one<{ id: number }>("INSERT INTO ads_accounts (connection_id, external_id, name, enabled) VALUES ($1,'111','Tài khoản thử',true) RETURNING id", [conn]))!.id);
    const row = (day: string, spend: number, purchases: number) => ({ adId: 'ad-1', day, name: 'Quảng cáo 1', campaignName: 'Chiến dịch', adsetName: 'Nhóm', creativeId: 'cr-1', effectiveStatus: 'ACTIVE', spend, currency: 'VND', impressions: 1000, clicks: 50, messagingStarted: 10, purchases, purchaseValue: purchases * 500_000 });
    let rows = [row('2026-12-06', 200_000, 2), row('2026-12-07', 50_000, 0)];
    const opened: string[] = [];
    const deps = {
      open: async (url: string, token: string) => { opened.push(`${url}|${token}`); return { serverName: null, callTool: async () => null }; },
      reader: () => ({ listAccounts: async () => [], adsDaily: async () => rows, creatives: async (ids: string[]) => ids.map((id) => ({ id, name: 'Mẫu 1', title: 'Tiêu đề', body: 'Nội dung', thumbnailUrl: 'https://cdn.example/t.jpg', postId: '9_8' })) }),
    };
    expect(await syncAdsAccount(acc, '2026-12-06', '2026-12-07', deps)).toEqual({ ok: true, rows: 2, ads: 1, note: null });
    expect(opened).toEqual(['https://mcp.example.com/ads|token-thu-0123456789abcdef']);
    rows = [row('2026-12-06', 200_000, 3)]; // Meta cộng thêm đơn vào ngày trước
    await syncAdsAccount(acc, '2026-12-06', '2026-12-06', deps);
    const saved = await db.query<{ day: string; spend: string; purchases: string }>('SELECT day::text AS day, spend, purchases FROM ad_insights_daily ORDER BY day');
    expect(saved.map((r) => [r.day, Number(r.spend), Number(r.purchases)])).toEqual([['2026-12-06', 200_000, 3], ['2026-12-07', 50_000, 0]]);
    expect(await db.one('SELECT name, campaign_name, creative_name, title, thumbnail_url, post_id FROM ad_entities WHERE ad_id=$1', ['ad-1'])).toEqual({ name: 'Quảng cáo 1', campaign_name: 'Chiến dịch', creative_name: 'Mẫu 1', title: 'Tiêu đề', thumbnail_url: 'https://cdn.example/t.jpg', post_id: '9_8' });
    // Lỗi khi đọc: ghi vào tài khoản, không ném, không mất số liệu cũ
    const failed = await syncAdsAccount(acc, '2026-12-06', '2026-12-07', { ...deps, open: async () => { throw new Error('boom'); } });
    expect(failed.ok).toBe(false);
    expect((await db.one<{ last_sync_ok: boolean }>('SELECT last_sync_ok FROM ads_accounts WHERE id=$1', [acc]))!.last_sync_ok).toBe(false);
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM ad_insights_daily'))!.n).toBe(2);
    // Màn hình thấy tài khoản, không thấy mã truy cập; tắt tài khoản thì không gọi ra ngoài
    const off = await call('admin', 'PATCH', `/dc/ads/accounts/${acc}`, { enabled: false });
    expect(off.json.ads[0].accounts[0]).toMatchObject({ external_id: '111', enabled: false });
    expect(JSON.stringify(off.json)).not.toContain('token-thu');

    // Doanh thu theo ngày: ghi đè và bỏ nguồn không còn đơn; ngày không có đơn vẫn có một dòng 0 để không đọc lại mãi
    await sales.saveDay('cua-hang-thu', '2026-12-07', [{ source: 'web', orders: 2, revenue: 800_000, cancelled: 0 }, { source: 'pos', orders: 1, revenue: 900_000, cancelled: 1 }]);
    await sales.saveDay('cua-hang-thu', '2026-12-07', [{ source: 'web', orders: 3, revenue: 1_200_000, cancelled: 0 }]);
    expect(await db.query('SELECT source, orders, revenue_vnd::int AS revenue FROM sapo_daily_sales WHERE day=$1', ['2026-12-07'])).toEqual([{ source: 'web', orders: 3, revenue: 1_200_000 }]);
    await sales.saveDay('cua-hang-thu', '2026-12-06', []);
    expect(await db.query('SELECT source, orders FROM sapo_daily_sales WHERE day=$1', ['2026-12-06'])).toEqual([{ source: '', orders: 0 }]);
  });

  it('Dashboard Ads: doanh thu toàn kênh, chi phí Meta, đơn Sapo tính cho lần bấm quảng cáo gần nhất trong cửa sổ, lý do không chốt', async () => {
    await db.query('TRUNCATE sapo_connections, ads_connections, sapo_daily_sales, conversation_close_reasons RESTART IDENTITY CASCADE');
    await db.query("DELETE FROM settings WHERE key IN ('ads_attribution_days','close_reasons')");
    const { adsDashboard } = await import('../../src/server/pk-statistics/ads-dashboard.js');
    const { encrypt } = await import('../../src/lib/crypto.js');
    const p = await mkPage();
    const other = Number((await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ('pg-khac','Gian khác','facebook','meta','acc-khac','FB·KHAC',true) RETURNING id"))!.id);
    const conn = (await db.one<{ id: number }>("INSERT INTO ads_connections (label, server_url, token_enc) VALUES ('K','https://mcp.example.com/ads',$1) RETURNING id", [encrypt('t'.repeat(30))]))!.id;
    const acc = (await db.one<{ id: number }>("INSERT INTO ads_accounts (connection_id, external_id, name, enabled) VALUES ($1,'111','Tài khoản',true) RETURNING id", [conn]))!.id;
    const off = (await db.one<{ id: number }>("INSERT INTO ads_accounts (connection_id, external_id, name, enabled) VALUES ($1,'222','Đã tắt',false) RETURNING id", [conn]))!.id;
    await db.query("INSERT INTO ad_entities (ad_id, account_id, name, campaign_name, creative_name, thumbnail_url, post_id, effective_status) VALUES ('A',$1,'Tên A','Chiến dịch 1','Mẫu A','https://cdn.example/a.jpg','9_1','ACTIVE')", [acc]);
    await db.query(
      `INSERT INTO ad_insights_daily (ad_id, day, account_id, spend, currency, impressions, clicks, messaging_started, purchases, purchase_value) VALUES
       ('A','2026-12-06',$1,200000,'VND',1000,50,10,3,1500000), ('A','2026-12-07',$1,100000,'VND',500,20,5,1,400000),
       ('A','2026-12-01',$1,999999,'VND',1,1,1,1,1), ('Z','2026-12-06',$2,777777,'VND',1,1,1,1,1)`,
      [acc, off],
    );
    await db.query("INSERT INTO sapo_daily_sales (store, day, source, orders, revenue_vnd) VALUES ('s','2026-12-06','web',10,5000000), ('s','2026-12-06','pos',2,1000000), ('s','2026-12-07','web',4,2000000), ('s','2026-12-01','web',9,9000000)");
    const touch = (c: number, ad: string, at: string) => db.query("INSERT INTO conversation_ad_touches (conversation_id, ad_id, kind, at) VALUES ($1,$2,'ad',$3)", [c, ad, at]);
    const order = (c: number, id: number, at: string, total: number, cancelled = false) =>
      db.query("INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, total_vnd, status, cancelled, matched_by) VALUES ($1,$2,$3,$4,$5,'open',$6,'psid')", [c, id, `SON${id}`, at, total, cancelled]);
    const c1 = await mkConv(p, 'staff'); // bấm A, mua trong cửa sổ
    await touch(c1, 'A', '2026-12-06T09:00:00+07:00');
    await order(c1, 1, '2026-12-06T15:00:00+07:00', 800_000);
    const c2 = await mkConv(p, 'staff'); // bấm A rồi bấm B, mua sau: tính cho B (lần bấm gần nhất)
    await touch(c2, 'A', '2026-12-06T08:00:00+07:00');
    await touch(c2, 'B', '2026-12-07T08:00:00+07:00');
    await order(c2, 2, '2026-12-07T10:00:00+07:00', 600_000);
    const c3 = await mkConv(p, 'staff'); // bấm A, không mua, đã chấm lý do
    await touch(c3, 'A', '2026-12-07T11:00:00+07:00');
    await db.query("INSERT INTO conversation_close_reasons (conversation_id, ad_id, reason_key, decided_by) VALUES ($1,'A','price','ai')", [c3]);
    const c4 = await mkConv(p, 'staff'); // bấm A, đơn huỷ và đơn ngoài cửa sổ không tính
    await touch(c4, 'A', '2026-11-20T11:00:00+07:00');
    await order(c4, 3, '2026-12-06T10:00:00+07:00', 5_000_000);
    await order(c4, 4, '2026-12-06T11:00:00+07:00', 1_000_000, true);
    const c5 = await mkConv(other, 'staff'); // gian khác: không vào số liệu của gian đang xem
    await touch(c5, 'A', '2026-12-06T09:00:00+07:00');
    await order(c5, 5, '2026-12-06T12:00:00+07:00', 9_000_000);

    const range = { from: Date.parse('2026-12-06T00:00:00+07:00'), to: Date.parse('2026-12-08T00:00:00+07:00') };
    const d = await adsDashboard([p], range);
    expect(d.attributionDays).toBe(7);
    expect(d.days).toEqual([
      { day: '2026-12-06', revenueAll: 6_000_000, ordersAll: 12, spend: 200_000, adRevenue: 800_000, adOrders: 1 },
      { day: '2026-12-07', revenueAll: 2_000_000, ordersAll: 4, spend: 100_000, adRevenue: 600_000, adOrders: 1 },
    ]);
    expect(d.total).toEqual({ revenueAll: 8_000_000, ordersAll: 16, spend: 300_000, metaOrders: 4, metaRevenue: 1_900_000, adRevenue: 1_400_000, adOrders: 2, conversations: 3, won: 2 }); // hội thoại bấm hai quảng cáo chỉ đếm một lần ở dòng tổng
    // Kỳ dài hơn phần doanh thu toàn kênh đã đồng bộ: báo ngày bắt đầu có số, số ngày thiếu, và doanh thu quảng cáo của riêng những ngày đã có
    expect(d.salesCoverage).toEqual({ from: '2026-12-06', missingDays: 0, adRevenueCovered: 1_400_000 });
    const wide = await adsDashboard([p], { from: Date.parse('2026-12-03T00:00:00+07:00'), to: range.to });
    expect(wide.salesCoverage).toEqual({ from: '2026-12-06', missingDays: 3, adRevenueCovered: 1_400_000 });
    expect(wide.total.revenueAll).toBe(8_000_000);
    expect((await adsDashboard([p], { from: Date.parse('2026-12-02T00:00:00+07:00'), to: Date.parse('2026-12-05T00:00:00+07:00') })).salesCoverage).toMatchObject({ from: null, missingDays: 3 });
    expect(d.sources).toEqual([{ source: 'web', orders: 14, revenue: 7_000_000 }, { source: 'pos', orders: 2, revenue: 1_000_000 }]);
    const a = d.ads.find((x) => x.adId === 'A')!;
    expect(a).toMatchObject({ name: 'Tên A', campaign: 'Chiến dịch 1', creative: 'Mẫu A', thumbnail: 'https://cdn.example/a.jpg', postId: '9_1', spend: 300_000, metaConversations: 15, metaOrders: 4, conversations: 3, won: 2, sapoOrders: 1, sapoRevenue: 800_000, reasons: { price: 1 } });
    // Quảng cáo chưa có số liệu Meta vẫn hiện với hội thoại và đơn Sapo; quảng cáo của tài khoản đã tắt không hiện
    expect(d.ads.find((x) => x.adId === 'B')).toMatchObject({ spend: null, metaOrders: null, conversations: 1, won: 1, sapoOrders: 1, sapoRevenue: 600_000 });
    expect(d.ads.find((x) => x.adId === 'Z')).toBeUndefined();
    expect(d.reasonTotals).toEqual({ price: 1 });
    expect(d.reasons.some((r) => r.key === 'price')).toBe(true);
    expect(d.status).toMatchObject({ adsAccounts: 1, salesStores: 1, currency: 'VND' });
    // Cần xem: kỳ 2 ngày ngắn hơn ngưỡng 3 ngày nên chưa xét "tiêu tiền chưa ra đơn"; A có 4 đơn Meta báo so với 1 đơn Sapo nên bị đánh dấu
    expect(d).toMatchObject({ flagNoOrderDays: 3, flagMetaRatio: 3, flagged: 1 });
    expect(a.flags).toEqual([{ key: 'meta_over', text: 'Meta báo 4 đơn, Sapo ghi nhận 1' }]);
    expect(d.ads.find((x) => x.adId === 'B')!.flags).toEqual([]);
    // Quảng cáo chưa có số liệu Meta lấy mã bài từ lần bấm của khách, để gom theo bài được
    await db.query(`UPDATE conversations SET source_ref = '{"type":"ad","id":"B","title":"Tiêu đề B","post":"777","platform":"facebook","at":"2026-12-07T01:00:00Z"}' WHERE id=$1`, [c2]);
    expect((await adsDashboard([p], range)).ads.find((x) => x.adId === 'B')).toMatchObject({ creative: 'Tiêu đề B', postId: '777' });
    // Hạ ngưỡng xuống 2 ngày: một quảng cáo có chi phí cả 2 ngày mà không có đơn thì bị đánh dấu
    await db.query("INSERT INTO ad_entities (ad_id, account_id, name) VALUES ('C',$1,'Tên C')", [acc]);
    await db.query("INSERT INTO ad_insights_daily (ad_id, day, account_id, spend, currency) VALUES ('C','2026-12-06',$1,50000,'VND'), ('C','2026-12-07',$1,70000,'VND')", [acc]);
    await db.setSetting('ads_flag_no_order_days', 2);
    const d2 = await adsDashboard([p], range);
    expect(d2.ads.find((x) => x.adId === 'C')!.flags).toEqual([{ key: 'no_order', text: 'Tiêu 120.000 đ trong 2 ngày gần nhất, chưa có đơn Sapo' }]);
    expect(d2.ads.find((x) => x.adId === 'A')!.flags.map((f) => f.key)).toEqual(['meta_over']); // A có đơn ngày 06/12 nên không tính là chưa ra đơn
    expect(d2.flagged).toBe(2);
    await db.query("DELETE FROM settings WHERE key = 'ads_flag_no_order_days'");
    await db.query("DELETE FROM ad_insights_daily WHERE ad_id = 'C'");
    // Đổi cửa sổ tính đơn trong Cài đặt: 30 ngày thì đơn của hội thoại bấm từ 20/11 được tính
    await db.setSetting('ads_attribution_days', 30);
    expect((await adsDashboard([p], range)).total).toMatchObject({ adOrders: 3, adRevenue: 6_400_000 });
    await db.query("DELETE FROM settings WHERE key = 'ads_attribution_days'");
  });

  it('AI chấm lý do không chốt: chỉ hội thoại từ quảng cáo chưa có đơn, không ghi đè lựa chọn của nhân viên, có đơn thì bỏ lý do', async () => {
    await db.query('TRUNCATE conversation_close_reasons, conversation_ad_touches, conversation_sapo_orders RESTART IDENTITY CASCADE');
    await db.query("DELETE FROM settings WHERE key LIKE 'close_reason%'");
    const runner = await import('../../src/server/close-reasons/runner.js');
    const { closeReasonRoutes } = await import('../../src/server/api/close-reasons.js');
    const admin = await mkUser('Quản trị', 'admin');
    const call = async (method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> => { // eslint-disable-line @typescript-eslint/no-explicit-any -- phản hồi JSON của bài kiểm
      const app = new Hono<AppEnv>();
      app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
      app.use('*', async (c, next) => (c.set('user', { id: admin, username: 'u', display_name: 'Quản trị', role: 'admin', scopes: [{ role: 'admin', all: true, codes: [] }] } as AuthUser), next()));
      app.route('/cr', closeReasonRoutes);
      const r = await app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: await r.json() };
    };
    const p = await mkPage();
    const touch = (c: number, at = "now() - interval '2 hours'") => db.query(`INSERT INTO conversation_ad_touches (conversation_id, ad_id, kind, at) VALUES ($1,'A','ad',${at})`, [c]);
    const lost = await mkConv(p, 'staff'); // từ quảng cáo, chưa có đơn → chấm
    await touch(lost);
    await addMsg(lost, 'customer', '1 hour');
    await db.query("UPDATE messages SET text = 'Giá cao quá, gọi mình 0912345678' WHERE conversation_id=$1", [lost]);
    const won = await mkConv(p, 'staff'); // đã có đơn sau lần bấm → không chấm
    await touch(won);
    await addMsg(won, 'customer', '1 hour');
    await db.query("INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, total_vnd, status, matched_by) VALUES ($1,1,'SON1',now() - interval '30 minutes',500000,'open','psid')", [won]);
    const byStaff = await mkConv(p, 'staff'); // nhân viên đã chọn → AI không đụng
    await touch(byStaff);
    await addMsg(byStaff, 'customer', '1 hour');
    expect((await call('PUT', `/cr/conversations/${byStaff}`, { reason_key: 'khong_co' })).status).toBe(400);
    expect((await call('PUT', `/cr/conversations/${byStaff}`, { reason_key: 'shipping' })).json.reason).toMatchObject({ key: 'shipping', by: 'staff', user_name: 'Quản trị' });
    const old = await mkConv(p, 'staff'); // bấm quảng cáo quá 3 ngày → ngoài phạm vi lượt chấm
    await touch(old, "now() - interval '5 days'");
    await addMsg(old, 'customer', '5 days');
    const organic = await mkConv(p, 'staff'); // không từ quảng cáo
    await addMsg(organic, 'customer', '1 hour');

    expect((await runner.pickCandidates(50)).map((c) => c.conversation_id)).toEqual([lost]);
    const seen: string[] = [];
    const deps = {
      runAi: async (input: { system: string; messages: { content: string }[] }) => {
        seen.push(input.messages[0]!.content);
        return { reply: { reason: 'price', note: 'Khách chê giá, số 0912345678' }, usage: { input: 100, output: 10, cacheRead: 0 }, raw: null, model: 'm', provider: { id: 1, name: 'AI', kind: 'anthropic', model: 'm' }, costVnd: 12.4, attempts: [] };
      },
      recordUsage: async () => undefined,
      now: () => Date.now(),
      log: () => undefined,
    } as unknown as import('../../src/server/close-reasons/runner.js').ReasonDeps;
    expect(await runner.runCloseReasons(deps)).toEqual({ candidates: 1, scored: 1, failed: 0, dropped: 0, costVnd: 12 });
    expect(seen[0]).toContain('[số điện thoại]');
    expect(seen[0]).not.toContain('0912345678');
    const view = await call('GET', `/cr/conversations/${lost}`);
    expect(view.json).toMatchObject({ ad_id: 'A', has_order: false, reason: { key: 'price', by: 'ai', note: 'Khách chê giá, số [số điện thoại]' } });
    expect((await call('GET', `/cr/conversations/${won}`)).json).toMatchObject({ has_order: true, reason: null });
    // Chấm rồi thì không chấm lại; khách nhắn thêm thì lượt sau chấm lại
    expect(await runner.pickCandidates(50)).toEqual([]);
    await db.query("UPDATE conversations SET last_customer_at = now() + interval '1 minute' WHERE id=$1", [lost]);
    expect((await runner.pickCandidates(50)).map((c) => c.conversation_id)).toEqual([lost]);
    // Hội thoại về sau có đơn: lý do cũ bị bỏ ở lượt kế tiếp
    await db.query("INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, total_vnd, status, matched_by) VALUES ($1,2,'SON2',now(),700000,'open','psid')", [lost]);
    expect(await runner.runCloseReasons(deps)).toMatchObject({ candidates: 0, dropped: 1 });
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM conversation_close_reasons'))!.n).toBe(1); // còn lại lựa chọn của nhân viên
    // AI lỗi liên tiếp thì dừng lượt, ghi số lỗi
    await db.query('DELETE FROM conversation_sapo_orders');
    await db.query('DELETE FROM conversation_close_reasons');
    for (let i = 0; i < 8; i++) { const c = await mkConv(p, 'staff'); await touch(c); await addMsg(c, 'customer', '1 hour'); }
    const failing = { ...deps, runAi: async () => { throw new Error('ai down'); } } as unknown as import('../../src/server/close-reasons/runner.js').ReasonDeps;
    const bad = await runner.runCloseReasons(failing);
    expect(bad.scored).toBe(0);
    expect(bad.failed).toBeGreaterThanOrEqual(runner.REASON_MAX_CONSECUTIVE_ERRORS);
    expect(bad.failed).toBeLessThan(bad.candidates);

    // Cài đặt: thêm lý do mới thì máy chủ sinh mã, mã cũ giữ nguyên; bấm Chấm ngay đặt cờ cho worker
    const cur = (await call('GET', '/cr/settings')).json;
    expect(cur).toMatchObject({ enabled: true, run_hour: 22, max_per_run: 300, attribution_days: 7, run_requested: false });
    const saved = await call('PUT', '/cr/settings', { reasons: [{ key: 'price', label: 'Chê giá' }, { key: 'lạ', label: 'Mã lạ bị bỏ' }, { label: 'Đợi lương về' }], run_hour: 21, enabled: false });
    expect(saved.json.reasons).toEqual([{ key: 'price', label: 'Chê giá' }, { key: 'ma_la_bi_bo', label: 'Mã lạ bị bỏ' }, { key: 'doi_luong_ve', label: 'Đợi lương về' }]);
    expect(saved.json).toMatchObject({ run_hour: 21, enabled: false });
    expect((await call('POST', '/cr/run', {})).json.run_requested).toBe(true);
    await db.query("DELETE FROM settings WHERE key LIKE 'close_reason%'");
  });

  it('đăng nhập MCP quảng cáo: state dùng một lần, lưu token mã hoá, tự làm mới khi sắp hết hạn', async () => {
    await db.query('TRUNCATE ads_connections, ads_oauth_states RESTART IDENTITY CASCADE');
    await db.query("DELETE FROM settings WHERE key = 'mcp_oauth_clients'");
    const login = await import('../../src/lib/ads/mcp-login.js');
    const { decrypt } = await import('../../src/lib/crypto.js');
    const admin = await mkUser('Quản trị', 'admin');
    const S = login.TIKTOK_ADS_MCP_URL;
    let registered = 0;
    let tokenN = 0;
    const fetchFn = (async (url: string) => {
      const u = String(url);
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
      if (u.includes('/.well-known/oauth-protected-resource')) return json({ authorization_servers: [`${S}/oauth`], scopes_supported: ['mcp:tt4b'] });
      if (u === `${S}/oauth/.well-known/openid-configuration`) return json({ authorization_endpoint: `${S}/oauth/authorize`, token_endpoint: `${S}/oauth/token`, registration_endpoint: `${S}/oauth/register` });
      if (u === `${S}/oauth/register`) { registered++; return json({ client_id: 'client-1' }, 201); }
      if (u === `${S}/oauth/token`) { tokenN++; return json({ access_token: `at-${tokenN}`, refresh_token: `rt-${tokenN}`, expires_in: 3600 }); }
      return json({}, 404);
    }) as unknown as typeof fetch;

    const url = new URL(await login.startMcpLogin({ platform: 'tiktok', userId: admin, label: 'TikTok chính', connectionId: null }, fetchFn));
    const state = url.searchParams.get('state')!;
    expect(url.searchParams.get('client_id')).toBe('client-1');
    expect(url.searchParams.get('redirect_uri')).toBe(login.adsLoginRedirectUri());
    // Lần sau không đăng ký client lại
    await login.startMcpLogin({ platform: 'tiktok', userId: admin, label: 'x', connectionId: null }, fetchFn);
    expect(registered).toBe(1);
    // Mã PKCE lưu mã hoá, không nằm trong địa chỉ
    const st = await db.one<{ verifier: string }>('SELECT verifier FROM ads_oauth_states WHERE state=$1', [state]);
    expect(url.toString()).not.toContain(decrypt(st!.verifier));

    const fin = await login.finishMcpLogin(state, 'code-1', fetchFn);
    expect(fin).toMatchObject({ userId: admin, label: 'TikTok chính', created: true });
    await expect(login.finishMcpLogin(state, 'code-1', fetchFn)).rejects.toThrow('hết hạn'); // state chỉ dùng một lần
    const row = (await db.one<import('../../src/lib/ads/mcp-login.js').TokenRow & { platform: string }>(
      'SELECT id::int AS id, platform, server_url, token_enc, auth_kind, refresh_token_enc, token_expires_at, oauth_client_id FROM ads_connections WHERE id=$1', [fin.connectionId]))!;
    expect(row).toMatchObject({ platform: 'tiktok', server_url: S, auth_kind: 'mcp_oauth', oauth_client_id: 'client-1' });
    expect(row.token_enc).not.toContain('at-1');
    // Còn hạn: dùng mã đang có, không gọi máy chủ; sắp hết hạn: làm mới và lưu mã mới
    const before = tokenN;
    expect(await login.freshAccessToken(row, fetchFn)).toBe('at-1');
    expect(tokenN).toBe(before);
    expect(await login.freshAccessToken(row, fetchFn, Date.now() + 3600_000)).toBe(`at-${before + 1}`);
    const after = await db.one<{ token_enc: string; refresh_token_enc: string }>('SELECT token_enc, refresh_token_enc FROM ads_connections WHERE id=$1', [fin.connectionId]);
    expect(decrypt(after!.token_enc)).toBe(`at-${before + 1}`);
    expect(decrypt(after!.refresh_token_enc)).toBe(`rt-${before + 1}`);
    // State quá hạn bị từ chối
    const url2 = new URL(await login.startMcpLogin({ platform: 'tiktok', userId: admin, label: 'cũ', connectionId: null }, fetchFn));
    await db.query("UPDATE ads_oauth_states SET created_at = now() - interval '20 minutes' WHERE state=$1", [url2.searchParams.get('state')]);
    await expect(login.finishMcpLogin(url2.searchParams.get('state')!, 'code-2', fetchFn)).rejects.toThrow('hết hạn');
  });

  it('đua nhận: nhiều người gửi cùng lúc vào hội thoại chưa ai giữ thì đúng một người thắng', async () => {
    const p = await mkPage();
    const users = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((x) => mkUser(x)));
    const c = await mkConv(p, 'bot');
    const results = await Promise.all(users.map((u) => repo.claimForReply(c, u, true)));
    expect(results.filter(Boolean)).toHaveLength(1);
    const s = (await state(c))!;
    expect(s.status).toBe('staff');
    expect(s.assignee_user_id).toBe(users[results.indexOf(true)]);
    // Người giữ gọi lại vẫn được, người khác không
    expect(await repo.claimForReply(c, s.assignee_user_id as number, true)).toBe(true);
    expect(await repo.claimForReply(c, users.find((u) => u !== s.assignee_user_id)!, true)).toBe(false);
  });

  it('bình luận TikTok dài quá 150 ký tự: từ chối trước khi nhận hội thoại hay ghi tin; đếm theo ký tự người đọc thấy', async () => {
    const p = (await db.one<{ id: number }>(
      "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,'Kênh TikTok','tiktok','tiktok',$2,'TT·GO',true) RETURNING id", [`pg-${++n}`, `acc-${n}`]))!.id;
    const u = await mkUser('an');
    const c = (await db.one<{ id: number }>(
      "INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at, last_customer_at) VALUES ($1,'v1:c1','comment','Khách','bot', now(), now()) RETURNING id", [p]))!.id;
    const user: AuthUser = { id: u, username: 'an', display_name: 'an', role: 'agent', scopes: [{ role: 'agent', all: true, codes: [] }] };
    const app = new Hono<AppEnv>();
    app.onError((e, ctx) => (e instanceof HttpError ? ctx.json({ error: e.message, ...e.extra }, e.status) : ctx.json({ error: e.message }, 500)));
    app.use('*', async (ctx, next) => (ctx.set('user', user), next()));
    app.route('/inbox', routes);
    const send = (text: string) => app.request(`/inbox/conversations/${c}/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    const long = await send('a'.repeat(151));
    expect(long.status).toBe(400);
    expect(await long.json()).toMatchObject({ code: 'text_too_long', error: expect.stringContaining('tối đa 150 ký tự, tin đang 151 ký tự') });
    expect(await state(c)).toMatchObject({ status: 'bot', assignee_user_id: null });
    expect(await db.query('SELECT 1 FROM messages WHERE conversation_id=$1', [c])).toHaveLength(0);
    // 150 biểu tượng cảm xúc (300 đơn vị UTF-16) vẫn là 150 ký tự: qua bước kiểm độ dài, đi tiếp tới bước gửi
    expect((await send('😀'.repeat(150))).status).not.toBe(400);
    expect(await db.query("SELECT 1 FROM messages WHERE conversation_id=$1 AND sender='staff'", [c])).toHaveLength(1);
  });

  it('duyệt nháp mà gửi lỗi: hội thoại sang nhân viên do người duyệt giữ, bot không gửi hay ghi đè nháp', async () => {
    const p = await mkPage();
    const u = await mkUser('an');
    const c = await mkConv(p, 'draft');
    const user: AuthUser = { id: u, username: 'an', display_name: 'an', role: 'agent', scopes: [{ role: 'agent', all: false, codes: ['SP·GVN'] }] };
    const app = new Hono<AppEnv>();
    app.onError((e, ctx) => (e instanceof HttpError ? ctx.json({ error: e.message }, e.status) : ctx.json({ error: e.message }, 500)));
    app.use('*', async (ctx, next) => (ctx.set('user', user), next()));
    app.route('/inbox', routes);
    const r = await app.request(`/inbox/conversations/${c}/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'ok', approve_draft: true, client_key: 'key-int-0001' }) });
    expect(r.status).toBe(502);
    expect(await state(c)).toMatchObject({ status: 'staff', assignee_user_id: u });
    // Phòng thủ: dù trạng thái là draft mà đã có người giữ thì bot cũng không coi là của mình và không ghi đè nháp
    await db.query("UPDATE conversations SET status='draft' WHERE id=$1", [c]);
    expect(await repo.stillBotOwned(c)).toBe(false);
    const turn = (await db.one<{ id: number }>("INSERT INTO turns (page_id, conversation_id, source, customer_message, route, outcome) VALUES ($1,'x','inbox','hi','ai','drafted') RETURNING id", [p]))!.id;
    await repo.setDraft(c, turn);
    expect((await state(c))!.draft_turn_id).toBeNull();
    await db.query('UPDATE conversations SET assignee_user_id = NULL WHERE id=$1', [c]);
    expect(await repo.stillBotOwned(c)).toBe(true);
  });

  describe('khách nhắn lại hội thoại đã đóng khi bot không chạy được', () => {
    const ev = (over: Record<string, unknown> = {}) => ({
      id: 1, dedupe_key: 'k', pancake_page_id: PAGES.fb_auto!.pancake_page_id, event_type: 'inbox', attempts: 1,
      payload: { channel: 'shopee', account: 'acc-r', platform: 'shopee', source: 'inbox', conversationId: 'conv-r', messageId: `m-${Date.now()}-${Math.random()}`, sender: 'customer', text: 'Whey gold giá bao nhiêu', attachments: [], customerId: 'cu-1', customerName: 'Lan', at: '2026-11-23T09:59:00.000Z', meta: {}, dedupeKey: 'd', ...over },
    });
    async function run(settings: Record<string, boolean>, closedFrom: 'bot' | 'staff') {
      const fx = makeFakes({ ai: 'price_ok', pages: [{ ...PAGES.fb_auto!, platform: 'shopee', id: 1 }], settings });
      await db.query("INSERT INTO pages (id, pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES (1, $1, 'Gym', 'shopee', 'shopee', 'acc-r', 'SP·GVN', true)", [PAGES.fb_auto!.pancake_page_id]);
      const c = (await db.one<{ id: number }>("INSERT INTO conversations (page_id, external_id, source, status, closed_from, last_message_at) VALUES (1,'conv-r','inbox','closed',$1, now()) RETURNING id", [closedFrom]))!.id;
      const send = vi.fn(async () => ({ ok: true as const, messageId: 'out-1' }));
      const res = await responder.processInboxEvent(ev(), { repo: fx.deps.repo, inbox: repo, send: send as never, runAi: fx.deps.runAi, priceSourceFor: fx.deps.priceSourceFor, now: () => new Date('2026-11-23T10:00:00Z'), log: () => undefined });
      return { c, res, send };
    }
    for (const [name, settings] of [['nút dừng khẩn bật', { global_kill: true }]] as const) {
      it(`${name}: mở lại thành "Chờ nhân viên" thay vì nằm yên ở trạng thái đã xong`, async () => {
        const { c, send } = await run(settings, 'bot');
        expect(await state(c)).toMatchObject({ status: 'staff', assignee_user_id: null, closed_from: null });
        expect((await state(c))!.waiting_since).not.toBeNull();
        expect(send).not.toHaveBeenCalled();
      });
    }
    it('đóng từ lúc nhân viên xử lý: về "Chờ nhân viên" dù bot chạy được, bot không trả lời', async () => {
      const { c, send } = await run({}, 'staff');
      expect(await state(c)).toMatchObject({ status: 'staff', assignee_user_id: null });
      expect(send).not.toHaveBeenCalled();
    });
    it('đóng từ lúc bot xử lý và bot chạy được: mở lại cho bot', async () => {
      const { c } = await run({}, 'bot');
      expect((await state(c))!.status).not.toBe('closed');
      expect((await state(c))!.closed_from).toBeNull();
    });
  });

  it('chưa đọc tính chung cả đội; tin nhắn chỉ mở xem thì vẫn chưa đọc ở mọi tài khoản, có người trả lời mới hết; hội thoại cũ đã đóng không bị đếm', async () => {
    const p = await mkPage();
    const [a, b] = [await mkUser('an'), await mkUser('binh')];
    const c = await mkConv(p, 'staff');
    await addMsg(c, 'customer', '5 minutes');
    await addMsg(c, 'customer', '4 minutes');
    const scope = [{ role: 'lead' as const, all: true, codes: [] }];
    const asUser = (id: number): Hono<AppEnv> => {
      const app = new Hono<AppEnv>();
      app.use('*', async (ctx, next) => (ctx.set('user', { id, username: 'u', display_name: 'u', role: 'lead', scopes: scope }), next()));
      app.route('/inbox', routes);
      return app;
    };
    const unread = async (id: number, conv: number): Promise<number> => ((await (await asUser(id).request(`/inbox/conversations/${conv}`)).json()) as { conversation: { unread: number } }).conversation.unread;
    expect([await unread(a, c), await unread(b, c)]).toEqual([2, 2]);
    // An mở xem mà không trả lời: vẫn chưa đọc ở cả hai, kể cả máy An
    await repo.markRead(c, a);
    expect([await unread(a, c), await unread(b, c)]).toEqual([2, 2]);
    // Bình trả lời: cả hai cùng hết
    await addMsg(c, 'staff', '1 minute');
    expect([await unread(a, c), await unread(b, c)]).toEqual([0, 0]);
    await addMsg(c, 'customer');
    expect([await unread(a, c), await unread(b, c)]).toEqual([1, 1]);
    // Tổng trong summary giống nhau ở mọi tài khoản
    const total = async (id: number) => ((await (await asUser(id).request('/inbox/summary')).json()) as { unread_total: number }).unread_total;
    expect([await total(a), await total(b)]).toEqual([1, 1]);
    // Hội thoại đã đóng và quá 7 ngày: không đếm
    const old = await mkConv(p, 'closed');
    await db.query("UPDATE conversations SET last_customer_at = now() - interval '30 days' WHERE id=$1", [old]);
    await addMsg(old, 'customer', '30 days');
    expect(await unread(b, old)).toBe(0);
    // Chưa mở lần nào thì tính từ tin bot hoặc nhân viên gần nhất
    const mid = await mkConv(p, 'bot');
    await addMsg(mid, 'customer', '10 minutes');
    await addMsg(mid, 'bot', '9 minutes');
    await addMsg(mid, 'customer', '8 minutes');
    expect(await unread(a, mid)).toBe(1);
  });

  it('lọc Của tôi, Chưa ai nhận và tổng hợp trả đúng', async () => {
    const p = await mkPage();
    const [a, b] = [await mkUser('an'), await mkUser('binh')];
    const waiting = await mkConv(p, 'bot');
    await repo.setStatus(waiting, 'staff');
    const mine = await mkConv(p, 'staff');
    await repo.setStatus(mine, 'staff', { assignee: a });
    const theirs = await mkConv(p, 'staff');
    await repo.setStatus(theirs, 'staff', { assignee: b });
    const closed = await mkConv(p, 'staff');
    await repo.setStatus(closed, 'closed');
    await db.query('UPDATE conversations SET needs_check = true WHERE id=$1', [closed]);
    const app = new Hono<AppEnv>();
    app.use('*', async (ctx, next) => (ctx.set('user', { id: a, username: 'a', display_name: 'a', role: 'admin', scopes: [] }), next()));
    app.route('/inbox', routes);
    const ids = async (q: string): Promise<number[]> => ((await (await app.request(`/inbox/conversations?${q}`)).json()) as { conversations: { id: number }[] }).conversations.map((x) => x.id);
    expect(await ids('mine=1')).toEqual([mine]);
    expect(await ids('unassigned=1')).toEqual([waiting]);
    expect(await ids(`assignee=${b}`)).toEqual([theirs]);
    const sum = (await (await app.request('/inbox/summary')).json()) as { mine: number; unassigned: number; needs_check: number };
    expect(sum).toMatchObject({ mine: 1, unassigned: 1, needs_check: 0 });
  });

  it('lọc Chưa trả lời, Sắp quá hạn, theo nhãn, theo thời gian; số đếm khớp; nhãn và ghi chú ghi đúng người', async () => {
    const p = await mkPage(); // Shopee: hạn 12 giờ, sắp quá hạn khi khách nhắn đã quá 8 giờ
    const fb = (await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ('pg-fb','Page FB','facebook','meta','acc-fb','FB·SPL',true) RETURNING id"))!.id;
    const [lead, agent] = [await mkUser('truong', 'lead'), await mkUser('an')];
    const at = (c: number, customerAgo: string, lastAgo: string) =>
      db.query('UPDATE conversations SET last_customer_at = now() - $2::interval, last_message_at = now() - $3::interval WHERE id=$1', [c, customerAgo, lastAgo]);
    const fresh = await mkConv(p, 'bot'); // khách vừa nhắn, chưa ai đáp
    await at(fresh, '10 minutes', '10 minutes');
    const answered = await mkConv(p, 'staff'); // nhân viên đã đáp sau tin khách
    await at(answered, '9 hours', '1 hour');
    const due = await mkConv(p, 'staff'); // chưa đáp, khách nhắn 9 giờ trước: còn 3 giờ
    await at(due, '9 hours', '9 hours');
    const overdue = await mkConv(p, 'draft'); // chưa đáp, đã quá 12 giờ
    await at(overdue, '2 days', '2 days');
    const fbWait = await mkConv(fb, 'bot'); // Messenger hạn 24 giờ: 9 giờ thì chưa sát hạn
    await at(fbWait, '9 hours', '9 hours');
    const closed = await mkConv(p, 'closed'); // đã đóng thì không tính
    await at(closed, '11 hours', '11 hours');

    const appAs = (id: number, role: 'lead' | 'agent' | 'admin', codes: string[] | null) => {
      const app = new Hono<AppEnv>();
      app.onError((e, ctx) => (e instanceof HttpError ? ctx.json({ error: e.message }, e.status) : ctx.json({ error: e.message }, 500)));
      const scopes = codes ? [{ role: role === 'admin' ? ('lead' as const) : role, all: false, codes }] : [];
      app.use('*', async (ctx, next) => (ctx.set('user', { id, username: 'u', display_name: 'u', role, scopes }), next()));
      app.route('/inbox', routes);
      app.route('/inbox', tools);
      return app;
    };
    const admin = appAs(lead, 'admin', null);
    const ids = async (app: Hono<AppEnv>, q: string): Promise<number[]> =>
      ((await (await app.request(`/inbox/conversations?${q}`)).json()) as { conversations: { id: number }[] }).conversations.map((x) => x.id).sort((a, b) => a - b);
    const put = (app: Hono<AppEnv>, path: string, body: unknown) => app.request(`/inbox${path}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const post = (app: Hono<AppEnv>, path: string, body: unknown) => app.request(`/inbox${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

    expect(await ids(admin, 'unanswered=1')).toEqual([fresh, due, overdue, fbWait].sort((a, b) => a - b));
    expect(await ids(admin, 'due=1')).toEqual([due, overdue].sort((a, b) => a - b));
    expect(await ids(admin, 'since_days=1')).toEqual([fresh, answered, due, fbWait].sort((a, b) => a - b));
    let sum = (await (await admin.request('/inbox/summary')).json()) as { unanswered: number; due: number };
    expect(sum).toMatchObject({ unanswered: 4, due: 2 });
    // Người chỉ có gian Facebook: số đếm và danh sách chỉ trong gian đó
    const fbOnly = appAs(agent, 'agent', ['FB·SPL']);
    expect(await ids(fbOnly, 'unanswered=1')).toEqual([fbWait]);
    sum = (await (await fbOnly.request('/inbox/summary')).json()) as { unanswered: number; due: number };
    expect(sum).toMatchObject({ unanswered: 1, due: 0 });

    // Nhãn dùng chung là cài đặt hệ thống: trưởng nhóm 403, quản trị tạo; trùng tên (khác hoa thường) bị từ chối
    const leadApp = appAs(lead, 'lead', ['SP·GVN', 'FB·SPL']);
    expect((await post(leadApp, '/labels', { name: 'Khách sỉ', tone: 1 })).status).toBe(403);
    const si = ((await (await post(admin, '/labels', { name: 'Khách sỉ', tone: 1 })).json()) as { id: number }).id;
    const vip = ((await (await post(admin, '/labels', { name: 'VIP', tone: 3 })).json()) as { id: number }).id;
    expect((await post(admin, '/labels', { name: 'khách SỈ', tone: 0 })).status).toBe(409);
    const agentApp = appAs(agent, 'agent', ['SP·GVN']);
    expect((await put(agentApp, `/conversations/${due}/labels`, { label_ids: [si, vip] })).status).toBe(200);
    expect((await put(agentApp, `/conversations/${fresh}/labels`, { label_ids: [vip] })).status).toBe(200);
    expect(await ids(admin, `label=${si}`)).toEqual([due]);
    expect(await ids(admin, `label=${vip}`)).toEqual([fresh, due].sort((a, b) => a - b));
    expect(await ids(admin, `label=${vip}&due=1`)).toEqual([due]);
    // Đặt lại danh sách: nhãn không còn trong danh sách bị gỡ, nhãn giữ lại vẫn ghi người gắn ban đầu
    expect((await put(leadApp, `/conversations/${due}/labels`, { label_ids: [vip] })).status).toBe(200);
    const kept = await db.query<{ label_id: number; added_by: number }>('SELECT label_id, added_by FROM conversation_labels WHERE conversation_id=$1', [due]);
    expect(kept.map((r) => [Number(r.label_id), Number(r.added_by)])).toEqual([[vip, agent]]);
    const listed = ((await (await admin.request(`/inbox/conversations?label=${vip}`)).json()) as { conversations: { id: number; labels: { name: string; tone: number }[] }[] }).conversations;
    expect(listed.find((x) => x.id === due)!.labels).toEqual([{ id: vip, name: 'VIP', tone: 3 }]);
    // Xoá nhãn: rời khỏi mọi hội thoại
    expect((await leadApp.request(`/inbox/labels/${vip}`, { method: 'DELETE' })).status).toBe(403);
    const del = await admin.request(`/inbox/labels/${vip}`, { method: 'DELETE' });
    expect(await del.json()).toEqual({ ok: true, removed_from: 2 });
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM conversation_labels'))!.n).toBe(0);

    // Ghi chú: lưu kèm người sửa; người ngoài gian không sửa, không đọc được
    expect((await put(agentApp, `/conversations/${due}/note`, { note: ' khách sỉ, hay hỏi vị socola ' })).status).toBe(200);
    const detail = ((await (await agentApp.request(`/inbox/conversations/${due}`)).json()) as { conversation: { note: string; note_by_name: string; note_at: string } }).conversation;
    expect(detail).toMatchObject({ note: 'khách sỉ, hay hỏi vị socola', note_by_name: 'an' });
    expect(detail.note_at).toBeTruthy();
    expect((await put(fbOnly, `/conversations/${due}/note`, { note: 'x' })).status).toBe(404);
    expect((await fbOnly.request(`/inbox/conversations/${due}`)).status).toBe(404);
    expect((await put(agentApp, `/conversations/${due}/note`, { note: '' })).status).toBe(200);
    expect((await db.one<{ note: string | null }>('SELECT note FROM conversations WHERE id=$1', [due]))!.note).toBeNull();

    // Mẫu: trùng tên gõ tắt bị từ chối; tin khách mới nhất kèm tên khách và ký hiệu gian
    expect((await post(leadApp, '/quick-replies', { shortcut: 'chao', body: 'Chào {ten}' })).status).toBe(403); // mẫu dùng chung: chỉ Quản trị
    expect((await post(admin, '/quick-replies', { shortcut: 'chao', body: 'Chào {ten}' })).status).toBe(200);
    expect((await post(admin, '/quick-replies', { shortcut: 'chao', body: 'khác' })).status).toBe(409);
    expect((await post(agentApp, '/quick-replies', { shortcut: 'ship', body: 'x' })).status).toBe(403);
    await db.query("INSERT INTO messages (conversation_id, sender, text, at, created_at) VALUES ($1,'customer','còn vị socola không shop', now(), now())", [fresh]);
    const latest = ((await (await agentApp.request('/inbox/summary')).json()) as { latest: Record<string, unknown> | null }).latest;
    expect(latest).toMatchObject({ conversation_id: fresh, customer_name: 'Khách', page_code: 'SP·GVN', preview: 'còn vị socola không shop' });
  });

  describe('WhatsApp: lịch sử đồng bộ và trạng thái gửi', () => {
    const waMsg = (over: Record<string, unknown>) => ({
      channel: 'meta', account: '110000000000001', platform: 'whatsapp', source: 'inbox', conversationId: 'm:84901234567', messageId: 'wamid.A', sender: 'customer',
      text: 'chào shop', attachments: [], customerId: '84901234567', customerName: null, at: '2026-11-20T09:00:00.000Z', meta: {}, dedupeKey: 'wa:wamid.A', ...over,
    });
    async function waPage(): Promise<number> {
      return (await db.one<{ id: number }>(
        "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, enabled, bot_id) VALUES ('meta:110000000000001','WA Gymplaza','whatsapp','meta','110000000000001',true,NULL) RETURNING id",
      ))!.id;
    }

    it('tin lịch sử chỉ lưu: không tính chưa đọc, không đổi trạng thái hội thoại, bot không soạn', async () => {
      const page = await waPage();
      const fx = makeFakes({ ai: 'price_ok', pages: [{ ...PAGES.fb_auto!, pancake_page_id: 'meta:110000000000001', platform: 'whatsapp', id: page }], settings: {} });
      const send = vi.fn();
      const deps = { repo: fx.deps.repo, inbox: repo, send: send as never, runAi: fx.deps.runAi, priceSourceFor: fx.deps.priceSourceFor, now: () => new Date('2026-12-03T10:00:00Z'), log: () => undefined };
      const ev = (m: Record<string, unknown>) => ({ id: 1, dedupe_key: 'k', pancake_page_id: 'meta:110000000000001', event_type: 'inbox', attempts: 1, payload: m });
      const res = await responder.processInboxEvent(ev(waMsg({ history: true })) as never, deps);
      expect(res).toMatchObject({ status: 'done', outcome: 'skipped' });
      await responder.processInboxEvent(ev(waMsg({ history: true, messageId: 'wamid.B', dedupeKey: 'wa:wamid.B', sender: 'staff', customerId: null, text: 'dạ chào anh', at: '2026-11-20T09:05:00.000Z' })) as never, deps);
      expect(send).not.toHaveBeenCalled();
      const conv = (await db.one<{ unread: number; status: string; last_customer_at: string; last_preview: string }>("SELECT unread, status, last_customer_at, last_preview FROM conversations WHERE page_id=$1", [page]))!;
      expect(conv).toMatchObject({ unread: 0, status: 'bot', last_preview: 'dạ chào anh' });
      expect(new Date(conv.last_customer_at).toISOString()).toBe('2026-11-20T09:00:00.000Z');
      expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM messages'))!.n).toBe(2);
      expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM turns'))!.n).toBe(0);
    });

    it('tin khách thường vẫn tính chưa đọc', async () => {
      const page = await waPage();
      await repo.ingest(page, waMsg({}) as never);
      expect((await db.one<{ unread: number }>('SELECT unread FROM conversations WHERE page_id=$1', [page]))!.unread).toBe(1);
    });

    it('statuses: tin đang gửi hoặc không rõ thành đã gửi và xoá cờ kiểm; failed ghi lỗi và báo kiểm; không đụng gian khác, tin khách', async () => {
      const { applyWhatsappStatus } = await import('../../src/channels/whatsapp/status.js');
      const page = await waPage();
      const conv = (await db.one<{ id: number }>("INSERT INTO conversations (page_id, external_id, source, status) VALUES ($1,'m:84901234567','inbox','staff') RETURNING id", [page]))!.id;
      const mk = (ext: string, status: string, sender = 'staff') => db.query("INSERT INTO messages (conversation_id, external_id, sender, text, send_status, at) VALUES ($1,$2,$3,'x',$4, now())", [conv, ext, sender, status]);
      await mk('wamid.1', 'sending'); await mk('wamid.2', 'unknown'); await mk('wamid.3', 'sent'); await mk('wamid.4', 'sent'); await mk('wamid.C', 'sent', 'customer');
      await db.query('UPDATE conversations SET needs_check=true, needs_check_note=$2 WHERE id=$1', [conv, 'không rõ']);
      const st = async (ext: string) => (await db.one<{ send_status: string | null; send_error: string | null }>('SELECT send_status, send_error FROM messages WHERE external_id=$1', [ext]))!;

      await applyWhatsappStatus({ account: '110000000000001', messageId: 'wamid.1', status: 'delivered' });
      await applyWhatsappStatus({ account: '110000000000001', messageId: 'wamid.2', status: 'read' });
      expect(await st('wamid.1')).toMatchObject({ send_status: 'sent' });
      expect(await st('wamid.2')).toMatchObject({ send_status: 'sent', send_error: null });
      expect((await db.one<{ needs_check: boolean }>('SELECT needs_check FROM conversations WHERE id=$1', [conv]))!.needs_check).toBe(false);

      await applyWhatsappStatus({ account: '110000000000001', messageId: 'wamid.3', status: 'failed', errorCode: 131047 });
      expect(await st('wamid.3')).toEqual({ send_status: 'failed', send_error: 'whatsapp_outside_window' });
      expect((await db.one<{ needs_check: boolean }>('SELECT needs_check FROM conversations WHERE id=$1', [conv]))!.needs_check).toBe(true);
      // đến lệch thứ tự: "đã gửi" sau "lỗi" không kéo tin về lại
      await applyWhatsappStatus({ account: '110000000000001', messageId: 'wamid.3', status: 'delivered' });
      expect((await st('wamid.3')).send_status).toBe('failed');

      // sai gian hoặc mã của tin khách: không đổi
      await applyWhatsappStatus({ account: '999999999999999', messageId: 'wamid.4', status: 'failed', errorCode: 131026 });
      await applyWhatsappStatus({ account: '110000000000001', messageId: 'wamid.C', status: 'failed', errorCode: 131026 });
      expect((await st('wamid.4')).send_status).toBe('sent');
      expect((await st('wamid.C')).send_status).toBe('sent');
    });

    it('tên danh bạ chỉ điền hội thoại đã có mà chưa có tên', async () => {
      const { applyWhatsappContacts } = await import('../../src/channels/whatsapp/status.js');
      const page = await waPage();
      await db.query("INSERT INTO conversations (page_id, external_id, source, customer_name) VALUES ($1,'m:84901234567','inbox',NULL), ($1,'m:84900000001','inbox','Đã có tên')", [page]);
      await applyWhatsappContacts([{ account: '110000000000001', waId: '84901234567', name: 'Chị Lan' }, { account: '110000000000001', waId: '84900000001', name: 'Đè tên' }, { account: '110000000000001', waId: '84911111111', name: 'Chưa có hội thoại' }]);
      const names = (await db.query<{ external_id: string; customer_name: string }>('SELECT external_id, customer_name FROM conversations WHERE page_id=$1 ORDER BY external_id', [page])).map((r) => [r.external_id, r.customer_name]);
      expect(names).toEqual([['m:84900000001', 'Đã có tên'], ['m:84901234567', 'Chị Lan']]);
    });
  });

  it('ảnh khách: ingest ghi địa chỉ và giờ, tin sau không kèm ảnh thì giữ; setCustomerProfile giữ tên cũ; logo gian không đè logo tải tay', async () => {
    const page = await mkPage();
    const m = (over: Record<string, unknown> = {}) => ({
      channel: 'shopee', account: 'a', platform: 'shopee', source: 'inbox', conversationId: 'av-1', messageId: `m-${++n}`, sender: 'customer', text: 'hi',
      attachments: [], customerId: 'b1', customerName: 'Lan', at: new Date().toISOString(), meta: {}, dedupeKey: `k-${n}`, ...over,
    }) as unknown as import('../../src/inbox/types.js').InboundMessage;
    const first = await repo.ingest(page, m({ customerAvatar: 'https://cf.shopee.vn/file/a1' }));
    expect(first.conv.customer_avatar_url).toBe('https://cf.shopee.vn/file/a1');
    expect(first.conv.customer_avatar_at).toBeTruthy();
    const second = await repo.ingest(page, m());
    expect(second.conv.customer_avatar_url).toBe('https://cf.shopee.vn/file/a1');
    // Tin của nhân viên mang ảnh thì không ghi đè ảnh khách
    expect((await repo.ingest(page, m({ sender: 'staff', customerAvatar: 'https://cf.shopee.vn/file/x' }))).conv.customer_avatar_url).toBe('https://cf.shopee.vn/file/a1');
    await repo.setCustomerProfile(first.conv.id, 'Tên khác', 'https://platform-lookaside.fbsbx.com/n.jpg');
    const row = await db.one<{ customer_name: string; customer_avatar_url: string }>('SELECT customer_name, customer_avatar_url FROM conversations WHERE id=$1', [first.conv.id]);
    expect(row).toEqual({ customer_name: 'Lan', customer_avatar_url: 'https://platform-lookaside.fbsbx.com/n.jpg' });

    await repo.setAccountLogo(page, 'https://cf.shopee.vn/file/logo1');
    expect((await db.one<{ avatar_url: string }>('SELECT avatar_url FROM pages WHERE id=$1', [page]))!.avatar_url).toBe('https://cf.shopee.vn/file/logo1');
    await repo.setAccountLogo(page, 'https://cf.shopee.vn/file/logo2');
    expect((await db.one<{ avatar_url: string }>('SELECT avatar_url FROM pages WHERE id=$1', [page]))!.avatar_url).toBe('https://cf.shopee.vn/file/logo2');
    await db.query("UPDATE pages SET avatar_url='local:avatars/1-x.png' WHERE id=$1", [page]);
    await repo.setAccountLogo(page, 'https://cf.shopee.vn/file/logo3');
    expect((await db.one<{ avatar_url: string }>('SELECT avatar_url FROM pages WHERE id=$1', [page]))!.avatar_url).toBe('local:avatars/1-x.png');
  });

  it('migration 008: nhận gian kênh zalo (cầu nối zalo-agent), vẫn chặn kênh lạ', async () => {
    await db.query("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id) VALUES ('zalo:zalo_spl','Zalo SPL','zalo_personal','zalo','zalo_spl')");
    await expect(db.query("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id) VALUES ('x:y','X','other','khong_co','y')")).rejects.toThrow();
  });
  describe('kéo lịch sử khi thêm gian (meta.backfill)', () => {
    const iso = (agoMin: number): string => new Date(Date.now() - agoMin * 60_000).toISOString();
    let runAi: ReturnType<typeof vi.fn>;
    let send: ReturnType<typeof vi.fn>;
    let deps: import('../../src/inbox/responder.js').InboxDeps;
    let pageKey = '';
    async function bfPage(): Promise<number> {
      const id = (await db.one<{ id: number }>(
        "INSERT INTO pages (id, pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES (1, $1, 'Gym', 'shopee', 'shopee', 'acc-bf', 'SP·GVN', true) RETURNING id",
        [PAGES.fb_auto!.pancake_page_id],
      ))!.id;
      pageKey = PAGES.fb_auto!.pancake_page_id;
      const fx = makeFakes({ ai: 'price_ok', pages: [{ ...PAGES.fb_auto!, platform: 'shopee', id }], settings: {} });
      runAi = vi.fn(fx.deps.runAi);
      send = vi.fn(async () => ({ ok: true as const, messageId: 'out-1' }));
      deps = { repo: fx.deps.repo, inbox: repo, send: send as never, runAi: runAi as never, priceSourceFor: fx.deps.priceSourceFor, now: () => new Date(), log: () => undefined };
      return id;
    }
    const msg = (conv: string, id: string, sender: string, agoMin: number, over: Record<string, unknown> = {}) => ({
      channel: 'shopee', account: 'acc-bf', platform: 'shopee', source: 'inbox', conversationId: conv, messageId: id, sender, text: `tin ${id}`, attachments: [],
      customerId: 'b1', customerName: 'Lan', at: iso(agoMin), meta: { backfill: true }, dedupeKey: `bridge:shopee:acc-bf:${id}`, ...over,
    });
    const feed = (m: Record<string, unknown>) =>
      responder.processInboxEvent({ id: 1, dedupe_key: String(m.dedupeKey), pancake_page_id: pageKey, event_type: 'inbox', attempts: 1, payload: m } as never, deps);
    const convOf = (ext: string) =>
      db.one<{ id: number; status: string; closed_from: string | null; waiting_since: string | null; alerted_at: string | null; unread: number }>(
        'SELECT id, status, closed_from, waiting_since, alerted_at, unread FROM conversations WHERE external_id=$1', [ext]);
    const counts = async () => ({
      turns: (await db.one<{ n: number }>('SELECT count(*)::int AS n FROM turns'))!.n,
      messages: (await db.one<{ n: number }>('SELECT count(*)::int AS n FROM messages'))!.n,
    });

    it('khách nhắn gần nhất dưới 24 giờ: "Chờ nhân viên" thật; không bot, không chưa đọc, không báo chờ', async () => {
      await bfPage();
      const u = await mkUser('an');
      for (const m of [msg('c1', 'a1', 'customer', 300), msg('c1', 'a2', 'staff', 290), msg('c1', 'a3', 'customer', 120)]) {
        expect(await feed(m)).toMatchObject({ status: 'done', outcome: 'skipped' });
      }
      const c = (await convOf('c1'))!;
      expect(c).toMatchObject({ status: 'staff', closed_from: null, unread: 0 });
      expect(c.waiting_since).not.toBeNull();
      expect(c.alerted_at).not.toBeNull(); // đã đánh dấu báo: wait-alert không nhắn Lark về tin cũ
      expect(await alert.claimWaiting(0, 10)).toEqual([]);
      expect(runAi).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(await counts()).toEqual({ turns: 0, messages: 3 });
      // Chưa đọc theo người: hội thoại, tổng trong summary đều 0
      const app = new Hono<AppEnv>();
      app.use('*', async (ctx, next) => (ctx.set('user', { id: u, username: 'u', display_name: 'u', role: 'lead', scopes: [{ role: 'lead' as const, all: true, codes: [] }] }), next()));
      app.route('/inbox', routes);
      expect(((await (await app.request(`/inbox/conversations/${c.id}`)).json()) as { conversation: { unread: number } }).conversation.unread).toBe(0);
      expect(((await (await app.request('/inbox/summary')).json()) as { unread_total: number }).unread_total).toBe(0);
    });

    it('tin cuối của khách quá 24 giờ, hoặc tin cuối là của shop: đóng như đã xử lý (closed_from staff); khách nhắn lại thì mở lại cho nhân viên, bot im', async () => {
      await bfPage();
      await feed(msg('old', 'o1', 'customer', 3 * 24 * 60));
      await feed(msg('replied', 'r1', 'customer', 100));
      await feed(msg('replied', 'r2', 'staff', 90));
      for (const ext of ['old', 'replied']) expect(await convOf(ext)).toMatchObject({ status: 'closed', closed_from: 'staff', waiting_since: null, unread: 0 });
      // Khách nhắn lại (tin trực tiếp, không backfill): về "Chờ nhân viên", bot không soạn
      await feed(msg('old', 'live1', 'customer', 0, { meta: {} }));
      expect(await convOf('old')).toMatchObject({ status: 'staff', closed_from: null });
      expect(runAi).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('chạy lại không trùng tin; tin trực tiếp đã có không bị nhân đôi, hội thoại đã có tin thật giữ nguyên trạng thái', async () => {
      const page = await bfPage();
      // Hội thoại đã có tin khách trực tiếp (bot đang giữ) trước khi kéo lịch sử
      await repo.ingest(page, msg('live', 'm-live', 'customer', 5, { meta: {} }) as never);
      await db.query("UPDATE conversations SET status='bot' WHERE external_id='live'");
      const history = [msg('live', 'm-old', 'customer', 600), msg('live', 'm-live', 'customer', 5), msg('live', 'm-old2', 'staff', 590)];
      for (const m of history) await feed(m);
      expect(await counts()).toEqual({ turns: 0, messages: 3 }); // m-live không nhân đôi
      expect((await convOf('live'))!.status).toBe('bot');
      // Tin trực tiếp m-live không bị gắn cờ backfill (vẫn tính chưa đọc theo luật thường)
      expect((await db.one<{ meta: unknown }>("SELECT meta FROM messages WHERE external_id='m-live'"))!.meta).toBeNull();
      // Chạy lại cả lượt: vẫn 3 tin
      for (const m of history) expect(await feed(m)).toMatchObject({ status: 'done' });
      expect(await counts()).toEqual({ turns: 0, messages: 3 });
      expect(runAi).not.toHaveBeenCalled();
    });

    it('chạy lại hội thoại toàn tin backfill: không trùng, trạng thái không đổi; không ghi đè meta của hội thoại', async () => {
      await bfPage();
      const seq = [msg('again', 'x1', 'customer', 60, { meta: { backfill: true, buyer_id: 'b1' } })];
      await feed(seq[0]!);
      await feed(seq[0]!);
      expect(await counts()).toEqual({ turns: 0, messages: 1 });
      expect(await convOf('again')).toMatchObject({ status: 'staff', unread: 0 });
      const meta = (await db.one<{ meta: Record<string, unknown> | null }>("SELECT meta FROM conversations WHERE external_id='again'"))!.meta;
      expect(meta).toEqual({ buyer_id: 'b1' });
    });

    it('việc kéo lịch sử: mỗi gian tối đa một việc chờ hoặc chạy; xong thì xếp việc mới được', async () => {
      const page = await bfPage();
      const { enqueueBackfill, latestBackfill } = await import('../../src/inbox/page-backfill-jobs.js');
      const first = await enqueueBackfill(page, 7, null);
      expect(first).toMatchObject({ status: 'queued', days: 7 });
      expect(await enqueueBackfill(page, 3, null)).toBeNull();
      await db.query("UPDATE page_backfills SET status='running'");
      expect(await enqueueBackfill(page, 3, null)).toBeNull();
      await db.query("UPDATE page_backfills SET status='done', finished_at=now()");
      expect(await enqueueBackfill(page, 3, null)).toMatchObject({ days: 3 });
      expect((await latestBackfill(page))!.days).toBe(3);
    });
  });
});
