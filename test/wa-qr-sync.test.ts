// Kéo tin cũ và danh sách đồng bộ của gian WhatsApp quét mã phía botHub: mốc ngày giờ Việt Nam, đọc kết quả bằng lời thường,
// tin kéo về mang dấu backfill, lời gọi cầu nối đúng hợp đồng, nhật ký không lộ số đầy đủ.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { parseBridgeEvents } from '../src/channels/bridge/parse.js';
import { getSyncList, historyPullStatus, setSyncList, startHistoryPull } from '../src/channels/whatsapp-qr/client.js';
import { isBackfill } from '../src/inbox/repo.js';
import { last3, normalizePhone, pullErrorText, pullResultText, sinceForDays } from '../src/inbox/wa-qr-pull.js';

const jsonRes = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

describe('mốc ngày', () => {
  it('3 ngày gần nhất lúc 00:18 ngày 11/12/2026 giờ Việt Nam = từ 00:00 ngày 08/12', () => {
    const now = Date.parse('2026-12-10T17:18:00Z');
    expect(sinceForDays(3, now)).toBe(Date.parse('2026-12-07T17:00:00Z'));
    expect(sinceForDays(7, now)).toBe(Date.parse('2026-12-03T17:00:00Z'));
  });
  it('cuối ngày vẫn tính theo ngày Việt Nam, không theo UTC', () => {
    expect(sinceForDays(3, Date.parse('2026-12-11T16:59:00Z'))).toBe(Date.parse('2026-12-07T17:00:00Z'));
    expect(sinceForDays(3, Date.parse('2026-12-11T17:01:00Z'))).toBe(Date.parse('2026-12-08T17:00:00Z'));
  });
});

describe('số điện thoại', () => {
  it('chuẩn hoá quốc tế; nhật ký chỉ 3 số cuối', () => {
    expect(normalizePhone('+1 (415) 555-0101')).toBe('14155550101');
    expect(normalizePhone('0901234567')).toBeNull();
    expect(last3('14155550101')).toBe('…101');
  });
});

describe('kết quả bằng lời thường', () => {
  const base = { state: 'done' as const, conversation_id: 'm:1', count: 0, oldest_at: null, newest_at: null, started_at: 1 };
  it('có tin: số tin và khoảng ngày; không có: nói rõ điện thoại không trả', () => {
    const t = pullResultText({ ...base, count: 42, oldest_at: Date.parse('2026-12-08T03:00:00Z') / 1000, newest_at: Date.parse('2026-12-10T10:00:00Z') / 1000, ended: 'since' });
    expect(t).toBe('Đã kéo 42 tin, từ 08/12/2026 đến 10/12/2026.');
    expect(pullResultText({ ...base, ended: 'empty' })).toBe('Điện thoại không trả tin nào.');
    expect(pullResultText({ ...base, ended: 'no_reply' })).toContain('không trả lời');
  });
  it('lý do từ chối đọc được', () => {
    expect(pullErrorText('rate_limited')).toContain('5 lượt');
    expect(pullErrorText('not_in_sync_list')).toContain('danh sách');
  });
});

describe('tin kéo về từ cầu nối', () => {
  it('meta.backfill đi qua: tin được đánh dấu lịch sử, giữ giờ gốc và người gửi', () => {
    const [cust, staff] = parseBridgeEvents('whatsapp_qr', {
      events: [
        { source: 'whatsapp_qr', account: 'wa_1', conversation_id: 'm:14155550101', message_id: 'OLD000001', sender: 'customer', text: 'hi', attachments: [], created_at: 1_796_000_000, meta: { customer_id: '14155550101', customer_name: null, backfill: true } },
        { source: 'whatsapp_qr', account: 'wa_1', conversation_id: 'm:14155550101', message_id: 'OLD000002', sender: 'shop_staff', text: 'hello', attachments: [], created_at: 1_796_000_100, meta: { customer_id: '14155550101', customer_name: null, backfill: true } },
      ],
    });
    expect(isBackfill(cust!)).toBe(true);
    expect(cust).toMatchObject({ sender: 'customer', at: new Date(1_796_000_000_000).toISOString(), dedupeKey: 'bridge:whatsapp_qr:wa_1:OLD000001' });
    expect(staff).toMatchObject({ sender: 'staff', at: new Date(1_796_000_100_000).toISOString() });
  });
});

describe('lời gọi cầu nối', () => {
  it('kéo tin: gửi đúng mã hội thoại, mốc, hạn ngày; đọc tiến độ; đặt và đọc danh sách', async () => {
    const calls: { url: string; body: string }[] = [];
    const f = vi.fn(async (url: URL | string, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, body: String(init?.body ?? '') });
      if (u.includes('/history/pull')) return jsonRes({ ok: true });
      if (u.includes('/history/status')) return jsonRes({ ok: true, state: 'done', conversation_id: 'm:14155550101', count: 3, oldest_at: 10, newest_at: 20, ended: 'since', started_at: 5 });
      if (u.includes('/sync-list') && init?.method === 'POST') return jsonRes({ ok: true, count: 1 });
      return jsonRes({ ok: true, phones: ['14155550101'], dropped: 4 });
    }) as unknown as typeof fetch;
    expect(await startHistoryPull('wa_1', 'm:14155550101', { sinceMs: 123, max: 300, anchor: { messageId: 'ABCD1234', fromMe: true, atMs: 999 } }, f)).toEqual({ ok: true });
    expect(JSON.parse(calls[0]!.body)).toEqual({ account: 'wa_1', conversation_id: 'm:14155550101', max: 300, since_ms: 123, anchor: { message_id: 'ABCD1234', from_me: true, at_ms: 999 } });
    expect(await historyPullStatus('wa_1', f)).toMatchObject({ state: 'done', count: 3, ended: 'since' });
    expect(await setSyncList('wa_1', ['14155550101'], f)).toBe(true);
    expect(await getSyncList('wa_1', f)).toEqual({ phones: ['14155550101'], dropped: 4 });
  });
  it('cầu nối từ chối: trả mã lỗi', async () => {
    const f = vi.fn(async () => jsonRes({ ok: false, error: 'rate_limited' })) as unknown as typeof fetch;
    expect(await startHistoryPull('wa_1', 'm:14155550101', {}, f)).toEqual({ ok: false, error: 'rate_limited' });
  });
});
