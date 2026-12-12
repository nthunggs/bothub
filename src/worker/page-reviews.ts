// Đồng bộ đánh giá của page Facebook (Graph /{page-id}/ratings) vào page_reviews cho tab Đánh giá của Thống kê.
// Token page lấy từ channel_credentials (mã hoá), gửi bằng header Authorization, không ghi token hay thân phản hồi ra log.
// Lỗi quyền hay token hỏng chỉ ghi vào page_review_sync, không làm sập worker.
import { createHash } from 'node:crypto';
import { env } from '../config.js';
import { getSetting, query } from '../db/index.js';
import { decrypt } from '../lib/crypto.js';
import { logger } from './log.js';

export const REVIEW_SYNC_EVERY_MS = 6 * 3_600_000;
/** Vòng worker xem page nào quá hạn mỗi chừng này; hạn thật của mỗi page là REVIEW_SYNC_EVERY_MS tính từ lần thử trước. */
export const REVIEW_CHECK_EVERY_MS = 30 * 60_000;
/** Bấm "Làm mới" liên tục: một page chỉ gọi Meta lại sau chừng này. */
export const REVIEW_MANUAL_GAP_MS = 60_000;
export const REVIEW_PAGE_SIZE = 100;
export const REVIEW_MAX_PER_PAGE = 500;
const MAX_REQUESTS = 8;
const TIMEOUT_MS = 15_000;
const FIELDS = 'created_time,recommendation_type,review_text,reviewer{name},rating';

export type SyncStatus = 'ok' | 'no_token' | 'no_permission' | 'error';
export interface ReviewRow {
  externalId: string;
  rating: number | null;
  recommendation: 'positive' | 'negative' | null;
  text: string | null;
  reviewer: string | null;
  createdAt: number;
}
export interface FetchOutcome {
  rows: ReviewRow[];
  status: SyncStatus;
  detail: string | null;
  /** Meta còn trang sau nhưng đã chạm mức lấy tối đa: `rows` chưa phải toàn bộ đánh giá của page */
  capped?: boolean;
}

/** Số đếm của một loạt đánh giá. Chỉ là con số, không mang tên hay nội dung, nên giữ được ngoài hạn retention_days. */
export interface ReviewTotals {
  total: number;
  positive: number;
  negative: number;
  /** Số đánh giá kiểu chấm sao (đánh giá cũ của Facebook) và tổng số sao của chúng */
  rated: number;
  ratingSum: number;
}

export function reviewTotals(rows: ReviewRow[]): ReviewTotals {
  const t: ReviewTotals = { total: rows.length, positive: 0, negative: 0, rated: 0, ratingSum: 0 };
  for (const r of rows) {
    if (r.recommendation === 'positive') t.positive++;
    else if (r.recommendation === 'negative') t.negative++;
    if (r.rating !== null) {
      t.rated++;
      t.ratingSum += r.rating;
    }
  }
  return t;
}

const clip = (v: unknown, n: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

/** Một đánh giá của Graph → dòng lưu; thiếu giờ tạo thì bỏ. Không có mã riêng nên dùng dấu vân băm từ giờ, người đánh giá, nội dung. */
export function parseReview(raw: unknown): ReviewRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const createdAt = typeof o.created_time === 'string' ? Date.parse(o.created_time) : NaN;
  if (!Number.isFinite(createdAt)) return null;
  const reviewer = clip((o.reviewer as Record<string, unknown> | undefined)?.name, 120);
  const text = clip(o.review_text, 2000);
  const rating = typeof o.rating === 'number' && Number.isInteger(o.rating) && o.rating >= 1 && o.rating <= 5 ? o.rating : null;
  const recommendation = o.recommendation_type === 'positive' || o.recommendation_type === 'negative' ? o.recommendation_type : null;
  const externalId = createHash('sha1').update(`${createdAt}|${reviewer ?? ''}|${text ?? ''}`).digest('hex');
  return { externalId, rating, recommendation, text, reviewer, createdAt };
}

/** Mã lỗi Graph về quyền hoặc token (10, 102, 190, 200–299) là lỗi quyền; còn lại là lỗi chung. */
function classify(status: number, code: unknown): { status: SyncStatus; detail: string } {
  const c = typeof code === 'number' ? code : undefined;
  if (c === 190 || c === 102) return { status: 'no_permission', detail: 'Token page hết hạn hoặc bị thu hồi, cần nối lại Facebook' };
  if (c === 10 || (c !== undefined && c >= 200 && c < 300)) return { status: 'no_permission', detail: 'App Meta chưa được cấp quyền đọc đánh giá của page (pages_read_user_content)' };
  return { status: 'error', detail: `Meta báo lỗi${c !== undefined ? ` ${c}` : ` HTTP ${status}`}` };
}

