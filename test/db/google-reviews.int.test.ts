// Đánh giá Google vào hộp thư: Postgres thật (bản tạm tự dựng), Google giả qua fetch (không gọi mạng).
// Nhập lần đầu (lịch sử, không chưa đọc, đã trả lời thì đóng), đánh giá mới (chưa đọc, chờ nhân viên, chờ luật), trả lời từ hộp thư không nhân đôi,
// luật số sao tắt thì không gọi AI, tự gửi khi được bật, báo gấp, tab Đánh giá có gian Google, thẻ đánh giá trong khung chat. Chạy: npm run test:db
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

const ACC = 'accounts/111/locations/222';
const jres = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const review = (id: string, stars: string, updated: string, extra: Record<string, unknown> = {}) => ({
  reviewId: id, starRating: stars, comment: `Lời ${id}`, createTime: updated, updateTime: updated, reviewer: { displayName: `Khách ${id}` }, ...extra,
});

// ---- Google giả ----
const google: { reviews: Record<string, unknown>[]; puts: { url: string; body: unknown }[]; putStatus: number } = { reviews: [], puts: [], putStatus: 200 };
const googleFetch = (async (url: URL | string, init: RequestInit = {}) => {
  const u = new URL(String(url));
  if (u.hostname === 'oauth2.googleapis.com') return jres(200, { access_token: 'at', expires_in: 3600 });
  if (u.hostname !== 'mybusiness.googleapis.com') throw new Error(`host lạ ${u.hostname}`);
  if (init.method === 'PUT') {
    google.puts.push({ url: u.pathname, body: JSON.parse(String(init.body)) });
    return jres(google.putStatus, {});
  }
  return jres(200, { reviews: google.reviews, totalReviewCount: 50, averageRating: 4.2 });
}) as typeof fetch;

let dir: string | null = null;
type Db = typeof import('../../src/db/index.js');
let db: Db;
let sync: typeof import('../../src/inbox/google-review-sync.js');
let rules: typeof import('../../src/inbox/google-review-rules.js');
let alerts: typeof import('../../src/inbox/google-review-alerts.js');
let logins: typeof import('../../src/channels/google/logins.js');
let send: typeof import('../../src/inbox/send.js');
let stats: typeof import('../../src/server/pk-statistics/reviews.js');
let inboxRoutes: typeof import('../../src/server/api/google-review-inbox.js');
let channel: typeof import('../../src/server/api/google-channel.js');
let resetTokens: () => void;
let pageId = 0;

async function mkPage(): Promise<number> {
  await logins.saveGoogleLogin({ sub: '9001', email: 'chu@cuahang.vn', name: 'Chủ' }, 'rt-1');
  await logins.bindLocationLogin(ACC, '9001', { title: 'Cửa hàng A' });
  return (await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code) VALUES ('google:222','Cửa hàng A','google','google',$1,'GG·A') RETURNING id", [ACC]))!.id;
}
const conv = (reviewId: string) => db.one<{ id: number; status: string; unread: number; alerted_at: string | null; closed_from: string | null; handoff_note: string | null }>(
  'SELECT id, status, unread, alerted_at, closed_from, handoff_note FROM conversations WHERE page_id=$1 AND external_id=$2', [pageId, reviewId],
);
const gr = (reviewId: string) => db.one<{ rule_state: string | null; rule_action: string | null; ai_draft: string | null; has_reply: boolean }>('SELECT rule_state, rule_action, ai_draft, has_reply FROM google_reviews WHERE page_id=$1 AND review_id=$2', [pageId, reviewId]);
const runSync = () => sync.syncGooglePage({ id: pageId, account: ACC, name: 'Cửa hàng A' }, { fetchFn: googleFetch });

