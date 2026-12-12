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
const LINK = 'https://search.google.com/local/writereview?placeid=ABC123';
const jres = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const google: { reviews: Record<string, unknown>[] } = { reviews: [] };
const googleFetch = (async (url: URL | string) => {
  const u = new URL(String(url));
  if (u.hostname === 'oauth2.googleapis.com') return jres(200, { access_token: 'at', expires_in: 3600 });
  return jres(200, { reviews: google.reviews, totalReviewCount: 10, averageRating: 4.5 });
}) as typeof fetch;
const review = (id: string, who: string, stars: string, comment: string, at: string) => ({ reviewId: id, starRating: stars, comment, createTime: at, updateTime: at, reviewer: { displayName: who } });

let dir: string | null = null;
type Db = typeof import('../../src/db/index.js');
let db: Db;
let ask: typeof import('../../src/inbox/google-review-ask.js');
let kpi: typeof import('../../src/inbox/google-review-kpi.js');
let sync: typeof import('../../src/inbox/google-review-sync.js');
let routes: typeof import('../../src/server/api/pk/google-review-ask.js');
let pageId = 0;
let ids: { thuan: number; chau: number } = { thuan: 0, chau: 0 };

const runSync = () => sync.syncGooglePage({ id: pageId, account: ACC, name: 'Cửa hàng A' }, { fetchFn: googleFetch });
const attr = (reviewId: string) => db.one<{ staff_user_id: number | null; method: string; request_id: number | null }>('SELECT staff_user_id, method, request_id FROM google_review_attributions WHERE page_id=$1 AND review_id=$2', [pageId, reviewId]);
async function mkConv(name: string): Promise<number> {
  // Hội thoại Messenger của một gian khác (không phải gian Google)
  const p = await db.one<{ id: number }>("SELECT id FROM pages WHERE platform='facebook' LIMIT 1");
  return (await db.one<{ id: number }>("INSERT INTO conversations (page_id, external_id, source, customer_name, status) VALUES ($1,$2,'inbox',$3,'staff') RETURNING id", [p!.id, `c-${name}-${Math.random()}`, name]))!.id;
}
const day = (d: Date) => new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);

