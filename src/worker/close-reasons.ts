// Vòng chạy nền chấm "lý do không chốt": mỗi ngày đúng một lượt tự động sau giờ hết ca đặt trong Cài đặt, và một lượt khi Quản trị bấm "Chấm ngay".
// Chạy vòng riêng, không chen vào việc xử lý tin khách.
import { getSetting, setSetting } from '../db/index.js';
import { CLOSE_REASON_KEYS, loadCloseReasonSettings } from '../lib/ads/close-reasons.js';
import { generateWithFallback } from '../lib/ai-providers/router.js';
import { dueToday, runCloseReasons, vnDay, type ReasonAi, type ReasonDeps } from '../server/close-reasons/runner.js';
import { backgroundModelByKind } from '../server/cs-scoring/model.js';
import { logger } from './log.js';
import { upsertUsage } from './repo.js';

export const REASON_POLL_MS = 60_000;
/** Trùng với RUN_REQUEST_KEY ở server/api/close-reasons.ts: Quản trị bấm "Chấm ngay" thì API đặt khoá này */
export const RUN_REQUEST_KEY = 'close_reason_run_requested';

const runAi: ReasonAi = async (input) =>
  generateWithFallback(input, {
    modelByKind: await backgroundModelByKind(),
    onAttemptCost: (c) => upsertUsage(c.providerId, c.usage, c.costVnd, false),
  });

export const defaultReasonDeps: ReasonDeps = {
  runAi,
  recordUsage: (providerId, usage, costVnd) => upsertUsage(providerId, usage, costVnd, false),
  now: () => Date.now(),
  log: (msg, meta) => logger.info(meta ?? {}, msg),
};

let running = false;

/** Một lượt kiểm. Trả 'daily' | 'manual' khi đã chạy, null khi chưa tới lúc. */
export async function closeReasonTick(deps: ReasonDeps = defaultReasonDeps): Promise<'daily' | 'manual' | null> {
  if (running) return null;
  running = true;
  try {
    const now = deps.now();
    const requested = await getSetting<string>(RUN_REQUEST_KEY, '');
    if (requested) {
      await setSetting(RUN_REQUEST_KEY, ''); // xoá trước để lỗi giữa chừng không chạy lặp
      await runCloseReasons(deps);
      return 'manual';
    }
    const settings = await loadCloseReasonSettings();
    if (!dueToday(now, settings, await getSetting<string>(CLOSE_REASON_KEYS.lastRunDay, ''))) return null;
    await setSetting(CLOSE_REASON_KEYS.lastRunDay, vnDay(now)); // đặt trước: mỗi ngày đúng một lượt tự động
    await runCloseReasons(deps);
    return 'daily';
  } finally {
    running = false;
  }
}

/** Timer không giữ tiến trình sống. */
export function startCloseReasonLoop(): void {
  setInterval(() => {
    closeReasonTick().catch((e: unknown) => logger.warn({ err: (e as Error).name }, 'vòng chấm lý do không chốt lỗi'));
  }, REASON_POLL_MS).unref();
}
