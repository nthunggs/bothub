// Worker canh máy chủ botHub (không cần DB, không gọi mạng): hỏng 3 lần liền mới báo Lark một tin, sống lại báo một tin.
import { describe, expect, it } from 'vitest';
import { resetLarkAlertTokenCache } from '../src/lib/lark-alert.js';
import { buildLarkAlertConfig, LARK_WEBHOOK_RE, type LarkAlertState } from '../src/lib/lark-alert-settings.js';
import { createServerWatch, currentServerWatchAlert, WATCH_FAILS_TO_ALERT } from '../src/worker/server-watch.js';

const noApp = { appId: '', appSecret: '', openId: '' };

function setup(webhook = 'https://open.larksuite.com/open-apis/bot/v2/hook/x') {
  let up = true;
  const sent: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('/healthz')) {
      if (!up) throw new Error('timeout');
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    sent.push((JSON.parse(String(init?.body)) as { content: { text: string } }).content.text);
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  return { tick: createServerWatch({ url: 'http://bot-cs-server:3410/healthz', alert: { ...noApp, webhook }, fetchFn }), sent, set: (v: boolean) => { up = v; } };
}

describe('canh máy chủ botHub', () => {
  it('ngắt ngắn (dưới 3 lần kiểm, như lúc cài bản mới) không báo; hỏng 3 lần liền báo đúng một tin; sống lại báo một tin', async () => {
    const w = setup();
    expect(await w.tick()).toBe('ok');
    w.set(false);
    expect(await w.tick()).toBe('fail');
    w.set(true);
    expect(await w.tick()).toBe('ok');
    expect(w.sent).toEqual([]);

    w.set(false);
    for (let i = 1; i < WATCH_FAILS_TO_ALERT; i++) expect(await w.tick()).toBe('fail');
    expect(await w.tick()).toBe('alerted');
    expect(await w.tick()).toBe('fail');
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]).toContain('Máy chủ không trả lời 3 lần kiểm liên tiếp');
    w.set(true);
    expect(await w.tick()).toBe('recovered');
    expect(await w.tick()).toBe('ok');
    expect(w.sent).toHaveLength(2);
  });

  it('chưa đặt webhook Lark: vẫn theo dõi, không gọi ra ngoài', async () => {
    const w = setup('');
    w.set(false);
    for (let i = 0; i < WATCH_FAILS_TO_ALERT; i++) await w.tick();
    expect(w.sent).toEqual([]);
  });

  it('có app + open_id: báo bằng tin riêng, không cần webhook', async () => {
    resetLarkAlertTokenCache();
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(String(url));
      if (String(url).includes('/healthz')) throw new Error('timeout');
      return new Response(JSON.stringify({ code: 0, tenant_access_token: 't', expire: 7200 }), { status: 200 });
    }) as unknown as typeof fetch;
    const tick = createServerWatch({ url: 'http://x/healthz', alert: { appId: 'a', appSecret: 's', openId: 'ou_1', webhook: '' }, fetchFn });
    for (let i = 0; i < WATCH_FAILS_TO_ALERT; i++) await tick();
    expect(urls.filter((u) => u.includes('/im/v1/messages'))).toHaveLength(1);
    resetLarkAlertTokenCache();
  });

  it('cảnh báo máy chủ tắt trong Cài đặt: vẫn theo dõi nhưng không gửi; bật lại thì gửi theo nơi nhận hiện hành', async () => {
    let on = false;
    const sent: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      if (String(url).includes('/healthz')) throw new Error('timeout');
      sent.push(String(init?.body));
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const hook = 'https://open.larksuite.com/open-apis/bot/v2/hook/abcdefgh';
    const mk = () => createServerWatch({ url: 'http://x/healthz', alert: async () => (on ? { ...noApp, webhook: hook } : null), fetchFn });
    let tick = mk();
    for (let i = 0; i < WATCH_FAILS_TO_ALERT; i++) await tick();
    expect(sent).toEqual([]);
    on = true;
    tick = mk();
    for (let i = 0; i < WATCH_FAILS_TO_ALERT; i++) await tick();
    expect(sent).toHaveLength(1);
  });

  it('nơi nhận lấy từ Cài đặt; không đọc được DB thì gửi theo .env để tin vẫn đi', async () => {
    const config = { ...noApp, webhook: 'https://open.larksuite.com/open-apis/bot/v2/hook/abcdefgh' };
    const state = (serverWatchEnabled: boolean): LarkAlertState => ({ route: 'webhook', serverWatchEnabled, waitEnabled: false, waitOnAt: null, recipientOpenId: '', webhook: config.webhook, config });
    expect(await currentServerWatchAlert(async () => state(true))).toEqual(config);
    expect(await currentServerWatchAlert(async () => state(false))).toBeNull();
    const fallback = await currentServerWatchAlert(async () => { throw new Error('db down'); });
    expect(fallback).toMatchObject({ openId: process.env.LARK_ALERT_OPEN_ID ?? '', webhook: process.env.LARK_ALERT_WEBHOOK ?? '' });
  });

  it('gửi qua bot nhóm thì chỉ dùng webhook; gửi tin riêng thì webhook là đường dự phòng; webhook phải là địa chỉ bot của Lark', () => {
    const i = { appId: 'a', appSecret: 's', recipientOpenId: 'ou_1', webhook: 'https://open.larksuite.com/open-apis/bot/v2/hook/abcdefgh' };
    expect(buildLarkAlertConfig({ ...i, route: 'webhook' })).toEqual({ appId: '', appSecret: '', openId: '', webhook: i.webhook });
    expect(buildLarkAlertConfig({ ...i, route: 'direct' })).toEqual({ appId: 'a', appSecret: 's', openId: 'ou_1', webhook: i.webhook });
    expect(LARK_WEBHOOK_RE.test(i.webhook)).toBe(true);
    expect(LARK_WEBHOOK_RE.test('https://open.feishu.cn/open-apis/bot/v2/hook/abcdefgh')).toBe(true);
    expect(LARK_WEBHOOK_RE.test('http://open.larksuite.com/open-apis/bot/v2/hook/abcdefgh')).toBe(false);
    expect(LARK_WEBHOOK_RE.test('https://open.larksuite.com.evil.io/open-apis/bot/v2/hook/abcdefgh')).toBe(false);
    expect(LARK_WEBHOOK_RE.test('https://open.larksuite.com/open-apis/bot/v2/hook/abcdefgh?x=1')).toBe(false);
  });

  it('máy chủ trả ok:false (mất cơ sở dữ liệu) cũng tính là hỏng', async () => {
    const sent: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      if (String(url).includes('/healthz')) return new Response(JSON.stringify({ ok: false }), { status: 503 });
      sent.push(String(init?.body));
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const tick = createServerWatch({ url: 'http://x/healthz', alert: { ...noApp, webhook: 'https://open.larksuite.com/hook' }, fetchFn });
    for (let i = 0; i < WATCH_FAILS_TO_ALERT; i++) await tick();
    expect(sent).toHaveLength(1);
  });
});