describe.skipIf(!bin)('xin đánh giá Google: ghi lượt xin, ghép đánh giá, điểm riêng (Postgres thật)', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgask-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    await (await import('../../src/db/migrate.js')).migrate();
    ask = await import('../../src/inbox/google-review-ask.js');
    kpi = await import('../../src/inbox/google-review-kpi.js');
    sync = await import('../../src/inbox/google-review-sync.js');
    routes = await import('../../src/server/api/pk/google-review-ask.js');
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
    await db.query('TRUNCATE users, pages, conversations, messages, audit_log, channel_credentials, page_settings, page_reviews, page_review_sync, google_store_locations, settings RESTART IDENTITY CASCADE');
    google.reviews = [];
    const logins = await import('../../src/channels/google/logins.js');
    (await import('../../src/channels/google/oauth.js')).resetGoogleTokenCache();
    await logins.saveGoogleLogin({ sub: '9001', email: 'chu@cuahang.vn', name: 'Chủ' }, 'rt-1');
    await logins.bindLocationLogin(ACC, '9001', { title: 'Cửa hàng A', new_review_uri: LINK });
    pageId = (await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code) VALUES ('google:222','Cửa hàng A','google','google',$1,'GG·A') RETURNING id", [ACC]))!.id;
    await db.query("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, code) VALUES ('fb1','Fanpage','facebook','meta','FB1')");
    // Hai nhân viên: Thuận có hai kho, kho chính 10; Châu chỉ có kho 10 duy nhất. Kho 10 nối với cửa hàng A; kho 11 chưa nối
    ids = {
      thuan: (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role, sapo_default_location_id) VALUES ('thuan','Nguyễn Văn Thuận','agent',10) RETURNING id"))!.id,
      chau: (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('chau','Lê Minh Châu','agent') RETURNING id"))!.id,
    };
    await db.query('INSERT INTO user_sapo_locations (user_id, location_id) VALUES ($1,10),($1,11),($2,10)', [ids.thuan, ids.chau]);
    await db.query('INSERT INTO google_store_locations (sapo_location_id, page_id) VALUES (10, $1)', [pageId]);
  });

  it('cơ sở của nhân viên là Kho chính nối với cửa hàng Google', async () => {
    expect(await ask.staffStore(ids.thuan)).toMatchObject({ locationId: '10', pageId });
    expect(await ask.staffStore(ids.chau)).toMatchObject({ locationId: '10', pageId });
    await db.query('UPDATE users SET sapo_default_location_id=11 WHERE id=$1', [ids.thuan]);
    expect(await ask.staffStore(ids.thuan)).toMatchObject({ locationId: '11', pageId: null });
    await db.query('UPDATE users SET sapo_default_location_id=NULL WHERE id=$1', [ids.thuan]);
    expect(await ask.staffStore(ids.thuan)).toMatchObject({ locationId: null, pageId: null });
  });

  it('link: nhập tay ưu tiên hơn link Google trả', async () => {
    expect(await ask.storeLink(pageId)).toEqual({ link: LINK, source: 'google' });
    await db.query("UPDATE pages SET review_url_override='https://g.page/r/xyz/review' WHERE id=$1", [pageId]);
    expect(await ask.storeLink(pageId)).toEqual({ link: 'https://g.page/r/xyz/review', source: 'override' });
  });

  it('ghi lượt xin chỉ khi tin có link đánh giá; một hội thoại một lượt mỗi 24 giờ', async () => {
    const conv = await mkConv('Trần Thị Mai');
    expect(await ask.recordAskIfLink({ id: conv, customerName: 'Trần Thị Mai' }, ids.thuan, 'Chào bạn, cảm ơn nhé')).toBeNull();
    expect(await ask.recordAskIfLink({ id: conv, customerName: 'Trần Thị Mai' }, ids.thuan, `Mời bạn đánh giá: ${LINK}`)).not.toBeNull();
    expect(await ask.recordAskIfLink({ id: conv, customerName: 'Trần Thị Mai' }, ids.thuan, `Nhắc lại: ${LINK}`)).toBeNull();
    expect(await db.one('SELECT count(*)::int AS n, max(customer_name) AS c FROM google_review_requests WHERE page_id=$1 AND staff_user_id=$2', [pageId, ids.thuan])).toEqual({ n: 1, c: 'Trần Thị Mai' });
  });

  it('đánh giá mới: ghép theo tên khách, theo lời nhắc tên nhân viên, tên lạ thì bỏ trống; đồng bộ lại không đổi; chỉnh tay được giữ', async () => {
    // Lần nhập đầu (lịch sử) để các đánh giá sau là "mới"
    await runSync();
    const c1 = await mkConv('Nguyễn Thị Lan');
    await ask.recordAskIfLink({ id: c1, customerName: 'Nguyễn Thị Lan' }, ids.thuan, `Đánh giá giúp mình: ${LINK}`);
    await db.query("UPDATE google_review_requests SET sent_at = now() - interval '2 hours'");
    google.reviews = [
      review('rA', 'Nguyen Thi Lan', 'FIVE', 'Cửa hàng ok', ago(0.1)),
      review('rB', 'Phạm Quang Vinh', 'FOUR', 'Em Châu hỗ trợ rất tốt', ago(0.2)),
      review('rC', 'Hoàng Gia Bảo', 'THREE', 'Bình thường', ago(0.3)),
    ];
    await runSync();
    expect(await attr('rA')).toMatchObject({ staff_user_id: ids.thuan, method: 'customer_name' });
    expect((await attr('rA'))!.request_id).not.toBeNull();
    expect(await attr('rB')).toMatchObject({ staff_user_id: ids.chau, method: 'staff_mention', request_id: null });
    expect(await attr('rC')).toBeNull();
    // Lượt xin đã ghép thì không ghép cho đánh giá thứ hai cùng tên
    google.reviews = [review('rD', 'Nguyen Thi Lan', 'FIVE', 'Lần hai', ago(0.05)), ...google.reviews];
    await runSync();
    expect(await attr('rD')).toBeNull();
    // Quản lý chỉnh tay rC cho Châu, rồi đồng bộ lại vẫn giữ
    const setAttr = async (reviewId: string, staffId: number | null) => {
      const app = new Hono<AppEnv>();
      app.use('*', async (c, next) => { c.set('user', { id: 1, role: 'admin', scopes: [{ all: true, role: 'admin', codes: [] }] } as unknown as AuthUser); await next(); });
      app.route('/', routes.pkGoogleReviewRoutes);
      app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status as 400) : c.json({ error: 'x' }, 500)));
      return app.request(`/reviews/${pageId}/${reviewId}/attribution`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ staff_user_id: staffId }) });
    };
    const res = await setAttr('rC', ids.chau);
    expect(res.status).toBe(200);
    expect(await attr('rC')).toMatchObject({ staff_user_id: ids.chau, method: 'manual' });
    await runSync();
    expect(await attr('rC')).toMatchObject({ staff_user_id: ids.chau, method: 'manual' });
    expect((await setAttr('khong-co', ids.chau)).status).toBe(404);
  });

  it('điểm riêng và tổng cửa hàng theo kỳ', async () => {
    await runSync();
    // Thuận xin 5 khách, Châu xin 5 khách (đủ lượt để chấm); lượt xin gửi trước khi đánh giá về
    const nm = ['Trần Thị Mai', 'Lê Quang Huy', 'Phạm Ngọc Anh', 'Võ Thanh Tùng', 'Đỗ Hải Yến'];
    for (const [i, n] of nm.entries()) {
      const a = await mkConv(n);
      await db.query("INSERT INTO google_review_requests (page_id, staff_user_id, conversation_id, customer_name, sent_at) VALUES ($1,$2,$3,$4, now() - interval '3 hours')", [pageId, ids.thuan, a, n]);
      await db.query("INSERT INTO google_review_requests (page_id, staff_user_id, conversation_id, customer_name, sent_at) VALUES ($1,$2,$3,$4, now() - interval '3 hours')", [pageId, ids.chau, a, `Khách Số ${i} Hoàng`]);
    }
    google.reviews = [
      review('k1', 'Tran Thi Mai', 'FIVE', 'Tốt', ago(0.1)),
      review('k2', 'Lê Quang Huy', 'FIVE', 'Tốt', ago(0.1)),
      review('k3', 'Khách Số 0 Hoàng', 'THREE', 'Tạm', ago(0.1)),
      review('k4', 'Ai Do Khong Ro', 'FIVE', 'Tốt', ago(0.1)),
    ];
    await runSync();
    const from = day(new Date(Date.now() - 86_400_000));
    const to = day(new Date(Date.now() + 86_400_000));
    const k = await kpi.loadKpi(from, to);
    const t = k.staff.find((s) => s.user_id === ids.thuan)!;
    const c = k.staff.find((s) => s.user_id === ids.chau)!;
    expect(t).toMatchObject({ asks: 5, reviews: 2, avgStars: 5, rate: 40, score: 100 });
    // Châu: 1 đánh giá 3 sao trên 5 lượt = 20% so với 40% cao nhất; 0,5 × 50 + 50% × 50 = 50 → 25 + 25
    expect(c).toMatchObject({ asks: 5, reviews: 1, avgStars: 3, rate: 20, score: 50 });
    expect(k.stores[0]).toMatchObject({ name: 'Cửa hàng A', asks: 10, reviews: 4, attributed: 3 });
  });
  it('nút xin đánh giá: chữ đã điền link; báo rõ khi thiếu kho chính, chưa nối cửa hàng, chưa có link, hoặc sàn cấm link', async () => {
    const callAs = async (userId: number, convId: number) => {
      const app = new Hono<AppEnv>();
      app.use('*', async (c, next) => { c.set('user', { id: userId, role: 'admin', scopes: [{ all: true, role: 'admin', codes: [] }] } as unknown as AuthUser); await next(); });
      app.route('/', routes.pkGoogleReviewRoutes);
      app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status as 400) : c.json({ error: 'x' }, 500)));
      return (await app.request(`/ask?conversation_id=${convId}`)).json() as Promise<{ ok: boolean; text?: string; message?: string; code?: string }>;
    };
    const conv = await mkConv('Trần Thị Mai');
    const ok = await callAs(ids.chau, conv);
    expect(ok.ok).toBe(true);
    expect(ok.text).toContain(LINK);
    expect(ok.text).toContain('Cửa hàng A');
    expect(ok.text).toMatch(/^Chào chị,/); // đoán theo tên "Mai"
    const ask2 = async (q: string) => {
      const app = new Hono<AppEnv>();
      app.use('*', async (c, next) => { c.set('user', { id: ids.chau, role: 'admin', scopes: [{ all: true, role: 'admin', codes: [] }] } as unknown as AuthUser); await next(); });
      app.route('/', routes.pkGoogleReviewRoutes);
      return (await app.request(`/ask?conversation_id=${conv}${q}`)).json() as Promise<{ text: string }>;
    };
    expect((await ask2('&gender=male')).text).toMatch(/^Chào anh, cảm ơn anh/);
    expect((await db.one<{ g: string }>('SELECT customer_gender AS g FROM conversations WHERE id=$1', [conv]))!.g).toBe('male');
    expect((await ask2('')).text).toMatch(/^Chào anh,/); // đã lưu thì theo đã lưu, không đoán lại
    expect((await ask2('&gender=unknown')).text).toMatch(/^Chào bạn,/);
    await db.query('DELETE FROM user_sapo_locations WHERE user_id=$1', [ids.chau]);
    expect(await callAs(ids.chau, conv)).toMatchObject({ ok: false, code: 'no_main_location', message: expect.stringContaining('Chưa có kho chính') });
    await db.query('INSERT INTO user_sapo_locations (user_id, location_id) VALUES ($1, 11)', [ids.chau]);
    expect(await callAs(ids.chau, conv)).toMatchObject({ ok: false, code: 'no_store' });
    await db.query('INSERT INTO google_store_locations (sapo_location_id, page_id) VALUES (11, $1)', [pageId]);
    await db.query("UPDATE channel_credentials SET info = info - 'new_review_uri' WHERE kind='google' AND account_id=$1", [ACC]);
    expect(await callAs(ids.chau, conv)).toMatchObject({ ok: false, code: 'no_link' });
    await db.query("UPDATE pages SET platform='shopee', channel_kind='shopee' WHERE code='FB1'");
    expect(await callAs(ids.chau, conv)).toMatchObject({ ok: false, code: 'platform' });
  });
  it('cờ trang trung gian: tắt thì chèn link Google, bật thì chèn link /r/<mã> và vẫn ghi lượt xin', async () => {
    const bridge = await import('../../src/inbox/google-review-bridge.js');
    const attach = await import('../../src/inbox/attachments.js');
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => { c.set('user', { id: ids.chau, role: 'admin', scopes: [{ all: true, role: 'admin', codes: [] }] } as unknown as AuthUser); await next(); });
    app.route('/', routes.pkGoogleReviewRoutes);
    app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status as 400) : c.json({ error: 'x' }, 500)));
    const conv = await mkConv('Trần Thị Mai');
    const text = async () => ((await (await app.request(`/ask?conversation_id=${conv}`)).json()) as { text: string }).text;
    expect(await bridge.bridgeEnabled()).toBe(false);
    expect(await text()).toContain(LINK);
    expect((await app.request('/config/bridge', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) })).status).toBe(200);
    const t = await text();
    expect(t).toContain(bridge.bridgeUrl(pageId));
    expect(t).not.toContain(LINK);
    expect(await ask.recordAskIfLink({ id: conv, customerName: 'Trần Thị Mai' }, ids.chau, t)).not.toBeNull();
    // Tên miền riêng: link gửi khách đổi gốc, mã cửa hàng giữ nguyên nên lượt xin vẫn được ghi
    const put = (origin: string) => app.request('/config/bridge-origin', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ origin }) });
    expect((await put('http://review.shop.test')).status).toBe(400);
    expect((await put('https://review.shop.test/duong-dan')).status).toBe(400);
    expect((await put('https://review.shop.test')).status).toBe(200);
    const t2 = await text();
    expect(t2).toContain(`https://review.shop.test/r/${bridge.bridgeSlug(pageId)}`);
    // hội thoại khác: cùng hội thoại xin lại trong 24 giờ chỉ tính một lượt
    const conv2 = await mkConv('Lê Văn Nam');
    expect(await ask.recordAskIfLink({ id: conv2, customerName: 'Lê Văn Nam' }, ids.chau, t2)).not.toBeNull();
    expect((await put('')).status).toBe(200);
    expect(await text()).toContain(bridge.bridgeUrl(pageId));
    // Thương hiệu của trang trung gian: tên, màu, logo; màu sai dạng và tệp không phải ảnh bị từ chối
    const json = (path: string, body: unknown) => app.request(path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await json('/config/brand', { name: 'Shop A', accent: 'red' })).status).toBe(400);
    expect((await json('/config/brand', { name: 'Shop A', accent: '#b40000' })).status).toBe(200);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    expect((await app.request('/config/brand/logo', { method: 'PUT', headers: { 'content-type': 'image/png' }, body: Buffer.from('không phải ảnh') })).status).toBe(400);
    expect((await app.request('/config/brand/logo', { method: 'PUT', headers: { 'content-type': 'image/png' }, body: png })).status).toBe(200);
    const brand = ((await (await app.request('/config')).json()) as { brand: { name: string; accent: string; logo_url: string | null } }).brand;
    expect(brand).toMatchObject({ name: 'Shop A', accent: '#B40000' });
    expect(brand.logo_url).toMatch(/^\/r\/logo\?v=\d+$/);
    const stored = (await bridge.bridgeBrand()).logo!;
    expect((await app.request('/config/brand/logo', { method: 'DELETE' })).status).toBe(200);
    expect(existsSync(attach.storedFullPath(stored.slice('local:'.length)))).toBe(false);
    expect((await bridge.bridgeBrand()).logo).toBeNull();
    await db.query("DELETE FROM settings WHERE key=$1", [bridge.BRIDGE_BRAND_KEY]);
    await db.query("DELETE FROM settings WHERE key=$1", [bridge.BRIDGE_ORIGIN_KEY]);
    await db.query("DELETE FROM settings WHERE key=$1", [bridge.BRIDGE_SETTING_KEY]);
  });
  it('trạng thái xin: đã đánh giá chắc (cả hội thoại khác cùng số điện thoại), trùng tên, đã xin chưa thấy; tính theo từng cửa hàng', async () => {
    await runSync();
    const pageB = (await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code) VALUES ('google:333','Cửa hàng B','google','google','accounts/111/locations/333','GG·B') RETURNING id"))!.id;
    const c1 = await mkConv('Nguyễn Thị Lan');
    const c2 = await mkConv('Lan Nguyen');
    await db.query("UPDATE conversations SET customer_phone='0900000001' WHERE id = ANY($1::bigint[])", [[c1, c2]]);
    await ask.recordAskIfLink({ id: c1, customerName: 'Nguyễn Thị Lan' }, ids.thuan, `Đánh giá: ${LINK}`);
    await db.query("UPDATE google_review_requests SET sent_at = now() - interval '2 hours'");
    // Chưa có đánh giá: chỉ "đã xin"
    expect(await ask.askStatus(c2)).toMatchObject({ reviewed: [], asked: [{ page_id: pageId, staff: 'Nguyễn Văn Thuận' }] });
    google.reviews = [review('s1', 'Nguyen Thi Lan', 'FOUR', 'ok', ago(0.1))];
    await runSync();
    const st = await ask.askStatus(c2);
    expect(st.reviewed).toHaveLength(1);
    expect(st.reviewed[0]).toMatchObject({ page_id: pageId, stars: 4 });
    expect(st.asked).toEqual([]);
    // Cửa hàng B chưa có gì: khách vẫn được xin cho B
    expect(st.reviewed.some((r) => r.page_id === pageB)).toBe(false);
    // Khách khác không có lượt xin nhưng trùng tên người đánh giá: "có thể"
    const c3 = await mkConv('Lan Nguyễn Thị');
    const st3 = await ask.askStatus(c3);
    expect(st3.reviewed).toEqual([]);
    expect(st3.maybe).toHaveLength(1);
    expect(st3.maybe[0]).toMatchObject({ page_id: pageId, stars: 4 });
    // Tên một tiếng thì không đoán
    const c4 = await mkConv('Lan');
    expect((await ask.askStatus(c4)).maybe).toEqual([]);
  });
});
