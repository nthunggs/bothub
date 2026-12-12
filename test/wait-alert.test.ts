// Báo Lark khi hội thoại chờ nhân viên quá lâu: chọn đúng hội thoại, gửi một tin mỗi hội thoại, lỗi thì thử lại, không cấu hình nơi nhận thì im.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { query } from '../src/db/index.js';
import { resetLarkAlertTokenCache } from '../src/lib/lark-alert.js';
import { alertText, claimWaiting, cleanName, nextAlertDelay, runWaitAlert, startWaitAlertLoop, unclaimWaiting, WAIT_ALERT_BATCH, WAIT_ALERT_MAX_AGE_MINUTES, WAIT_ALERT_EVERY_MS, type WaitingConv } from '../src/worker/wait-alert.js';

const conv = (id: number, over: Partial<WaitingConv> = {}): WaitingConv => ({ id, page_id: 7, page_code: 'SP·GVN', page_name: 'Gymplaza Việt Nam', customer_name: 'Lan', waited_minutes: 17, ...over });
const okFetch = () => vi.fn(async (_u: unknown, _i?: RequestInit) => new Response(JSON.stringify({ code: 0 }), { status: 200 }));
const hook = 'https://open.larksuite.com/open-apis/bot/v2/hook/xxx';
const noApp = { appId: '', appSecret: '', openId: '' };
const base = { alert: { ...noApp, webhook: hook }, baseUrl: 'https://bot.example.com', minutes: 15 };

describe('báo Lark hội thoại chờ nhân viên', () => {
  it('nội dung có mã gian, tên khách, số phút và link mở đúng hội thoại', () => {
    const t = alertText(conv(42), 'https://bot.example.com/');
    expect(t).toContain('SP·GVN');
    expect(t).toContain('Gymplaza Việt Nam');
    expect(t).toContain('Lan');
    expect(t).toContain('17 phút');
    expect(t).toContain('https://bot.example.com/admin/p/7?c=42');
    expect(alertText(conv(1, { customer_name: null, page_code: null }), 'https://x.vn')).toContain('Khách: chưa rõ tên');
  });
  it('mỗi hội thoại chọn được gửi đúng một tin, theo dạng bot tuỳ chỉnh của Lark', async () => {
    const f = okFetch();
    const claim = vi.fn(async () => [conv(1), conv(2)]);
    const r = await runWaitAlert({ ...base, claim, unclaim: vi.fn(), fetchFn: f as unknown as typeof fetch });
    expect(r).toEqual({ sent: 2, failed: 0 });
    expect(claim).toHaveBeenCalledWith(15, WAIT_ALERT_BATCH, null);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe(hook);
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ msg_type: 'text' });
    expect(body.content.text).toContain('?c=1');
  });
  it('có app + open_id thì gửi tin riêng, không cần webhook', async () => {
    resetLarkAlertTokenCache();
    const f = vi.fn(async (_u: unknown, _i?: RequestInit) => new Response(JSON.stringify({ code: 0, tenant_access_token: 't', expire: 7200 }), { status: 200 }));
    const alert = { appId: 'a', appSecret: 's', openId: 'ou_1', webhook: '' };
    expect(await runWaitAlert({ ...base, alert, claim: async () => [conv(1)], unclaim: vi.fn(), fetchFn: f as unknown as typeof fetch })).toEqual({ sent: 1, failed: 0 });
    expect(String(f.mock.calls.at(-1)![0])).toContain('/im/v1/messages');
    resetLarkAlertTokenCache();
  });
  it('chưa cấu hình nơi nhận (webhook trống hoặc không phải https) thì bỏ qua, không đụng DB', async () => {
    for (const webhook of ['', 'http://open.larksuite.com/x', 'ftp://x']) {
      const claim = vi.fn(async () => [conv(1)]);
      expect(await runWaitAlert({ ...base, alert: { ...noApp, webhook }, claim, unclaim: vi.fn(), fetchFn: okFetch() as unknown as typeof fetch })).toEqual({ sent: 0, failed: 0 });
      expect(claim).not.toHaveBeenCalled();
    }
  });
  it('không có hội thoại nào quá hạn thì không gửi gì', async () => {
    const f = okFetch();
    expect(await runWaitAlert({ ...base, claim: async () => [], unclaim: vi.fn(), fetchFn: f as unknown as typeof fetch })).toEqual({ sent: 0, failed: 0 });
    expect(f).not.toHaveBeenCalled();
  });
  it('Lark từ chối (HTTP lỗi, mã lỗi trong thân, mạng đứt) thì bỏ dấu đã báo của đúng hội thoại lỗi để thử lại', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(new Response('{"code":0}', { status: 200 }))
      .mockResolvedValueOnce(new Response('{"code":19021,"msg":"sign match fail"}', { status: 200 }))
      .mockResolvedValueOnce(new Response('x', { status: 500 }))
      .mockRejectedValueOnce(new Error('network'));
    const unclaim = vi.fn(async () => undefined);
    const r = await runWaitAlert({ ...base, claim: async () => [conv(1), conv(2), conv(3), conv(4)], unclaim, fetchFn: f as unknown as typeof fetch });
    expect(r).toEqual({ sent: 1, failed: 3 });
    expect(unclaim).toHaveBeenCalledWith([2, 3, 4]);
  });
});

