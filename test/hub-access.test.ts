// Đăng nhập qua vé hub, vai trò và phạm vi theo gian, chặn API theo vai.
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { Hono } from 'hono';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn(), withTx: vi.fn() }));
vi.mock('../src/server/external.js', () => ({
  runDry: vi.fn(),
}));

import { env } from '../src/config.js';
import { getSetting, one, query, setSetting, withTx } from '../src/db/index.js';
import { hashPassword } from '../src/lib/crypto.js';
import { pageScopeSql, roleForPage, roleRank, type UserScope } from '../src/server/access.js';
import { aiProviderRoutes } from '../src/server/api/ai-providers.js';
import { auditRoutes } from '../src/server/api/audit.js';
import { authRoutes, loginLimiter } from '../src/server/api/auth.js';
import { botRoutes } from '../src/server/api/bots.js';
import { channelRoutes } from '../src/server/api/channels.js';
import { kbRoutes } from '../src/server/api/kb.js';
import { pageRoutes } from '../src/server/api/pages.js';
import { settingRoutes } from '../src/server/api/settings.js';
import { tryRoutes } from '../src/server/api/try.js';
import { turnRoutes } from '../src/server/api/turns.js';
import { userRoutes } from '../src/server/api/users.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { hubLoginRoutes } from '../src/server/hub-login.js';
import { highestRole, HubKeyStore, hubKeys, mapTicketScopes, verifyHubTicket, verifyTicket, type TicketPayload } from '../src/server/hub-ticket.js';
import { HttpError } from '../src/server/util.js';

// ---- Vé giả ký bằng khoá thử (cùng định dạng với hub) ----

const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');
const keypair = () => generateKeyPairSync('ed25519');
const main = keypair();
const NOW = Math.floor(Date.now() / 1000);

function makeTicket(priv: KeyObject, over: Partial<TicketPayload> = {}, kid = 'hub-1'): string {
  const payload: TicketPayload = {
    iss: 'hub.example.com', aud: 'bot', sub: '42', name: 'Lan', email: null,
    scopes: [{ role: 'cham_soc_khach', all: false, resources: ['SP·GVN'] }],
    iat: NOW, exp: NOW + 60, jti: randomBytes(12).toString('hex'), ...over,
  };
  const input = `${b64({ alg: 'EdDSA', typ: 'hub-ticket', kid })}.${b64(payload)}`;
  return `${input}.${sign(null, Buffer.from(input), priv).toString('base64url')}`;
}
const jwkOf = (pub: KeyObject, kid = 'hub-1') => ({ ...(pub.export({ format: 'jwk' }) as object), kid });

describe('kiểm vé hub', () => {
  it('vé đúng thì qua', () => {
    const p = verifyTicket(makeTicket(main.privateKey), main.publicKey, 'bot');
    expect(p?.sub).toBe('42');
  });
  it('sai chữ ký thì từ chối', () => {
    expect(verifyTicket(makeTicket(keypair().privateKey), main.publicKey, 'bot')).toBeNull();
  });
  it('vé do hub khác cấp thì từ chối; bản cài chưa khai báo hub thì không nhận vé nào', () => {
    expect(verifyTicket(makeTicket(main.privateKey, { iss: 'hub.khac.example' }), main.publicKey, 'bot')).toBeNull();
    expect(verifyTicket(makeTicket(main.privateKey), main.publicKey, 'bot', NOW, null)).toBeNull();
  });
  it('sai app nhận (aud) thì từ chối', () => {
    expect(verifyTicket(makeTicket(main.privateKey, { aud: 'content' }), main.publicKey, 'bot')).toBeNull();
  });
  it('hết hạn thì từ chối, còn trong 30 giây lệch giờ thì qua', () => {
    expect(verifyTicket(makeTicket(main.privateKey, { iat: NOW - 300, exp: NOW - 120 }), main.publicKey, 'bot')).toBeNull();
    expect(verifyTicket(makeTicket(main.privateKey, { iat: NOW - 90, exp: NOW - 10 }), main.publicKey, 'bot')).not.toBeNull();
  });
  it('vé thiếu trường bắt buộc hoặc không phải chuỗi 3 phần thì từ chối', () => {
    expect(verifyTicket('abc', main.publicKey, 'bot')).toBeNull();
    expect(verifyTicket(makeTicket(main.privateKey, { sub: '' }), main.publicKey, 'bot')).toBeNull();
  });
});

