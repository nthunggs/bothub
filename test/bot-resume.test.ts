// Mốc 0:00 giờ Việt Nam: hội thoại nhân viên còn giữ về bot. Chạy đúng một lần mỗi ngày, chạy bù khi worker lên lại.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn(), withTx: vi.fn() }));

import { resetResumeMemo, resumeBotAfterMidnight, vnDay, type ResumeDeps } from '../src/worker/bot-resume.js';

function world(storedDay: string | null) {
  const state = { day: storedDay, released: 0, reads: 0 };
  const deps: ResumeDeps = {
    getDay: async () => (state.reads++, state.day),
    setDay: async (d) => void (state.day = d),
    release: async () => (state.released++, 7),
  };
  return { state, deps };
}

describe('resumeBotAfterMidnight', () => {
  beforeEach(() => resetResumeMemo());

  it('ngày tính theo giờ Việt Nam: 17:00 UTC là 0:00 hôm sau', () => {
    expect(vnDay(new Date('2026-12-05T16:59:59Z'))).toBe('2026-12-05');
    expect(vnDay(new Date('2026-12-05T17:00:00Z'))).toBe('2026-12-06');
  });
  it('trước 0:00 không chạy; vừa qua 0:00 chạy một lần; các vòng sau trong ngày không chạy và không hỏi DB nữa', async () => {
    const { state, deps } = world('2026-12-05');
    expect(await resumeBotAfterMidnight(new Date('2026-12-05T16:59:00Z'), deps)).toBeNull();
    expect(await resumeBotAfterMidnight(new Date('2026-12-05T17:00:05Z'), deps)).toBe(7);
    expect(state).toMatchObject({ day: '2026-12-06', released: 1 });
    const reads = state.reads;
    expect(await resumeBotAfterMidnight(new Date('2026-12-05T17:00:10Z'), deps)).toBeNull();
    expect(await resumeBotAfterMidnight(new Date('2026-12-06T10:00:00Z'), deps)).toBeNull();
    expect(state).toMatchObject({ released: 1, reads });
  });
  it('worker ngừng qua 0:00 rồi lên lại lúc sáng: chạy bù; tiến trình khác đã chạy hôm nay thì thôi', async () => {
    const late = world('2026-12-05');
    expect(await resumeBotAfterMidnight(new Date('2026-12-06T01:30:00Z'), late.deps)).toBe(7);
    resetResumeMemo();
    const done = world('2026-12-06');
    expect(await resumeBotAfterMidnight(new Date('2026-12-06T01:30:00Z'), done.deps)).toBeNull();
    expect(done.state.released).toBe(0);
  });
  it('đánh dấu lỗi thì không ghi ngày: vòng sau thử lại', async () => {
    const { state, deps } = world('2026-12-05');
    deps.release = async () => {
      throw new Error('db');
    };
    await expect(resumeBotAfterMidnight(new Date('2026-12-05T18:00:00Z'), deps)).rejects.toThrow('db');
    expect(state.day).toBe('2026-12-05');
    deps.release = async () => 3;
    expect(await resumeBotAfterMidnight(new Date('2026-12-05T18:00:05Z'), deps)).toBe(3);
  });
});
