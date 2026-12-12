// Đồng bộ đánh giá Google của các gian Google vào hộp thư: mỗi đánh giá một hội thoại bình luận, câu trả lời của doanh nghiệp là tin nhân viên.
// Mỗi vòng chỉ lấy đánh giá mới sửa (từ mốc lần trước); mỗi 6 giờ quét đủ hạn giữ dữ liệu để bắt câu trả lời viết thẳng trên Google.
// Lần nhập đầu: đánh giá về như lịch sử (không tính chưa đọc, không chạy luật số sao, không nhắc Lark).
// Số đếm và số sao ghi thêm vào page_reviews / page_review_sync cho tab Đánh giá của Thống kê.
import { db, getSetting, one, query } from '../db/index.js';
import { GbpError, listGbpReviews, replyMessageId, reviewMessageId, reviewText, type GbpDeps, type GbpReview } from '../channels/google/business.js';
import { locationLogin } from '../channels/google/logins.js';
import { saveRows, saveStatus, type SyncStatus } from '../worker/page-reviews.js';
import { log } from '../server/logger.js';
import { trackStarChange } from './google-review-alerts.js';
import { attributeNewReview } from './google-review-ask.js';
import { inboxRepo } from './repo.js';
import type { InboundMessage } from './types.js';

export const GOOGLE_SYNC_EVERY_MS = 15 * 60_000;
export const GOOGLE_FULL_SCAN_EVERY_MS = 6 * 3_600_000;
/** Bấm "Đồng bộ ngay" liên tục: một gian chỉ gọi Google lại sau chừng này */
export const GOOGLE_MANUAL_GAP_MS = 60_000;
/** Lấy lùi thêm từ mốc lần trước, phòng Google ghi giờ sửa trễ */
const CURSOR_MARGIN_MS = 3_600_000;
/** Không gian khoá advisory của Postgres cho đồng bộ đánh giá Google (khoá thứ hai là id gian) */
const SYNC_LOCK_NS = 1_735_550_326;

export interface GoogleSyncResult {
  pageId: number;
  status: SyncStatus;
  fetched: number;
  /** Đánh giá mới (lần đầu thấy) ngoài lần nhập đầu */
  fresh: number;
}

interface Target {
  id: number;
  account: string;
  name: string;
}

/** Số ngày giữ dữ liệu: đồng bộ chỉ nhập đánh giá sửa trong chừng này ngày (lần đầu cũng vậy). */
export async function retentionDays(): Promise<number> {
  return Math.max(7, Number(await getSetting('retention_days', 90)) || 90);
}

