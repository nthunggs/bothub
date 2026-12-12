import { describe, expect, it } from 'vitest';
import { SendLimiter, defaultLimiterOptions } from '../src/send-limiter.js';

const make = (over: Record<string, unknown> = {}) => {
  let t = 1_800_000_000_000;
  const slept: number[] = [];
  const lim = new SendLimiter({ ...defaultLimiterOptions(), now: () => t, random: () => 0.5, sleep: async (ms) => { slept.push(ms); t += ms; }, ...over });
  return { lim, slept, advance: (ms: number) => { t += ms; } };
};

describe('giới hạn tốc độ gửi', () => {
  it('gửi tuần tự và cách nhau ít nhất 2 giây', async () => {
    const { lim, slept } = make();
    const order: number[] = [];
    const rs = await Promise.all([1, 2, 3].map((n) => lim.run(async () => { order.push(n); return n; })));
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(order).toEqual([1, 2, 3]);
    expect(slept.length).toBeGreaterThanOrEqual(2);
    expect(slept.every((s) => s >= 0 && s <= 5000)).toBe(true);
  });

  it('quá 20 tin trong 10 phút thì từ chối rate_limited, qua cửa sổ thì gửi lại được', async () => {
    const { lim, advance } = make({ minGapMs: 0, maxGapMs: 1 });
    for (let i = 0; i < 20; i++) expect((await lim.run(async () => i)).ok).toBe(true);
    expect(await lim.run(async () => 1)).toEqual({ ok: false, error: 'rate_limited' });
    advance(11 * 60_000);
    expect((await lim.run(async () => 1)).ok).toBe(true);
  });

  it('quá hạn mức ngày thì từ chối daily_limit_reached', async () => {
    const { lim, advance } = make({ perDay: 3, perWindow: 100, minGapMs: 0, maxGapMs: 1 });
    for (let i = 0; i < 3; i++) expect((await lim.run(async () => i)).ok).toBe(true);
    advance(60_000);
    expect(await lim.run(async () => 1)).toEqual({ ok: false, error: 'daily_limit_reached' });
  });

  it('hàng chờ quá dài thì từ chối ngay', async () => {
    const { lim } = make({ maxQueue: 2, perWindow: 100 });
    const slow = [1, 2, 3].map(() => lim.run(async () => 'x'));
    const results = await Promise.all(slow);
    expect(results.filter((r) => !r.ok)).toHaveLength(1);
  });

  it('job lỗi thì ném lỗi nhưng hàng chờ vẫn chạy tiếp', async () => {
    const { lim } = make({ minGapMs: 0, maxGapMs: 1 });
    await expect(lim.run(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect((await lim.run(async () => 7))).toEqual({ ok: true, value: 7 });
  });
});
