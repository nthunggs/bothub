// Tab Sao lưu: xuất tin nhắn từ hội thoại ra CSV (UTF-8 có BOM để Excel mở đúng tiếng Việt) hoặc danh sách số điện thoại không trùng (txt).
import { query } from '../../db/index.js';
import { dayKey, VN_OFFSET_MS, type Range } from './time.js';

export const EXPORT_KINDS = ['comment', 'inbox', 'page_messages', 'has_phone'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];
export type ExportFormat = 'csv' | 'phones_txt';
export const MAX_EXPORT_ROWS = 100_000;

export interface ExportFilters {
  kinds: ExportKind[];
  label_ids: number[];
  format: ExportFormat;
}

export const EXPORT_COLUMNS = ['Thời gian', 'Gian', 'Mã gian', 'Mã hội thoại', 'Loại hội thoại', 'Khách', 'Người gửi', 'Nhân viên', 'Nội dung', 'Thẻ hội thoại'] as const;

/** Ô bắt đầu bằng = + - @ hoặc ký tự điều khiển thì thêm dấu nháy để Excel không chạy như công thức. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvLine = (cells: unknown[]): string => cells.map(csvCell).join(',');

/** 'dd/MM/yyyy HH:mm:ss' theo giờ VN. */
export function fmtVn(t: number): string {
  const iso = new Date(t + VN_OFFSET_MS).toISOString();
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 19)}`;
}

const SENDER_LABEL: Record<string, string> = { customer: 'Khách', bot: 'Bot', staff: 'Nhân viên' };

interface Row {
  at: number;
  page_name: string;
  page_code: string | null;
  conv: number;
  src: 'inbox' | 'comment';
  customer_name: string | null;
  sender: string;
  staff_name: string | null;
  text: string;
  labels: string | null;
}

const PHONE_RE = '(?<![0-9])(?:\\+?84|0)([35789][0-9]{8})(?![0-9])';

/** Câu lọc dùng chung cho đếm và xuất; $1 gian, $2 từ, $3 đến, $4 danh sách thẻ (hoặc null). Chỉ ghép hằng của code, không ghép chuỗi người dùng. */
function whereSql(f: ExportFilters): string {
  const sources = f.kinds.filter((k) => k === 'comment' || k === 'inbox');
  const srcList = (sources.length ? sources : ['comment', 'inbox']).map((s) => `'${s}'`).join(',');
  return [
    'c.page_id = ANY($1::bigint[]) AND m.at >= $2 AND m.at < $3',
    `c.source IN (${srcList})`,
    f.kinds.includes('page_messages') ? 'TRUE' : "m.sender = 'customer'",
    "(m.sender <> 'staff' OR COALESCE(m.send_status, 'sent') <> 'failed')",
    '($4::bigint[] IS NULL OR EXISTS (SELECT 1 FROM conversation_labels cl WHERE cl.conversation_id = c.id AND cl.label_id = ANY($4::bigint[])))',
    f.kinds.includes('has_phone')
      ? `EXISTS (SELECT 1 FROM messages pm WHERE pm.conversation_id = c.id AND pm.sender = 'customer' AND pm.text ~ '[0-9]{3}' AND regexp_replace(pm.text, '[ .-]', '', 'g') ~ '${PHONE_RE}')`
      : 'TRUE',
  ].join(' AND ');
}

const args = (pageIds: number[], r: Range, f: ExportFilters): unknown[] => [pageIds, new Date(r.from), new Date(r.to), f.label_ids.length ? f.label_ids : null];

export async function countExportRows(pageIds: number[], r: Range, f: ExportFilters): Promise<number> {
  const rows = await query<{ n: number }>(`SELECT count(*)::int AS n FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE ${whereSql(f)}`, args(pageIds, r, f));
  return rows[0]?.n ?? 0;
}

export async function buildExport(pageIds: number[], r: Range, f: ExportFilters): Promise<{ content: string; rows: number; fileName: string }> {
  const range = `${dayKey(r.from)}_${dayKey(r.to - 1)}`;
  if (f.format === 'phones_txt') {
    const phoneFilters: ExportFilters = { ...f, kinds: f.kinds.filter((k) => k !== 'page_messages') };
    const rows = await query<{ phone: string }>(
      `SELECT DISTINCT '0' || p.g[1] AS phone FROM messages m JOIN conversations c ON c.id = m.conversation_id,
       LATERAL regexp_matches(regexp_replace(m.text, '[ .-]', '', 'g'), '${PHONE_RE}', 'g') AS p(g)
       WHERE m.sender = 'customer' AND m.text ~ '[0-9]{3}' AND ${whereSql(phoneFilters)} ORDER BY 1`,
      args(pageIds, r, f),
    );
    return { content: rows.map((x) => x.phone).join('\n') + (rows.length ? '\n' : ''), rows: rows.length, fileName: `so-dien-thoai_${range}.txt` };
  }
  const data = await query<Row>(
    `SELECT (extract(epoch from m.at) * 1000)::bigint AS at, p.name AS page_name, p.code AS page_code, c.id AS conv, c.source AS src, c.customer_name,
            m.sender, u.display_name AS staff_name, m.text,
            (SELECT string_agg(l.name, '; ' ORDER BY l.name_key) FROM conversation_labels cl JOIN labels l ON l.id = cl.label_id WHERE cl.conversation_id = c.id) AS labels
     FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id LEFT JOIN users u ON u.id = m.staff_user_id
     WHERE ${whereSql(f)} ORDER BY p.id, c.id, m.at, m.id`,
    args(pageIds, r, f),
  );
  const lines = [csvLine([...EXPORT_COLUMNS])];
  for (const x of data) {
    lines.push(
      csvLine([fmtVn(Number(x.at)), x.page_name, x.page_code, x.conv, x.src === 'comment' ? 'Bình luận' : 'Hộp thư', x.customer_name, SENDER_LABEL[x.sender] ?? x.sender, x.staff_name, x.text, x.labels]),
    );
  }
  return { content: `﻿${lines.join('\r\n')}\r\n`, rows: data.length, fileName: `tin-nhan_${range}.csv` };
}
