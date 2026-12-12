// WhatsApp chọn app Meta theo META_WA_APP, gian mang đúng meta_app_id, webhook account_update, định dạng sự kiện Embedded Signup.
import { createHmac } from 'node:crypto';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { env } from '../src/config.js';
import { one, query } from '../src/db/index.js';
import { whatsappApp } from '../src/channels/whatsapp/app.js';
import { parseWhatsappWebhook } from '../src/channels/whatsapp/parse.js';
import { completeWhatsappSignup } from '../src/channels/whatsapp/signup.js';
import { applyWhatsappAccountUpdate } from '../src/channels/whatsapp/status.js';
import { channelRoutes } from '../src/server/api/channels.js';
import { hookRoutes } from '../src/server/hooks.js';
import type { AppEnv } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';
import { parseSignupMessage, SIGNUP_EXTRAS } from '../web/src/pk/bot/whatsapp-signup.js';

const APP1 = process.env.META_APP_ID!;
const APP1_SECRET = process.env.META_APP_SECRET!;
const APP2 = process.env.META_APP2_ID!;
const APP2_SECRET = process.env.META_APP2_SECRET!;
const PHONE_ID = '110000000000001';
const WABA = '220000000000002';

/** env() đọc một lần rồi giữ; test đổi trực tiếp trên đối tượng đó và trả lại sau mỗi bài. */
const setEnv = (patch: Partial<Record<'META_WA_APP' | 'META_APP2_ID' | 'META_APP2_SECRET', string>>) => Object.assign(env(), patch);
afterEach(() => setEnv({ META_WA_APP: 'legacy', META_APP2_ID: APP2, META_APP2_SECRET: APP2_SECRET }));

describe('chọn app cho WhatsApp theo META_WA_APP', () => {
  it('mặc định legacy: app cũ', () => {
    expect(env().META_WA_APP).toBe('legacy');
    expect(whatsappApp()).toMatchObject({ id: APP1, legacy: true });
  });
  it('new: app mới; thiếu cấu hình app mới thì null, không quay về app cũ', () => {
    setEnv({ META_WA_APP: 'new' });
    expect(whatsappApp()).toMatchObject({ id: APP2, legacy: false });
    setEnv({ META_APP2_SECRET: '' });
    expect(whatsappApp()).toBeNull();
  });
});

describe('đổi mã Embedded Signup bằng app đã chọn', () => {
  const graph = () =>
    vi.fn(async (u: URL | string) => {
      const url = String(u);
      const body = url.includes('oauth/access_token') ? { access_token: 'biz-token' }
        : url.includes('/phone_numbers') ? { data: [{ id: PHONE_ID, display_phone_number: '+84 1', verified_name: 'Gymplaza' }] }
        : { success: true };
      return new Response(JSON.stringify(body));
    });
  const tokenQuery = (f: ReturnType<typeof graph>) => new URL(String(f.mock.calls[0]![0])).searchParams;

  it('legacy dùng id và secret app cũ', async () => {
    const f = graph();
    await completeWhatsappSignup({ code: 'c1', wabaId: WABA, phoneNumberId: PHONE_ID }, f as unknown as typeof fetch);
    expect(tokenQuery(f).get('client_id')).toBe(APP1);
    expect(tokenQuery(f).get('client_secret')).toBe(APP1_SECRET);
  });
  it('new dùng id và secret app mới', async () => {
    setEnv({ META_WA_APP: 'new' });
    const f = graph();
    await completeWhatsappSignup({ code: 'c1', wabaId: WABA, phoneNumberId: PHONE_ID }, f as unknown as typeof fetch);
    expect(tokenQuery(f).get('client_id')).toBe(APP2);
    expect(tokenQuery(f).get('client_secret')).toBe(APP2_SECRET);
  });
  it('new mà app mới chưa cấu hình thì từ chối, không gọi Meta', async () => {
    setEnv({ META_WA_APP: 'new', META_APP2_ID: '' });
    const f = graph();
    await expect(completeWhatsappSignup({ code: 'c1', wabaId: WABA, phoneNumberId: PHONE_ID }, f as unknown as typeof fetch)).rejects.toThrow('chưa cấu hình');
    expect(f).not.toHaveBeenCalled();
  });
});

