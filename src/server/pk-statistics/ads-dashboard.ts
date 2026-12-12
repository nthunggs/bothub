// Dashboard Ads: doanh thu mọi kênh, doanh thu từ quảng cáo, và từng quảng cáo với chi phí (Meta), đơn Meta báo, đơn Sapo ghi nhận, lý do không chốt.
// Định nghĩa:
//  - Doanh thu toàn kênh: tổng tiền đơn Sapo không huỷ theo ngày tạo đơn (bảng sapo_daily_sales, mọi nguồn đơn, mọi cửa hàng đã kết nối).
//  - Chi phí, hiển thị, bấm, hội thoại Meta, đơn Meta báo: ad_insights_daily của các tài khoản quảng cáo đã bật ở trang Kết nối → Quảng cáo.
//  - Hội thoại từ quảng cáo: hội thoại của các gian đang xem có lần bấm quảng cáo (conversation_ad_touches) trong kỳ.
//  - Đơn Sapo từ quảng cáo: đơn không huỷ, tạo trong kỳ, nối với hội thoại có lần bấm quảng cáo trước đó trong N ngày (N = attributionDays);
//    một đơn chỉ tính cho lần bấm gần nhất trước khi tạo đơn, và chỉ tính một lần dù nối với nhiều hội thoại.
//  - Tỉ lệ chốt: hội thoại từ quảng cáo trong kỳ có đơn trong N ngày sau lần bấm, chia cho hội thoại từ quảng cáo trong kỳ.
//  - Lý do không chốt: conversation_close_reasons của các hội thoại từ quảng cáo trong kỳ.
//  - Cần xem (chỉ khi có số liệu Meta): "no_order" = có chi phí ở từng ngày trong flagNoOrderDays ngày gần nhất của kỳ mà những ngày đó không có đơn Sapo nào;
//    "meta_over" = đơn Meta báo từ 3 trở lên và gấp ít nhất flagMetaRatio lần đơn Sapo ghi nhận. Hai ngưỡng sửa trong Cài đặt.
import { query } from '../../db/index.js';
import { loadCloseReasonSettings, type CloseReason } from '../../lib/ads/close-reasons.js';
import { AD_ID_SQL, IS_AD_SQL } from '../pk-conversation/list-filters.js';
import type { Range } from './time.js';

const VN_OFFSET_MS = 7 * 3_600_000;
const vnDay = (ms: number): string => new Date(ms + VN_OFFSET_MS).toISOString().slice(0, 10);
const VN_DAY_SQL = (col: string): string => `(${col} AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text`;

export interface AdRow {
  adId: string;
  name: string | null;
  campaign: string | null;
  status: string | null;
  /** Tên mẫu hoặc tiêu đề quảng cáo (Meta), không có thì tiêu đề khách thấy lúc bấm */
  creative: string | null;
  body: string | null;
  thumbnail: string | null;
  /** Hội thoại gần nhất của khách bấm quảng cáo này: giao diện lấy ảnh bài quảng cáo qua /conversations/:id/post-picture khi Meta chưa đồng bộ ảnh */
  sampleConversationId: number | null;
  postId: string | null;
  account: string | null;
  /** null = chưa có số liệu Meta cho quảng cáo này */
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  metaConversations: number | null;
  metaOrders: number | null;
  metaRevenue: number | null;
  conversations: number;
  won: number;
  sapoOrders: number;
  sapoRevenue: number;
  reasons: Record<string, number>;
  flags: AdFlag[];
}

export interface AdFlag {
  key: 'no_order' | 'meta_over';
  text: string;
}

export const META_OVER_MIN_ORDERS = 3;

/** Mã bài không kèm mã trang: "123_456" → "456", để quảng cáo có và chưa có số liệu Meta gom được về cùng một bài. */
export const postKey = (postId: string | null): string | null => (postId ? postId.slice(postId.lastIndexOf('_') + 1) || null : null);

export interface FlagInput {
  /** Chi phí theo ngày (YYYY-MM-DD) */
  spendByDay: Map<string, number>;
  /** Số đơn Sapo theo ngày tạo đơn */
  ordersByDay: Map<string, number>;
  metaOrders: number | null;
  sapoOrders: number;
}

const vnd = (v: number): string => `${new Intl.NumberFormat('vi-VN').format(Math.round(v))} đ`;

