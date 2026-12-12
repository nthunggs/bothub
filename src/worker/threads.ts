// Vòng nền Threads: mỗi THREADS_CHECK_EVERY_MS đồng bộ các gian Threads quá 10 phút chưa hỏi (kéo câu trả lời, nhắc tên) và gia hạn mã
// truy cập sắp hết hạn. Không có gian Threads nào thì mỗi lượt chỉ là một câu truy vấn rỗng. Timer không giữ tiến trình sống.
import { THREADS_SYNC_EVERY_MS, syncThreadsPages } from '../inbox/threads-sync.js';
import { logger } from './log.js';

export const THREADS_CHECK_EVERY_MS = 5 * 60_000;

export async function threadsTick(): Promise<void> {
  const res = await syncThreadsPages({
    minGapMs: THREADS_SYNC_EVERY_MS,
    onError: (pageId, e) => logger.warn({ page: pageId, err: (e as Error).name }, 'đồng bộ Threads lỗi'),
  });
  const bad = res.filter((r) => r.status !== 'ok');
  if (bad.length) logger.warn({ pages: bad.map((r) => `${r.pageId}:${r.status}`) }, 'đồng bộ Threads chưa trọn vẹn');
  const fresh = res.reduce((n, r) => n + r.fresh, 0);
  if (fresh) logger.info({ fresh }, 'có trả lời Threads mới');
}

export function startThreadsLoop(): () => void {
  let stopped = false;
  const tick = (): void => {
    if (stopped) return;
    threadsTick().catch((e) => logger.warn({ err: (e as Error).name }, 'vòng Threads lỗi'));
  };
  const first = setTimeout(tick, 45_000);
  const every = setInterval(tick, THREADS_CHECK_EVERY_MS);
  first.unref();
  every.unref();
  return () => {
    stopped = true;
    clearTimeout(first);
    clearInterval(every);
  };
}
