// Gom số liệu quảng cáo (hàm thuần): khách mới chỉ tính một lần, phản hồi đầu theo giờ làm việc, gom theo ngày, quảng cáo và gian.
import { describe, expect, it } from 'vitest';
import { adsStats, firstHumanReplies, type AdConv } from '../src/server/pk-statistics/ads.js';
import { DEFAULT_WORK_HOURS } from '../src/server/pk-statistics/time.js';

const vn = (s: string): number => Date.parse(`${s.replace(' ', 'T')}:00+07:00`);
const R = { from: vn('2026-11-10 00:00'), to: vn('2026-11-12 00:00') };
const conv = (o: Partial<AdConv> & { conv: number }): AdConv => ({
  page: 1, adId: 'AD1', title: null, platform: 'facebook', firstAt: vn('2026-11-10 09:00'), key: `1:c${o.conv}`, isNew: true, hasPhone: false, closed: false, custAt: null, replyAt: null, ...o,
});

describe('adsStats', () => {
  it('kỳ trống: toàn số 0, tỉ lệ và phản hồi là null, đủ khoá ngày', () => {
    const r = adsStats([], R, new Map(), new Map(), []);
    expect(r.keys).toEqual(['2026-11-10', '2026-11-11']);
    expect(r.total).toMatchObject({ conversations: 0, newCust: 0, phoneRate: null, avgRespMs: null, cost: null });
    expect(r.byAd).toEqual([]);
  });

  it('một khách có hai hội thoại quảng cáo chỉ là một khách mới; phản hồi chỉ tính hội thoại đã có người trả lời', () => {
    const r = adsStats(
      [
        conv({ conv: 1, key: '1:X', custAt: vn('2026-11-10 09:00'), replyAt: vn('2026-11-10 09:10'), hasPhone: true, closed: true, title: 'Giảm giá' }),
        conv({ conv: 2, key: '1:X', firstAt: vn('2026-11-10 15:00'), adId: 'AD2' }),
        conv({ conv: 3, key: '1:Y', firstAt: vn('2026-11-11 10:00'), custAt: vn('2026-11-11 10:00'), replyAt: vn('2026-11-11 10:30'), isNew: false }),
      ],
      R,
      new Map(),
      new Map([[1, 'Gian 1']]),
      ['Đã chốt đơn'],
    );
    expect(r.total).toMatchObject({ conversations: 3, newCust: 1, phones: 1, closed: 1, responded: 2 });
    expect(r.total.avgRespMs).toBe(20 * 60_000);
    expect(r.total.phoneRate).toBeCloseTo(1 / 3);
    expect(r.byDay.map((d) => d.conversations)).toEqual([2, 1]);
    expect(r.byAd.map((a) => [a.key, a.name, a.conversations])).toEqual([['AD1', 'Giảm giá', 2], ['AD2', 'Quảng cáo AD2', 1]]);
    expect(r.byPage).toHaveLength(1);
    expect(r.byPage[0]).toMatchObject({ name: 'Gian 1', conversations: 3 });
  });

  it('thời gian chờ ngoài giờ làm việc không tính', () => {
    const r = adsStats([conv({ conv: 1, custAt: vn('2026-11-10 21:50'), replyAt: vn('2026-11-11 08:10') })], R, new Map([[1, DEFAULT_WORK_HOURS]]), new Map(), []);
    expect(r.total.avgRespMs).toBe(20 * 60_000);
  });
});

describe('firstHumanReplies', () => {
  const sec = (s: string): number => Date.parse(`2026-11-10T${s}+07:00`);
  const m = (conv: number, sender: 'customer' | 'bot' | 'staff', at: string, staff: number | null = null, type: string | null = null) => ({ conv, sender, staff, at: sec(at), type });

  it('tin máy trả lời không phải phản hồi đầu: lấy tin của người đầu tiên sau tin khách', () => {
    const r = firstHumanReplies([
      // Hội thoại 1: tin trang ngoài botHub đến sau 3 giây là tin tự động, nhân viên trả lời thật lúc 09:20
      m(1, 'customer', '09:00:00'),
      m(1, 'staff', '09:00:03'),
      m(1, 'staff', '09:20:00', 7),
      // Hội thoại 2: thẻ voucher của sàn là tin tự động dù đến sau 5 phút; chưa có người trả lời
      m(2, 'customer', '10:00:00'),
      m(2, 'staff', '10:05:00', null, 'voucher'),
      // Hội thoại 3: nhân viên bấm gửi từ botHub sau 4 giây vẫn là người trả lời
      m(3, 'customer', '11:00:00'),
      m(3, 'staff', '11:00:04', 7),
      // Hội thoại 4: tin trang ngoài botHub sau 2 phút (trả lời từ Pancake) là người trả lời
      m(4, 'customer', '12:00:00'),
      m(4, 'staff', '12:02:00'),
    ]);
    expect(r.get(1)).toBe(sec('09:20:00'));
    expect(r.has(2)).toBe(false);
    expect(r.get(3)).toBe(sec('11:00:04'));
    expect(r.get(4)).toBe(sec('12:02:00'));
  });

  it('lời chào gửi trước khi khách nhắn không phải phản hồi', () => {
    const r = firstHumanReplies([m(1, 'staff', '08:59:00'), m(1, 'customer', '09:00:00'), m(1, 'staff', '09:30:00', 7)]);
    expect(r.get(1)).toBe(sec('09:30:00'));
  });
});
