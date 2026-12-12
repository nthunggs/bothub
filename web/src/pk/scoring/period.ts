// Kỳ chấm điểm theo giờ Việt Nam (UTC+7): tuần này, tuần trước, tháng này, tuỳ chọn. Hàm thuần trên chuỗi ngày YYYY-MM-DD.
export type PeriodKey = 'this-week' | 'last-week' | 'this-month' | 'custom';
export interface Period {
  from: string;
  to: string;
}

const DAY = 86_400_000;
const parse = (d: string): number => Date.parse(`${d}T00:00:00Z`);
const fmt = (t: number): string => new Date(t).toISOString().slice(0, 10);

/** Ngày hôm nay theo giờ Việt Nam. */
export const todayVn = (now: number = Date.now()): string => fmt(now + 7 * 3600_000);

/** Thứ Hai của tuần chứa ngày d. */
const mondayOf = (d: string): number => {
  const t = parse(d);
  const dow = new Date(t).getUTCDay(); // 0 = Chủ nhật
  return t - ((dow + 6) % 7) * DAY;
};

export function periodFor(key: Exclude<PeriodKey, 'custom'>, today: string = todayVn()): Period {
  if (key === 'this-week') return { from: fmt(mondayOf(today)), to: today };
  if (key === 'last-week') {
    const m = mondayOf(today) - 7 * DAY;
    return { from: fmt(m), to: fmt(m + 6 * DAY) };
  }
  return { from: `${today.slice(0, 7)}-01`, to: today };
}

export const dayCount = (p: Period): number => Math.round((parse(p.to) - parse(p.from)) / DAY) + 1;

/** 2026-12-01 thành 01/12/2026 */
export const fmtDay = (d: string): string => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
export const fmtPeriod = (p: Period): string => (p.from === p.to ? fmtDay(p.from) : `${fmtDay(p.from)} - ${fmtDay(p.to)}`);
export const samePeriod = (a: Period, b: Period): boolean => a.from === b.from && a.to === b.to;