describe('route nối WhatsApp theo app đã chọn', () => {
  const app = new Hono<AppEnv>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
  app.use('*', async (c, next) => {
    c.set('user', { id: 1, username: 'admin', display_name: 'Admin', role: 'admin' } as never);
    await next();
  });
  app.route('/channels', channelRoutes);
  const signup = () => app.request('/channels/whatsapp/signup', { method: 'POST', body: JSON.stringify({ code: 'c1', waba_id: WABA, phone_number_id: PHONE_ID }), headers: { 'Content-Type': 'application/json' } });
  const credApp = () => (vi.mocked(query).mock.calls.find((c) => String(c[0]).includes('channel_credentials'))![1] as unknown[])[3];

  beforeEach(() => {
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([] as never);
    vi.stubGlobal('fetch', vi.fn(async (u: URL | string) => {
      const url = String(u);
      const body = url.includes('oauth/access_token') ? { access_token: 'biz-token' }
        : url.includes('/phone_numbers') ? { data: [{ id: PHONE_ID, display_phone_number: '+84 1', verified_name: 'Gymplaza' }] }
        : { success: true };
      return new Response(JSON.stringify(body));
    }));
  });

  it('config trả app_id đúng app đã chọn', async () => {
    expect(await (await app.request('/channels/whatsapp/config')).json()).toMatchObject({ enabled: true, app_id: APP1 });
    setEnv({ META_WA_APP: 'new' });
    expect(await (await app.request('/channels/whatsapp/config')).json()).toMatchObject({ enabled: true, app_id: APP2 });
  });
  it('config tắt khi app đã chọn chưa cấu hình, signup trả 503', async () => {
    setEnv({ META_WA_APP: 'new', META_APP2_SECRET: '' });
    expect(await (await app.request('/channels/whatsapp/config')).json()).toEqual({ enabled: false });
    expect((await signup()).status).toBe(503);
  });
  it('legacy: token và gian ghi meta_app_id null', async () => {
    vi.mocked(one).mockResolvedValueOnce(null as never).mockResolvedValueOnce({ id: 9 } as never);
    expect((await signup()).status).toBe(200);
    expect(credApp()).toBeNull();
    expect(vi.mocked(one).mock.calls[1]![1]).toEqual([`meta:${PHONE_ID}`, 'Gymplaza', null, PHONE_ID, null]);
  });
  it('new: token và gian ghi id app mới', async () => {
    setEnv({ META_WA_APP: 'new' });
    vi.mocked(one).mockResolvedValueOnce(null as never).mockResolvedValueOnce({ id: 9 } as never);
    expect((await signup()).status).toBe(200);
    expect(credApp()).toBe(APP2);
    const ins = vi.mocked(one).mock.calls[1]!;
    expect(String(ins[0])).toContain('meta_app_id');
    expect(ins[1]).toEqual([`meta:${PHONE_ID}`, 'Gymplaza', null, PHONE_ID, APP2]);
  });
  it('nối lại gian đã có qua app mới: gian chuyển sang app mới và hết ngắt kết nối', async () => {
    setEnv({ META_WA_APP: 'new' });
    vi.mocked(one).mockResolvedValueOnce({ id: 4, channel_kind: 'meta' } as never);
    expect(await (await signup()).json()).toMatchObject({ ok: true, id: 4, refreshed: true });
    const upd = vi.mocked(query).mock.calls.find((c) => String(c[0]).startsWith('UPDATE pages SET meta_app_id'))!;
    expect(String(upd[0])).toContain("connect_status='connected'");
    expect(upd[1]).toEqual([4, APP2]);
  });
});

const accountUpdate = (value: Record<string, unknown>, entryId: string = WABA) => ({ object: 'whatsapp_business_account', entry: [{ id: entryId, time: 1795000000, changes: [{ field: 'account_update', value }] }] });
const removed = accountUpdate({ event: 'PARTNER_REMOVED', waba_info: { waba_id: WABA, owner_business_id: '330000000000003' }, disconnection_info: { reason: 'ACCOUNT_DISCONNECTED', initiated_by: 'USER' } });

describe('đọc account_update', () => {
  it('PARTNER_REMOVED: waba, lý do và người ngắt', () => {
    expect(parseWhatsappWebhook(removed).accountUpdates).toEqual([{ wabaId: WABA, event: 'PARTNER_REMOVED', reason: 'ACCOUNT_DISCONNECTED', initiatedBy: 'USER' }]);
  });
  it('thiếu waba_info thì lấy id của entry; loại khác không có lý do; thiếu event hay id thì bỏ', () => {
    expect(parseWhatsappWebhook(accountUpdate({ event: 'PARTNER_ADDED' })).accountUpdates).toEqual([{ wabaId: WABA, event: 'PARTNER_ADDED' }]);
    expect(parseWhatsappWebhook(accountUpdate({})).accountUpdates).toEqual([]);
    expect(parseWhatsappWebhook(accountUpdate({ event: 'X' }, 'abc')).accountUpdates).toEqual([]);
  });
  it('không lẫn vào tin và trạng thái', () => {
    expect(parseWhatsappWebhook(removed)).toMatchObject({ messages: [], statuses: [], contacts: [] });
  });
});

