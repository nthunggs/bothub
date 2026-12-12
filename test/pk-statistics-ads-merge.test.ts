import { describe, expect, it } from 'vitest';
import { groupByPost, mergeAds, tableRows, totalRow, type NewSource } from '../web/src/pk/statistics/ads-merge';
import type { AdMetrics, AdsDashData, DashAdRow } from '../web/src/pk/statistics/types';

const m = (o: Partial<AdMetrics>): AdMetrics => ({ conversations: 0, newCust: 0, phones: 0, phoneRate: null, avgRespMs: null, responded: 0, closed: 0, cost: null, ...o });
const dashAd = (o: Partial<DashAdRow> & { adId: string }): DashAdRow => ({
  name: null, campaign: null, status: null, creative: null, body: null, thumbnail: null, sampleConversationId: null, postId: null, account: null,
  spend: null, impressions: null, clicks: null, metaConversations: null, metaOrders: null, metaRevenue: null,
  conversations: 0, won: 0, sapoOrders: 0, sapoRevenue: 0, reasons: {}, flags: [], ...o,
});

const label = (p: string | undefined): string => (p === 'facebook' ? 'Facebook' : p ?? '');

const a: NewSource = {
  keys: ['2026-12-01', '2026-12-02'],
  byDay: [
    { key: '2026-12-01', ...m({ conversations: 2, newCust: 1, phones: 1, phoneRate: 0.5, avgRespMs: 60_000, responded: 1, closed: 1 }) },
    { key: '2026-12-02', ...m({ conversations: 1 }) },
  ],
  total: m({ conversations: 3, newCust: 1, phones: 1, phoneRate: 1 / 3, avgRespMs: 60_000, responded: 1, closed: 1 }),
  byAd: [
    { key: 'A1', adId: 'A1', name: 'QC A1', platform: 'facebook', ...m({ conversations: 2, newCust: 1, phones: 1, phoneRate: 0.5, avgRespMs: 60_000, responded: 1, closed: 1 }) },
    { key: 'A9', adId: 'A9', name: 'QC chỉ có hội thoại mới', platform: 'facebook', ...m({ conversations: 1 }) },
  ],
  byPage: [{ key: '5', name: 'Gian 5', ...m({ conversations: 3, phones: 1, phoneRate: 1 / 3 }) }],
  closeLabels: ['Đã chốt đơn'],
};

const d: AdsDashData = {
  days: [
    { day: '2026-12-01', revenueAll: 10_000_000, ordersAll: 10, spend: 300_000, adRevenue: 1_000_000, adOrders: 2 },
    { day: '2026-12-02', revenueAll: 8_000_000, ordersAll: 8, spend: 200_000, adRevenue: 0, adOrders: 0 },
  ],
  total: { revenueAll: 18_000_000, ordersAll: 18, spend: 500_000, metaOrders: 4, metaRevenue: 2_000_000, adRevenue: 1_000_000, adOrders: 2, conversations: 5, won: 2 },
  sources: [],
  ads: [
    dashAd({ adId: 'A1', creative: 'Mẫu A1', postId: '111_P1', spend: 300_000, conversations: 3, won: 1, sapoOrders: 1, sapoRevenue: 600_000, reasons: { r1: 1 } }),
    dashAd({ adId: 'A2', postId: 'P1', spend: 200_000, conversations: 2, won: 1, sapoOrders: 1, sapoRevenue: 400_000, reasons: { r1: 1 }, flags: [{ key: 'no_order', text: 'cờ' }] }),
  ],
  reasons: [{ key: 'r1', label: 'Lý do 1' }],
  reasonTotals: { r1: 2 },
  attributionDays: 7,
  flagNoOrderDays: 3,
  flagMetaRatio: 3,
  flagged: 1,
  status: { adsAccounts: 1, adsLastSync: null, adsError: null, salesStores: 1, salesLastSync: null, currency: 'VND' },
};

