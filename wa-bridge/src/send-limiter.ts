// Giới hạn tốc độ gửi của một số: gửi tuần tự, cách nhau 2–5 giây, tối đa 20 tin mỗi 10 phút và 400 tin mỗi ngày (giờ Việt Nam).
// WhatsApp khoá số gửi dồn dập; giới hạn nằm ở cầu nối nên không đường nào (nhân viên, bot, Lark) vượt được.
// Vượt hạn thì từ chối ngay (không xếp hàng vô hạn), botHub báo cho nhân viên.
export type LimitVerdict = { ok: true } | { ok: false; error: 'rate_limited' | 'daily_limit_reached' };

export interface LimiterOptions {
  perWindow: number;
  windowMs: number;
  perDay: number;
  /** Số lệnh tối đa đang chờ tới lượt */
  maxQueue: number;
  minGapMs: number;
  maxGapMs: number;
  now: () => number;
  random: () => number;
  sleep: (ms: number) => Promise<void>;
}

export const defaultLimiterOptions = (): LimiterOptions => ({
  perWindow: 20, windowMs: 10 * 60_000, perDay: 400, maxQueue: 6, minGapMs: 2000, maxGapMs: 5000,
  now: () => Date.now(), random: Math.random, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});

/** Ngày theo giờ Việt Nam (UTC+7, không có giờ mùa hè) */
const dayOf = (ms: number): number => Math.floor((ms + 7 * 3_600_000) / 86_400_000);

export class SendLimiter {
  private recent: number[] = [];
  private day = -1;
  private today = 0;
  private waiting = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private lastAt = 0;

  constructor(private readonly o: LimiterOptions = defaultLimiterOptions()) {}

  /** Giữ chỗ cho một lần gửi; ok thì phải gọi `run` ngay sau đó. */
  private reserve(): LimitVerdict {
    const t = this.o.now();
    if (dayOf(t) !== this.day) {
      this.day = dayOf(t);
      this.today = 0;
    }
    this.recent = this.recent.filter((x) => t - x < this.o.windowMs);
    if (this.today >= this.o.perDay) return { ok: false, error: 'daily_limit_reached' };
    if (this.recent.length >= this.o.perWindow || this.waiting >= this.o.maxQueue) return { ok: false, error: 'rate_limited' };
    this.recent.push(t);
    this.today += 1;
    return { ok: true };
  }

  /** Chạy `job` đúng lượt, cách lần gửi trước một khoảng ngẫu nhiên. Trả kết quả của job hoặc lý do bị từ chối. */
  async run<T>(job: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: 'rate_limited' | 'daily_limit_reached' }> {
    const v = this.reserve();
    if (!v.ok) return v;
    this.waiting += 1;
    const turn = this.tail.then(async () => {
      const gap = this.o.minGapMs + Math.floor(this.o.random() * (this.o.maxGapMs - this.o.minGapMs));
      const wait = this.lastAt + gap - this.o.now();
      if (wait > 0) await this.o.sleep(wait);
      try {
        return await job();
      } finally {
        this.lastAt = this.o.now();
        this.waiting -= 1;
      }
    });
    this.tail = turn.catch(() => undefined);
    return { ok: true, value: await turn };
  }
}
