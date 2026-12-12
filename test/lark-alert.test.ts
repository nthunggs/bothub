// Gửi cảnh báo Lark: tin riêng qua app, dự phòng webhook, không cấu hình thì im, token dùng lại, lỗi không ném ra ngoài.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { larkAlertConfigured, listLarkBotChats, resetLarkAlertTokenCache, sendLarkAlert, type LarkAlertConfig } from '../src/lib/lark-alert.js';

const full: LarkAlertConfig = { appId: 'cli_x', appSecret: 'sec', openId: 'ou_1', webhook: 'https://open.larksuite.com/hook/x' };
const tokenRes = () => new Response(JSON.stringify({ code: 0, tenant_access_token: 't-abc', expire: 7200 }), { status: 200 });
const okRes = () => new Response(JSON.stringify({ code: 0 }), { status: 200 });
const asFetch = (f: unknown) => f as typeof fetch;

/** Lark giả: trả token cho đường auth, `msg` cho đường gửi tin, `hook` cho webhook */
function fake(msg: () => Response | Promise<Response> = okRes, hook: () => Response = okRes) {
  return vi.fn(async (url: unknown, _init?: RequestInit) => {
    const u = String(url);
    if (u.includes('tenant_access_token')) return tokenRes();
    if (u.includes('/im/v1/messages')) return msg();
    return hook();
  });
}

beforeEach(() => resetLarkAlertTokenCache());