/** Một đánh giá → hội thoại, tin khách, câu trả lời (nếu có), dòng google_reviews. Trả true khi là đánh giá mới (lần đầu thấy). */
async function storeReview(page: Target, rv: GbpReview, initial: boolean): Promise<boolean> {
  const base = {
    channel: 'google', account: page.account, platform: 'google' as const, source: 'comment' as const, conversationId: rv.reviewId,
    attachments: [], customerId: null, customerName: rv.reviewer,
    meta: { google_review: true, stars: rv.stars, review_id: rv.reviewId },
  };
  const customer: InboundMessage = {
    ...base, messageId: reviewMessageId(rv), sender: 'customer', text: reviewText(rv),
    ...(rv.avatarUrl ? { customerAvatar: rv.avatarUrl } : {}),
    at: rv.updatedAt, dedupeKey: `google:${page.id}:${reviewMessageId(rv)}`, history: initial,
  };
  const prev = await one<{ conversation_id: number; stars: number }>('SELECT conversation_id, stars FROM google_reviews WHERE page_id=$1 AND review_id=$2', [page.id, rv.reviewId]);
  const got = await inboxRepo.ingest(page.id, customer);
  const convId = got.conv.id;
  let replyNew = false;
  if (rv.reply) {
    const replyId = replyMessageId(rv.reviewId, rv.reply.comment);
    const r = await inboxRepo.ingest(page.id, {
      ...base, messageId: replyId, sender: 'staff', text: rv.reply.comment, at: rv.reply.updatedAt,
      dedupeKey: `google:${page.id}:${replyId}`, history: true, meta: { ...base.meta, google_reply: true },
    });
    replyNew = r.inserted;
  }
  const isNew = !prev;
  // Luật số sao chỉ chạy một lần cho đánh giá mới chưa có câu trả lời, ngoài lần nhập đầu
  const ruleState = initial ? null : rv.reply ? 'skipped' : 'pending';
  await query(
    `INSERT INTO google_reviews (page_id, review_id, conversation_id, stars, review_updated_at, has_reply, reply_at, rule_state, review_created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (page_id, review_id) DO UPDATE SET conversation_id=EXCLUDED.conversation_id, stars=EXCLUDED.stars,
       review_updated_at=EXCLUDED.review_updated_at,
       -- Chỉ đổi chưa trả lời → đã trả lời: danh sách Google đọc trước có thể chưa có câu nhân viên vừa gửi từ botHub
       has_reply = google_reviews.has_reply OR EXCLUDED.has_reply,
       reply_at = CASE WHEN EXCLUDED.has_reply THEN EXCLUDED.reply_at ELSE google_reviews.reply_at END, updated_at=now()`,
    [page.id, rv.reviewId, convId, rv.stars, rv.updatedAt, rv.reply !== null, rv.reply?.updatedAt ?? null, ruleState, rv.createdAt],
  );
  // Khách sửa số sao: hạ xuống mức báo gấp thì theo dõi lại và báo; sửa lên thì thôi theo dõi (lỗi ở đây không chặn việc nhập đánh giá)
  if (!initial && prev && Number(prev.stars) !== rv.stars) {
    await trackStarChange(page.id, rv.reviewId, Number(prev.stars), rv.stars).catch((e: unknown) => log.warn({ err: (e as Error).name, page: page.id }, 'Ghi nhận khách sửa số sao đánh giá Google lỗi'));
  }
  // Đánh giá mới: ghép với lượt xin đánh giá / nhân viên được nhắc tên (lỗi ghép không chặn việc nhập đánh giá)
  if (isNew) {
    await attributeNewReview(page.id, rv).catch((e: unknown) => log.warn({ err: (e as Error).name, page: page.id }, 'Ghép đánh giá Google với nhân viên lỗi'));
  }
  const replied = rv.reply !== null && Date.parse(rv.reply.updatedAt) >= Date.parse(rv.updatedAt);
  if (initial) {
    // Nhập lần đầu: đã trả lời thì đóng; chưa trả lời thì "Chờ nhân viên" nhưng không nhắc Lark (đánh dấu đã báo)
    await query(
      `UPDATE conversations SET status = CASE WHEN $2 THEN 'closed' ELSE 'staff' END, closed_from = CASE WHEN $2 THEN 'staff' END,
         waiting_since = CASE WHEN $2 THEN NULL ELSE $3::timestamptz END, alerted_at = CASE WHEN $2 THEN NULL ELSE now() END,
         handoff_note = CASE WHEN $2 THEN NULL ELSE 'Đánh giá Google chưa trả lời' END, updated_at = now()
       WHERE id=$1 AND status='bot' AND assignee_user_id IS NULL`,
      [convId, replied, rv.updatedAt],
    );
    return false;
  }
  if (got.inserted) {
    // Đánh giá mới hoặc khách sửa đánh giá: về "Chờ nhân viên" (bot không trả lời đánh giá Google)
    if (got.conv.status === 'closed') await inboxRepo.reopenByCustomer(convId, true);
    else if (got.conv.status === 'bot' || got.conv.status === 'draft') await inboxRepo.setStatus(convId, 'staff', { handoffNote: isNew ? 'Đánh giá Google mới' : 'Khách sửa đánh giá Google' });
    else await inboxRepo.startWaiting(convId);
  } else if (replyNew && replied) {
    // Có người trả lời thẳng trên Google: hội thoại chưa ai nhận thì coi như đã xong
    await query("UPDATE conversations SET status='closed', closed_from='staff', waiting_since=NULL, alerted_at=NULL, updated_at=now() WHERE id=$1 AND status IN ('bot','staff','draft') AND assignee_user_id IS NULL", [convId]);
  }
  return isNew;
}

/**
 * Chạy `fn` khi giành được khoá của gian (khoá advisory trên một kết nối riêng, dùng chung giữa máy chủ và worker).
 * Gian đang được tiến trình khác đồng bộ thì trả null, không chờ. Tiến trình chết thì Postgres tự nhả khoá theo kết nối.
 */
async function withPageLock<T>(pageId: number, fn: () => Promise<T>): Promise<T | null> {
  const client = await db().connect();
  let locked = false;
  try {
    const r = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1::int, $2::int) AS ok', [SYNC_LOCK_NS, pageId]);
    locked = r.rows[0]?.ok === true;
    return locked ? await fn() : null;
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1::int, $2::int)', [SYNC_LOCK_NS, pageId]).catch(() => undefined);
    client.release();
  }
}

/** Đồng bộ một gian. Lỗi quyền hay mạng chỉ ghi vào page_review_sync, không ném. Gian đang được tiến trình khác đồng bộ thì trả null. */
export function syncGooglePage(page: Target, deps: GbpDeps = {}): Promise<GoogleSyncResult | null> {
  return withPageLock(page.id, () => syncLocked(page, deps));
}

