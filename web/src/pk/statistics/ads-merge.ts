// Tab Quảng cáo gộp hai nguồn số liệu: /pk/statistics/ads (hội thoại MỚI bắt đầu từ quảng cáo: khách mới, số điện thoại, phản hồi đầu, thẻ chốt)
// và /pk/statistics/ads-dashboard (chi phí Meta, hội thoại theo LẦN BẤM quảng cáo, đơn và doanh thu Sapo, lý do không chốt, cờ cần xem).
// Hai cách đếm hội thoại khác nhau nên giữ cả hai cột, không cộng lẫn. Hàm thuần để kiểm được.
import type { ExportRow } from './table-export';
import type { AdMetrics, AdRow, AdsDashData, DashAdRow } from './types';

/** Số liệu hội thoại mới từ quảng cáo, dạng cộng dồn được (trung bình phản hồi giữ tổng và số hội thoại được trả lời). */
export interface NewConv {
  conversations: number;
  newCust: number;
  phones: number;
  responded: number;
  respSum: number;
  closed: number;
}

export const ZERO_NEW: NewConv = { conversations: 0, newCust: 0, phones: 0, responded: 0, respSum: 0, closed: 0 };

export const fromMetrics = (m: AdMetrics): NewConv => ({
  conversations: m.conversations,
  newCust: m.newCust,
  phones: m.phones,
  responded: m.responded,
  respSum: m.avgRespMs === null ? 0 : m.avgRespMs * m.responded,
  closed: m.closed,
});

const addNew = (a: NewConv, b: NewConv): NewConv => ({
  conversations: a.conversations + b.conversations,
  newCust: a.newCust + b.newCust,
  phones: a.phones + b.phones,
  responded: a.responded + b.responded,
  respSum: a.respSum + b.respSum,
  closed: a.closed + b.closed,
});

/** Ô số liệu hội thoại mới. `hasClose` = hệ thống có thẻ chốt đơn; không có thì cột thẻ chốt để trống. */
export function newConvCells(m: NewConv, hasClose: boolean): ExportRow {
  return {
    newConv: m.conversations,
    newCust: m.newCust,
    phones: m.phones,
    phoneRate: m.conversations ? m.phones / m.conversations : null,
    avgRespMs: m.responded ? m.respSum / m.responded : null,
    closedTag: hasClose ? m.closed : null,
  };
}

/** Ô tiền: chi phí (null = chưa có số liệu Meta), đơn và doanh thu Sapo, chi phí trên đơn, ROAS thực. */
export function moneyCells(spend: number | null, sapoOrders: number, sapoRevenue: number): ExportRow {
  return {
    spend: spend === null ? null : Math.round(spend),
    sapoOrders,
    sapoRevenue,
    costPerOrder: spend === null || !sapoOrders ? null : Math.round(spend / sapoOrders),
    roas: spend ? Math.round((sapoRevenue / spend) * 100) / 100 : null,
  };
}

export interface MergedAd extends DashAdRow {
  /** Số quảng cáo trong dòng (1 khi xem từng quảng cáo; >1 khi nhiều quảng cáo dùng chung một bài) */
  adCount: number;
  platform: string | null;
  nc: NewConv;
}

/** Mã bài không kèm mã trang ("123_456" → "456"): nhiều quảng cáo dùng chung một bài thì gom về một dòng */
export const postKey = (postId: string | null): string | null => (postId ? postId.slice(postId.lastIndexOf('_') + 1) || null : null);
const add = (a: number | null, b: number | null): number | null => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/**
 * Nối từng quảng cáo của hai nguồn theo mã quảng cáo. Thứ tự giữ như Dashboard (theo chi phí rồi hội thoại);
 * quảng cáo chỉ có hội thoại mới mà không có lần bấm, chi phí hay đơn nằm cuối, theo số hội thoại mới.
 */
export function mergeAds(dash: DashAdRow[], newByAd: AdRow[], platformLabel: (p: string | undefined) => string): MergedAd[] {
  const fresh = new Map(newByAd.filter((r) => r.adId).map((r) => [r.adId!, r]));
  const out: MergedAd[] = dash.map((r) => {
    const f = fresh.get(r.adId);
    fresh.delete(r.adId);
    return { ...r, adCount: 1, platform: f ? platformLabel(f.platform) || null : null, nc: f ? fromMetrics(f) : ZERO_NEW };
  });
  for (const f of [...fresh.values()].sort((a, b) => b.conversations - a.conversations)) {
    out.push({
      adId: f.adId!, name: f.name, campaign: null, status: null, creative: null, body: null, thumbnail: null, sampleConversationId: null, postId: null, account: null,
      spend: null, impressions: null, clicks: null, metaConversations: null, metaOrders: null, metaRevenue: null,
      conversations: 0, won: 0, sapoOrders: 0, sapoRevenue: 0, reasons: {}, flags: [],
      adCount: 1, platform: platformLabel(f.platform) || null, nc: fromMetrics(f),
    });
  }
  return out;
}