describe('gửi cảnh báo Lark', () => {
  it('đủ app + open_id: gửi tin riêng đúng địa chỉ, dùng token, không đụng webhook', async () => {
    const f = fake();
    expect(await sendLarkAlert(full, 'botHub: thử', asFetch(f))).toBe(true);
    const calls = f.mock.calls;
    expect(calls).toHaveLength(2);
    expect(String(calls[0]![0])).toBe('https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal');
    expect(JSON.parse(String(calls[0]![1]?.body))).toEqual({ app_id: 'cli_x', app_secret: 'sec' });
    expect(String(calls[1]![0])).toBe('https://open.larksuite.com/open-apis/im/v1/messages?receive_id_type=open_id');
    expect((calls[1]![1]?.headers as Record<string, string>).Authorization).toBe('Bearer t-abc');
    const body = JSON.parse(String(calls[1]![1]?.body));
    expect(body).toMatchObject({ receive_id: 'ou_1', msg_type: 'text' });
    expect(JSON.parse(body.content)).toEqual({ text: 'botHub: thử' });
  });

  it('token được dùng lại cho các tin sau, kể cả khi gửi song song', async () => {
    const f = fake();
    await Promise.all([sendLarkAlert(full, 'a', asFetch(f)), sendLarkAlert(full, 'b', asFetch(f)), sendLarkAlert(full, 'c', asFetch(f))]);
    await sendLarkAlert(full, 'd', asFetch(f));
    const tokenCalls = f.mock.calls.filter((c) => String(c[0]).includes('tenant_access_token'));
    expect(tokenCalls).toHaveLength(1);
    expect(f.mock.calls.filter((c) => String(c[0]).includes('/im/v1/messages'))).toHaveLength(4);
  });

  it('token hết hạn thì lấy lại', async () => {
    vi.useFakeTimers();
    try {
      const f = fake();
      await sendLarkAlert(full, 'a', asFetch(f));
      vi.setSystemTime(Date.now() + 2 * 3600_000);
      await sendLarkAlert(full, 'b', asFetch(f));
      expect(f.mock.calls.filter((c) => String(c[0]).includes('tenant_access_token'))).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gửi tin riêng lỗi (mã Lark, HTTP, mạng đứt) thì thử webhook, không ném lỗi', async () => {
    for (const bad of [
      () => new Response(JSON.stringify({ code: 230013 }), { status: 200 }),
      () => new Response('x', { status: 500 }),
      () => { throw new Error('network'); },
    ]) {
      resetLarkAlertTokenCache();
      const f = fake(bad);
      expect(await sendLarkAlert(full, 'x', asFetch(f))).toBe(true);
      expect(String(f.mock.calls.at(-1)![0])).toBe(full.webhook);
    }
  });

  it('lấy token lỗi thì thử webhook; không có webhook thì trả false, không ném lỗi', async () => {
    const f = vi.fn(async (url: unknown) => (String(url).includes('tenant_access_token') ? new Response(JSON.stringify({ code: 10003 }), { status: 200 }) : okRes()));
    expect(await sendLarkAlert(full, 'x', asFetch(f))).toBe(true);
    resetLarkAlertTokenCache();
    expect(await sendLarkAlert({ ...full, webhook: '' }, 'x', asFetch(f))).toBe(false);
    resetLarkAlertTokenCache();
    const down = vi.fn(async () => { throw new Error('down'); });
    expect(await sendLarkAlert(full, 'x', asFetch(down))).toBe(false);
  });

  it('thiếu open_id hoặc app: gửi webhook như cũ (dạng bot tuỳ chỉnh)', async () => {
    for (const c of [{ ...full, openId: '' }, { ...full, appId: '' }, { ...full, appSecret: '' }]) {
      const f = fake();
      expect(await sendLarkAlert(c, 'x', asFetch(f))).toBe(true);
      expect(f.mock.calls).toHaveLength(1);
      expect(f.mock.calls[0]![0]).toBe(full.webhook);
      expect(JSON.parse(String(f.mock.calls[0]![1]?.body))).toEqual({ msg_type: 'text', content: { text: 'x' } });
    }
  });

  it('webhook Lark trả mã lỗi trong thân (HTTP 200) thì tính là lỗi', async () => {
    const f = fake(okRes, () => new Response('{"code":19021}', { status: 200 }));
    expect(await sendLarkAlert({ ...full, openId: '' }, 'x', asFetch(f))).toBe(false);
  });

  it('không cấu hình gì (hoặc webhook không phải https): không gọi mạng, trả false', async () => {
    for (const webhook of ['', 'http://x/hook']) {
      const f = fake();
      const c = { appId: '', appSecret: '', openId: '', webhook };
      expect(larkAlertConfigured(c)).toBe(false);
      expect(await sendLarkAlert(c, 'x', asFetch(f))).toBe(false);
      expect(f).not.toHaveBeenCalled();
    }
    expect(larkAlertConfigured(full)).toBe(true);
    expect(larkAlertConfigured({ ...full, webhook: '' })).toBe(true);
    expect(larkAlertConfigured({ ...full, openId: '' })).toBe(true);
    expect(larkAlertConfigured({ ...full, openId: '', webhook: '' })).toBe(false);
  });

  it('có mã nhóm: bot của app nhắn vào nhóm (receive_id_type=chat_id), không cần open_id', async () => {
    const f = fake();
    const c = { appId: 'cli_x', appSecret: 'sec', openId: '', webhook: '', chatId: 'oc_nhom' };
    expect(larkAlertConfigured(c)).toBe(true);
    expect(await sendLarkAlert(c, 'vào nhóm', asFetch(f))).toBe(true);
    expect(String(f.mock.calls[1]![0])).toBe('https://open.larksuite.com/open-apis/im/v1/messages?receive_id_type=chat_id');
    expect(JSON.parse(String(f.mock.calls[1]![1]?.body))).toMatchObject({ receive_id: 'oc_nhom', msg_type: 'text' });
  });
});

describe('các nhóm Lark mà bot của app đang ở', () => {
  const app = { appId: 'cli_x', appSecret: 'sec' };
  const chatsFetch = (pages: unknown[]) => {
    let i = 0;
    return vi.fn(async (url: unknown) => (String(url).includes('tenant_access_token') ? tokenRes() : new Response(JSON.stringify(pages[i++] ?? { code: 1 }), { status: 200 })));
  };

  it('đọc hết các trang, bỏ dòng thiếu mã nhóm, nhóm chưa có tên vẫn hiện', async () => {
    const f = chatsFetch([
      { code: 0, data: { items: [{ chat_id: 'oc_1', name: 'Ban điều hành' }, { name: 'thiếu mã' }], has_more: true, page_token: 'p2' } },
      { code: 0, data: { items: [{ chat_id: 'oc_2', name: '' }], has_more: false } },
    ]);
    expect(await listLarkBotChats(app, asFetch(f))).toEqual({ ok: true, chats: [{ id: 'oc_1', name: 'Ban điều hành' }, { id: 'oc_2', name: 'Nhóm chưa đặt tên' }] });
    expect(String(f.mock.calls[2]![0])).toContain('page_token=p2');
  });

  it('app thiếu quyền đọc danh sách nhóm thì báo no_scope; chưa cấu hình app thì no_app và không gọi mạng; lỗi khác là failed', async () => {
    expect(await listLarkBotChats(app, asFetch(chatsFetch([{ code: 99991672, msg: 'Access denied' }])))).toEqual({ ok: false, reason: 'no_scope' });
    const f = chatsFetch([]);
    expect(await listLarkBotChats({ appId: '', appSecret: '' }, asFetch(f))).toEqual({ ok: false, reason: 'no_app' });
    expect(f).not.toHaveBeenCalled();
    resetLarkAlertTokenCache();
    expect(await listLarkBotChats(app, asFetch(chatsFetch([{ code: 230001 }])))).toEqual({ ok: false, reason: 'failed' });
  });
});