describe.skipIf(!bin)('đánh giá Google trong hộp thư (Postgres thật)', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pggoogle-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    await (await import('../../src/db/migrate.js')).migrate();
    sync = await import('../../src/inbox/google-review-sync.js');
    rules = await import('../../src/inbox/google-review-rules.js');
    alerts = await import('../../src/inbox/google-review-alerts.js');
    logins = await import('../../src/channels/google/logins.js');
    send = await import('../../src/inbox/send.js');
    stats = await import('../../src/server/pk-statistics/reviews.js');
    inboxRoutes = await import('../../src/server/api/google-review-inbox.js');
    channel = await import('../../src/server/api/google-channel.js');
    resetTokens = (await import('../../src/channels/google/oauth.js')).resetGoogleTokenCache;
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
    await db.query('TRUNCATE users, pages, conversations, messages, audit_log, channel_credentials, page_settings, page_reviews, page_review_sync RESTART IDENTITY CASCADE');
    Object.assign(google, { reviews: [], puts: [], putStatus: 200 });
    resetTokens();
    pageId = await mkPage();
  });

  it('nhập lần đầu: lịch sử không chưa đọc; đã trả lời thì đóng, chưa trả lời thì chờ nhân viên mà không nhắc Lark; không chạy luật; có số cho tab Đánh giá', async () => {
    google.reviews = [
      review('r2', 'FIVE', ago(2), { reviewReply: { comment: 'Cảm ơn bạn', updateTime: ago(1) } }),
      review('r1', 'TWO', ago(5)),
    ];
    const r = await runSync();
    expect(r).toMatchObject({ status: 'ok', fetched: 2, fresh: 0 });
    const c1 = (await conv('r1'))!;
    const c2 = (await conv('r2'))!;
    expect(c1).toMatchObject({ status: 'staff', unread: 0, handoff_note: 'Đánh giá Google chưa trả lời' });
    expect(c1.alerted_at).not.toBeNull();
    expect(c2).toMatchObject({ status: 'closed', unread: 0, closed_from: 'staff' });
    const msgs = await db.query<{ sender: string; text: string }>('SELECT sender, text FROM messages WHERE conversation_id=$1 ORDER BY at', [c2.id]);
    expect(msgs).toEqual([{ sender: 'customer', text: '★★★★★\nLời r2' }, { sender: 'staff', text: 'Cảm ơn bạn' }]);
    expect(await gr('r1')).toMatchObject({ rule_state: null, has_reply: false });
    expect(await db.one('SELECT count(*)::int AS n FROM page_reviews WHERE page_id=$1', [pageId])).toEqual({ n: 2 });
    const st = await stats.reviewsForPages([{ id: pageId, name: 'Cửa hàng A' }], { from: Date.now() - 86_400_000, to: Date.now() + 1000 } as never);
    expect(st.unsupported).toEqual([]);
    expect(st.sync[0]).toMatchObject({ status: 'ok', allTime: { total: 50, rated: 50 } });
    expect(st.sync[0]!.allTime!.avgRating).toBeCloseTo(4.2, 1);
  });

  it('đánh giá mới sau lần đầu: chưa đọc, chờ nhân viên, chờ luật; đồng bộ lại không nhân đôi', async () => {
    google.reviews = [review('r1', 'FIVE', ago(5))];
    await runSync();
    google.reviews = [review('r3', 'ONE', ago(0.5)), review('r1', 'FIVE', ago(5))];
    const r = await runSync();
    expect(r.fresh).toBe(1);
    expect(await conv('r3')).toMatchObject({ status: 'staff', unread: 1, handoff_note: 'Đánh giá Google mới' });
    expect(await gr('r3')).toMatchObject({ rule_state: 'pending' });
    await runSync();
    expect(await db.one('SELECT count(*)::int AS n FROM messages', [])).toEqual({ n: 2 });
    // Khách sửa đánh giá: tin mới, lại chưa đọc
    google.reviews = [review('r3', 'TWO', ago(0.1), { comment: 'Đã đỡ hơn' })];
    await runSync();
    expect((await conv('r3'))!.unread).toBe(2);
  });

  it('luật tắt (mặc định): bỏ qua, không gọi AI, không gửi', async () => {
    await runSync();
    google.reviews = [review('r4', 'FIVE', ago(0.2))];
    await runSync();
    let aiCalls = 0;
    const out = await rules.runGoogleReviewRules({ draftAi: async () => { aiCalls++; throw new Error('không được gọi'); }, alert: async () => true });
    expect(out).toEqual({ done: 0, skipped: 1, failed: 0 });
    expect(aiCalls).toBe(0);
    expect(google.puts).toEqual([]);
    expect(await gr('r4')).toMatchObject({ rule_state: 'skipped', rule_action: 'none' });
  });

  it('bật tự gửi: 5 sao AI soạn và đăng lên Google, đóng hội thoại; lần đồng bộ sau không nhân đôi câu trả lời. 1 sao báo gấp, chỉ soạn nháp', async () => {
    await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1, 'google_review', $2::jsonb)", [pageId, JSON.stringify({ enabled: true, auto_send: true, actions: { s1: 'alert', s2: 'alert', s3: 'draft', s4: 'auto', s5: 'auto' }, tone: 'Xưng shop' })]);
    await runSync();
    google.reviews = [review('r5', 'FIVE', ago(0.3)), review('r6', 'ONE', ago(0.2))];
    await runSync();
    const prompts: string[] = [];
    const alerts: string[] = [];
    const out = await rules.runGoogleReviewRules({
      draftAi: async (input) => {
        prompts.push(input.system);
        return { reply: { reply: '  Cảm ơn bạn   đã ghé shop ' }, usage: { input: 1, output: 1, cacheRead: 0 }, raw: null, model: 'm', provider: { id: 1, name: 'x', kind: 'anthropic', model: 'm' }, costVnd: 0, attempts: [] };
      },
      reply: (r) => {
        const fetchBack = globalThis.fetch;
        globalThis.fetch = googleFetch;
        return import('../../src/channels/google/reply.js').then((m) => m.googleReviewReply(r)).finally(() => { globalThis.fetch = fetchBack; });
      },
      alert: async (t) => (alerts.push(t), true),
    });
    expect(out).toEqual({ done: 2, skipped: 0, failed: 0 });
    expect(prompts[0]).toContain('Xưng shop');
    expect(google.puts).toEqual([{ url: `/v4/${ACC}/reviews/r5/reply`, body: { comment: 'Cảm ơn bạn đã ghé shop' } }]);
    expect(await conv('r5')).toMatchObject({ status: 'closed' });
    expect(await gr('r5')).toMatchObject({ rule_state: 'done', rule_action: 'auto', has_reply: true });
    expect(await gr('r6')).toMatchObject({ rule_state: 'done', rule_action: 'alert', ai_draft: 'Cảm ơn bạn đã ghé shop' });
    expect(alerts[0]).toContain('1 sao');
    expect(alerts[0]).toMatch(/\/admin\/p\/\d+\?c=\d+/);
    const notice = await db.one<{ note: string }>('SELECT note FROM conversation_notices WHERE conversation_id=$1', [(await conv('r6'))!.id]);
    expect(notice!.note).toContain('người phụ trách');
    // Google trả lại câu trả lời ở lần đồng bộ sau: không thêm tin thứ hai
    google.reviews = [review('r5', 'FIVE', ago(0.3), { reviewReply: { comment: 'Cảm ơn bạn đã ghé shop', updateTime: ago(0.1) } })];
    await runSync();
    const c5 = (await conv('r5'))!;
    expect(await db.query('SELECT sender, send_status FROM messages WHERE conversation_id=$1 ORDER BY at', [c5.id])).toEqual([
      { sender: 'customer', send_status: null }, { sender: 'bot', send_status: 'sent' },
    ]);
  });

  it('nhân viên gửi từ hộp thư: đăng lên Google, lỗi quyền báo rõ; trả lời thẳng trên Google thì hội thoại chưa ai nhận được đóng', async () => {
    await runSync();
    google.reviews = [review('r7', 'THREE', ago(0.2))];
    await runSync();
    const fetchBack = globalThis.fetch;
    globalThis.fetch = googleFetch;
    try {
      const ok = await send.sendToChannel({ channel: 'google', platform: 'google', account: ACC, conversationExternalId: 'r7', replyToMessageId: null, text: 'Cảm ơn góp ý', idempotencyKey: 'k1', sentBy: 'staff' });
      expect(ok).toMatchObject({ ok: true });
      expect(await gr('r7')).toMatchObject({ has_reply: true });
      google.putStatus = 403;
      const bad = await send.sendToChannel({ channel: 'google', platform: 'google', account: ACC, conversationExternalId: 'r7', replyToMessageId: null, text: 'x', idempotencyKey: 'k2', sentBy: 'staff' });
      expect(bad).toMatchObject({ ok: false, error: 'google_permission', unknownOutcome: false });
      expect(send.sendErrorNote('google_permission')).toContain('không có quyền');
      const sticker = await send.sendToChannel({ channel: 'google', platform: 'google', account: ACC, conversationExternalId: 'r7', replyToMessageId: null, text: 'x', idempotencyKey: 'k3', sentBy: 'staff', stickerId: '1' });
      expect(sticker).toMatchObject({ ok: false });
    } finally {
      globalThis.fetch = fetchBack;
    }
    google.reviews = [review('r8', 'FOUR', ago(0.2))];
    await runSync();
    google.reviews = [review('r8', 'FOUR', ago(0.2), { reviewReply: { comment: 'Chủ trả lời trên Google', updateTime: ago(0.05) } })];
    await runSync();
    expect(await conv('r8')).toMatchObject({ status: 'closed' });
  });

  it('gian chưa có quyền Google: ghi trạng thái, không ném lỗi', async () => {
    await logins.deleteLocationLogin(ACC);
    expect(await runSync()).toMatchObject({ status: 'no_token' });
    expect(await db.one('SELECT status FROM page_review_sync WHERE page_id=$1', [pageId])).toEqual({ status: 'no_token' });
  });

  it('thẻ đánh giá trong khung chat: theo phạm vi gian; AI soạn lỗi thì 502, không lưu nháp', async () => {
    google.reviews = [review('r9', 'FOUR', ago(1))];
    await runSync();
    const c = (await conv('r9'))!;
    const uid = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('nv','NV','agent') RETURNING id"))!.id;
    const appFor = (codes: string[]) => {
      const user: AuthUser = { id: uid, username: 'nv', display_name: 'NV', role: 'agent', scopes: [{ role: 'agent', all: false, codes }] };
      const app = new Hono<AppEnv>();
      app.onError((e, cx) => (e instanceof HttpError ? cx.json({ error: e.message }, e.status) : cx.json({ error: e.message }, 500)));
      app.use('*', async (cx, next) => (cx.set('user', user), next()));
      app.route('/inbox', inboxRoutes.googleReviewInboxRoutes);
      return app;
    };
    const res = await appFor(['GG·A']).request(`/inbox/conversations/${c.id}/google-review`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ stars: 4, has_reply: false, ai_draft: null });
    expect((await appFor(['KHAC']).request(`/inbox/conversations/${c.id}/google-review`)).status).toBe(404);
    // Chưa có AI nào trong DB: báo lỗi rõ, không lưu nháp
    const d = await appFor(['GG·A']).request(`/inbox/conversations/${c.id}/google-review/draft`, { method: 'POST' });
    expect(d.status).toBe(502);
    expect(await gr('r9')).toMatchObject({ ai_draft: null });
  });

  it('nối Google: nút nối đặt cookie state rồi chuyển sang Google; callback đúng state lưu mã đã mã hoá; sai state hay không phải Quản trị thì từ chối', async () => {
    const adminId = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('qt','QT','admin') RETURNING id"))!.id;
    const admin: AuthUser = { id: adminId, username: 'qt', display_name: 'QT', role: 'admin', scopes: [{ role: 'admin', all: true, codes: [] }] };
    const app = new Hono<AppEnv>();
    app.onError((e, cx) => (e instanceof HttpError ? cx.json({ error: e.message }, e.status) : cx.json({ error: e.message }, 500)));
    app.route('/api/channels/google/callback', channel.googleCallbackRoutes);
    const authed = new Hono<AppEnv>();
    authed.use('*', async (cx, next) => (cx.set('user', admin), next()));
    authed.route('/', channel.googleChannelRoutes);
    app.route('/api/channels/google', authed);
    const start = await app.request('/api/channels/google/connect');
    expect(start.status).toBe(302);
    const to = new URL(start.headers.get('location')!);
    expect(to.hostname).toBe('accounts.google.com');
    const state = to.searchParams.get('state')!;
    const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
    // Sai state
    const bad = await app.request(`/api/channels/google/callback?state=khac&code=c`, { headers: { cookie } });
    expect(bad.headers.get('location')).toBe('/admin/connect?google=het_han');
    const idt = `h.${Buffer.from(JSON.stringify({ sub: '7777', email: 'moi@cuahang.vn' })).toString('base64url')}.s`;
    const fetchBack = globalThis.fetch;
    globalThis.fetch = (async () => jres(200, { access_token: 'at-x', refresh_token: 'rt-moi', expires_in: 3600, scope: 'openid https://www.googleapis.com/auth/business.manage', id_token: idt })) as typeof fetch;
    try {
      const ok = await app.request(`/api/channels/google/callback?state=${state}&code=c`, { headers: { cookie } });
      expect(ok.headers.get('location')).toBe('/admin/connect?google=ok&cap_nhat=0');
    } finally {
      globalThis.fetch = fetchBack;
    }
    const row = await db.one<{ token_enc: string; info: Record<string, unknown> }>("SELECT token_enc, info FROM channel_credentials WHERE kind='google' AND account_id='user:7777'");
    expect(row!.token_enc).not.toContain('rt-moi');
    expect(row!.info).toMatchObject({ sub: '7777', email: 'moi@cuahang.vn' });
    expect(await logins.loginRefreshToken('7777')).toBe('rt-moi');
    // Tài khoản không còn là Quản trị: callback từ chối
    const start2 = await app.request('/api/channels/google/connect');
    const state2 = new URL(start2.headers.get('location')!).searchParams.get('state')!;
    const cookie2 = start2.headers.get('set-cookie')!.split(';')[0]!;
    await db.query("UPDATE users SET role='agent' WHERE id=$1", [adminId]);
    const denied = await app.request(`/api/channels/google/callback?state=${state2}&code=c`, { headers: { cookie: cookie2 } });
    expect(denied.headers.get('location')).toBe('/admin/connect?google=khong_co_quyen');
  });

  const AUTO = { enabled: true, auto_send: true, actions: { s1: 'alert', s2: 'alert', s3: 'draft', s4: 'auto', s5: 'auto' }, tone: '' };
  const aiSays = (text: string, onCall?: () => Promise<void>) => async () => {
    await onCall?.();
    return { reply: { reply: text }, usage: { input: 1, output: 1, cacheRead: 0 }, raw: null, model: 'm', provider: { id: 1, name: 'x', kind: 'anthropic' as const, model: 'm' }, costVnd: 0, attempts: [] };
  };
  const replyViaFake: NonNullable<Parameters<typeof rules.runGoogleReviewRules>[0]>['reply'] = (r) => {
    const fetchBack = globalThis.fetch;
    globalThis.fetch = googleFetch;
    return import('../../src/channels/google/reply.js').then((m) => m.googleReviewReply(r)).finally(() => { globalThis.fetch = fetchBack; });
  };
  const withNewReview = async (id: string, stars = 'FIVE') => {
    await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1, 'google_review', $2::jsonb) ON CONFLICT (page_id, key) DO UPDATE SET value=EXCLUDED.value", [pageId, JSON.stringify(AUTO)]);
    await runSync();
    google.reviews = [review(id, stars, ago(0.2))];
    await runSync();
    expect(await gr(id)).toMatchObject({ rule_state: 'pending' });
  };

  it('gian đang được tiến trình khác đồng bộ (giữ khoá) thì bỏ qua, không gọi Google; nhả khoá thì đồng bộ được', async () => {
    const client = await db.db().connect();
    try {
      await client.query('SELECT pg_advisory_lock(1735550326, $1::int)', [pageId]);
      google.reviews = [review('k1', 'FIVE', ago(1))];
      expect(await runSync()).toBeNull();
      expect(await gr('k1')).toBeNull();
      await client.query('SELECT pg_advisory_unlock(1735550326, $1::int)', [pageId]);
    } finally {
      client.release();
    }
    expect(await runSync()).toMatchObject({ status: 'ok', fetched: 1 });
  });

  it('nhập lần đầu lưu dở rồi lỗi: lượt sau vẫn là nhập lần đầu, đánh giá cũ không thành đánh giá mới', async () => {
    google.reviews = [review('h1', 'FIVE', ago(3))];
    await runSync();
    // Giả lập lần nhập đầu chết trước khi ghi mốc "đã nhập xong" (đã lưu một phần)
    await db.query('UPDATE page_review_sync SET initial_done_at=NULL WHERE page_id=$1', [pageId]);
    google.reviews = [review('h2', 'ONE', ago(2)), review('h1', 'FIVE', ago(3))];
    const r = (await runSync())!;
    expect(r.fresh).toBe(0);
    expect(await conv('h2')).toMatchObject({ unread: 0 });
    expect(await gr('h2')).toMatchObject({ rule_state: null });
    expect(await db.one('SELECT initial_done_at IS NOT NULL AS done FROM page_review_sync WHERE page_id=$1', [pageId])).toEqual({ done: true });
    // Sau khi đã nhập xong: đánh giá mới mới là mới
    google.reviews = [review('h3', 'TWO', ago(0.1))];
    expect((await runSync())!.fresh).toBe(1);
  });

  it('đồng bộ đọc danh sách cũ không đặt lại "đã trả lời" về chưa (câu nhân viên vừa gửi từ botHub)', async () => {
    await runSync();
    google.reviews = [review('s1', 'FOUR', ago(0.2))];
    await runSync();
    await db.query('UPDATE google_reviews SET has_reply=true, reply_at=now() WHERE page_id=$1 AND review_id=$2', [pageId, 's1']);
    await runSync();
    expect(await gr('s1')).toMatchObject({ has_reply: true });
  });

  it('nhân viên trả lời trong lúc AI đang soạn: không tự gửi, không thay câu của nhân viên', async () => {
    await withNewReview('a1');
    const c = (await conv('a1'))!;
    const out = await rules.runGoogleReviewRules({
      draftAi: aiSays('Cảm ơn bạn đã ghé', async () => {
        await db.query("INSERT INTO messages (conversation_id, sender, text, send_status, idempotency_key, at) VALUES ($1,'staff','Nhân viên trả lời','sent','nv-1',now())", [c.id]);
      }),
      reply: replyViaFake,
    });
    expect(out).toEqual({ done: 0, skipped: 1, failed: 0 });
    expect(google.puts).toEqual([]);
    expect(await gr('a1')).toMatchObject({ rule_state: 'skipped', ai_draft: 'Cảm ơn bạn đã ghé' });
  });

  it('hội thoại đã có người nhận: không tự gửi; lượt khác đã giành đánh giá thì không xử lý lại', async () => {
    await withNewReview('a2');
    const uid = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('nv2','NV2','agent') RETURNING id"))!.id;
    await db.query('UPDATE conversations SET assignee_user_id=$2 WHERE id=$1', [(await conv('a2'))!.id, uid]);
    await rules.runGoogleReviewRules({ draftAi: aiSays('Cảm ơn bạn'), reply: replyViaFake });
    expect(google.puts).toEqual([]);
    expect(await gr('a2')).toMatchObject({ rule_state: 'skipped' });
    // Dòng đang 'running' của lượt khác (chưa quá hạn): lượt này không đụng tới
    google.reviews = [review('a3', 'FIVE', ago(0.1))];
    await runSync();
    await db.query("UPDATE google_reviews SET rule_state='running', updated_at=now() WHERE page_id=$1 AND review_id='a3'", [pageId]);
    let calls = 0;
    await rules.runGoogleReviewRules({ draftAi: aiSays('x', async () => { calls++; }), reply: replyViaFake });
    expect(calls).toBe(0);
    expect(await gr('a3')).toMatchObject({ rule_state: 'running' });
    // Quá hạn (worker chết giữa lượt): trả về hàng chờ và xử lý tiếp
    await db.query("UPDATE google_reviews SET updated_at=now() - interval '1 hour' WHERE page_id=$1 AND review_id='a3'", [pageId]);
    await rules.runGoogleReviewRules({ draftAi: aiSays('Cảm ơn bạn'), reply: replyViaFake });
    expect(await gr('a3')).toMatchObject({ rule_state: 'done', rule_action: 'auto' });
  });

  it('AI viết link hay số điện thoại: không tự đăng, giữ làm nháp chờ nhân viên duyệt', async () => {
    await withNewReview('b1');
    const out = await rules.runGoogleReviewRules({ draftAi: aiSays('Cảm ơn bạn, gọi 0912 345 678 nhé'), reply: replyViaFake });
    expect(out).toEqual({ done: 1, skipped: 0, failed: 0 });
    expect(google.puts).toEqual([]);
    expect(await gr('b1')).toMatchObject({ rule_state: 'done', rule_action: 'draft', ai_draft: 'Cảm ơn bạn, gọi 0912 345 678 nhé' });
    expect(await conv('b1')).toMatchObject({ status: 'staff' });
  });

  it('tin tự gửi của lượt trước kẹt ở "sending" quá hạn: đánh dấu không rõ, cắm cờ kiểm, không đăng lại; đã gửi xong thì coi là xong', async () => {
    await withNewReview('c1');
    const c = (await conv('c1'))!;
    await db.query("INSERT INTO messages (conversation_id, sender, text, send_status, idempotency_key, at, created_at) VALUES ($1,'bot','Cũ','sending',$2,now(),now() - interval '1 hour')", [c.id, `google-auto:${pageId}:c1`]);
    const out = await rules.runGoogleReviewRules({ draftAi: aiSays('Cảm ơn bạn'), reply: replyViaFake });
    expect(out).toEqual({ done: 0, skipped: 0, failed: 1 });
    expect(google.puts).toEqual([]);
    expect(await db.one('SELECT send_status FROM messages WHERE idempotency_key=$1', [`google-auto:${pageId}:c1`])).toEqual({ send_status: 'unknown' });
    expect(await gr('c1')).toMatchObject({ rule_state: 'failed' });
    // Lượt trước đã gửi xong
    google.reviews = [review('c2', 'FIVE', ago(0.05))];
    await runSync();
    await db.query("INSERT INTO messages (conversation_id, sender, text, send_status, idempotency_key, at) VALUES ($1,'bot','Cũ','sent',$2,now())", [(await conv('c2'))!.id, `google-auto:${pageId}:c2`]);
    await rules.runGoogleReviewRules({ draftAi: aiSays('Cảm ơn bạn'), reply: replyViaFake });
    expect(google.puts).toEqual([]);
    expect(await gr('c2')).toMatchObject({ rule_state: 'done' });
  });

  it('lỗi lạ khi đang tự gửi: tin đánh dấu không rõ và cắm cờ kiểm, đánh giá không kẹt ở running', async () => {
    await withNewReview('d1');
    const out = await rules.runGoogleReviewRules({ draftAi: aiSays('Cảm ơn bạn'), reply: async () => { throw new Error('nổ'); } });
    expect(out).toEqual({ done: 0, skipped: 0, failed: 1 });
    expect(await db.one('SELECT send_status FROM messages WHERE idempotency_key=$1', [`google-auto:${pageId}:d1`])).toEqual({ send_status: 'unknown' });
    expect(await gr('d1')).toMatchObject({ rule_state: 'failed' });
  });

  it('không đổi được mã truy cập (máy chủ token Google lỗi): báo chưa đăng, không phải "không rõ"', async () => {
    const down = (async (url: URL | string) => (new URL(String(url)).hostname === 'oauth2.googleapis.com' ? jres(503, { error: 'backend_error' }) : jres(200, {}))) as typeof fetch;
    const r = await (await import('../../src/channels/google/reply.js')).googleReviewReply({ account: ACC, reviewId: 'x', text: 'Cảm ơn' }, { fetchFn: down });
    expect(r).toMatchObject({ ok: false, error: 'google_unreachable', unknownOutcome: false });
  });

  it('thêm gian trùng với gian đã có: không để lại dòng mã mồ côi', async () => {
    const adminId = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('qt2','QT','admin') RETURNING id"))!.id;
    const admin: AuthUser = { id: adminId, username: 'qt2', display_name: 'QT', role: 'admin', scopes: [{ role: 'admin', all: true, codes: [] }] };
    const app = new Hono<AppEnv>();
    app.onError((e, cx) => (e instanceof HttpError ? cx.json({ error: e.message }, e.status) : cx.json({ error: e.message }, 500)));
    app.use('*', async (cx, next) => (cx.set('user', admin), next()));
    app.route('/', channel.googleChannelRoutes);
    // Cùng mã địa điểm 333 nhưng dưới một tài khoản khác: trùng pancake_page_id
    await db.query("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id) VALUES ('google:333','Cũ','google','google','accounts/999/locations/333')");
    const fetchBack = globalThis.fetch;
    globalThis.fetch = (async (url: URL | string) => (new URL(String(url)).hostname === 'oauth2.googleapis.com' ? jres(200, { access_token: 'at', expires_in: 3600 }) : jres(200, { name: 'locations/333', title: 'Mới' }))) as typeof fetch;
    try {
      const res = await app.request('/pages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ external_id: 'accounts/111/locations/333', sub: '9001' }) });
      expect(res.status).toBe(409);
    } finally {
      globalThis.fetch = fetchBack;
    }
    expect(await db.one("SELECT count(*)::int AS n FROM channel_credentials WHERE kind='google' AND account_id='accounts/111/locations/333'")).toEqual({ n: 0 });
  });

  it('bảng gian Google: chỉ Quản trị; tự trả lời nối với "Cho tự gửi", tắt thì luật không tự đăng; đăng bài mặc định tắt; gỡ gian dừng đồng bộ và thêm lại được', async () => {
    const mk = async (role: 'admin' | 'agent', name: string) => {
      const id = (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$1,$2) RETURNING id', [name, role]))!.id;
      const user: AuthUser = { id, username: name, display_name: name, role, scopes: [{ role, all: role === 'admin', codes: [] }] };
      const app = new Hono<AppEnv>();
      app.onError((e, cx) => (e instanceof HttpError ? cx.json({ error: e.message }, e.status) : cx.json({ error: e.message }, 500)));
      app.use('*', async (cx, next) => (cx.set('user', user), next()));
      app.route('/', channel.googleChannelRoutes);
      return app;
    };
    const admin = await mk('admin', 'qt5');
    const agent = await mk('agent', 'nv5');
    const put = (b: unknown) => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    // Nhân viên không xem, không đổi được
    expect((await agent.request('/pages')).status).toBe(403);
    expect((await agent.request(`/pages/${pageId}/permissions`, put({ auto_reply: true }))).status).toBe(403);
    // Mặc định: tắt cả hai; số đã nhập so với tổng trên Google, hạn giữ dữ liệu
    google.reviews = [review('p1', 'FIVE', ago(5)), review('p2', 'TWO', ago(4))];
    await runSync();
    const list = await (await admin.request('/pages')).json() as { pages: Record<string, unknown>[]; retention_days: number };
    expect(list.retention_days).toBe(90);
    expect(list.pages).toHaveLength(1);
    expect(list.pages[0]).toMatchObject({ id: pageId, auto_reply: false, review_enabled: false, auto_post: false, imported: 2, unreplied: 2, google_total: 50, email: 'chu@cuahang.vn', has_token: true, auto_stars: [4, 5] });
    expect(JSON.stringify(list)).not.toContain('rt-1');
    expect((await admin.request(`/pages/${pageId}/permissions`, put({}))).status).toBe(400);
    // Bật tự trả lời = bật xử lý đánh giá và "Cho tự gửi", giữ luật số sao; ghi lịch sử cài đặt
    const on = await (await admin.request(`/pages/${pageId}/permissions`, put({ auto_reply: true }))).json() as { changed: boolean; page: Record<string, unknown> };
    expect(on).toMatchObject({ changed: true, page: { auto_reply: true, review_enabled: true } });
    const settings = await import('../../src/inbox/google-review-settings.js');
    expect(await settings.pageGoogleReviewSettings(pageId)).toMatchObject({ enabled: true, auto_send: true, actions: { s5: 'auto', s1: 'alert' } });
    expect(await db.one("SELECT count(*)::int AS n FROM audit_log WHERE action='PK_SETTING_UPDATE' AND entity='pk_setting:general'")).toEqual({ n: 1 });
    // Bật lại khi đang bật: không ghi gì thêm
    expect(await (await admin.request(`/pages/${pageId}/permissions`, put({ auto_reply: true }))).json()).toMatchObject({ changed: false });
    // Tắt: chỉ bỏ "Cho tự gửi"; đánh giá 5 sao mới chỉ được soạn nháp, không đăng lên Google
    await admin.request(`/pages/${pageId}/permissions`, put({ auto_reply: false }));
    expect(await settings.pageGoogleReviewSettings(pageId)).toMatchObject({ enabled: true, auto_send: false });
    google.reviews = [review('p3', 'FIVE', ago(0.2))];
    await runSync();
    const out = await rules.runGoogleReviewRules({
      draftAi: async () => ({ reply: { reply: 'Cảm ơn bạn' }, usage: { input: 1, output: 1, cacheRead: 0 }, raw: null, model: 'm', provider: { id: 1, name: 'x', kind: 'anthropic', model: 'm' }, costVnd: 0, attempts: [] }),
      reply: async () => { throw new Error('không được đăng'); },
      alert: async () => true,
    });
    expect(out.failed).toBe(0);
    expect(google.puts).toEqual([]);
    expect(await gr('p3')).toMatchObject({ rule_action: 'draft', has_reply: false });
    // Đăng bài: mặc định tắt, bật/tắt được, đường đăng bài sau này đọc cờ này
    const perms = await import('../../src/inbox/google-page-permissions.js');
    expect(await perms.pageGoogleAutoPost(pageId)).toBe(false);
    await admin.request(`/pages/${pageId}/permissions`, put({ auto_post: true }));
    expect(await perms.pageGoogleAutoPost(pageId)).toBe(true);
    // Gỡ gian (đường gỡ gian dùng chung): xoá gian, đánh giá và bản sao mã; đồng bộ không còn gian nào; tài khoản Google vẫn giữ để thêm lại
    const pagesApi = await import('../../src/server/api/pages.js');
    const pagesApp = new Hono<AppEnv>();
    pagesApp.onError((e, cx) => (e instanceof HttpError ? cx.json({ error: e.message }, e.status) : cx.json({ error: e.message }, 500)));
    const adminUser = (await db.one<{ id: number }>("SELECT id FROM users WHERE username='qt5'"))!;
    pagesApp.use('*', async (cx, next) => (cx.set('user', { id: adminUser.id, username: 'qt5', display_name: 'qt5', role: 'admin', scopes: [{ role: 'admin', all: true, codes: [] }] }), next()));
    pagesApp.route('/', pagesApi.pageRoutes);
    expect((await pagesApp.request(`/${pageId}`, { method: 'DELETE' })).status).toBe(200);
    expect(await db.one('SELECT count(*)::int AS n FROM google_reviews WHERE page_id=$1', [pageId])).toEqual({ n: 0 });
    expect(await db.one("SELECT count(*)::int AS n FROM channel_credentials WHERE kind='google' AND account_id=$1", [ACC])).toEqual({ n: 0 });
    expect(await sync.syncGoogleReviews({ minGapMs: 0, deps: { fetchFn: googleFetch } })).toEqual([]);
    expect(await logins.loginRefreshToken('9001')).toBe('rt-1');
    expect((await (await admin.request('/pages')).json() as { pages: unknown[] }).pages).toEqual([]);
  });

  it('cấu hình OAuth trên giao diện: chỉ Quản trị; lưu mã hoá, không bao giờ trả secret; ưu tiên hơn .env và dùng ngay; xoá thì về .env', async () => {
    const mk = async (role: 'admin' | 'agent', name: string) => {
      const id = (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$1,$2) RETURNING id', [name, role]))!.id;
      const user: AuthUser = { id, username: name, display_name: name, role, scopes: [{ role, all: role === 'admin', codes: [] }] };
      const app = new Hono<AppEnv>();
      app.onError((e, cx) => (e instanceof HttpError ? cx.json({ error: e.message }, e.status) : cx.json({ error: e.message }, 500)));
      app.use('*', async (cx, next) => (cx.set('user', user), next()));
      app.route('/', channel.googleChannelRoutes);
      return app;
    };
    const admin = await mk('admin', 'qt3');
    const agent = await mk('agent', 'nv3');
    const SECRET = 'GOCSPX-bimat-ui-0123456789';
    const body = (b: unknown) => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    // Mặc định: dùng .env của test
    const before = await (await admin.request('/oauth-config')).json();
    expect(before).toMatchObject({ configured: true, source: 'env', env_configured: true });
    // Nhân viên không đọc, không sửa được
    expect((await agent.request('/oauth-config')).status).toBe(403);
    expect((await agent.request('/oauth-config', body({ client_id: '123456789-abc.apps.googleusercontent.com', client_secret: SECRET }))).status).toBe(403);
    // Sai dạng
    expect((await admin.request('/oauth-config', body({ client_id: 'khong-dung', client_secret: SECRET }))).status).toBe(400);
    expect((await admin.request('/oauth-config', body({ client_id: '123456789-abc.apps.googleusercontent.com', client_secret: '' }))).status).toBe(400);
    // Lưu
    const saved = await admin.request('/oauth-config', body({ client_id: '123456789-abc.apps.googleusercontent.com', client_secret: SECRET }));
    expect(saved.status).toBe(200);
    const savedText = await saved.text();
    expect(savedText).not.toContain(SECRET);
    expect(JSON.parse(savedText)).toMatchObject({ configured: true, source: 'ui', client_id: '123456….apps.googleusercontent.com', saved_by: 'qt3' });
    const read = await (await admin.request('/oauth-config')).text();
    expect(read).not.toContain(SECRET);
    expect(read).not.toContain('123456789-abc');
    const row = await db.one<{ value: unknown }>("SELECT value FROM settings WHERE key='google_oauth_client'");
    expect(JSON.stringify(row!.value)).not.toContain(SECRET);
    const auditRows = await db.query<{ after: unknown }>("SELECT after FROM audit_log WHERE action='GOOGLE_OAUTH_CONFIG_SAVE'");
    expect(auditRows).toHaveLength(1);
    expect(JSON.stringify(auditRows[0])).not.toContain(SECRET);
    // Dùng ngay (không khởi động lại): lần đổi mã truy cập sau gửi client của giao diện
    const oauth = await import('../../src/channels/google/oauth.js');
    expect(await oauth.googleClient()).toEqual({ id: '123456789-abc.apps.googleusercontent.com', secret: SECRET });
    const sent: string[] = [];
    await oauth.googleAccessToken('rt-cfg', (async (_u: URL | string, init: RequestInit = {}) => (sent.push(String(init.body)), jres(200, { access_token: 'at', expires_in: 3600 }))) as typeof fetch);
    expect(sent[0]).toContain('client_id=123456789-abc.apps.googleusercontent.com');
    // Xoá: về .env
    const del = await (await admin.request('/oauth-config', { method: 'DELETE' })).json();
    expect(del).toMatchObject({ configured: true, source: 'env' });
    expect((await oauth.googleClient())!.id).not.toBe('123456789-abc.apps.googleusercontent.com');
  });
  // ---- Theo dõi đánh giá ở mức báo gấp: nhắc, quá hạn, khách hạ sao, mất đồng bộ ----
  const track = (reviewId: string) => db.one<{ bad: boolean; lowered_from: number | null; alerted: boolean; reminded: boolean; escalated: boolean }>(
    'SELECT bad_since IS NOT NULL AS bad, lowered_from, bad_alerted_at IS NOT NULL AS alerted, remind_at IS NOT NULL AS reminded, escalated_at IS NOT NULL AS escalated FROM google_reviews WHERE page_id=$1 AND review_id=$2',
    [pageId, reviewId],
  );
  // Cài đặt lưu từ trước khi có người nhận và số giờ: phải chạy với mặc định (nhắc 2 giờ, quá hạn 24 giờ)
  const urgentOn = () => db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1, 'google_review', $2::jsonb)", [pageId, JSON.stringify({ enabled: true, auto_send: false, actions: { s1: 'alert', s2: 'alert', s3: 'alert', s4: 'draft', s5: 'draft' }, tone: '' })]);
  const age = (reviewId: string, hours: number) => db.query('UPDATE google_reviews SET bad_since = now() - make_interval(hours => $3::int) WHERE page_id=$1 AND review_id=$2', [pageId, reviewId, hours]);
  const runRules = (got: string[], lark = true) => rules.runGoogleReviewRules({
    draftAi: async () => ({ reply: { reply: 'Shop xin lỗi bạn' }, usage: { input: 1, output: 1, cacheRead: 0 }, raw: null, model: 'm', provider: { id: 1, name: 'x', kind: 'anthropic', model: 'm' }, costVnd: 0, attempts: [] }),
    alert: async (text) => (got.push(text), lark),
  });
  const DAY = new Date('2026-12-10T03:00:00Z'); // 10:00 giờ Việt Nam
  const NIGHT = new Date('2026-12-10T16:30:00Z'); // 23:30 giờ Việt Nam

  it('đánh giá 1 sao mới: nhắc một lần sau 2 giờ chưa ai nhận (chỉ trong giờ), báo quá hạn sau 24 giờ chưa trả lời; gửi lỗi thì lượt sau gửi lại', async () => {
    await urgentOn();
    await runSync();
    google.reviews = [review('b1', 'ONE', ago(0.2))];
    await runSync();
    const first: string[] = [];
    await runRules(first);
    expect(first[0]).toContain('1 sao mới');
    expect(await track('b1')).toEqual({ bad: true, lowered_from: null, alerted: true, reminded: false, escalated: false });
    const sent: [string, string][] = [];
    const send = async (text: string, kind: string) => (sent.push([kind, text]), true);
    expect(await alerts.runGoogleReviewAlerts({ send, now: DAY })).toEqual({ sent: 0, failed: 0 });
    await age('b1', 3);
    expect(await alerts.runGoogleReviewAlerts({ send, now: NIGHT })).toEqual({ sent: 0, failed: 0 });
    expect(await alerts.runGoogleReviewAlerts({ send, now: DAY })).toEqual({ sent: 1, failed: 0 });
    expect(sent[0]![0]).toBe('remind');
    expect(sent[0]![1]).toContain('đã 3 giờ chưa ai nhận');
    expect(await alerts.runGoogleReviewAlerts({ send, now: DAY })).toEqual({ sent: 0, failed: 0 });
    await age('b1', 25);
    expect(await alerts.runGoogleReviewAlerts({ send: async () => false, now: DAY })).toEqual({ sent: 0, failed: 1 });
    expect(await track('b1')).toMatchObject({ reminded: true, escalated: false });
    expect(await alerts.runGoogleReviewAlerts({ send, now: DAY })).toEqual({ sent: 1, failed: 0 });
    expect(sent[1]![0]).toBe('escalate');
    expect(sent[1]![1]).toContain('đã 25 giờ chưa có câu trả lời công khai');
    expect(sent[1]![1]).toMatch(/\/admin\/p\/\d+\?c=\d+/);
    expect(await track('b1')).toMatchObject({ reminded: true, escalated: true });
    expect(await alerts.runGoogleReviewAlerts({ send, now: DAY })).toEqual({ sent: 0, failed: 0 });
  });

  it('đã có người nhận thì không nhắc nhưng quá hạn vẫn báo; đã trả lời công khai thì không báo gì; tin đầu chưa tới Lark thì vòng cảnh báo gửi lại', async () => {
    await urgentOn();
    await runSync();
    google.reviews = [review('b2', 'TWO', ago(0.2)), review('b3', 'THREE', ago(0.1))];
    await runSync();
    await runRules([], false);
    expect(await track('b2')).toMatchObject({ bad: true, alerted: false });
    const sent: [string, string][] = [];
    const send = async (text: string, kind: string) => (sent.push([kind, text]), true);
    // Tin báo đầu gửi lại ngay, kể cả ngoài giờ
    expect(await alerts.runGoogleReviewAlerts({ send, now: NIGHT })).toEqual({ sent: 2, failed: 0 });
    expect(sent.map((s) => s[0])).toEqual(['new', 'new']);
    expect(sent.map((s) => s[1]).join('\n')).toContain('3 sao mới');
    const uid = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('ql','Quản lý','agent') RETURNING id"))!.id;
    await db.query('UPDATE conversations SET assignee_user_id=$2 WHERE id=$1', [(await conv('b2'))!.id, uid]);
    await db.query('UPDATE google_reviews SET has_reply=true, reply_at=now() WHERE page_id=$1 AND review_id=$2', [pageId, 'b3']);
    await age('b2', 3);
    await age('b3', 3);
    expect(await alerts.runGoogleReviewAlerts({ send, now: DAY })).toEqual({ sent: 0, failed: 0 });
    await age('b2', 30);
    await age('b3', 30);
    expect(await alerts.runGoogleReviewAlerts({ send, now: DAY })).toEqual({ sent: 1, failed: 0 });
    expect(sent[2]![0]).toBe('escalate');
    expect(sent[2]![1]).toContain('2 sao');
    expect(await track('b3')).toMatchObject({ reminded: false, escalated: false });
  });

  it('khách hạ 5 sao xuống 2 sao: báo "khách hạ" kèm lời mới và nhắc sửa câu trả lời cũ; sửa lên lại thì thôi theo dõi', async () => {
    await urgentOn();
    await runSync();
    google.reviews = [review('c1', 'FIVE', ago(3), { reviewReply: { comment: 'Cảm ơn bạn', updateTime: ago(2) } })];
    await runSync();
    expect((await track('c1'))!.bad).toBe(false);
    google.reviews = [review('c1', 'TWO', ago(0.1), { comment: 'Nhân viên thiếu nhiệt tình', reviewReply: { comment: 'Cảm ơn bạn', updateTime: ago(2) } })];
    await runSync();
    expect(await track('c1')).toEqual({ bad: true, lowered_from: 5, alerted: false, reminded: false, escalated: false });
    const sent: [string, string][] = [];
    expect(await alerts.runGoogleReviewAlerts({ send: async (text, kind) => (sent.push([kind, text]), true), now: NIGHT })).toEqual({ sent: 1, failed: 0 });
    expect(sent[0]![0]).toBe('lowered');
    expect(sent[0]![1]).toContain('từ 5 sao xuống 2 sao');
    expect(sent[0]![1]).toContain('Nhân viên thiếu nhiệt tình');
    expect(sent[0]![1]).toContain('Câu trả lời cũ');
    // Câu trả lời có từ trước lúc hạ sao không tính là đã xử lý: quá hạn vẫn báo
    await age('c1', 26);
    await db.query("UPDATE google_reviews SET reply_at = now() - interval '40 hours' WHERE page_id=$1 AND review_id='c1'", [pageId]);
    expect(await alerts.runGoogleReviewAlerts({ send: async (text, kind) => (sent.push([kind, text]), true), now: DAY })).toEqual({ sent: 1, failed: 0 });
    expect(sent[1]![0]).toBe('escalate');
    google.reviews = [review('c1', 'FIVE', ago(0.01), { comment: 'Đã được hỗ trợ', reviewReply: { comment: 'Cảm ơn bạn', updateTime: ago(2) } })];
    await runSync();
    expect(await track('c1')).toEqual({ bad: false, lowered_from: null, alerted: false, reminded: false, escalated: false });
  });

  it('gian không đọc được đánh giá quá 60 phút: báo một tin; đọc lại được thì báo một tin; gian tắt xử lý thì không báo', async () => {
    await runSync();
    const sent: [string, string][] = [];
    const send = async (text: string, kind: string) => (sent.push([kind, text]), true);
    await db.query("UPDATE page_review_sync SET status='no_permission', succeeded_at = now() - interval '90 minutes' WHERE page_id=$1", [pageId]);
    expect(await alerts.runGoogleSyncWatch({ send })).toEqual({ lost: 0, back: 0 });
    await urgentOn();
    await db.query("UPDATE page_review_sync SET succeeded_at = now() - interval '30 minutes' WHERE page_id=$1", [pageId]);
    expect(await alerts.runGoogleSyncWatch({ send })).toEqual({ lost: 0, back: 0 });
    await db.query("UPDATE page_review_sync SET succeeded_at = now() - interval '90 minutes' WHERE page_id=$1", [pageId]);
    expect(await alerts.runGoogleSyncWatch({ send })).toEqual({ lost: 1, back: 0 });
    expect(sent[0]![0]).toBe('sync_lost');
    expect(sent[0]![1]).toContain('đã 1 giờ 30 phút');
    expect(sent[0]![1]).toContain('Google từ chối quyền');
    expect(await alerts.runGoogleSyncWatch({ send })).toEqual({ lost: 0, back: 0 });
    await db.query("UPDATE page_review_sync SET status='ok', succeeded_at = now() WHERE page_id=$1", [pageId]);
    expect(await alerts.runGoogleSyncWatch({ send })).toEqual({ lost: 0, back: 1 });
    expect(sent[1]![1]).toContain('Đã đọc lại được');
    expect(await alerts.runGoogleSyncWatch({ send })).toEqual({ lost: 0, back: 0 });
  });
});