/** `lastDays`: các ngày gần nhất của kỳ, cũ trước; rỗng khi kỳ ngắn hơn ngưỡng (không đủ căn cứ để đánh dấu). */
export function adFlags(i: FlagInput, lastDays: string[], metaRatio: number): AdFlag[] {
  const out: AdFlag[] = [];
  if (lastDays.length && lastDays.every((d) => (i.spendByDay.get(d) ?? 0) > 0) && lastDays.every((d) => !(i.ordersByDay.get(d) ?? 0))) {
    const spent = lastDays.reduce((a, d) => a + (i.spendByDay.get(d) ?? 0), 0);
    out.push({ key: 'no_order', text: `Tiêu ${vnd(spent)} trong ${lastDays.length} ngày gần nhất, chưa có đơn Sapo` });
  }
  if (i.metaOrders !== null && i.metaOrders >= META_OVER_MIN_ORDERS && i.metaOrders >= metaRatio * i.sapoOrders) {
    out.push({ key: 'meta_over', text: `Meta báo ${new Intl.NumberFormat('vi-VN').format(i.metaOrders)} đơn, Sapo ghi nhận ${i.sapoOrders}` });
  }
  return out;
}

export interface AdsDashboard {
  days: { day: string; revenueAll: number; ordersAll: number; spend: number; adRevenue: number; adOrders: number }[];
  total: { revenueAll: number; ordersAll: number; spend: number; metaOrders: number; metaRevenue: number; adRevenue: number; adOrders: number; conversations: number; won: number };
  sources: { source: string; orders: number; revenue: number }[];
  ads: AdRow[];
  reasons: CloseReason[];
  reasonTotals: Record<string, number>;
  attributionDays: number;
  flagNoOrderDays: number;
  flagMetaRatio: number;
  flagged: number;
  status: { adsAccounts: number; adsLastSync: string | null; adsError: string | null; salesStores: number; salesLastSync: string | null; currency: string | null };
  /**
   * Doanh thu toàn kênh được đồng bộ dần theo ngày: kỳ đang xem có thể có ngày chưa có số. missingDays = số ngày (tới hôm nay) chưa có;
   * from = ngày sớm nhất trong kỳ đã có; adRevenueCovered = doanh thu từ quảng cáo của riêng những ngày đã có, để tính tỉ lệ cho đúng.
   */
  salesCoverage: { from: string | null; missingDays: number; adRevenueCovered: number };
}

const n = (v: unknown): number => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