describe('câu chọn hội thoại cần báo', () => {
  it('chỉ chọn hội thoại giao cho nhân viên, chưa ai nhận, chưa báo, chờ quá ngưỡng; đánh dấu đã báo ngay trong câu lệnh', async () => {
    vi.mocked(query).mockReset().mockResolvedValue([{ id: '7', page_code: 'SP·GVN', page_name: 'G', customer_name: null, waited_minutes: 20 }] as never);
    const rows = await claimWaiting(15, 10);
    expect(rows).toEqual([{ id: 7, page_code: 'SP·GVN', page_name: 'G', customer_name: null, waited_minutes: 20 }]);
    const [sql, params] = vi.mocked(query).mock.calls[0]!;
    const flat = String(sql).replace(/\s+/g, ' ');
    expect(flat).toContain("SET alerted_at = now()");
    expect(flat).toContain("status = 'staff' AND assignee_user_id IS NULL AND alerted_at IS NULL AND waiting_since IS NOT NULL");
    expect(flat).toContain('waiting_since <= now() - make_interval(mins => $1::int)');
    // Hội thoại tồn quá lâu không báo bù: chỉ lấy trong khoảng ngưỡng + WAIT_ALERT_MAX_AGE_MINUTES
    expect(flat).toContain('waiting_since > now() - make_interval(mins => $1::int + $3::int)');
    expect(flat).toContain('FOR UPDATE SKIP LOCKED');
    expect(params).toEqual([15, 10, WAIT_ALERT_MAX_AGE_MINUTES, null]);
    // Bật cảnh báo lên: chỉ lấy hội thoại quá ngưỡng sau mốc bật
    expect(flat).toContain('($4::timestamptz IS NULL OR waiting_since + make_interval(mins => $1::int) > $4::timestamptz)');
  });
  it('bỏ dấu đã báo chỉ với hội thoại vẫn đang chờ, và bỏ qua khi danh sách rỗng', async () => {
    vi.mocked(query).mockReset().mockResolvedValue([]);
    await unclaimWaiting([]);
    expect(query).not.toHaveBeenCalled();
    await unclaimWaiting([3, 4]);
    const [sql, params] = vi.mocked(query).mock.calls[0]!;
    expect(String(sql)).toContain("status = 'staff' AND assignee_user_id IS NULL");
    expect(params).toEqual([[3, 4]]);
  });
});

describe('tên khách trong tin báo', () => {
  it('bỏ xuống dòng và < >, cắt 60 ký tự', () => {
    expect(cleanName('Lan\n<b>@all</b>\r\nhttp://x')).toBe('Lan b @all /b http://x');
    expect(cleanName('a'.repeat(100))).toHaveLength(60);
    expect(cleanName('  \n ')).toBe('chưa rõ tên');
    expect(cleanName(null)).toBe('chưa rõ tên');
    expect(alertText(conv(1, { customer_name: 'X\n<script>' }), 'https://b.vn').split('\n')).toHaveLength(4);
  });
});

describe('vòng báo Lark riêng', () => {
  it('lỗi hết thì gấp đôi tối đa 15 phút; có tin đi được hoặc không có gì thì về 1 phút', () => {
    let d = WAIT_ALERT_EVERY_MS;
    d = nextAlertDelay(d, { sent: 0, failed: 2 });
    expect(d).toBe(120_000);
    for (let i = 0; i < 10; i++) d = nextAlertDelay(d, { sent: 0, failed: 1 });
    expect(d).toBe(15 * 60_000);
    expect(nextAlertDelay(d, { sent: 1, failed: 1 })).toBe(WAIT_ALERT_EVERY_MS);
    expect(nextAlertDelay(d, { sent: 0, failed: 0 })).toBe(WAIT_ALERT_EVERY_MS);
  });
  it('mỗi lúc chỉ một lượt chạy, lỗi thì giãn lượt sau, dừng được', async () => {
    vi.useFakeTimers();
    try {
      let release!: (v: { sent: number; failed: number }) => void;
      const run = vi.fn(() => new Promise<{ sent: number; failed: number }>((r) => { release = r; }));
      const stop = startWaitAlertLoop(run);
      await vi.advanceTimersByTimeAsync(WAIT_ALERT_EVERY_MS);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5 * WAIT_ALERT_EVERY_MS); // lượt đầu chưa xong: không chạy chồng
      expect(run).toHaveBeenCalledTimes(1);
      release({ sent: 0, failed: 1 }); // lỗi: lượt sau cách 2 phút
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(WAIT_ALERT_EVERY_MS);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(WAIT_ALERT_EVERY_MS);
      expect(run).toHaveBeenCalledTimes(2);
      stop();
      release({ sent: 0, failed: 0 });
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