async function syncLocked(page: Target, deps: GbpDeps): Promise<GoogleSyncResult> {
  const login = await locationLogin(page.account);
  if (!login) {
    await saveStatus(page.id, 'no_token', 'Gian chưa có quyền Google (Quản trị bấm "Nối Google Business" ở Kết nối kênh)', 0);
    return { pageId: page.id, status: 'no_token', fetched: 0, fresh: 0 };
  }
  const prior = await one<{ initial_done_at: string | null; full_scan_at: string | null; cursor: string | null }>(
    `SELECT s.initial_done_at, s.full_scan_at,
            (SELECT max(review_updated_at) FROM google_reviews g WHERE g.page_id=$1) AS cursor
     FROM (SELECT 1) x LEFT JOIN page_review_sync s ON s.page_id=$1`,
    [page.id],
  );
  const now = Date.now();
  const cutoff = now - (await retentionDays()) * 86_400_000;
  // Nhập lần đầu tới khi có một lần lưu xong trọn: lần trước lưu dở rồi lỗi thì lần này vẫn nhập như lịch sử
  const initial = !prior?.initial_done_at;
  const full = initial || !prior?.full_scan_at || Date.parse(prior.full_scan_at) < now - GOOGLE_FULL_SCAN_EVERY_MS;
  const until = full || !prior?.cursor ? cutoff : Math.max(cutoff, Date.parse(prior.cursor) - CURSOR_MARGIN_MS);
  try {
    const r = await listGbpReviews(login.refreshToken, page.account, until, deps);
    let fresh = 0;
    // Cũ trước, mới sau: tin trong hội thoại và mốc "tin cuối" đúng thứ tự
    for (const rv of [...r.reviews].reverse()) {
      if (await storeReview(page, rv, initial)) fresh++;
    }
    await saveRows(page.id, r.reviews.map((rv) => ({ externalId: rv.reviewId, rating: rv.stars || null, recommendation: null, text: rv.comment || null, reviewer: rv.reviewer, createdAt: Date.parse(rv.createdAt) })));
    const total = r.total ?? r.reviews.length;
    await saveStatus(page.id, 'ok', null, r.reviews.length, { total, positive: 0, negative: 0, rated: r.average ? total : 0, ratingSum: r.average ? Math.round(r.average * total) : 0 }, false);
    await query('UPDATE page_review_sync SET full_scan_at = CASE WHEN $2 THEN now() ELSE full_scan_at END, initial_done_at = COALESCE(initial_done_at, now()) WHERE page_id=$1', [page.id, full]);
    await query('UPDATE pages SET last_event_at=now() WHERE id=$1 AND $2', [page.id, fresh > 0]);
    return { pageId: page.id, status: 'ok', fetched: r.reviews.length, fresh };
  } catch (e) {
    const status: SyncStatus = e instanceof GbpError && (e.code === 'auth' || e.code === 'permission') ? 'no_permission' : 'error';
    const detail = e instanceof GbpError ? e.message : 'Lỗi nội bộ khi lưu đánh giá Google';
    await saveStatus(page.id, status, detail, 0).catch(() => undefined);
    if (!(e instanceof GbpError)) throw e;
    return { pageId: page.id, status, fetched: 0, fresh: 0 };
  }
}

/** Gian đang đồng bộ trong tiến trình này: gọi chồng thì bỏ qua gian đó. */
const running = new Set<number>();

/** Đồng bộ các gian Google quá `minGapMs` chưa thử. `pageIds` trống = mọi gian. Lỗi một gian không chặn gian khác. */
export async function syncGoogleReviews(opts: { pageIds?: number[]; minGapMs: number; deps?: GbpDeps; onError?: (pageId: number, e: unknown) => void }): Promise<GoogleSyncResult[]> {
  const targets = await query<{ id: number; account: string; name: string }>(
    `SELECT p.id, p.external_id AS account, p.name FROM pages p LEFT JOIN page_review_sync s ON s.page_id = p.id
     WHERE p.channel_kind='google' AND p.external_id IS NOT NULL
       AND ($1::bigint[] IS NULL OR p.id = ANY($1::bigint[]))
       AND (s.attempted_at IS NULL OR s.attempted_at < now() - make_interval(secs => $2::double precision))
     ORDER BY p.id`,
    [opts.pageIds ?? null, opts.minGapMs / 1000],
  );
  const out: GoogleSyncResult[] = [];
  for (const t of targets) {
    const id = Number(t.id);
    if (running.has(id)) continue;
    running.add(id);
    try {
      const r = await syncGooglePage({ id, account: t.account, name: t.name }, opts.deps);
      if (r) out.push(r);
    } catch (e) {
      opts.onError?.(id, e);
      await saveStatus(id, 'error', 'Lỗi nội bộ khi lưu đánh giá Google', 0).catch(() => undefined);
      out.push({ pageId: id, status: 'error', fetched: 0, fresh: 0 });
    } finally {
      running.delete(id);
    }
  }
  return out;
}