describe('khoá công khai của hub', () => {
  it('kid lạ thì tải lại một lần rồi mới kiểm; không tải lại dồn dập', async () => {
    const rotated = keypair();
    let t = 1_000_000;
    let served = [jwkOf(main.publicKey)];
    const fetchKeys = vi.fn(async () => served);
    const store = new HubKeyStore(fetchKeys, () => t);
    expect(await verifyHubTicket(makeTicket(main.privateKey), store)).not.toBeNull();
    expect(fetchKeys).toHaveBeenCalledTimes(1);

    // Hub đổi khoá (kid mới); vé ký bằng khoá mới
    served = [jwkOf(rotated.publicKey, 'hub-2')];
    const ticket = makeTicket(rotated.privateKey, {}, 'hub-2');
    t += 5_000; // chưa tới 30 giây: không tải lại, vé bị từ chối
    expect(await verifyHubTicket(ticket, store)).toBeNull();
    expect(fetchKeys).toHaveBeenCalledTimes(1);
    t += 40_000;
    expect(await verifyHubTicket(ticket, store)).not.toBeNull();
    expect(fetchKeys).toHaveBeenCalledTimes(2);
  });
  it('cache 1 giờ rồi tải mới; hub không trả được khoá thì báo lỗi, không mở cửa sau', async () => {
    let t = 0;
    const fetchKeys = vi.fn(async () => [jwkOf(main.publicKey)]);
    const store = new HubKeyStore(fetchKeys, () => t);
    await store.current();
    t += 3_000_000;
    await store.current();
    expect(fetchKeys).toHaveBeenCalledTimes(1);
    t += 700_000;
    await store.current();
    expect(fetchKeys).toHaveBeenCalledTimes(2);
    const down = new HubKeyStore(async () => { throw new Error('mạng đứt'); });
    await expect(verifyHubTicket(makeTicket(main.privateKey), down)).rejects.toThrow('Không tải được khoá');
  });
});

describe('đổi vai hub sang vai bot', () => {
  it('chỉ giữ 4 vai bot dùng, bỏ vai khác', () => {
    const s = mapTicketScopes([
      { role: 'cham_soc_khach', all: false, resources: ['SP·A', 'FB·B'] },
      { role: 'truong_nhom_cs', all: false, resources: ['SP·A'] },
      { role: 'quan_ly', all: false, resources: [] },
      { role: 'quan_tri', all: false, resources: [] },
      { role: 'ke_toan', all: true, resources: [] },
    ]);
    expect(s).toEqual([
      { role: 'agent', all: false, codes: ['SP·A', 'FB·B'] },
      { role: 'lead', all: false, codes: ['SP·A'] },
      { role: 'manager', all: true, codes: [] },
      { role: 'admin', all: true, codes: [] },
    ]);
    expect(highestRole(s)).toBe('admin');
  });
  it('vai theo gian mà không có gian nào thì không dùng được; không có vai bot thì null', () => {
    const s = mapTicketScopes([{ role: 'cham_soc_khach', all: false, resources: [] }, { role: 'kho', all: true, resources: [] }]);
    expect(s).toEqual([]);
    expect(highestRole(s)).toBeNull();
    expect(mapTicketScopes([{ role: 'cham_soc_khach', all: true, resources: [] }])).toEqual([{ role: 'agent', all: true, codes: [] }]);
  });
});

// ---- Quyền theo gian ----

const user = (role: AuthUser['role'], scopes: UserScope[] = []): AuthUser => ({ id: 7, username: 'u', display_name: 'U', role, scopes });

