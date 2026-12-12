// Thứ tự bảng xếp hạng và file tải xuống. Hàm thuần để kiểm được.
import type { ScoreRow } from './types';

export interface Ranked {
  /** Người có đủ lượt và mẫu, xếp theo điểm tổng giảm dần (hạng 1, 2, …) */
  ranked: ScoreRow[];
  /** Người chưa đủ lượt hoặc mẫu: nêu số, không xếp hạng */
  unranked: ScoreRow[];
  /** Bot và Trả lời trên sàn: để so, không có điểm tổng */
  others: ScoreRow[];
}

const byTotal = (a: ScoreRow, b: ScoreRow): number => (b.total_score ?? -1) - (a.total_score ?? -1) || a.label.localeCompare(b.label, 'vi');

export function splitRanking(rows: ScoreRow[]): Ranked {
  const staff = rows.filter((r) => r.kind === 'staff');
  return {
    ranked: staff.filter((r) => r.ranked).sort(byTotal),
    unranked: staff.filter((r) => !r.ranked).sort(byTotal),
    others: rows.filter((r) => r.kind !== 'staff'),
  };
}

/** Số một chữ số thập phân kiểu Việt (dấu phẩy); không có thì "—". */
export const fmtScore = (v: number | null | undefined, digits = 1): string =>
  v === null || v === undefined ? '—' : String(Math.round(v * 10 ** digits) / 10 ** digits).replace('.', ',');

export const EXPORT_HEADERS = ['Hạng', 'Nhân viên', 'Lượt trả lời', 'Phản hồi TB (phút)', 'Trung vị (phút)', 'Đạt mục tiêu (%)', 'Điểm tốc độ', 'Điểm chất lượng', 'Số mẫu', 'Số đơn chốt', 'Doanh thu (đ)', 'Điểm doanh thu', 'Điểm tổng', 'Ghi chú'];

/** Các dòng file tải xuống đúng thứ tự bảng. Người chưa xếp hạng ghi lý do vào cột ghi chú. */
export function exportRows(rows: ScoreRow[], minTurns: number, minSamples: number): string[][] {
  const { ranked, unranked, others } = splitRanking(rows);
  const line = (r: ScoreRow, rank: string, note: string): string[] => [
    rank, r.label, String(r.turns), fmtScore(r.measures?.phan_hoi_tb_phut), fmtScore(r.measures?.phan_hoi_trung_vi_phut), fmtScore(r.measures?.ti_le_dat_muc_tieu),
    fmtScore(r.speed_score), fmtScore(r.quality_score), String(r.sample_count), r.measures?.so_don === undefined ? '' : String(r.measures.so_don), r.measures?.doanh_thu_vnd === undefined ? '' : String(r.measures.doanh_thu_vnd), fmtScore(r.revenue_score), fmtScore(r.total_score), note,
  ];
  return [
    ...ranked.map((r, i) => line(r, String(i + 1), '')),
    ...unranked.map((r) => line(r, '', `Chưa xếp hạng: dưới ${minTurns} lượt hoặc dưới ${minSamples} mẫu`)),
    ...others.map((r) => line(r, '', r.kind === 'bot' ? 'Bot, không có điểm tổng' : 'Không biết ai trả lời, không có điểm tổng')),
  ];
}

/** Ô bắt đầu bằng = + - @ thì thêm dấu nháy để Excel không chạy như công thức; tên người do Lark đặt nên phải chặn. */
function csvCell(s: string): string {
  const safe = /^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-?[\d.,]+$/.test(s)) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function buildCsv(headers: string[], rows: string[][]): string {
  return `﻿${[headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Bảng HTML đuôi .xls: Excel mở được, không cần thư viện. */
export function buildExcelHtml(headers: string[], rows: string[][]): string {
  const head = `<tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>`;
  const body = rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
  return `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><table border="1">${head}${body}</table></body></html>`;
}

/** Tải một chuỗi về máy (chỉ chạy trong trình duyệt). */
export function saveText(fileName: string, mime: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
