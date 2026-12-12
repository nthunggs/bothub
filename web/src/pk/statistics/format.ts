// Định dạng số, thời lượng, ngày cho màn Thống kê. Hàm thuần (không DOM) để kiểm được.
export type Cell = string | number | null;
export type Kind = 'text' | 'num' | 'pct' | 'dur' | 'date';

const NUM = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });
export const fmtNum = (v: number): string => NUM.format(v);

/** 0.0714 → "7,14%" (tỉ lệ 0–1). */
export const fmtRatio = (v: number): string => `${fmtNum(Math.round(v * 10000) / 100)}%`;

/** Thời lượng ms → "11s", "2m6s", "13m53s", "1h05m". */
export function fmtDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return `${m}m${s}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

/** Khoá nhóm thời gian → chữ hiển thị: '2026-11-10' → '10/11/2026'; '09' → '09:00 - 09:59'. */
export function fmtBucket(key: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return `${key.slice(8, 10)}/${key.slice(5, 7)}/${key.slice(0, 4)}`;
  if (/^\d{2}$/.test(key)) return `${key}:00 - ${key}:59`;
  return key;
}

/** Cột "so với kỳ trước": tăng/giảm bao nhiêu %; kỳ trước bằng 0 thì null (không so được). */
export function pctChange(cur: number, prev: number): number | null {
  if (!prev) return null;
  return Math.round(((cur - prev) / prev) * 10000) / 100;
}

export function fmtChange(p: number | null): string {
  if (p === null) return '—';
  if (p === 0) return 'không đổi';
  return `${p > 0 ? 'tăng' : 'giảm'} ${fmtNum(Math.abs(p))}%`;
}

/** Chữ hiển thị (và xuất file) của một ô. null là "chưa có số liệu". */
export function fmtCell(kind: Kind, v: Cell): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string') return kind === 'date' ? fmtBucket(v) : v;
  if (kind === 'pct') return fmtRatio(v);
  if (kind === 'dur') return fmtDuration(v);
  return fmtNum(v);
}

/** Mốc ms → "10/11/2026 09:03" theo giờ Việt Nam. */
export function fmtDateTime(ms: number): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}
