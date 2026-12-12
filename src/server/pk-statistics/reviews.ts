// Tab Đánh giá: đánh giá (đề xuất / không đề xuất) của page Facebook và đánh giá sao của gian Google đã đồng bộ vào page_reviews.
// Shopee, TikTok, Zalo chưa có nguồn đánh giá nên chỉ được liệt kê là chưa hỗ trợ.
import { getSetting, query } from '../../db/index.js';
import { bucketKeys, dayKey, previousRange, type Range } from './time.js';

export const LATEST_REVIEWS = 100;
const SAN = new Set(['shopee', 'tiktok', 'tiktok_shop', 'zalo_oa', 'zalo', 'zalo_personal']);

export interface ReviewCounts {
  total: number;
  positive: number;
  negative: number;
  /** Đề xuất / (đề xuất + không đề xuất), 0–1; null khi chưa có đánh giá nào mang kiểu đề xuất */
  recommendRate: number | null;
}
export interface ReviewItem {
  id: number;
  page: number;
  page_name: string;
  reviewer: string | null;
  text: string | null;
  recommendation: 'positive' | 'negative' | null;
  rating: number | null;
  at: number;
}
/** Số đếm mọi thời gian của page ở lần đồng bộ thành công gần nhất (không tên, không nội dung) */
export interface AllTimeCounts extends ReviewCounts {
  /** Số đánh giá kiểu chấm sao và số sao trung bình của chúng (null khi không có đánh giá chấm sao) */
  rated: number;
  avgRating: number | null;
  /** Page có nhiều đánh giá hơn mức botHub lấy về: các số là "ít nhất" */
  capped: boolean;
}

function allTimeOf(t: { total: number; positive: number; negative: number; rated: number; ratingSum: number; capped: boolean }): AllTimeCounts {
  return {
    total: t.total, positive: t.positive, negative: t.negative,
    recommendRate: t.positive + t.negative ? t.positive / (t.positive + t.negative) : null,
    rated: t.rated, avgRating: t.rated ? t.ratingSum / t.rated : null, capped: t.capped,
  };
}

export interface SyncInfo {
  page: number;
  name: string;
  status: 'never' | 'ok' | 'no_token' | 'no_permission' | 'error';
  detail: string | null;
  attempted_at: number | null;
  succeeded_at: number | null;
  /** Số đánh giá Meta trả về ở lần đồng bộ gần nhất (mọi thời gian, tối đa 500) */
  fetched: number;
  /** Số đánh giá botHub đang lưu của page: chỉ những đánh giá còn trong hạn giữ dữ liệu */
  stored: number;
  /** null khi page chưa đồng bộ thành công lần nào kể từ khi botHub lưu số đếm này */
  allTime: AllTimeCounts | null;
}
export interface ReviewsResult {
  total: ReviewCounts;
  prev: ReviewCounts;
  keys: string[];
  byDay: ({ key: string } & ReviewCounts)[];
  byPage: ({ key: string; name: string } & ReviewCounts)[];
  latest: ReviewItem[];
  sync: SyncInfo[];
  /** Cộng số đếm mọi thời gian của các page đang xem đã có số; null khi chưa page nào có */
  allTime: AllTimeCounts | null;
  /** Hạn giữ dữ liệu (ngày): đánh giá cũ hơn không được lưu, nên page lâu năm có thể có nhiều đánh giá mà kỳ xem vẫn bằng 0 */
  retentionDays: number;
  /** Gian chưa lấy được đánh giá: app sàn (chưa hỗ trợ) hoặc kênh chưa nối app Meta */
  unsupported: { id: number; name: string; platform: string; reason: 'marketplace' | 'not_connected' }[];
}

const counts = (rows: { rec: string | null }[]): ReviewCounts => {
  const positive = rows.filter((x) => x.rec === 'positive').length;
  const negative = rows.filter((x) => x.rec === 'negative').length;
  return { total: rows.length, positive, negative, recommendRate: positive + negative ? positive / (positive + negative) : null };
};