/** Lấy đánh giá của một page, có phân trang, tối đa REVIEW_MAX_PER_PAGE. Lỗi giữa chừng vẫn trả phần đã lấy. */
export async function fetchPageReviews(accountId: string, token: string, fetchFn: typeof fetch = fetch): Promise<FetchOutcome> {
  const rows: ReviewRow[] = [];
  let after: string | undefined;
  for (let i = 0; i < MAX_REQUESTS && rows.length < REVIEW_MAX_PER_PAGE; i++) {
    const url = new URL(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(accountId)}/ratings`);
    url.searchParams.set('fields', FIELDS);
    url.searchParams.set('limit', String(REVIEW_PAGE_SIZE));
    if (after) url.searchParams.set('after', after);
    let res: Response;
    try {
      res = await fetchFn(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    } catch {
      return { rows, status: 'error', detail: 'Không gọi được Meta (mạng hoặc quá thời gian chờ)' };
    }
    let body: Record<string, unknown>;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      return { rows, status: 'error', detail: `Meta trả dữ liệu lạ (HTTP ${res.status})` };
    }
    const err = body.error as { code?: unknown } | undefined;
    if (!res.ok || err) return { rows, ...classify(res.status, err?.code) };
    for (const item of Array.isArray(body.data) ? body.data : []) {
      const row = parseReview(item);
      if (row && rows.length < REVIEW_MAX_PER_PAGE) rows.push(row);
    }
    const paging = body.paging as { cursors?: { after?: unknown }; next?: unknown } | undefined;
    const next = typeof paging?.cursors?.after === 'string' && paging.next ? paging.cursors.after : undefined;
    if (!next) return { rows, status: 'ok', detail: null, capped: false };
    after = next;
  }
  // Hết lượt gọi hoặc đủ REVIEW_MAX_PER_PAGE mà Meta vẫn còn trang sau
  return { rows, status: 'ok', detail: null, capped: true };
}

/**
 * Đánh giá cũ hơn retention_days (tối thiểu 7 ngày) không lưu: job dọn đã xoá thì lần đồng bộ sau không kéo về lại.
 * Toàn cảnh của các đánh giá cũ chỉ giữ dưới dạng số đếm ở page_review_sync (xem reviewTotals).
 */
export async function saveRows(pageId: number, rows: ReviewRow[]): Promise<void> {
  if (!rows.length) return;
  const days = Math.max(7, Number(await getSetting('retention_days', 90)) || 90);
  await query(
    `INSERT INTO page_reviews (page_id, external_id, rating, recommendation_type, review_text, reviewer_name, created_at)
     SELECT $1, t.ext, t.rating, t.rec, t.txt, t.who, to_timestamp(t.ts / 1000.0)
     FROM unnest($2::text[], $3::int[], $4::text[], $5::text[], $6::text[], $7::bigint[]) AS t(ext, rating, rec, txt, who, ts)
     WHERE to_timestamp(t.ts / 1000.0) >= now() - make_interval(days => $8)
     ON CONFLICT (page_id, external_id) DO UPDATE SET rating = EXCLUDED.rating, recommendation_type = EXCLUDED.recommendation_type,
       review_text = EXCLUDED.review_text, reviewer_name = EXCLUDED.reviewer_name, synced_at = now()`,
    [pageId, rows.map((r) => r.externalId), rows.map((r) => r.rating), rows.map((r) => r.recommendation), rows.map((r) => r.text), rows.map((r) => r.reviewer), rows.map((r) => r.createdAt), days],
  );
}

/**
 * Ghi kết quả lần thử. Số đếm mọi thời gian (`totals`) chỉ ghi khi lần này thành công; lần lỗi giữ nguyên số của lần thành công trước,
 * để một lần Meta báo lỗi không xoá mất toàn cảnh đang hiện.
 */
export async function saveStatus(pageId: number, status: SyncStatus, detail: string | null, fetched: number, totals?: ReviewTotals, capped = false): Promise<void> {
  const t = status === 'ok' && totals ? totals : null;
  await query(
    `INSERT INTO page_review_sync (page_id, status, detail, fetched, attempted_at, succeeded_at, all_total, all_positive, all_negative, all_rated, all_rating_sum, all_capped)
     VALUES ($1, $2, $3, $4, now(), CASE WHEN $2::text = 'ok' THEN now() END, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (page_id) DO UPDATE SET status = EXCLUDED.status, detail = EXCLUDED.detail, fetched = EXCLUDED.fetched, attempted_at = now(),
       succeeded_at = CASE WHEN EXCLUDED.status = 'ok' THEN now() ELSE page_review_sync.succeeded_at END,
       all_total = CASE WHEN EXCLUDED.all_total IS NOT NULL THEN EXCLUDED.all_total ELSE page_review_sync.all_total END,
       all_positive = CASE WHEN EXCLUDED.all_total IS NOT NULL THEN EXCLUDED.all_positive ELSE page_review_sync.all_positive END,
       all_negative = CASE WHEN EXCLUDED.all_total IS NOT NULL THEN EXCLUDED.all_negative ELSE page_review_sync.all_negative END,
       all_rated = CASE WHEN EXCLUDED.all_total IS NOT NULL THEN EXCLUDED.all_rated ELSE page_review_sync.all_rated END,
       all_rating_sum = CASE WHEN EXCLUDED.all_total IS NOT NULL THEN EXCLUDED.all_rating_sum ELSE page_review_sync.all_rating_sum END,
       all_capped = CASE WHEN EXCLUDED.all_total IS NOT NULL THEN EXCLUDED.all_capped ELSE page_review_sync.all_capped END`,
    [pageId, status, detail, fetched, t?.total ?? null, t?.positive ?? null, t?.negative ?? null, t?.rated ?? null, t?.ratingSum ?? null, t ? capped : false],
  );
}

export interface SyncResult {
  pageId: number;
  status: SyncStatus;
  fetched: number;
}

/** Page đang đồng bộ trong tiến trình này: gọi chồng thì bỏ qua page đó. */
const running = new Set<number>();

/**
 * Đồng bộ các page Facebook nối app Meta. `pageIds` trống = mọi page. Page vừa thử trong `minGapMs` thì bỏ qua.
 * Mỗi page độc lập: lỗi một page không chặn các page còn lại.
 */
export async function syncPageReviews(opts: { pageIds?: number[]; minGapMs: number; fetchFn?: typeof fetch }): Promise<SyncResult[]> {
  const targets = await query<{ id: number; account: string; token_enc: string | null }>(
    `SELECT p.id, p.external_id AS account, cc.token_enc
     FROM pages p LEFT JOIN channel_credentials cc ON cc.kind = 'meta' AND cc.account_id = p.external_id AND cc.meta_app_id IS NOT DISTINCT FROM p.meta_app_id
     LEFT JOIN page_review_sync s ON s.page_id = p.id
     WHERE p.channel_kind = 'meta' AND p.platform = 'facebook' AND p.external_id IS NOT NULL
       AND ($1::bigint[] IS NULL OR p.id = ANY($1::bigint[]))
       AND (s.attempted_at IS NULL OR s.attempted_at < now() - make_interval(secs => $2::double precision))
     ORDER BY p.id`,
    [opts.pageIds ?? null, opts.minGapMs / 1000],
  );
  const out: SyncResult[] = [];
  for (const t of targets) {
    const id = Number(t.id);
    if (running.has(id)) continue;
    running.add(id);
    try {
      let token: string | null = null;
      try {
        token = t.token_enc ? decrypt(t.token_enc) : null;
      } catch {
        token = null;
      }
      if (!token) {
        await saveStatus(id, 'no_token', 'Gian chưa có token Meta (nối lại Facebook ở Kết nối kênh)', 0);
        out.push({ pageId: id, status: 'no_token', fetched: 0 });
        continue;
      }
      const r = await fetchPageReviews(t.account, token, opts.fetchFn);
      await saveRows(id, r.rows);
      await saveStatus(id, r.status, r.detail, r.rows.length, reviewTotals(r.rows), r.capped === true);
      out.push({ pageId: id, status: r.status, fetched: r.rows.length });
      if (r.status !== 'ok') logger.warn({ page: id, status: r.status }, 'đồng bộ đánh giá page chưa trọn vẹn');
    } catch (e) {
      logger.warn({ page: id, err: (e as Error).name }, 'đồng bộ đánh giá page lỗi');
      await saveStatus(id, 'error', 'Lỗi nội bộ khi lưu đánh giá', 0).catch(() => undefined);
      out.push({ pageId: id, status: 'error', fetched: 0 });
    } finally {
      running.delete(id);
    }
  }
  return out;
}

/** Vòng nền của worker: mỗi REVIEW_CHECK_EVERY_MS đồng bộ các page quá 6 giờ chưa thử. Timer không giữ tiến trình sống. */
export function startPageReviewsLoop(): () => void {
  let stopped = false;
  const tick = (): void => {
    if (stopped) return;
    syncPageReviews({ minGapMs: REVIEW_SYNC_EVERY_MS }).catch((e) => logger.warn({ err: (e as Error).name }, 'vòng đồng bộ đánh giá lỗi'));
  };
  const first = setTimeout(tick, 15_000);
  const every = setInterval(tick, REVIEW_CHECK_EVERY_MS);
  first.unref();
  every.unref();
  return () => {
    stopped = true;
    clearTimeout(first);
    clearInterval(every);
  };
}
