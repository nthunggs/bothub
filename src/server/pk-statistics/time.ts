// Giờ Việt Nam (UTC+7, không đổi giờ mùa hè) và giờ làm việc. Hàm thuần, không đụng DB.
export const VN_OFFSET_MS = 7 * 3600_000;
export const DAY_MS = 86_400_000;
const MAX_SPAN_DAYS = 400;

export interface Range {
  from: number;
  to: number;
}

/** Nửa đêm giờ VN của ngày chứa mốc t (đổi ra ms UTC). */
export const dayStart = (t: number): number => Math.floor((t + VN_OFFSET_MS) / DAY_MS) * DAY_MS - VN_OFFSET_MS;
/** 'YYYY-MM-DD' theo giờ VN. */
export const dayKey = (t: number): string => new Date(t + VN_OFFSET_MS).toISOString().slice(0, 10);
/** Giờ trong ngày (0–23) theo giờ VN. */
export const hourOf = (t: number): number => new Date(t + VN_OFFSET_MS).getUTCHours();
/** Thứ trong tuần theo giờ VN, 0 = Chủ nhật. */
export const dowOf = (t: number): number => new Date(t + VN_OFFSET_MS).getUTCDay();

export type Mode = 'day' | 'hour';

/** Khoá nhóm: theo ngày 'YYYY-MM-DD'; theo giờ '00'…'23' (gộp mọi ngày trong kỳ). */
export const bucketKey = (t: number, mode: Mode): string => (mode === 'day' ? dayKey(t) : String(hourOf(t)).padStart(2, '0'));

/** Mọi khoá nhóm của kỳ, theo thứ tự thời gian (để điền số 0 cho ngày không có dữ liệu). */
export function bucketKeys(r: Range, mode: Mode): string[] {
  if (mode === 'hour') return Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));
  const keys: string[] = [];
  for (let d = dayStart(r.from); d < r.to && keys.length <= MAX_SPAN_DAYS; d += DAY_MS) keys.push(dayKey(d));
  return keys;
}

export const inRange = (t: number, r: Range): boolean => t >= r.from && t < r.to;

/** Kỳ liền trước, dài bằng kỳ đang xem. */
export function previousRange(r: Range): Range {
  const len = r.to - r.from;
  return { from: r.from - len, to: r.from };
}

/** Giờ làm việc: chỉ số 0–6 (0 = Chủ nhật), mỗi ngày là các khoảng [phút bắt đầu, phút kết thúc) trong ngày. */
export type WorkHours = [number, number][][];

/** Mặc định đã duyệt 02/12/2026: 08:00–22:00 cả 7 ngày. */
export const DEFAULT_WORK_HOURS: WorkHours = Array.from({ length: 7 }, () => [[8 * 60, 22 * 60]] as [number, number][]);

/** Số ms nằm trong giờ làm việc giữa hai mốc. */
export function businessMs(a: number, b: number, wh: WorkHours): number {
  if (!(b > a)) return 0;
  const lo0 = Math.max(a, b - MAX_SPAN_DAYS * DAY_MS);
  let total = 0;
  for (let d = dayStart(lo0); d < b; d += DAY_MS) {
    for (const [s, e] of wh[dowOf(d)] ?? []) {
      const lo = Math.max(lo0, d + s * 60_000);
      const hi = Math.min(b, d + e * 60_000);
      if (hi > lo) total += hi - lo;
    }
  }
  return total;
}

/**
 * Đọc giờ làm việc từ cài đặt gian (page_settings, khoá work_hours): mảng 7 phần tử theo thứ tự Thứ Hai … Chủ nhật,
 * mỗi phần tử {start, end} tính bằng phút trong ngày hoặc null khi nghỉ. Không đúng dạng thì null để dùng mặc định.
 */
export function parseWorkHours(raw: unknown): WorkHours | null {
  if (!Array.isArray(raw) || raw.length !== 7) return null;
  const out: WorkHours = Array.from({ length: 7 }, () => []);
  for (let i = 0; i < 7; i++) {
    const d = raw[i] as { start?: unknown; end?: unknown } | null;
    const dow = (i + 1) % 7;
    if (d === null) continue;
    const s = d?.start;
    const e = d?.end;
    if (typeof s !== 'number' || typeof e !== 'number' || !Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e > 1440 || e <= s) return null;
    out[dow] = [[s, e]];
  }
  return out;
}