export async function adsDashboard(pageIds: number[], range: Range): Promise<AdsDashboard> {
  const settings = await loadCloseReasonSettings();
  const N = settings.attributionDays;
  const fromDay = vnDay(range.from);
  const toDay = vnDay(range.to - 1);
  const from = new Date(range.from).toISOString();
  const to = new Date(range.to).toISOString();

  const [sales, sources, insights, entities, convs, convTotal, orders, ordersByDay, ordersByAdDay, reasons, titles, accStatus, salesStatus] = await Promise.all([
    query<{ day: string; revenue: string; orders: string }>('SELECT day::text AS day, sum(revenue_vnd) AS revenue, sum(orders) AS orders FROM sapo_daily_sales WHERE day BETWEEN $1::date AND $2::date GROUP BY 1', [fromDay, toDay]),
    query<{ source: string; revenue: string; orders: string }>('SELECT source, sum(revenue_vnd) AS revenue, sum(orders) AS orders FROM sapo_daily_sales WHERE day BETWEEN $1::date AND $2::date GROUP BY 1 HAVING sum(orders) > 0 ORDER BY 2 DESC', [fromDay, toDay]),
    query<{ ad_id: string; day: string; spend: string; impressions: string; clicks: string; started: string; purchases: string; value: string; currency: string | null }>(
      `SELECT i.ad_id, i.day::text AS day, i.spend, i.impressions, i.clicks, i.messaging_started AS started, i.purchases, i.purchase_value AS value, i.currency
       FROM ad_insights_daily i JOIN ads_accounts a ON a.id = i.account_id WHERE a.enabled AND i.day BETWEEN $1::date AND $2::date`,
      [fromDay, toDay],
    ),
    query<{ ad_id: string; name: string | null; campaign_name: string | null; effective_status: string | null; creative_name: string | null; title: string | null; body: string | null; thumbnail_url: string | null; post_id: string | null; account: string | null }>(
      'SELECT e.ad_id, e.name, e.campaign_name, e.effective_status, e.creative_name, e.title, e.body, e.thumbnail_url, e.post_id, a.name AS account FROM ad_entities e JOIN ads_accounts a ON a.id = e.account_id',
    ),
    query<{ ad_id: string; convs: string; won: string }>(
      `SELECT t.ad_id, count(DISTINCT t.conversation_id) AS convs,
              count(DISTINCT t.conversation_id) FILTER (WHERE EXISTS (SELECT 1 FROM conversation_sapo_orders so WHERE so.conversation_id = t.conversation_id AND NOT so.cancelled
                AND so.created_on >= t.at AND so.created_on < t.at + make_interval(days => $4::int))) AS won
       FROM conversation_ad_touches t JOIN conversations c ON c.id = t.conversation_id
       WHERE t.kind = 'ad' AND t.at >= $1 AND t.at < $2 AND c.page_id = ANY($3::bigint[]) GROUP BY 1`,
      [from, to, pageIds, N],
    ),
    // Tổng theo hội thoại: một hội thoại bấm nhiều quảng cáo chỉ đếm một lần
    query<{ convs: string; won: string }>(
      `SELECT count(DISTINCT t.conversation_id) AS convs,
              count(DISTINCT t.conversation_id) FILTER (WHERE EXISTS (SELECT 1 FROM conversation_sapo_orders so WHERE so.conversation_id = t.conversation_id AND NOT so.cancelled
                AND so.created_on >= t.at AND so.created_on < t.at + make_interval(days => $4::int))) AS won
       FROM conversation_ad_touches t JOIN conversations c ON c.id = t.conversation_id
       WHERE t.kind = 'ad' AND t.at >= $1 AND t.at < $2 AND c.page_id = ANY($3::bigint[])`,
      [from, to, pageIds, N],
    ),
    query<{ ad_id: string; orders: string; revenue: string }>(
      `WITH o AS (
         SELECT DISTINCT ON (so.sapo_order_id) so.sapo_order_id, so.total_vnd, t.ad_id
         FROM conversation_sapo_orders so
         JOIN conversations c ON c.id = so.conversation_id
         JOIN conversation_ad_touches t ON t.conversation_id = so.conversation_id AND t.kind = 'ad' AND t.at <= so.created_on AND so.created_on < t.at + make_interval(days => $4::int)
         WHERE NOT so.cancelled AND so.created_on >= $1 AND so.created_on < $2 AND c.page_id = ANY($3::bigint[])
         ORDER BY so.sapo_order_id, t.at DESC)
       SELECT ad_id, count(*) AS orders, sum(total_vnd) AS revenue FROM o GROUP BY 1`,
      [from, to, pageIds, N],
    ),
    query<{ day: string; orders: string; revenue: string }>(
      `WITH o AS (
         SELECT DISTINCT ON (so.sapo_order_id) so.sapo_order_id, so.total_vnd, so.created_on
         FROM conversation_sapo_orders so
         JOIN conversations c ON c.id = so.conversation_id
         JOIN conversation_ad_touches t ON t.conversation_id = so.conversation_id AND t.kind = 'ad' AND t.at <= so.created_on AND so.created_on < t.at + make_interval(days => $4::int)
         WHERE NOT so.cancelled AND so.created_on >= $1 AND so.created_on < $2 AND c.page_id = ANY($3::bigint[])
         ORDER BY so.sapo_order_id)
       SELECT ${VN_DAY_SQL('created_on')} AS day, count(*) AS orders, sum(total_vnd) AS revenue FROM o GROUP BY 1`,
      [from, to, pageIds, N],
    ),
    // Đơn Sapo theo quảng cáo và ngày tạo đơn: để biết quảng cáo nào tiêu tiền nhiều ngày liền mà chưa ra đơn
    query<{ ad_id: string; day: string; orders: string }>(
      `WITH o AS (
         SELECT DISTINCT ON (so.sapo_order_id) so.sapo_order_id, so.created_on, t.ad_id
         FROM conversation_sapo_orders so
         JOIN conversations c ON c.id = so.conversation_id
         JOIN conversation_ad_touches t ON t.conversation_id = so.conversation_id AND t.kind = 'ad' AND t.at <= so.created_on AND so.created_on < t.at + make_interval(days => $4::int)
         WHERE NOT so.cancelled AND so.created_on >= $1 AND so.created_on < $2 AND c.page_id = ANY($3::bigint[])
         ORDER BY so.sapo_order_id, t.at DESC)
       SELECT ad_id, ${VN_DAY_SQL('created_on')} AS day, count(*) AS orders FROM o GROUP BY 1, 2`,
      [from, to, pageIds, N],
    ),
    query<{ ad_id: string; reason_key: string; convs: string }>(
      `SELECT t.ad_id, r.reason_key, count(DISTINCT t.conversation_id) AS convs
       FROM conversation_ad_touches t JOIN conversations c ON c.id = t.conversation_id JOIN conversation_close_reasons r ON r.conversation_id = t.conversation_id
       WHERE t.kind = 'ad' AND t.at >= $1 AND t.at < $2 AND c.page_id = ANY($3::bigint[]) GROUP BY 1, 2`,
      [from, to, pageIds],
    ),
    // Tiêu đề khách thấy lúc bấm quảng cáo: dùng khi chưa có số liệu Meta cho quảng cáo đó
    query<{ ad_id: string; title: string | null; post: string | null; conv_id: string }>(
      `SELECT DISTINCT ON (ad_id) ad_id, title, post, id AS conv_id FROM (
         SELECT (${AD_ID_SQL}) AS ad_id, COALESCE(c.source_ref->>'title', c.meta->>'ad_title') AS title, c.source_ref->>'post' AS post, c.id
         FROM conversations c WHERE c.page_id = ANY($1::bigint[]) AND ${IS_AD_SQL}) x
       WHERE ad_id IS NOT NULL AND (title IS NOT NULL OR post IS NOT NULL) ORDER BY ad_id, id DESC`,
      [pageIds],
    ),
    query<{ accounts: string; last_sync: string | null; err: string | null }>(
      `SELECT count(*) FILTER (WHERE enabled) AS accounts, max(last_sync_at) FILTER (WHERE enabled AND last_sync_ok) AS last_sync,
              (SELECT last_sync_note FROM ads_accounts WHERE enabled AND last_sync_ok = false ORDER BY last_sync_at DESC LIMIT 1) AS err FROM ads_accounts`,
    ),
    query<{ stores: string; last_sync: string | null }>('SELECT count(DISTINCT store) AS stores, max(synced_at) AS last_sync FROM sapo_daily_sales'),
  ]);

  const entity = new Map(entities.map((e) => [e.ad_id, e]));
  const title = new Map(titles.map((t) => [t.ad_id, t]));
  const ads = new Map<string, AdRow>();
  const row = (adId: string): AdRow => {
    let r = ads.get(adId);
    if (!r) {
      const e = entity.get(adId);
      r = {
        adId, name: e?.name ?? null, campaign: e?.campaign_name ?? null, status: e?.effective_status ?? null,
        creative: e?.creative_name ?? e?.title ?? title.get(adId)?.title ?? null, body: e?.body ?? null, thumbnail: e?.thumbnail_url ?? null, sampleConversationId: title.get(adId) ? Number(title.get(adId)!.conv_id) : null, postId: e?.post_id ?? title.get(adId)?.post ?? null, account: e?.account ?? null,
        spend: null, impressions: null, clicks: null, metaConversations: null, metaOrders: null, metaRevenue: null,
        conversations: 0, won: 0, sapoOrders: 0, sapoRevenue: 0, reasons: {}, flags: [],
      };
      ads.set(adId, r);
    }
    return r;
  };

  const dayMap = new Map<string, AdsDashboard['days'][number]>();
  const day = (d: string) => {
    let x = dayMap.get(d);
    if (!x) dayMap.set(d, (x = { day: d, revenueAll: 0, ordersAll: 0, spend: 0, adRevenue: 0, adOrders: 0 }));
    return x;
  };
  // Mọi ngày trong kỳ đều có một dòng để biểu đồ không đứt quãng
  for (let t = range.from; t < range.to; t += 86_400_000) day(vnDay(t));

  for (const s of sales) Object.assign(day(s.day), { revenueAll: n(s.revenue), ordersAll: n(s.orders) });
  let currency: string | null = null;
  const spendByAdDay = new Map<string, Map<string, number>>();
  for (const i of insights) {
    const r = row(i.ad_id);
    if (!spendByAdDay.has(i.ad_id)) spendByAdDay.set(i.ad_id, new Map());
    spendByAdDay.get(i.ad_id)!.set(i.day, n(i.spend));
    r.spend = (r.spend ?? 0) + n(i.spend);
    r.impressions = (r.impressions ?? 0) + n(i.impressions);
    r.clicks = (r.clicks ?? 0) + n(i.clicks);
    r.metaConversations = (r.metaConversations ?? 0) + n(i.started);
    r.metaOrders = (r.metaOrders ?? 0) + n(i.purchases);
    r.metaRevenue = (r.metaRevenue ?? 0) + n(i.value);
    day(i.day).spend += n(i.spend);
    currency ??= i.currency;
  }
  for (const c of convs) Object.assign(row(c.ad_id), { conversations: n(c.convs), won: n(c.won) });
  for (const o of orders) Object.assign(row(o.ad_id), { sapoOrders: n(o.orders), sapoRevenue: n(o.revenue) });
  for (const o of ordersByDay) Object.assign(day(o.day), { adOrders: n(o.orders), adRevenue: n(o.revenue) });
  const reasonTotals: Record<string, number> = {};
  for (const r of reasons) {
    row(r.ad_id).reasons[r.reason_key] = n(r.convs);
    reasonTotals[r.reason_key] = (reasonTotals[r.reason_key] ?? 0) + n(r.convs);
  }

  // Các ngày gần nhất của kỳ (không vượt quá hôm nay) dùng để xét "tiêu tiền mà chưa ra đơn"; kỳ ngắn hơn ngưỡng thì không xét
  const lastEnd = Math.min(range.to - 1, Date.now());
  const lastDays: string[] = [];
  for (let k = settings.flagNoOrderDays - 1; k >= 0; k--) {
    const t = lastEnd - k * 86_400_000;
    if (t >= range.from) lastDays.push(vnDay(t));
  }
  const fullWindow = lastDays.length === settings.flagNoOrderDays ? lastDays : [];
  const ordersOfAd = new Map<string, Map<string, number>>();
  for (const o of ordersByAdDay) {
    if (!ordersOfAd.has(o.ad_id)) ordersOfAd.set(o.ad_id, new Map());
    ordersOfAd.get(o.ad_id)!.set(o.day, n(o.orders));
  }
  for (const r of ads.values()) {
    if (r.spend === null) continue; // chưa có số liệu Meta thì không đủ căn cứ
    r.flags = adFlags({ spendByDay: spendByAdDay.get(r.adId) ?? new Map(), ordersByDay: ordersOfAd.get(r.adId) ?? new Map(), metaOrders: r.metaOrders, sapoOrders: r.sapoOrders }, fullWindow, settings.flagMetaRatio);
  }

  const list = [...ads.values()].sort((a, b) => (b.spend ?? 0) - (a.spend ?? 0) || b.conversations - a.conversations);
  const days = [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day));
  const sum = (f: (r: AdRow) => number | null): number => list.reduce((acc, r) => acc + (f(r) ?? 0), 0);
  const salesDays = new Set(sales.map((x) => x.day));
  const today = vnDay(Date.now());
  const covered = days.filter((d) => salesDays.has(d.day));
  return {
    salesCoverage: {
      from: covered[0]?.day ?? null,
      missingDays: days.filter((d) => d.day <= today && !salesDays.has(d.day)).length,
      adRevenueCovered: covered.reduce((a, d) => a + d.adRevenue, 0),
    },
    days,
    total: {
      revenueAll: days.reduce((a, d) => a + d.revenueAll, 0), ordersAll: days.reduce((a, d) => a + d.ordersAll, 0),
      spend: sum((r) => r.spend), metaOrders: sum((r) => r.metaOrders), metaRevenue: sum((r) => r.metaRevenue),
      adRevenue: sum((r) => r.sapoRevenue), adOrders: sum((r) => r.sapoOrders), conversations: n(convTotal[0]?.convs), won: n(convTotal[0]?.won),
    },
    sources: sources.map((s) => ({ source: s.source, orders: n(s.orders), revenue: n(s.revenue) })),
    ads: list,
    reasons: settings.reasons,
    reasonTotals,
    attributionDays: N,
    flagNoOrderDays: settings.flagNoOrderDays,
    flagMetaRatio: settings.flagMetaRatio,
    flagged: list.filter((r) => r.flags.length > 0).length,
    status: {
      adsAccounts: n(accStatus[0]?.accounts), adsLastSync: accStatus[0]?.last_sync ?? null, adsError: accStatus[0]?.err ?? null,
      salesStores: n(salesStatus[0]?.stores), salesLastSync: salesStatus[0]?.last_sync ?? null, currency,
    },
  };
}
