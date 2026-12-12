// Phần thuần của chấm tự động mỗi đêm: chọn hội thoại, gộp lượt gọi AI, giờ Việt Nam. Phần chạy thật nằm ở test/db/cs-scoring.int.test.ts.
import { describe, expect, it } from 'vitest';
import { BATCH_MAX_CHARS, BATCH_MAX_CONVS, makeBatches, planNight, vnDay, type Candidate } from '../src/server/cs-scoring/auto.js';

const cand = (conv: number, staff: number): Candidate => ({ conv: String(conv), staff, page: 1, msgs: [] });
const items = (n: number, len = 100) => Array.from({ length: n }, (_, i) => ({ cand: cand(i, 1), id: String(i + 1), text: 'x'.repeat(len) }));

describe('chấm tự động: chọn và gộp', () => {
  it('chấm toàn bộ lấy hết, chỉ cắt khi vượt giới hạn đêm', () => {
    const all = Array.from({ length: 5 }, (_, i) => cand(i, i % 2));
    const s = { enabled: true, mode: 'all' as const, per_staff_day: 3, max_per_night: 100 };
    expect(planNight(all, s, '2026-12-08')).toEqual({ planned: all, capped: false });
    expect(planNight(all, { ...s, max_per_night: 3 }, '2026-12-08')).toMatchObject({ capped: true, planned: all.slice(0, 3) });
  });

  it('chế độ mẫu: tối đa N hội thoại mỗi người, cố định theo ngày và người', () => {
    const all = Array.from({ length: 12 }, (_, i) => cand(i + 1, i < 8 ? 1 : 2));
    const s = { enabled: true, mode: 'sample' as const, per_staff_day: 3, max_per_night: 100 };
    const a = planNight(all, s, '2026-12-08').planned;
    expect(a.filter((c) => c.staff === 1)).toHaveLength(3);
    expect(a.filter((c) => c.staff === 2)).toHaveLength(3);
    expect(planNight(all, s, '2026-12-08').planned).toEqual(a);
    expect(planNight(all, s, '2026-12-09').planned).not.toEqual(a);
  });

  it('gộp tối đa 10 hội thoại và tối đa số ký tự một lượt; chế độ mẫu mỗi hội thoại một lượt', () => {
    expect(makeBatches(items(25), 'all').map((b) => b.length)).toEqual([BATCH_MAX_CONVS, BATCH_MAX_CONVS, 5]);
    const long = makeBatches(items(5, BATCH_MAX_CHARS / 2 + 1), 'all');
    expect(long.map((b) => b.length)).toEqual([1, 1, 1, 1, 1]);
    expect(makeBatches(items(3), 'sample').map((b) => b.length)).toEqual([1, 1, 1]);
    expect(makeBatches([], 'all')).toEqual([]);
  });

  it('ngày và giờ theo giờ Việt Nam', () => {
    expect(vnDay(Date.parse('2026-12-08T23:30:00+07:00'))).toEqual({ day: '2026-12-08', hour: 23 });
    expect(vnDay(Date.parse('2026-12-08T16:59:00Z'))).toEqual({ day: '2026-12-08', hour: 23 });
    expect(vnDay(Date.parse('2026-12-08T17:00:00Z'))).toEqual({ day: '2026-12-09', hour: 0 });
  });
});