/** Gom các quảng cáo dùng chung một bài: cộng số liệu, gộp lý do và cờ; tên và ảnh lấy của quảng cáo đứng trước (danh sách đã sắp theo chi phí). */
export function groupByPost(ads: MergedAd[]): MergedAd[] {
  const by = new Map<string, MergedAd>();
  for (const r of ads) {
    const key = postKey(r.postId) ?? `ad:${r.adId}`;
    const g = by.get(key);
    if (!g) {
      by.set(key, { ...r, reasons: { ...r.reasons }, flags: [...r.flags], nc: { ...r.nc } });
      continue;
    }
    g.adCount++;
    g.spend = add(g.spend, r.spend);
    g.impressions = add(g.impressions, r.impressions);
    g.clicks = add(g.clicks, r.clicks);
    g.metaConversations = add(g.metaConversations, r.metaConversations);
    g.metaOrders = add(g.metaOrders, r.metaOrders);
    g.metaRevenue = add(g.metaRevenue, r.metaRevenue);
    g.conversations += r.conversations;
    g.won += r.won;
    g.sapoOrders += r.sapoOrders;
    g.sapoRevenue += r.sapoRevenue;
    g.nc = addNew(g.nc, r.nc);
    for (const [k, v] of Object.entries(r.reasons)) g.reasons[k] = (g.reasons[k] ?? 0) + v;
    g.flags.push(...r.flags);
    if (r.platform) g.platform = [...new Set([...(g.platform ? g.platform.split(', ') : []), ...r.platform.split(', ')])].join(', ');
    g.thumbnail ??= r.thumbnail;
    g.sampleConversationId ??= r.sampleConversationId;
    g.body ??= r.body;
    // Giữ mã bài đầy đủ (có mã trang) nếu có, để mở đúng bài
    if (r.postId?.includes('_') && !g.postId?.includes('_')) g.postId = r.postId;
  }
  return [...by.values()];
}

/** Hai lý do nhiều nhất, dạng "Nhãn (số)" */
export function topReasons(reasons: Record<string, number>, label: Map<string, string>): string | null {
  const list = Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 2);
  return list.length ? list.map(([k, v]) => `${label.get(k) ?? k} (${v})`).join(', ') : null;
}

export const STATUS_LABEL: Record<string, string> = { ACTIVE: 'Đang chạy', PAUSED: 'Tạm dừng', ARCHIVED: 'Lưu trữ', DELETED: 'Đã xoá', PENDING_REVIEW: 'Chờ duyệt', DISAPPROVED: 'Bị từ chối', IN_PROCESS: 'Đang xử lý', WITH_ISSUES: 'Có vấn đề', CAMPAIGN_PAUSED: 'Chiến dịch dừng', ADSET_PAUSED: 'Nhóm dừng' };

export type View = 'ad' | 'post' | 'day' | 'page';

export interface NewSource {
  keys: string[];
  byDay: ({ key: string } & AdMetrics)[];
  total: AdMetrics;
  byAd: AdRow[];
  byPage: AdRow[];
  closeLabels: string[];
}

/** Dòng bảng chi tiết của một cách xem. Cột không có số liệu ở cách xem đó để null (giao diện hiện "—" kèm chú giải). */
export function tableRows(view: View, a: NewSource, d: AdsDashData, onlyFlagged: boolean, platformLabel: (p: string | undefined) => string): ExportRow[] {
  const hasClose = a.closeLabels.length > 0;
  const hasAds = d.status.adsAccounts > 0;
  if (view === 'ad' || view === 'post') {
    const label = new Map(d.reasons.map((r) => [r.key, r.label]));
    const merged = mergeAds(d.ads, a.byAd, platformLabel);
    const list = view === 'post' ? groupByPost(merged) : merged;
    return list.filter((r) => !onlyFlagged || r.flags.length > 0).map((r) => ({
      key: view === 'post' ? `p:${postKey(r.postId) ?? r.adId}` : r.adId,
      adId: r.adId, adCount: r.adCount, name: r.creative ?? r.name ?? r.adId, body: r.body, thumbnail: r.thumbnail, convId: r.sampleConversationId, post: r.postId,
      flags: r.flags.length ? [...new Set(r.flags.map((f) => f.text))].join('\n') : null,
      campaign: r.adCount > 1 ? null : r.campaign,
      status: r.adCount > 1 ? null : r.status ? STATUS_LABEL[r.status] ?? r.status : null,
      platform: r.platform,
      reasons: topReasons(r.reasons, label),
      touches: r.conversations,
      metaConversations: r.metaConversations,
      metaOrders: r.metaOrders,
      closeRate: r.conversations ? r.won / r.conversations : null,
      ...moneyCells(r.spend, r.sapoOrders, r.sapoRevenue),
      ...newConvCells(r.nc, hasClose),
    }));
  }
  if (view === 'day') {
    const fresh = new Map(a.byDay.map((x) => [x.key, x]));
    const money = new Map(d.days.map((x) => [x.day, x]));
    const keys = [...new Set([...d.days.map((x) => x.day), ...a.keys])].sort();
    return keys.map((k) => {
      const m = money.get(k);
      const f = fresh.get(k);
      return {
        key: k, name: k,
        revenueAll: m ? m.revenueAll : null,
        ...moneyCells(hasAds && m ? m.spend : null, m?.adOrders ?? 0, m?.adRevenue ?? 0),
        closeRate: null,
        ...newConvCells(f ? fromMetrics(f) : ZERO_NEW, hasClose),
      };
    });
  }
  return a.byPage.map((p) => ({
    key: p.key, name: p.name,
    spend: null, sapoOrders: null, sapoRevenue: null, costPerOrder: null, roas: null, closeRate: null,
    ...newConvCells(fromMetrics(p), hasClose),
  }));
}

/** Dòng Tổng: như nhau ở mọi cách xem (cả kỳ, mọi gian đang chọn). */
export function totalRow(a: NewSource, d: AdsDashData): ExportRow {
  const t = d.total;
  const hasAds = d.status.adsAccounts > 0;
  return {
    key: 'total', name: 'Tổng',
    revenueAll: t.revenueAll,
    touches: t.conversations,
    metaConversations: null,
    metaOrders: hasAds ? t.metaOrders : null,
    closeRate: t.conversations ? t.won / t.conversations : null,
    ...moneyCells(hasAds ? t.spend : null, t.adOrders, t.adRevenue),
    ...newConvCells(fromMetrics(a.total), a.closeLabels.length > 0),
  };
}
