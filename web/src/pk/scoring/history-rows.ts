// Phần thuần của thẻ "Lịch sử chấm": sắp thứ tự các lượt đã lưu, gắn nhãn "mới nhất" cho lần chạy cuối của mỗi kỳ.
import { fmtPeriod } from './period';
import type { RunListItem } from './types';

export interface HistoryRow {
  run: RunListItem;
  /** Lần chạy mới nhất của kỳ này (các lần chạy lại cùng kỳ vẫn được giữ) */
  latest: boolean;
}

const stamp = (r: RunListItem): number => Date.parse(r.created_at) || 0;

/** Kỳ có ngày cuối mới hơn lên trước, rồi ngày đầu, rồi giờ chạy mới hơn lên trước. */
export function compareRuns(a: RunListItem, b: RunListItem): number {
  return b.period_to.localeCompare(a.period_to) || b.period_from.localeCompare(a.period_from) || stamp(b) - stamp(a) || b.id - a.id;
}

export function historyRows(runs: RunListItem[]): HistoryRow[] {
  const sorted = [...runs].sort(compareRuns);
  const seen = new Set<string>();
  return sorted.map((run) => {
    const key = `${run.period_from}|${run.period_to}`;
    const latest = !seen.has(key);
    seen.add(key);
    return { run, latest };
  });
}

/** Kỳ một ngày ghi một ngày, nhiều ngày ghi khoảng. */
export const historyPeriod = (r: Pick<RunListItem, 'period_from' | 'period_to'>): string => fmtPeriod({ from: r.period_from, to: r.period_to });

/** Giờ chạy theo giờ Việt Nam, dạng 09/12 14:05. */
export function fmtRunAt(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '—';
  const d = new Date(t + 7 * 3600_000).toISOString();
  return `${d.slice(8, 10)}/${d.slice(5, 7)} ${d.slice(11, 16)}`;
}

export const STATUS_LABEL: Record<RunListItem['status'], string> = { queued: 'đang xếp hàng', running: 'đang chạy', done: 'xong', failed: 'lỗi' };

/** Lượt xong nhưng còn mẫu chưa chấm được thì không báo "xong" trơn. */
export const isMissing = (r: Pick<RunListItem, 'status' | 'missing_samples'>): boolean => r.status === 'done' && (r.missing_samples ?? 0) > 0;
export const statusLabel = (r: Pick<RunListItem, 'status' | 'missing_samples'>): string => (isMissing(r) ? 'thiếu mẫu' : STATUS_LABEL[r.status]);

/** "AI lỗi: cổng AI hết lượt (429)" + số mẫu thiếu, để hiện cạnh bảng điểm và trong Lịch sử chấm. */
export function missingText(r: Pick<RunListItem, 'missing_samples' | 'fail_summary'>): string {
  const why = r.fail_summary?.reasons.length ? `AI lỗi: ${r.fail_summary.reasons.slice(0, 2).map((x) => x.reason).join('; ')}` : 'AI lỗi';
  return `${r.missing_samples} mẫu chưa chấm được. ${why}.`;
}