export async function reviewsForPages(pages: { id: number; name: string }[], r: Range): Promise<ReviewsResult> {
  const ids = pages.map((p) => p.id);
  const prevR = previousRange(r);
  const rows = await query<{ id: number; page_id: number; rec: 'positive' | 'negative' | null; rating: number | null; txt: string | null; who: string | null; at: number }>(
    `SELECT id, page_id, recommendation_type AS rec, rating, review_text AS txt, reviewer_name AS who, (extract(epoch from created_at) * 1000)::bigint AS at
     FROM page_reviews WHERE page_id = ANY($1::bigint[]) AND created_at >= $2 AND created_at < $3 ORDER BY created_at DESC, id DESC`,
    [ids, new Date(prevR.from), new Date(r.to)],
  );
  const all = rows.map((x) => ({ ...x, at: Number(x.at), page_id: Number(x.page_id) }));
  const cur = all.filter((x) => x.at >= r.from);
  const names = new Map(pages.map((p) => [p.id, p.name]));
  const byDayMap = new Map<string, typeof cur>();
  for (const x of cur) (byDayMap.get(dayKey(x.at)) ?? byDayMap.set(dayKey(x.at), []).get(dayKey(x.at))!).push(x);
  const keys = bucketKeys(r, 'day');
  const byPage = pages
    .map((p) => ({ key: String(p.id), name: p.name, ...counts(cur.filter((x) => x.page_id === p.id).map((x) => ({ rec: x.rec }))) }))
    .filter((p) => p.total > 0)
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'vi'));

  const info = await query<{ id: number; platform: string; channel_kind: string; status: SyncInfo['status'] | null; detail: string | null; attempted: number | null; succeeded: number | null; fetched: number | null; stored: number;
    all_total: number | null; all_positive: number | null; all_negative: number | null; all_rated: number | null; all_rating_sum: number | null; all_capped: boolean | null }>(
    `SELECT p.id, p.platform, p.channel_kind, s.status, s.detail, s.fetched, s.all_total, s.all_positive, s.all_negative, s.all_rated, s.all_rating_sum, s.all_capped,
            (extract(epoch from s.attempted_at) * 1000)::bigint AS attempted, (extract(epoch from s.succeeded_at) * 1000)::bigint AS succeeded,
            (SELECT count(*)::int FROM page_reviews r WHERE r.page_id = p.id) AS stored
     FROM pages p LEFT JOIN page_review_sync s ON s.page_id = p.id WHERE p.id = ANY($1::bigint[]) ORDER BY p.id`,
    [ids],
  );
  // Cùng cách đọc với lúc lưu (worker/page-reviews.ts): tối thiểu 7 ngày, mặc định 90
  const retentionDays = Math.max(7, Number(await getSetting('retention_days', 90)) || 90);
  const sync: SyncInfo[] = [];
  const unsupported: ReviewsResult['unsupported'] = [];
  const sum = { total: 0, positive: 0, negative: 0, rated: 0, ratingSum: 0, capped: false };
  let haveAllTime = false;
  for (const i of info) {
    const id = Number(i.id);
    const name = names.get(id) ?? `Gian ${id}`;
    if ((i.platform === 'facebook' && i.channel_kind === 'meta') || (i.platform === 'google' && i.channel_kind === 'google')) {
      const own = i.all_total === null ? null
        : { total: Number(i.all_total), positive: Number(i.all_positive ?? 0), negative: Number(i.all_negative ?? 0), rated: Number(i.all_rated ?? 0), ratingSum: Number(i.all_rating_sum ?? 0), capped: i.all_capped === true };
      if (own) {
        haveAllTime = true;
        sum.total += own.total; sum.positive += own.positive; sum.negative += own.negative; sum.rated += own.rated; sum.ratingSum += own.ratingSum;
        sum.capped = sum.capped || own.capped;
      }
      sync.push({
        page: id, name, status: i.status ?? 'never', detail: i.detail, attempted_at: i.attempted === null ? null : Number(i.attempted), succeeded_at: i.succeeded === null ? null : Number(i.succeeded),
        fetched: Number(i.fetched ?? 0), stored: Number(i.stored), allTime: own ? allTimeOf(own) : null,
      });
    } else unsupported.push({ id, name, platform: i.platform, reason: SAN.has(i.platform) ? 'marketplace' : 'not_connected' });
  }
  return {
    total: counts(cur.map((x) => ({ rec: x.rec }))),
    prev: counts(all.filter((x) => x.at < r.from).map((x) => ({ rec: x.rec }))),
    keys,
    byDay: keys.map((key) => ({ key, ...counts((byDayMap.get(key) ?? []).map((x) => ({ rec: x.rec }))) })),
    byPage,
    latest: cur.slice(0, LATEST_REVIEWS).map((x) => ({ id: Number(x.id), page: x.page_id, page_name: names.get(x.page_id) ?? '', reviewer: x.who, text: x.txt, recommendation: x.rec, rating: x.rating, at: x.at })),
    sync,
    allTime: haveAllTime ? allTimeOf(sum) : null,
    retentionDays,
    unsupported,
  };
}
