// Vòng nhận việc nền dùng chung (luật bình luận, gửi hàng loạt): có việc thì làm tiếp ngay, hết việc thì nghỉ pollMs.
// - onStart: dọn việc dở của lần chạy trước, chạy một lần trước lượt đầu.
// - periodic: việc định kỳ (thu hồi dòng kẹt) chạy xen giữa các lượt, mỗi periodicMs.
// Một lượt lỗi chỉ ghi log tên lỗi, vòng vẫn chạy. Hàm dừng trả Promise chờ lượt đang chạy xong (tối đa drainMs) để tắt worker
// không cắt ngang một lần gửi giữa chừng.
import { logger } from './log.js';

export interface JobLoopOptions {
  pollMs: number;
  onStart?: () => Promise<unknown>;
  periodic?: () => Promise<unknown>;
  periodicMs?: number;
  /** Chờ lượt đang chạy tối đa bao lâu khi dừng (mặc định 20 giây) */
  drainMs?: number;
}

export function startJobLoop(name: string, processNext: () => Promise<boolean>, opts: JobLoopOptions): () => Promise<void> {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let current: Promise<void> | null = null;
  let lastPeriodic = Date.now();
  const warn = (e: unknown, msg: string) => logger.warn({ err: (e as Error).name, loop: name }, msg);

  const once = async (): Promise<boolean> => {
    if (opts.periodic && Date.now() - lastPeriodic >= (opts.periodicMs ?? 300_000)) {
      lastPeriodic = Date.now();
      await opts.periodic().catch((e: unknown) => warn(e, 'việc định kỳ của vòng nền lỗi'));
    }
    try {
      return await processNext();
    } catch (e) {
      warn(e, 'vòng việc nền lỗi');
      return false;
    }
  };
  const tick = (): void => {
    timer = null;
    if (stopped) return;
    current = once().then((more) => {
      current = null;
      if (!stopped) timer = setTimeout(tick, more ? 0 : opts.pollMs);
    });
  };
  current = Promise.resolve(opts.onStart?.())
    .then(() => undefined, (e: unknown) => warn(e, 'không dọn được việc dở của lần chạy trước'))
    .finally(() => {
      current = null;
      if (!stopped) timer = setTimeout(tick, opts.pollMs);
    });

  return async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (!current) return;
    let t: NodeJS.Timeout | undefined;
    await Promise.race([current, new Promise<void>((r) => { t = setTimeout(r, opts.drainMs ?? 20_000); })]);
    if (t) clearTimeout(t);
  };
}
