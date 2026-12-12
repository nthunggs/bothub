// Vòng nền đánh giá Google: mỗi GOOGLE_CHECK_EVERY_MS đồng bộ các gian Google quá 15 phút chưa hỏi, rồi chạy luật số sao cho đánh giá mới và các cảnh báo theo dõi.
// Không có gian Google nào thì mỗi lượt chỉ là một câu truy vấn rỗng. Timer không giữ tiến trình sống.
import { GOOGLE_SYNC_EVERY_MS, syncGoogleReviews } from '../inbox/google-review-sync.js';
import { runGoogleReviewRules } from '../inbox/google-review-rules.js';
import { runGoogleReviewAlerts, runGoogleSyncWatch } from '../inbox/google-review-alerts.js';
import { logger } from './log.js';

export const GOOGLE_CHECK_EVERY_MS = 5 * 60_000;

export async function googleReviewsTick(): Promise<void> {
  const res = await syncGoogleReviews({
    minGapMs: GOOGLE_SYNC_EVERY_MS,
    onError: (pageId, e) => logger.warn({ page: pageId, err: (e as Error).name }, 'đồng bộ đánh giá Google lỗi'),
  });
  const bad = res.filter((r) => r.status !== 'ok');
  if (bad.length) logger.warn({ pages: bad.map((r) => `${r.pageId}:${r.status}`) }, 'đồng bộ đánh giá Google chưa trọn vẹn');
  const fresh = res.reduce((n, r) => n + r.fresh, 0);
  if (fresh) logger.info({ fresh }, 'có đánh giá Google mới');
  const rules = await runGoogleReviewRules();
  if (rules.done + rules.failed) logger.info(rules, 'đã chạy luật đánh giá Google');
  // Cảnh báo theo dõi đánh giá cần xử lý (khách hạ sao, nhắc, quá hạn) và báo gian không đọc được đánh giá
  const alerts = await runGoogleReviewAlerts();
  if (alerts.sent) logger.info(alerts, 'đã gửi cảnh báo đánh giá Google');
  const watch = await runGoogleSyncWatch();
  if (watch.lost + watch.back) logger.info(watch, 'đã báo trạng thái đồng bộ đánh giá Google');
}

export function startGoogleReviewsLoop(): () => void {
  let stopped = false;
  const tick = (): void => {
    if (stopped) return;
    googleReviewsTick().catch((e) => logger.warn({ err: (e as Error).name }, 'vòng đánh giá Google lỗi'));
  };
  const first = setTimeout(tick, 30_000);
  const every = setInterval(tick, GOOGLE_CHECK_EVERY_MS);
  first.unref();
  every.unref();
  return () => {
    stopped = true;
    clearTimeout(first);
    clearInterval(every);
  };
}
