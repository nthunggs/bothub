// Vòng chạy nền chấm điểm CS: nhận lượt "Chấm điểm kỳ này" đang xếp hàng (cs_score_runs) và chạy từng lượt một.
// Chạy vòng riêng, không chen vào việc xử lý tin khách: chấm lâu hay AI chậm không làm trễ bot.
// Ngoài ra mỗi đêm từ 23:00 giờ Việt Nam chạy một lượt chấm tự động chất lượng hội thoại trong ngày (auto.ts), mỗi ngày đúng một lần.
import { generateWithFallback } from '../lib/ai-providers/router.js';
import { claimNextRun, executeRun, failRun, resumeStaleRuns, type AiScorer, type ScoringDeps } from '../server/cs-scoring/runner.js';
import { backgroundModelByKind, SCORING_MODEL } from '../server/cs-scoring/model.js';
import { logger } from './log.js';
import { monthCostVnd, upsertUsage } from './repo.js';
import { getSetting } from '../db/index.js';
import { AUTO_HOUR_VN, pauseStaleAutoRuns, pendingAutoDays, runAutoNight, vnDay, type AutoDeps } from '../server/cs-scoring/auto.js';

export { SCORING_MODEL };

const runAi: AiScorer = async (input) =>
  generateWithFallback(input, {
    modelByKind: await backgroundModelByKind(),
    onAttemptCost: (c) => upsertUsage(c.providerId, c.usage, c.costVnd, false),
  });

export const defaultScoringDeps: ScoringDeps = {
  runAi,
  recordUsage: (providerId, usage, costVnd) => upsertUsage(providerId, usage, costVnd, false),
  now: () => Date.now(),
  log: (msg, meta) => logger.info(meta ?? {}, msg),
};

export const defaultAutoDeps: AutoDeps = {
  runAi: async (input) => generateWithFallback(input, { modelByKind: await backgroundModelByKind(), onAttemptCost: (c) => upsertUsage(c.providerId, c.usage, c.costVnd, false) }),
  monthCostVnd,
  budgetVnd: async () => Number(await getSetting('ai_budget_vnd', 300000)),
  log: (msg, meta) => logger.info(meta ?? {}, msg),
};

export const SCORING_POLL_MS = 5000;

/** Trạng thái vòng tự chấm của một lần chạy worker: ngày đã chạy lượt chính, ngày đã chạy tiếp các lượt dở */
export interface AutoState { v: string; resumedDay: string }
export const newAutoState = (): AutoState => ({ v: '', resumedDay: '' });

/**
 * Lượt chấm tự động. Ngày nào cũng chỉ một lượt: tiến độ nằm ở cs_auto_runs, nên worker khởi động lại lúc 23:05 vẫn chạy tiếp đúng phần chưa chấm
 * và không chạy hai lần. Lượt dở của các ngày trước (cổng AI lỗi, khởi động lại) được chạy tiếp một lần ở lần kiểm đầu sau khi worker lên
 * và một lần mỗi đêm từ 23:00, trước lượt của hôm nay. Lỗi chỉ ghi log.
 */
export async function autoTick(nowMs: number, state: AutoState, deps: AutoDeps = defaultAutoDeps): Promise<void> {
  const { day, hour } = vnDay(nowMs);
  const startup = state.resumedDay === '';
  const night = hour >= AUTO_HOUR_VN;
  const run = async (d: string): Promise<void> => {
    try {
      const r = await runAutoNight(d, deps);
      if (r) logger.info({ day: d, ...r }, 'chấm điểm CS tự động xong');
    } catch (e) {
      logger.warn({ day: d, err: (e as Error).name }, 'chấm điểm CS tự động lỗi');
    }
  };
  if ((startup || night) && state.resumedDay !== day) {
    state.resumedDay = day;
    try {
      for (const d of await pendingAutoDays(day)) {
        await run(d);
        if (d === day) state.v = day; // lượt hôm nay vừa chạy tiếp: không nhận lại lần nữa trong cùng lần kiểm
      }
    } catch (e) {
      logger.warn({ err: (e as Error).name }, 'tìm lượt chấm tự động dở dang lỗi');
    }
  }
  if (!night || state.v === day) return;
  state.v = day;
  await run(day);
}

/** Một lượt kiểm: nhận và chạy một lượt chấm nếu có. Trả true nếu đã có việc. */
export async function scoringTick(deps: ScoringDeps = defaultScoringDeps): Promise<boolean> {
  const run = await claimNextRun();
  if (!run) return false;
  logger.info({ run: run.id }, 'bắt đầu chấm điểm CS');
  try {
    await executeRun(run, deps);
    logger.info({ run: run.id }, 'chấm điểm CS xong');
  } catch (e) {
    logger.warn({ run: run.id, err: (e as Error).name }, 'chấm điểm CS lỗi');
    await failRun(run.id, e).catch(() => undefined);
  }
  return true;
}

/** Bật vòng chạy nền; trả hàm dừng. Lượt nào đang chạy dở lúc worker tắt được chạy tiếp khi khởi động lại. */
export function startScoringLoop(deps: ScoringDeps = defaultScoringDeps): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  const autoState = newAutoState();
  let autoBusy = false;
  const loop = async (): Promise<void> => {
    if (!autoBusy) {
      autoBusy = true;
      void autoTick(Date.now(), autoState).finally(() => (autoBusy = false));
    }
    try {
      while (!stopped && (await scoringTick(deps))) {
        // còn lượt xếp hàng thì chạy tiếp ngay
      }
    } catch (e) {
      logger.warn({ err: (e as Error).name }, 'vòng chấm điểm CS lỗi');
    }
    if (!stopped) timer = setTimeout(() => void loop(), SCORING_POLL_MS);
  };
  // Lượt đang chạy dở khi worker tắt: xếp hàng lại để chạy tiếp từ các mẫu đã chấm; lượt đêm dở thì đánh dấu dừng chờ chạy tiếp
  void Promise.all([resumeStaleRuns(), pauseStaleAutoRuns()])
    .then(([r, n]) => (r.resumed || r.failed || n) && logger.warn({ ...r, luot_dem_dung: n }, 'lượt chấm điểm CS dở dang khi worker khởi động lại'))
    .catch(() => undefined)
    .finally(() => void loop());
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