describe('roleForPage và pageScopeSql', () => {
  it('lấy vai cao nhất phủ gian; gian khác thì không có quyền', () => {
    const u = user('lead', [
      { role: 'agent', all: false, codes: ['SP·A', 'FB·B'] },
      { role: 'lead', all: false, codes: ['SP·A'] },
    ]);
    expect(roleForPage(u, 'SP·A')).toBe('lead');
    expect(roleForPage(u, 'FB·B')).toBe('agent');
    expect(roleForPage(u, 'TT·C')).toBeNull();
    expect(roleForPage(u, null)).toBeNull();
  });
  it('admin và manager thấy mọi gian kể cả gian chưa có ký hiệu; reviewer cũ là lead mọi gian', () => {
    expect(roleForPage(user('admin'), null)).toBe('admin');
    expect(roleForPage(user('manager'), 'SP·A')).toBe('manager');
    expect(roleForPage(user('reviewer'), 'SP·A')).toBe('lead');
    expect(roleForPage(user('agent', [{ role: 'agent', all: true, codes: [] }]), null)).toBe('agent');
    expect(roleRank('manager')).toBeGreaterThan(roleRank('lead'));
  });
  it('mệnh đề lọc: mọi gian không lọc; theo gian lọc theo ký hiệu; không có gì thì chặn hết', () => {
    expect(pageScopeSql(user('admin'), 'p')).toEqual({ sql: 'TRUE', params: [] });
    const a = pageScopeSql(user('agent', [{ role: 'agent', all: false, codes: ['SP·A'] }, { role: 'agent', all: false, codes: ['SP·A', 'FB·B'] }]), 'p', { param: 3 });
    expect(a.sql).toBe('p.code = ANY($3::text[])');
    expect(a.params).toEqual([['SP·A', 'FB·B']]);
    expect(pageScopeSql(user('agent'), 'p')).toEqual({ sql: 'FALSE', params: [] });
    // chỉ tính vai từ lead trở lên
    expect(pageScopeSql(user('lead', [{ role: 'agent', all: false, codes: ['SP·A'] }]), 'p', { minRole: 'lead' })).toEqual({ sql: 'FALSE', params: [] });
    expect(() => pageScopeSql(user('agent'), 'p; DROP TABLE x')).toThrow();
  });
});

// ---- Cổng /auth/hub ----

function hubApp(): Hono {
  const app = new Hono();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: 'lỗi' }, 500)));
  app.route('/auth', hubLoginRoutes);
  return app;
}

describe('GET /auth/hub', () => {
  const used = new Set<string>();
  const clientQueries: { sql: string; params: unknown[] }[] = [];

  beforeEach(() => {
    used.clear();
    clientQueries.length = 0;
    hubKeys.reset();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ keys: [jwkOf(main.publicKey)] }), { status: 200 })));
    vi.mocked(query).mockReset().mockResolvedValue([]);
    vi.mocked(one).mockReset().mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('INTO used_tickets')) {
        const jti = String(params[0]);
        if (used.has(jti)) return null;
        used.add(jti);
        return { jti };
      }
      if (sql.includes('INSERT INTO users')) return { id: 9, active: true };
      return null;
    });
    vi.mocked(withTx).mockReset().mockImplementation(async (fn) => fn({ query: async (sql: string, params: unknown[]) => { clientQueries.push({ sql, params }); return { rows: [] }; } } as never));
  });
  afterEach(() => vi.unstubAllGlobals());

  const go = (ticket?: string) => hubApp().request(ticket === undefined ? '/auth/hub' : `/auth/hub?ticket=${encodeURIComponent(ticket)}`);

  it('vé đúng: lập tài khoản, thay phạm vi, mở phiên 1 giờ rồi chuyển vào hộp thư', async () => {
    const res = await go(makeTicket(main.privateKey));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/admin/dashboard');
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain('botcs_session=');
    expect(cookie).toContain('Max-Age=3600');
    const insertUser = vi.mocked(one).mock.calls.find((c) => String(c[0]).includes('INSERT INTO users'))!;
    expect(insertUser[1]).toEqual(['hub-42', 'Lan', 'agent', '42']);
    expect(clientQueries.map((q) => q.sql.split(' ').slice(0, 3).join(' '))).toEqual(['DELETE FROM user_scopes', 'INSERT INTO user_scopes']);
    expect(clientQueries[1]!.params).toEqual([9, 'agent', false, ['SP·GVN']]);
    const sessionInsert = vi.mocked(query).mock.calls.find((c) => String(c[0]).includes('INSERT INTO sessions'))!;
    expect(sessionInsert[1]![2]).toBe(1);
  });

  it('vé dùng lần hai bị từ chối', async () => {
    const ticket = makeTicket(main.privateKey);
    expect((await go(ticket)).status).toBe(302);
    const again = await go(ticket);
    expect(again.status).toBe(401);
    expect(again.headers.get('set-cookie')).toBeNull();
  });

  it('sai chữ ký, sai app nhận, hết hạn, thiếu vé: không mở phiên', async () => {
    expect((await go(makeTicket(keypair().privateKey))).status).toBe(401);
    expect((await go(makeTicket(main.privateKey, { aud: 'content' }))).status).toBe(401);
    expect((await go(makeTicket(main.privateKey, { iat: NOW - 300, exp: NOW - 120 }))).status).toBe(401);
    expect((await go()).status).toBe(400);
  });

  it('chỉ có vai hub khác (không có vai bot) thì 403 kèm câu hướng dẫn', async () => {
    const res = await go(makeTicket(main.privateKey, { scopes: [{ role: 'ke_toan', all: true, resources: [] }] }));
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('Bạn chưa được cấp quyền Hộp thư khách, nhờ Quản trị cấp ở hub');
    expect(vi.mocked(one).mock.calls.some((c) => String(c[0]).includes('INSERT INTO users'))).toBe(false);
  });

  it('không tải được khoá của hub thì 503, không mở cửa sau', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('lỗi', { status: 500 })));
    const res = await go(makeTicket(main.privateKey));
    expect(res.status).toBe(503);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('tài khoản đã bị khoá ở bot thì không vào được', async () => {
    vi.mocked(one).mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('INTO used_tickets')) return { jti: params[0] };
      if (sql.includes('INSERT INTO users')) return { id: 9, active: false };
      return null;
    });
    const res = await go(makeTicket(main.privateKey));
    expect(res.status).toBe(403);
    expect(res.headers.get('set-cookie')).toBeNull();
  });
});

