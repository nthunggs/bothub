// Dựng file tải xuống từ đúng các cột đang hiện trên bảng: CSV (UTF-8 có BOM) và Excel (bảng HTML .xls, Excel mở được). Hàm thuần.
import { fmtCell, type Cell, type Kind } from './format';

export interface ExportColumn {
  key: string;
  title: string;
  kind: Kind;
}
export type ExportRow = Record<string, Cell>;
export interface ExportSpec {
  /** Tên file không đuôi */
  name: string;
  columns: ExportColumn[];
  rows: ExportRow[];
  total?: ExportRow;
}

const cellText = (c: ExportColumn, row: ExportRow): string => fmtCell(c.kind, row[c.key] ?? null);

/** Ô bắt đầu bằng = + - @ thì thêm dấu nháy để Excel không chạy như công thức (số âm thật vẫn là số, không đi qua đây). */
function csvCell(s: string): string {
  const safe = /^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-?[\d.,]+%?$/.test(s)) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function buildCsv(spec: ExportSpec): string {
  const lines = [spec.columns.map((c) => csvCell(c.title)).join(',')];
  for (const r of spec.rows) lines.push(spec.columns.map((c) => csvCell(cellText(c, r))).join(','));
  if (spec.total) lines.push(spec.columns.map((c) => csvCell(cellText(c, spec.total!))).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function buildExcelHtml(spec: ExportSpec): string {
  const head = `<tr>${spec.columns.map((c) => `<th>${esc(c.title)}</th>`).join('')}</tr>`;
  const body = [...spec.rows, ...(spec.total ? [spec.total] : [])].map((r) => `<tr>${spec.columns.map((c) => `<td>${esc(cellText(c, r))}</td>`).join('')}</tr>`).join('');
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