describe('gộp tab Quảng cáo và Dashboard Ads', () => {
  it('nối từng quảng cáo theo mã, quảng cáo chỉ có hội thoại mới nằm cuối', () => {
    const rows = mergeAds(d.ads, a.byAd, label);
    expect(rows.map((r) => r.adId)).toEqual(['A1', 'A2', 'A9']);
    expect(rows[0]!.nc.conversations).toBe(2);
    expect(rows[0]!.platform).toBe('Facebook');
    expect(rows[1]!.nc.conversations).toBe(0);
    expect(rows[2]!.spend).toBeNull();
    expect(rows[2]!.name).toBe('QC chỉ có hội thoại mới');
  });

  it('từng quảng cáo: số tiền và chốt đúng như Dashboard Ads cũ, số hội thoại mới đúng như tab Quảng cáo cũ', () => {
    const r = tableRows('ad', a, d, false, label);
    const a1 = r.find((x) => x.adId === 'A1')!;
    expect(a1).toMatchObject({ name: 'Mẫu A1', spend: 300_000, sapoOrders: 1, sapoRevenue: 600_000, costPerOrder: 300_000, roas: 2, touches: 3, closeRate: 1 / 3 });
    expect(a1).toMatchObject({ newConv: 2, newCust: 1, phones: 1, phoneRate: 0.5, avgRespMs: 60_000, closedTag: 1, reasons: 'Lý do 1 (1)' });
    expect(tableRows('ad', a, d, true, label).map((x) => x.adId)).toEqual(['A2']);
  });

  it('theo bài: gom quảng cáo cùng bài, cộng cả số hội thoại mới và trung bình phản hồi theo trọng số', () => {
    const g = groupByPost(mergeAds(d.ads, a.byAd, label));
    const p1 = g.find((x) => x.adId === 'A1')!;
    expect(p1.adCount).toBe(2);
    expect(p1.spend).toBe(500_000);
    expect(p1.sapoRevenue).toBe(1_000_000);
    expect(p1.nc).toMatchObject({ conversations: 2, responded: 1, respSum: 60_000 });
    expect(p1.reasons).toEqual({ r1: 2 });
    const row = tableRows('post', a, d, false, label).find((x) => x.key === 'p:P1')!;
    expect(row).toMatchObject({ spend: 500_000, roas: 2, campaign: null, avgRespMs: 60_000 });
  });

  it('theo ngày: tiền theo ngày của Dashboard, hội thoại mới theo ngày của tab Quảng cáo; tỉ lệ chốt để trống', () => {
    const r = tableRows('day', a, d, false, label);
    expect(r.map((x) => x.key)).toEqual(['2026-12-01', '2026-12-02']);
    expect(r[0]).toMatchObject({ spend: 300_000, sapoOrders: 2, sapoRevenue: 1_000_000, revenueAll: 10_000_000, newConv: 2, closeRate: null });
    expect(r[1]).toMatchObject({ spend: 200_000, roas: 0, costPerOrder: null, newConv: 1 });
  });

  it('theo gian: cột tiền để trống, số hội thoại mới như tab Quảng cáo cũ', () => {
    const [p] = tableRows('page', a, d, false, label);
    expect(p).toMatchObject({ name: 'Gian 5', spend: null, sapoRevenue: null, roas: null, newConv: 3, phones: 1 });
  });

  it('chưa kết nối tài khoản quảng cáo: chi phí để trống ở dòng và dòng Tổng', () => {
    const noAds = { ...d, ads: d.ads.map((x) => ({ ...x, spend: null })), status: { ...d.status, adsAccounts: 0 } };
    expect(tableRows('day', a, noAds, false, label)[0]).toMatchObject({ spend: null, costPerOrder: null, roas: null });
    expect(totalRow(a, noAds)).toMatchObject({ spend: null, metaOrders: null, sapoRevenue: 1_000_000 });
  });

  it('dòng Tổng lấy nguyên tổng của hai nguồn', () => {
    expect(totalRow(a, d)).toMatchObject({ spend: 500_000, sapoOrders: 2, sapoRevenue: 1_000_000, roas: 2, touches: 5, closeRate: 0.4, newConv: 3, newCust: 1, phoneRate: 1 / 3, avgRespMs: 60_000, closedTag: 1, revenueAll: 18_000_000 });
  });
});