// ---- Đăng nhập mật khẩu ----

describe('đăng nhập mật khẩu chỉ cho tài khoản cứu hộ', () => {
  const app = new Hono<AppEnv>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: 'lỗi' }, 500)));
  app.route('/auth', authRoutes);
  const login = () =>
    app.request('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Forwarded-For': '9.9.9.9' },
      body: JSON.stringify({ username: 'ai', password: 'mat-khau-dung-1234' }),
    });
  const row = (allow: boolean) => ({ id: 3, username: 'ai', display_name: 'Ai', role: 'admin', password_hash: hashPassword('mat-khau-dung-1234'), allow_password: allow, active: true, failed_logins: 0, locked_until: null });
  const cfg = env() as { DEMO_MODE: boolean; HUB_ORIGIN: string };

  beforeEach(() => {
    loginLimiter.reset();
    cfg.DEMO_MODE = false;
    vi.mocked(query).mockReset().mockResolvedValue([]);
    vi.mocked(one).mockReset();
  });
  afterEach(() => {
    cfg.DEMO_MODE = false;
  });

  it('mật khẩu đúng nhưng không phải tài khoản cứu hộ thì 403 bảo vào qua hub', async () => {
    vi.mocked(one).mockResolvedValue(row(false));
    const res = await login();
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('Đăng nhập bằng Lark hoặc qua hub.example.com');
    expect(res.headers.get('set-cookie')).toBeNull();
  });
  it('tài khoản cứu hộ vào được', async () => {
    vi.mocked(one).mockResolvedValue(row(true));
    const res = await login();
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=43200');
  });
  it('bản demo cho đăng nhập mật khẩu mọi tài khoản', async () => {
    cfg.DEMO_MODE = true;
    vi.mocked(one).mockResolvedValue(row(false));
    expect((await login()).status).toBe(200);
  });
  it('/auth/options: có địa chỉ hub, demo thì không', async () => {
    vi.mocked(one).mockResolvedValue({ '?column?': 1 });
    const live = (await (await app.request('/auth/options')).json()) as { hub: string | null; demo: boolean; password: boolean };
    expect(live).toEqual({ hub: 'https://hub.example.com/auth/ticket?app=bot', lark: false, demo: false, password: true });
    cfg.DEMO_MODE = true;
    expect(await (await app.request('/auth/options')).json()).toEqual({ hub: null, lark: false, demo: true, password: true });
  });
  it('bản cài không khai báo hub: trang đăng nhập không có nút hub, câu từ chối không nhắc hub', async () => {
    const keep = cfg.HUB_ORIGIN;
    cfg.HUB_ORIGIN = '';
    try {
      vi.mocked(one).mockResolvedValue({ '?column?': 1 });
      expect(await (await app.request('/auth/options')).json()).toEqual({ hub: null, lark: false, demo: false, password: true });
      vi.mocked(one).mockResolvedValue(row(false));
      const res = await login();
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe('Đăng nhập bằng Lark');
    } finally {
      cfg.HUB_ORIGIN = keep;
    }
  });
});

// ---- Chặn API theo vai ----