describe('xử lý account_update', () => {
  beforeEach(() => vi.mocked(query).mockReset().mockResolvedValue([{ id: 7 }] as never));

  it('PARTNER_REMOVED chuyển gian WhatsApp của tài khoản đó sang ngắt kết nối', async () => {
    await applyWhatsappAccountUpdate({ wabaId: WABA, event: 'PARTNER_REMOVED', reason: 'ACCOUNT_DISCONNECTED', initiatedBy: 'USER' });
    const [sql, params] = vi.mocked(query).mock.calls[0]!;
    expect(String(sql)).toContain("connect_status='disconnected'");
    expect(String(sql)).toContain("platform='whatsapp'");
    expect(String(sql)).toContain("info->>'waba_id' = $1");
    expect(params).toEqual([WABA]);
  });
  it('loại khác chỉ ghi nhật ký, không đụng DB', async () => {
    await applyWhatsappAccountUpdate({ wabaId: WABA, event: 'PARTNER_ADDED' });
    expect(query).not.toHaveBeenCalled();
  });

  describe('qua /hooks/meta', () => {
    const hooks = new Hono().route('/hooks', hookRoutes);
    const post = (body: unknown, secret = APP2_SECRET) => {
      const raw = JSON.stringify(body);
      return hooks.request('/hooks/meta', { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}` } });
    };
    it('nhận chữ ký của cả hai app và ngắt gian khi PARTNER_REMOVED', async () => {
      for (const secret of [APP1_SECRET, APP2_SECRET]) {
        vi.mocked(query).mockClear();
        expect((await post(removed, secret)).status).toBe(200);
        expect(vi.mocked(query).mock.calls.map((c) => String(c[0])).some((s) => s.includes("connect_status='disconnected'"))).toBe(true);
      }
    });
    it('account_update loại khác: 200, không đổi gian', async () => {
      expect((await post(accountUpdate({ event: 'PARTNER_ADDED' }))).status).toBe(200);
      expect(query).not.toHaveBeenCalled();
    });
    it('lỗi DB thì 500 để Meta gửi lại', async () => {
      vi.mocked(query).mockImplementationOnce(() => Promise.reject(new Error('db')));
      expect((await post(removed)).status).toBe(500);
    });
  });
});

describe('định dạng sự kiện Embedded Signup', () => {
  const FB = 'https://www.facebook.com';
  const msg = (event: string, data: Record<string, unknown>) => JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event, data });

  it('extras của FB.login: nối app điện thoại, setup rỗng, session info 3 (v3 tự chạy như v4)', () => {
    expect(SIGNUP_EXTRAS).toEqual({ setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' });
  });
  it('FINISH v4: có thêm business_id, dataset_ids vẫn đọc đúng hai id', () => {
    expect(parseSignupMessage(FB, msg('FINISH', { phone_number_id: PHONE_ID, waba_id: WABA, business_id: '330000000000003', dataset_ids: [] }))).toEqual({ kind: 'finish', wabaId: WABA, phoneNumberId: PHONE_ID });
  });
  it('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING: đủ id thì hoàn tất; chỉ có waba_id thì báo lỗi rõ', () => {
    expect(parseSignupMessage(FB, msg('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', { phone_number_id: PHONE_ID, waba_id: WABA }))).toEqual({ kind: 'finish', wabaId: WABA, phoneNumberId: PHONE_ID });
    expect(parseSignupMessage(FB, msg('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', { waba_id: WABA }))).toEqual({ kind: 'error', message: 'Meta không trả số điện thoại đã nối' });
  });
  it('ERROR v4 có error_code, session_id: lấy lời nhắn; CANCEL có current_step', () => {
    expect(parseSignupMessage(FB, msg('ERROR', { error_message: 'Lỗi X', error_code: 100, session_id: 's', timestamp: '1795000000000' }))).toEqual({ kind: 'error', message: 'Lỗi X' });
    expect(parseSignupMessage(FB, msg('CANCEL', { current_step: 'PHONE_NUMBER_SETUP' }))).toEqual({ kind: 'cancel' });
  });
});
