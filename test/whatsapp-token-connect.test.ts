// Nối WhatsApp bằng token người dùng hệ thống: kiểm token (app, hạn, quyền, tài khoản WhatsApp), đọc trạng thái số, kiểm webhook của app,
// đăng ký nhận tin, lưu token mã hoá và tạo gian; đăng ký số lên Cloud API là lệnh riêng có PIN. Graph giả, DB giả.
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { env } from '../src/config.js';
import { one, query } from '../src/db/index.js';
import { encrypt } from '../src/lib/crypto.js';
import { appWebhookReady, connectByToken, inspectToken, listPhones, phoneState, registerNumber, WhatsappTokenError } from '../src/channels/whatsapp/token-connect.js';
import { channelRoutes } from '../src/server/api/channels.js';
import type { AppEnv } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';

const APP1 = process.env.META_APP_ID!;
const APP1_SECRET = process.env.META_APP_SECRET!;
const APP2 = process.env.META_APP2_ID!;
const APP2_SECRET = process.env.META_APP2_SECRET!;
const TOKEN = 'EAAGsystemusertoken0123456789abcdefXYZ';
const WABA = '220000000000002';
const PHONE = '110000000000001';
const PHONE2 = '110000000000009';

interface World {
  /** App đã tạo token; null = token của app lạ */
  tokenApp: string | null;
  valid: boolean;
  scopes: string[];
  targets: string[] | null;
  expires: number;
  phones: Record<string, unknown>[] | { error: Record<string, unknown> };
  subscriptions: Record<string, unknown>[] | 'down';
  subscribe: Record<string, unknown>;
  register: Record<string, unknown>;
  unknownFields: boolean;
}
const world = (): World => ({
  tokenApp: APP2, valid: true, scopes: ['whatsapp_business_management', 'whatsapp_business_messaging'], targets: [WABA], expires: 0,
  phones: [
    { id: PHONE, display_phone_number: '+84 900 000 001', verified_name: 'Cửa hàng A', code_verification_status: 'VERIFIED', quality_rating: 'GREEN', platform_type: 'CLOUD_API', status: 'CONNECTED', is_on_biz_app: false },
    { id: PHONE2, display_phone_number: '+84 900 000 009', verified_name: '', code_verification_status: 'VERIFIED', platform_type: 'NOT_APPLICABLE', status: 'PENDING' },
  ],
  subscriptions: [{ object: 'whatsapp_business_account', callback_url: `${env().APP_ORIGIN}/hooks/meta`, active: true }],
  subscribe: { success: true }, register: { success: true }, unknownFields: false,
});
let w = world();
interface Call { method: string; path: string; query: Record<string, string>; auth: string | null; body: unknown }
let calls: Call[] = [];
const res = (o: unknown, status = 200): Response => new Response(JSON.stringify(o), { status });
const graph = vi.fn(async (u: URL | string, init?: RequestInit) => {
  const url = new URL(String(u));
  const path = url.pathname.replace(/^\/v[\d.]+\//, '');
  const q = Object.fromEntries(url.searchParams);
  const auth = new Headers(init?.headers).get('authorization');
  calls.push({ method: init?.method ?? 'GET', path, query: q, auth, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
  if (path === 'debug_token') {
    const [appId, secret] = String(q.access_token).split('|');
    const known = (appId === APP1 && secret === APP1_SECRET) || (appId === APP2 && secret === APP2_SECRET);
    if (!known || appId !== w.tokenApp || q.input_token !== TOKEN) return res({ error: { code: 100, message: 'The App_id in the input_token did not match the Viewing App' } }, 400);
    return res({ data: {
      app_id: appId, type: 'SYSTEM_USER', is_valid: w.valid, expires_at: w.expires, scopes: w.scopes,
      granular_scopes: w.scopes.map((scope) => ({ scope, ...(w.targets ? { target_ids: w.targets } : {}) })),
    } });
  }
  if (path.endsWith('/subscriptions')) return w.subscriptions === 'down' ? Promise.reject(new TypeError('fetch failed')) : res({ data: w.subscriptions });
  if (auth !== `Bearer ${TOKEN}`) return res({ error: { code: 190, message: 'bad token' } }, 401);
  if (path === WABA) return res({ id: WABA, name: 'Tài khoản WhatsApp A' });
  if (path === `${WABA}/phone_numbers`) {
    if (w.unknownFields && String(q.fields).includes('platform_type')) return res({ error: { code: 100, message: '(#100) Tried accessing nonexisting field (is_on_biz_app)' } }, 400);
    return Array.isArray(w.phones) ? res({ data: w.unknownFields ? w.phones.map((p) => ({ id: p.id, display_phone_number: p.display_phone_number, verified_name: p.verified_name })) : w.phones }) : res(w.phones, 400);
  }
  if (path === `${WABA}/subscribed_apps`) return res(w.subscribe, 'error' in w.subscribe ? 400 : 200);
  if (path.endsWith('/register')) return res(w.register, 'error' in w.register ? 400 : 200);
  return res({ error: { code: 100, message: 'lạ' } }, 400);
});
const f = graph as unknown as typeof fetch;
const fail = async (p: Promise<unknown>): Promise<WhatsappTokenError> => p.then(() => { throw new Error('không ném lỗi'); }, (e: unknown) => e as WhatsappTokenError);

beforeEach(() => {
  w = world();
  calls = [];
  graph.mockClear();
});

describe('trạng thái số', () => {
  it('Cloud API đang nối là sẵn sàng; chưa đăng ký, chưa xác minh, máy chủ riêng, bị hạn chế, thiếu thông tin', () => {
    expect(phoneState({ platform_type: 'CLOUD_API', status: 'CONNECTED', code_verification_status: 'VERIFIED' })).toBe('ready');
    expect(phoneState({ platform_type: 'CLOUD_API', status: 'PENDING', code_verification_status: 'VERIFIED' })).toBe('register');
    expect(phoneState({ platform_type: 'NOT_APPLICABLE', status: 'PENDING', code_verification_status: 'VERIFIED' })).toBe('register');
    expect(phoneState({ platform_type: 'NOT_APPLICABLE', status: null, code_verification_status: 'NOT_VERIFIED' })).toBe('verify');
    expect(phoneState({ platform_type: 'ON_PREMISE', status: 'CONNECTED', code_verification_status: 'VERIFIED' })).toBe('on_premise');
    expect(phoneState({ platform_type: 'CLOUD_API', status: 'BANNED', code_verification_status: 'VERIFIED' })).toBe('blocked');
    expect(phoneState({ platform_type: null, status: null, code_verification_status: null })).toBe('unknown');
  });
});

describe('kiểm token', () => {
  it('tìm đúng app đã tạo token trong các app đã cấu hình; trả hạn, quyền thiếu, tài khoản WhatsApp được cấp', async () => {
    const info = await inspectToken(TOKEN, f);
    expect(info).toMatchObject({ app: { id: APP2, legacy: false }, expiresAt: null, missingScopes: [], wabaIds: [WABA] });
    w.tokenApp = APP1;
    w.expires = 1800000000;
    w.scopes = ['whatsapp_business_management'];
    expect(await inspectToken(TOKEN, f)).toMatchObject({ app: { id: APP1, legacy: true }, expiresAt: 1800000000, missingScopes: ['whatsapp_business_messaging'] });
  });
  it('token của app khác, token hết hạn, Meta không liệt kê tài khoản, mất mạng', async () => {
    w.tokenApp = null;
    expect(await fail(inspectToken(TOKEN, f))).toMatchObject({ code: 'wrong_app' });
    w = { ...world(), valid: false };
    expect(await fail(inspectToken(TOKEN, f))).toMatchObject({ code: 'token_invalid' });
    w = { ...world(), targets: null };
    expect((await inspectToken(TOKEN, f)).wabaIds).toEqual([]);
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    expect(await fail(inspectToken(TOKEN, down))).toMatchObject({ code: 'network' });
  });
  it('token chỉ nằm trong tham số input_token của debug_token, các lệnh khác gửi ở header', async () => {
    await inspectToken(TOKEN, f);
    await listPhones(TOKEN, WABA, f);
    for (const c of calls) {
      if (c.path === 'debug_token') expect(c.auth).toBeNull();
      else {
        expect(JSON.stringify(c.query)).not.toContain(TOKEN);
        expect(c.auth).toBe(`Bearer ${TOKEN}`);
      }
    }
  });
});

describe('đọc số của tài khoản WhatsApp', () => {
  it('trả trạng thái từng số; Graph không biết trường trạng thái thì đọc lại ba trường cơ bản', async () => {
    const phones = await listPhones(TOKEN, WABA, f);
    expect(phones.map((p) => [p.id, p.state, p.display_phone_number])).toEqual([[PHONE, 'ready', '+84 900 000 001'], [PHONE2, 'register', '+84 900 000 009']]);
    w.unknownFields = true;
    const basic = await listPhones(TOKEN, WABA, f);
    expect(basic.map((p) => [p.id, p.state])).toEqual([[PHONE, 'unknown'], [PHONE2, 'unknown']]);
  });
  it('thiếu quyền hoặc sai mã tài khoản: lời báo nói rõ cần quyền gì', async () => {
    w.phones = { error: { code: 200, message: 'Permissions error' } };
    const e = await fail(listPhones(TOKEN, WABA, f));
    expect(e.code).toBe('permission');
    expect(e.message).toContain('whatsapp_business_management');
    expect(e.message).not.toContain(TOKEN);
    w.phones = { error: { code: 100, message: 'Unsupported get request' } };
    expect(await fail(listPhones(TOKEN, WABA, f))).toMatchObject({ code: 'not_found' });
  });
});

describe('webhook của app', () => {
  it('có đăng ký whatsapp_business_account đang bật và trỏ về botHub mới tính; trỏ nơi khác, tắt, không có thì không; mất mạng thì không kết luận', async () => {
    const app = { id: APP2, secret: APP2_SECRET, legacy: false };
    expect(await appWebhookReady(app, f)).toBe(true);
    w.subscriptions = [{ object: 'whatsapp_business_account', callback_url: 'https://noi-khac.example/hooks', active: true }];
    expect(await appWebhookReady(app, f)).toBe(false);
    w.subscriptions = [{ object: 'page', callback_url: `${env().APP_ORIGIN}/hooks/meta`, active: true }];
    expect(await appWebhookReady(app, f)).toBe(false);
    w.subscriptions = [{ object: 'whatsapp_business_account', callback_url: `${env().APP_ORIGIN}/hooks/meta`, active: false }];
    expect(await appWebhookReady(app, f)).toBe(false);
    w.subscriptions = 'down';
    expect(await appWebhookReady(app, f)).toBeNull();
  });
});

describe('nối một số', () => {
  it('kiểm lại token và số, kiểm webhook, đăng ký nhận tin; không gọi lệnh đăng ký số', async () => {
    const r = await connectByToken({ token: TOKEN, wabaId: WABA, phoneNumberId: PHONE }, f);
    expect(r).toMatchObject({ app: { id: APP2 }, name: 'Cửa hàng A', displayPhone: '+84 900 000 001', phone: { state: 'ready' } });
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([`${WABA}/subscribed_apps`]);
    expect(calls.some((c) => c.path.endsWith('/register'))).toBe(false);
    // Số chưa có tên đã duyệt: tên gian lấy theo số
    expect((await connectByToken({ token: TOKEN, wabaId: WABA, phoneNumberId: PHONE2 }, f)).name).toBe('WhatsApp +84 900 000 009');
  });
  it('thiếu quyền, số không thuộc tài khoản, app chưa có webhook, Meta không xác nhận: dừng trước khi đăng ký nhận tin', async () => {
    w.scopes = ['whatsapp_business_management'];
    expect(await fail(connectByToken({ token: TOKEN, wabaId: WABA, phoneNumberId: PHONE }, f))).toMatchObject({ code: 'permission' });
    w = world();
    expect(await fail(connectByToken({ token: TOKEN, wabaId: WABA, phoneNumberId: '119999999999999' }, f))).toMatchObject({ code: 'not_found' });
    w.subscriptions = [];
    expect(await fail(connectByToken({ token: TOKEN, wabaId: WABA, phoneNumberId: PHONE }, f))).toMatchObject({ code: 'webhook' });
    expect(calls.some((c) => c.path.endsWith('/subscribed_apps'))).toBe(false);
    w = { ...world(), subscribe: { success: false } };
    expect(await fail(connectByToken({ token: TOKEN, wabaId: WABA, phoneNumberId: PHONE }, f))).toMatchObject({ code: 'meta_error' });
    w = { ...world(), subscribe: { error: { code: 200, message: 'x' } } };
    expect(await fail(connectByToken({ token: TOKEN, wabaId: WABA, phoneNumberId: PHONE }, f))).toMatchObject({ code: 'permission' });
  });
  it('không kiểm được webhook (Meta không trả lời) thì vẫn nối', async () => {
    w.subscriptions = 'down';
    await expect(connectByToken({ token: TOKEN, wabaId: WABA, phoneNumberId: PHONE }, f)).resolves.toMatchObject({ name: 'Cửa hàng A' });
  });
});

describe('đăng ký số lên Cloud API', () => {
  it('gửi đúng lệnh kèm PIN; PIN sai dạng thì không gọi Meta', async () => {
    await registerNumber(TOKEN, PHONE2, '123456', f);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: `${PHONE2}/register`, body: { messaging_product: 'whatsapp', pin: '123456' }, auth: `Bearer ${TOKEN}` });
    calls = [];
    expect(await fail(registerNumber(TOKEN, PHONE2, '12345', f))).toMatchObject({ code: 'bad_pin' });
    expect(calls).toHaveLength(0);
  });
  it('Meta báo sai PIN, số chưa sẵn sàng, lỗi khác', async () => {
    w.register = { error: { code: 133005, message: 'Two step verification PIN Mismatch' } };
    expect(await fail(registerNumber(TOKEN, PHONE2, '123456', f))).toMatchObject({ code: 'bad_pin' });
    w.register = { error: { code: 133016, message: 'rate' } };
    expect(await fail(registerNumber(TOKEN, PHONE2, '123456', f))).toMatchObject({ code: 'not_ready' });
    w.register = { error: { code: 190, message: 'expired' } };
    expect(await fail(registerNumber(TOKEN, PHONE2, '123456', f))).toMatchObject({ code: 'token_invalid' });
    w.register = { success: false };
    expect(await fail(registerNumber(TOKEN, PHONE2, '123456', f))).toMatchObject({ code: 'meta_error' });
  });
});

describe('route nối WhatsApp bằng token', () => {
  const app = new Hono<AppEnv>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message, ...err.extra }, err.status) : c.json({ error: String(err) }, 500)));
  let role = 'admin';
  app.use('*', async (c, next) => {
    c.set('user', { id: 1, username: 'quantri', display_name: 'Quản trị', role } as never);
    await next();
  });
  app.route('/channels', channelRoutes);
  const post = (path: string, body: unknown) => app.request(`/channels${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  const sqlCalls = () => [...vi.mocked(query).mock.calls, ...vi.mocked(one).mock.calls];

  beforeEach(() => {
    role = 'admin';
    vi.mocked(one).mockReset().mockResolvedValue(null as never);
    vi.mocked(query).mockReset().mockResolvedValue([] as never);
    vi.stubGlobal('fetch', graph);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('chỉ Quản trị: người khác 403, không gọi Meta', async () => {
    role = 'lead';
    for (const [p, b] of [['/whatsapp/token/inspect', { token: TOKEN }], ['/whatsapp/token/connect', { token: TOKEN, waba_id: WABA, phone_number_id: PHONE }], ['/pages/3/whatsapp-register', { pin: '123456', understood: true }]] as const) {
      expect((await post(p, b)).status).toBe(403);
    }
    expect((await app.request('/channels/pages/3/whatsapp-status')).status).toBe(403);
    expect(graph).not.toHaveBeenCalled();
  });

  it('kiểm token: liệt kê tài khoản, số, trạng thái, gian đã có; phản hồi không chứa token', async () => {
    vi.mocked(query).mockResolvedValueOnce([{ id: 7, external_id: PHONE, name: 'Cửa hàng A', channel_kind: 'meta' }] as never);
    const r = await post('/whatsapp/token/inspect', { token: TOKEN });
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).not.toContain(TOKEN);
    const j = JSON.parse(text) as { app: { key: string }; expires_at: unknown; missing_scopes: string[]; need_waba_id: boolean; webhook_ready: boolean; accounts: { waba_id: string; name: string; phones: Record<string, unknown>[] }[] };
    expect(j).toMatchObject({ app: { key: 'new' }, expires_at: null, missing_scopes: [], need_waba_id: false, webhook_ready: true });
    expect(j.accounts).toHaveLength(1);
    expect(j.accounts[0]).toMatchObject({ waba_id: WABA, name: 'Tài khoản WhatsApp A' });
    expect(j.accounts[0]!.phones.map((p) => [p.id, p.state, p.page_id])).toEqual([[PHONE, 'ready', 7], [PHONE2, 'register', null]]);
  });

  it('kiểm token: Meta không liệt kê tài khoản thì xin mã tài khoản; nhập mã thì đọc đúng tài khoản đó', async () => {
    w.targets = null;
    expect(await (await post('/whatsapp/token/inspect', { token: TOKEN })).json()).toMatchObject({ need_waba_id: true, accounts: [] });
    const withId = (await (await post('/whatsapp/token/inspect', { token: TOKEN, waba_id: WABA })).json()) as { accounts: { waba_id: string }[] };
    expect(withId.accounts.map((a) => a.waba_id)).toEqual([WABA]);
  });

  it('kiểm token lỗi: token của app khác, hết hạn 400 kèm lời giải thích; token sai dạng 400 không gọi Meta', async () => {
    w.tokenApp = null;
    const wrong = await post('/whatsapp/token/inspect', { token: TOKEN });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ code: 'wrong_app', error: expect.stringContaining('app Meta khác') });
    w = { ...world(), valid: false };
    expect(await (await post('/whatsapp/token/inspect', { token: TOKEN })).json()).toMatchObject({ code: 'token_invalid' });
    graph.mockClear();
    expect((await post('/whatsapp/token/inspect', { token: 'ngắn' })).status).toBe(400);
    expect((await post('/whatsapp/token/inspect', { token: `${TOKEN} có dấu cách` })).status).toBe(400);
    expect(graph).not.toHaveBeenCalled();
  });

  it('nối số mới: lưu token đã mã hoá kèm app của token, tạo gian WhatsApp, nhật ký không chứa token', async () => {
    vi.mocked(one).mockResolvedValueOnce(null as never).mockResolvedValueOnce({ id: 12 } as never);
    const r = await post('/whatsapp/token/connect', { token: TOKEN, waba_id: WABA, phone_number_id: PHONE });
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).not.toContain(TOKEN);
    expect(JSON.parse(text)).toMatchObject({ ok: true, id: 12, refreshed: false, name: 'Cửa hàng A', state: 'ready' });
    const cred = vi.mocked(query).mock.calls.find((c) => String(c[0]).includes('channel_credentials'))![1] as unknown[];
    expect(cred[0]).toBe(PHONE);
    expect(cred[1]).not.toBe(TOKEN);
    expect(String(cred[1])).not.toContain(TOKEN);
    expect(JSON.parse(String(cred[2]))).toMatchObject({ platform: 'whatsapp', waba_id: WABA, display_phone_number: '+84 900 000 001', auth: 'system_token' });
    expect(cred[3]).toBe(APP2);
    const ins = vi.mocked(one).mock.calls[1]!;
    expect(String(ins[0])).toContain("'whatsapp'");
    expect(ins[1]).toEqual([`meta:${PHONE}`, 'Cửa hàng A', null, PHONE, APP2]);
    // Không câu SQL nào (nhật ký, gian) mang token dạng thường
    expect(JSON.stringify(sqlCalls().map((c) => c[1]))).not.toContain(TOKEN);
    expect(calls.some((c) => c.path.endsWith('/register'))).toBe(false);
  });

  it('số đã có gian WhatsApp: chỉ đổi sang token này; mã trùng gian kênh khác 409; chèn trùng 409', async () => {
    vi.mocked(one).mockResolvedValueOnce({ id: 4, channel_kind: 'meta', platform: 'whatsapp' } as never);
    expect(await (await post('/whatsapp/token/connect', { token: TOKEN, waba_id: WABA, phone_number_id: PHONE })).json()).toMatchObject({ ok: true, id: 4, refreshed: true });
    const upd = vi.mocked(query).mock.calls.find((c) => String(c[0]).startsWith('UPDATE pages SET meta_app_id'))!;
    expect(upd[1]).toEqual([4, APP2]);
    graph.mockClear();
    vi.mocked(one).mockReset().mockResolvedValueOnce({ id: 5, channel_kind: 'meta', platform: 'facebook' } as never);
    expect((await post('/whatsapp/token/connect', { token: TOKEN, waba_id: WABA, phone_number_id: PHONE })).status).toBe(409);
    expect(graph).not.toHaveBeenCalled();
    vi.mocked(one).mockReset().mockResolvedValueOnce(null as never).mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505' }) as never);
    expect((await post('/whatsapp/token/connect', { token: TOKEN, waba_id: WABA, phone_number_id: PHONE })).status).toBe(409);
  });

  it('nối lỗi (app chưa có webhook, thiếu quyền): 400 kèm lý do, không lưu token, không tạo gian', async () => {
    w.subscriptions = [];
    const r = await post('/whatsapp/token/connect', { token: TOKEN, waba_id: WABA, phone_number_id: PHONE });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ code: 'webhook' });
    expect(vi.mocked(query).mock.calls.some((c) => String(c[0]).includes('channel_credentials'))).toBe(false);
    expect(vi.mocked(one).mock.calls.some((c) => String(c[0]).includes('INSERT INTO pages'))).toBe(false);
  });

  it('đăng ký số: phải là gian WhatsApp có token, PIN 6 số và đã xác nhận; dùng token đã lưu; nhật ký không ghi PIN', async () => {
    const page = { external_id: PHONE2, platform: 'whatsapp', channel_kind: 'meta', meta_app_id: APP2 };
    const cred = { token_enc: encrypt(TOKEN), info: { waba_id: WABA } };
    expect((await post('/pages/9/whatsapp-register', { pin: '123456' })).status).toBe(400);
    expect((await post('/pages/9/whatsapp-register', { pin: '12345', understood: true })).status).toBe(400);
    expect(graph).not.toHaveBeenCalled();
    vi.mocked(one).mockResolvedValueOnce({ ...page, platform: 'facebook' } as never);
    expect((await post('/pages/9/whatsapp-register', { pin: '123456', understood: true })).status).toBe(400);
    vi.mocked(one).mockReset().mockResolvedValueOnce(page as never).mockResolvedValueOnce(null as never);
    expect((await post('/pages/9/whatsapp-register', { pin: '123456', understood: true })).status).toBe(400);
    expect(graph).not.toHaveBeenCalled();

    vi.mocked(one).mockReset().mockResolvedValueOnce(page as never).mockResolvedValueOnce(cred as never).mockResolvedValue(null as never);
    vi.mocked(query).mockClear();
    const ok = await post('/pages/9/whatsapp-register', { pin: '654321', understood: true });
    expect(ok.status).toBe(200);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: `${PHONE2}/register`, body: { messaging_product: 'whatsapp', pin: '654321' }, auth: `Bearer ${TOKEN}` });
    const logged = JSON.stringify(sqlCalls().map((c) => c[1]));
    expect(logged).not.toContain('654321');
    expect(logged).not.toContain(TOKEN);

    w.register = { error: { code: 133005, message: 'PIN Mismatch' } };
    vi.mocked(one).mockReset().mockResolvedValueOnce(page as never).mockResolvedValueOnce(cred as never).mockResolvedValue(null as never);
    const bad = await post('/pages/9/whatsapp-register', { pin: '111111', understood: true });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: 'bad_pin' });
  });

  it('xem trạng thái số của gian bằng token đã lưu', async () => {
    vi.mocked(one).mockResolvedValueOnce({ external_id: PHONE2, platform: 'whatsapp', channel_kind: 'meta', meta_app_id: APP2 } as never).mockResolvedValueOnce({ token_enc: encrypt(TOKEN), info: { waba_id: WABA } } as never);
    const r = await app.request('/channels/pages/9/whatsapp-status');
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).not.toContain(TOKEN);
    expect(JSON.parse(text)).toMatchObject({ phone: { id: PHONE2, state: 'register' } });
  });
});