function apiApp(u: AuthUser): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
  app.use('*', async (c, next) => {
    c.set('user', u);
    await next();
  });
  app.route('/kb', kbRoutes);
  app.route('/pages', pageRoutes);
  app.route('/channels', channelRoutes);
  app.route('/settings', settingRoutes);
  app.route('/try', tryRoutes);
  app.route('/turns', turnRoutes);
  app.route('/users', userRoutes);
  app.route('/audit', auditRoutes);
  app.route('/bots', botRoutes);
  app.route('/ai-providers', aiProviderRoutes);
  return app;
}
const send = (app: Hono<AppEnv>, method: string, path: string, body: unknown = {}) =>
  app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) });

describe('chặn API theo vai', () => {
  beforeEach(() => {
    vi.mocked(query).mockReset().mockResolvedValue([]);
    vi.mocked(one).mockReset();
    vi.mocked(getSetting).mockReset();
    vi.mocked(setSetting).mockReset();
  });

  const agent = user('agent', [{ role: 'agent', all: false, codes: ['SP·A'] }]);

  it('Chăm sóc khách: sửa sổ tay, kênh, thử bot, cài đặt, hội thoại, người dùng, nhật ký, bot, AI đều 403', async () => {
    const app = apiApp(agent);
    const blocked: [string, string][] = [
      ['POST', '/kb'], ['PATCH', '/kb/1'], ['DELETE', '/kb/1'], ['POST', '/kb/suggestions/1/approve'], ['POST', '/kb/suggestions/1/reject'],
      ['PATCH', '/channels/pages/1'], ['POST', '/try'], ['PUT', '/settings'], ['GET', '/turns'], ['GET', '/turns/1'],
      ['GET', '/users'], ['GET', '/audit'], ['POST', '/bots'], ['PATCH', '/bots/1'], ['GET', '/ai-providers'], ['DELETE', '/pages/1'],
    ];
    for (const [m, p] of blocked) expect((await send(app, m, p)).status, `${m} ${p}`).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });

  it('Chăm sóc khách đọc được sổ tay và danh sách bot; cài đặt chỉ trả công tắc dừng; danh sách page lọc theo ký hiệu', async () => {
    const app = apiApp(agent);
    expect((await send(app, 'GET', '/kb?bot_id=1')).status).toBe(200);
    expect((await send(app, 'GET', '/bots')).status).toBe(200);
    vi.mocked(query).mockClear();
    expect((await send(app, 'GET', '/settings')).status).toBe(200);
    expect(vi.mocked(query).mock.calls[0]![1]).toEqual([['global_kill']]);
    vi.mocked(query).mockClear();
    expect((await send(app, 'GET', '/pages')).status).toBe(200);
    expect(vi.mocked(query).mock.calls[0]![0]).toContain('p.code = ANY($1::text[])');
    expect(vi.mocked(query).mock.calls[0]![1]).toEqual([['SP·A']]);
  });

  it('Trưởng nhóm sửa được sổ tay và đọc hội thoại; chỉ thấy lượt của gian mình', async () => {
    const lead = user('lead', [{ role: 'lead', all: false, codes: ['SP·A'] }]);
    const app = apiApp(lead);
    vi.mocked(one).mockResolvedValue(null);
    expect((await send(app, 'PATCH', '/kb/1', { title: 'x' })).status).toBe(404); // qua cổng quyền, tới xử lý
    vi.mocked(query).mockClear();
    expect((await send(app, 'GET', '/turns')).status).toBe(200);
    expect(vi.mocked(query).mock.calls[0]![1]).toContainEqual(['SP·A']);
    // vẫn không đụng được cài đặt, kênh, người dùng
    expect((await send(app, 'PUT', '/settings', { retention_days: 30 })).status).toBe(403);
    expect((await send(app, 'GET', '/users')).status).toBe(403);
    expect((await send(app, 'PATCH', '/channels/pages/1')).status).toBe(403);
  });

  const page = { id: 1, code: 'SP·A', platform: 'facebook', enabled: true, bot_id: 1, mode_inbox: 'auto', mode_comment: 'draft', mode_private_reply: 'off' };

  it('Trưởng nhóm hạ chế độ bot được, nâng lên thì 403, gian ngoài phạm vi 403, đổi thứ khác 403', async () => {
    const lead = user('lead', [{ role: 'lead', all: false, codes: ['SP·A'] }]);
    const app = apiApp(lead);
    vi.mocked(one).mockResolvedValue(page);
    expect((await send(app, 'PATCH', '/pages/1', { mode_inbox: 'draft' })).status).toBe(200);
    expect((await send(app, 'PATCH', '/pages/1', { mode_inbox: 'off' })).status).toBe(200);
    expect((await send(app, 'PATCH', '/pages/1', { mode_comment: 'off', mode_inbox: 'auto' })).status).toBe(200); // không đổi chế độ nào lên
    const raise = await send(app, 'PATCH', '/pages/1', { mode_comment: 'auto', confirm_auto: true });
    expect(raise.status).toBe(403);
    expect(((await raise.json()) as { error: string }).error).toBe('Chỉ Quản trị bật lên Tự gửi/Nháp');
    expect((await send(app, 'PATCH', '/pages/1', { mode_private_reply: 'draft' })).status).toBe(403);
    expect((await send(app, 'PATCH', '/pages/1', { bot_id: 2 })).status).toBe(403);
    expect((await send(app, 'PATCH', '/pages/1', { code: 'SP·ZZ' })).status).toBe(403);
    vi.mocked(one).mockResolvedValue({ ...page, code: 'SP·B' });
    expect((await send(app, 'PATCH', '/pages/1', { mode_inbox: 'draft' })).status).toBe(403);
    // Chăm sóc khách không đổi được dù đúng gian
    vi.mocked(one).mockResolvedValue(page);
    expect((await send(apiApp(agent), 'PATCH', '/pages/1', { mode_inbox: 'off' })).status).toBe(403);
  });

  it('Quản lý bật/tắt công tắc dừng được nhưng không đổi cài đặt khác; Quản trị làm được hết', async () => {
    vi.mocked(getSetting).mockResolvedValue(false);
    const manager = apiApp(user('manager'));
    expect((await send(manager, 'PUT', '/settings', { global_kill: true })).status).toBe(200);
    expect(setSetting).toHaveBeenCalledWith('global_kill', true);
    // Tab cũ còn gửi global_paused: bỏ qua, không lưu, không lỗi
    vi.mocked(setSetting).mockClear();
    expect((await send(manager, 'PUT', '/settings', { global_paused: true })).status).toBe(200);
    expect(setSetting).not.toHaveBeenCalled();
    expect((await send(manager, 'PUT', '/settings', { global_kill: true, retention_days: 30 })).status).toBe(403);
    expect((await send(apiApp(agent), 'PUT', '/settings', { global_kill: true })).status).toBe(403);
    expect((await send(apiApp(user('lead', [{ role: 'lead', all: true, codes: [] }])), 'PUT', '/settings', { global_kill: true })).status).toBe(403);
    expect((await send(apiApp(user('admin')), 'PUT', '/settings', { retention_days: 30 })).status).toBe(200);
  });

  it('ký hiệu gian: sai định dạng 400, trùng 409, đúng thì lưu (chỉ Quản trị)', async () => {
    const admin = apiApp(user('admin'));
    vi.mocked(one).mockResolvedValue(page);
    expect((await send(admin, 'PATCH', '/pages/1', { code: 'sp-gvn' })).status).toBe(400);
    expect((await send(admin, 'PATCH', '/pages/1', { code: 'S·GVN' })).status).toBe(400);
    // Đổi ký hiệu chạy trong một giao dịch: sửa gian rồi chuyển quyền nhân viên sang ký hiệu mới
    const tx: { sql: string; params: unknown[] }[] = [];
    vi.mocked(withTx).mockImplementation(async (fn) => fn({ query: async (sql: string, params: unknown[]) => { tx.push({ sql, params }); return { rows: [] }; } } as never));
    expect((await send(admin, 'PATCH', '/pages/1', { code: 'SP·GSOFFICAL' })).status).toBe(200);
    expect(tx.map((q) => q.sql.split(' ').slice(0, 2).join(' '))).toEqual(['UPDATE pages', 'UPDATE user_scopes']);
    expect(tx[1]!.params).toEqual(['SP·A', 'SP·GSOFFICAL']);
    expect((await send(admin, 'PATCH', '/pages/1', { code: 'SP·DAIQUA11KYT' })).status).toBe(400);
    vi.mocked(withTx).mockImplementation(async () => { throw Object.assign(new Error('dup'), { code: '23505' }); });
    expect((await send(admin, 'PATCH', '/pages/1', { code: 'SP·GVN' })).status).toBe(409);
  });
});
