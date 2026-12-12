// Điểm riêng "Đánh giá Google" của nhân viên (không cộng vào điểm tổng chấm điểm CS).
// Mỗi người trong kỳ: số lần xin, số đánh giá được tính cho người đó, tỉ lệ về, sao trung bình.
// Điểm = 50% tỉ lệ về (so với người cao nhất cùng cơ sở) + 50% sao trung bình (1 sao = 0, 5 sao = 100). Người xin dưới MIN_ASKS lần thì chưa chấm.
import { query } from '../db/index.js';
import { STAFF_STORE_SQL } from './google-review-ask.js';

export const MIN_ASKS = 5;
export const RATE_WEIGHT = 50;
export const STARS_WEIGHT = 50;

export interface StaffTally {
  asks: number;
  reviews: number;
  /** Sao trung bình của các đánh giá có số sao; null khi chưa có */
  avgStars: number | null;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
/** Tỉ lệ đánh giá về trên lượt xin, tối đa 100%: kỳ xin và kỳ đánh giá về có thể lệch nhau. */
export const rateOf = (t: Pick<StaffTally, 'asks' | 'reviews'>): number => (t.asks > 0 ? Math.min(1, t.reviews / t.asks) : 0);

/** Điểm một người; bestRate = tỉ lệ cao nhất trong cơ sở (những người đủ MIN_ASKS). null = chưa đủ lượt xin để chấm. */
export function reviewScore(t: StaffTally, bestRate: number): number | null {
  if (t.asks < MIN_ASKS) return null;
  const ratePart = bestRate > 0 ? Math.min(100, (rateOf(t) / bestRate) * 100) : 0;
  if (t.reviews === 0 || t.avgStars === null) return round1((ratePart * RATE_WEIGHT) / 100);
  const starsPart = ((t.avgStars - 1) / 4) * 100;
  return round1((ratePart * RATE_WEIGHT + starsPart * STARS_WEIGHT) / 100);
}

export interface KpiStaff extends StaffTally {
  user_id: number;
  name: string;
  page_id: number | null;
  rate: number | null;
  score: number | null;
}
export interface KpiStore {
  page_id: number;
  name: string;
  asks: number;
  /** Mọi đánh giá về cửa hàng trong kỳ */
  reviews: number;
  attributed: number;
  avg_stars: number | null;
}

const RANGE = (col: string): string => `${col} >= ($1::date)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' AND ${col} < (($2::date) + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'`;

/** Số đo và điểm của từng nhân viên (đang có cơ sở hoặc có lượt xin / đánh giá trong kỳ) và tổng từng cửa hàng. Ngày dạng YYYY-MM-DD, giờ Việt Nam. */
export async function loadKpi(from: string, to: string): Promise<{ staff: KpiStaff[]; stores: KpiStore[] }> {
  const people = await query<{ user_id: number; display_name: string; active: boolean; page_id: number | null; asks: number; reviews: number; stars_sum: number; stars_n: number }>(
    `SELECT s.user_id, s.display_name, s.active, s.page_id,
       (SELECT count(*)::int FROM google_review_requests q WHERE q.staff_user_id = s.user_id AND ${RANGE('q.sent_at')}) AS asks,
       (SELECT count(*)::int FROM google_review_attributions a JOIN google_reviews g USING (page_id, review_id) WHERE a.staff_user_id = s.user_id AND ${RANGE('g.review_created_at')}) AS reviews,
       (SELECT COALESCE(sum(g.stars),0)::int FROM google_review_attributions a JOIN google_reviews g USING (page_id, review_id) WHERE a.staff_user_id = s.user_id AND g.stars > 0 AND ${RANGE('g.review_created_at')}) AS stars_sum,
       (SELECT count(*)::int FROM google_review_attributions a JOIN google_reviews g USING (page_id, review_id) WHERE a.staff_user_id = s.user_id AND g.stars > 0 AND ${RANGE('g.review_created_at')}) AS stars_n
     FROM (${STAFF_STORE_SQL}) s`,
    [from, to],
  );
  const rows = people
    .filter((p) => (p.active && p.page_id !== null) || p.asks > 0 || p.reviews > 0)
    .map((p) => ({ user_id: Number(p.user_id), name: p.display_name, page_id: p.page_id === null ? null : Number(p.page_id), asks: p.asks, reviews: p.reviews, avgStars: p.stars_n > 0 ? round1(p.stars_sum / p.stars_n) : null }));
  const best = new Map<number | null, number>();
  for (const r of rows) if (r.asks >= MIN_ASKS) best.set(r.page_id, Math.max(best.get(r.page_id) ?? 0, rateOf(r)));
  const staff: KpiStaff[] = rows.map((r) => ({ ...r, rate: r.asks > 0 ? round1(rateOf(r) * 100) : null, score: reviewScore(r, best.get(r.page_id) ?? 0) }));
  staff.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.reviews - a.reviews || a.name.localeCompare(b.name, 'vi'));
  const stores = (await query<KpiStore & { avg_stars: string | null }>(
    `SELECT p.id AS page_id, p.name,
       (SELECT count(*)::int FROM google_review_requests q WHERE q.page_id = p.id AND ${RANGE('q.sent_at')}) AS asks,
       (SELECT count(*)::int FROM google_reviews g WHERE g.page_id = p.id AND ${RANGE('g.review_created_at')}) AS reviews,
       (SELECT count(*)::int FROM google_reviews g JOIN google_review_attributions a USING (page_id, review_id) WHERE g.page_id = p.id AND a.staff_user_id IS NOT NULL AND ${RANGE('g.review_created_at')}) AS attributed,
       (SELECT round(avg(g.stars)::numeric, 1) FROM google_reviews g WHERE g.page_id = p.id AND g.stars > 0 AND ${RANGE('g.review_created_at')}) AS avg_stars
     FROM pages p WHERE p.channel_kind = 'google' ORDER BY p.name`,
    [from, to],
  )).map((s) => ({ ...s, page_id: Number(s.page_id), avg_stars: s.avg_stars === null ? null : Number(s.avg_stars) }));
  return { staff, stores };
}
