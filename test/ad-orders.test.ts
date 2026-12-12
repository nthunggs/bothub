import { describe, expect, it } from 'vitest';
import { attribute, psidOfTags, vnDayStartUtc } from '../eval/ad-orders.js';

const order = (id: string, psid: string, total: number, cancelled = false) => ({ id, created_on: '2026-12-03T05:00:00Z', cancelled_on: cancelled ? '2026-12-03T06:00:00Z' : null, total_price: total, tags: `ChatOmniAI, channel_user_id_${psid}, page_id_352340000000002` });

describe('đơn chat theo quảng cáo', () => {
  it('đọc mã khách từ thẻ đơn; ngày Việt Nam về UTC', () => {
    expect(psidOfTags('ChatOmniAI, channel_user_id_2683900000000003, page_id_1')).toBe('2683900000000003');
    expect(psidOfTags('web')).toBeNull();
    expect(vnDayStartUtc('2026-12-03').toISOString()).toBe('2026-12-02T17:00:00.000Z');
  });
  it('khách bấm 2 quảng cáo: tính cho quảng cáo đầu tiên hoặc gần nhất tuỳ cách; đơn huỷ đếm riêng; đơn không khớp bỏ qua', () => {
    const touches = [
      { psid: '111', ad_id: 'A', at: '2026-12-03T01:00:00Z' },
      { psid: '111', ad_id: 'B', at: '2026-12-04T01:00:00Z' },
      { psid: '222', ad_id: 'B', at: '2026-12-03T02:00:00Z' },
    ];
    const orders = [order('1', '111', 1_000_000), order('2', '222', 500_000, true), order('3', '999', 700_000)];
    const first = attribute(touches, orders, 'first');
    expect(first.matched).toBe(2);
    expect(first.rows).toEqual([
      { ad_id: 'A', conversations: 1, orders: 1, value: 1_000_000, cancelled: 0 },
      { ad_id: 'B', conversations: 1, orders: 0, value: 0, cancelled: 1 },
    ]);
    const last = attribute(touches, orders, 'last');
    expect(last.rows).toEqual([{ ad_id: 'B', conversations: 2, orders: 1, value: 1_000_000, cancelled: 1 }]);
  });
});
