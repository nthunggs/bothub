// Đọc hai trang tính "Gợi ý bán thêm" và "CTKM" của một Google Sheets công khai, qua đường xuất CSV của Google theo tên trang tính
// (https://docs.google.com/spreadsheets/d/<mã>/gviz/tq?tqx=out:csv&sheet=<tên>). Không dùng khoá API hay tài khoản Google, chỉ đọc.
// Địa chỉ gọi do botHub tự dựng từ mã bảng tính đã kiểm (cố định host docs.google.com), không bao giờ gọi tới địa chỉ người dùng dán;
// không đi theo chuyển hướng; có giới hạn thời gian và dung lượng tải.
// Lưu ý của Google: tên trang tính không có thì Google trả về trang tính ĐẦU TIÊN, nên đúng sai của tên trang tính được kiểm bằng hàng tiêu đề.
import { PAIR_COLS, PAIR_TABLE, PROMO_COLS, PROMO_TABLE } from './columns.js';
import { UpsellSyncError, type BaseData } from './lark-base.js';
import type { RawRow } from './validate.js';

export interface SheetLink {
  spreadsheetId: string;
  /** Link đã chuẩn hoá (không kèm tham số) để hiện lại ở Cài đặt */
  url: string;
}

const ID_RE = /^[A-Za-z0-9_-]{20,100}$/;
const CALL_TIMEOUT_MS = 10_000;
const MAX_BYTES = 2_000_000;
const MAX_ROWS_PER_TABLE = 5000;

export const SHEET_LINK_HINT = 'Dán link của Google Sheets, dạng https://docs.google.com/spreadsheets/d/…';

export function parseSheetLink(raw: string): { ok: true; link: SheetLink } | { ok: false; error: string } {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, error: `Link chưa đúng. ${SHEET_LINK_HINT}` };
  }
  if (u.protocol !== 'https:' || u.hostname !== 'docs.google.com' || u.port !== '' || u.username !== '' || u.password !== '') {
    return { ok: false, error: `Đây không phải link Google Sheets. ${SHEET_LINK_HINT}` };
  }
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts[0] !== 'spreadsheets') return { ok: false, error: `Đây không phải link Google Sheets. ${SHEET_LINK_HINT}` };
  const at = parts.indexOf('d');
  const id = at >= 0 ? parts[at + 1] : undefined;
  if (id === 'e') return { ok: false, error: 'Đây là link “Xuất bản lên web”, botHub không đọc được. Dùng link Chia sẻ của bảng tính (nút Chia sẻ, chọn “Bất kỳ ai có đường liên kết”)' };
  if (!id || !ID_RE.test(id)) return { ok: false, error: `Không thấy mã bảng tính trong link. ${SHEET_LINK_HINT}` };
  return { ok: true, link: { spreadsheetId: id, url: `https://docs.google.com/spreadsheets/d/${id}` } };
}

/** Tách CSV theo RFC 4180: ô có ngoặc kép, ngoặc kép đôi, xuống dòng trong ô; bỏ BOM. Dấu phân cách là dấu phẩy (đúng định dạng Google trả). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const norm = (s: string): string => s.normalize('NFC').trim().toLowerCase();

/**
 * Bảng chữ (hàng đầu là tên cột) → dòng thô theo tên cột chuẩn. Tên cột nhận dạng không phân biệt hoa thường và dấu cách thừa; cột lạ bị bỏ qua.
 * Số dòng ghi theo số thứ tự dòng trên bảng tính (dòng 1 là tiêu đề). Thiếu cột thì ném UpsellSyncError nói rõ phải sửa gì.
 */
export function tableToRows(table: string[][], tableName: string, cols: readonly string[]): RawRow[] {
  const header = table[0] ?? [];
  const at = new Map<string, number>();
  header.forEach((h, i) => {
    const k = norm(h);
    if (k && !at.has(k)) at.set(k, i);
  });
  const missing = cols.filter((c) => !at.has(norm(c)));
  if (cols.length - missing.length <= 1) {
    throw new UpsellSyncError('missing_table', `Bảng tính chưa có trang tính “${tableName}” (hoặc hàng đầu của trang tính này không phải tên cột). Đặt đúng tên trang tính, chữ và dấu như vậy, hàng đầu là tên cột`);
  }
  if (missing.length) throw new UpsellSyncError('missing_column', `Trang tính “${tableName}” thiếu cột: ${missing.map((m) => `“${m}”`).join(', ')}`);
  const rows: RawRow[] = [];
  for (let i = 1; i < table.length; i++) {
    const r = table[i]!;
    const cells: Record<string, unknown> = {};
    for (const c of cols) cells[c] = r[at.get(norm(c))!] ?? '';
    rows.push({ row: i + 1, cells });
  }
  while (rows.length && Object.values(rows[rows.length - 1]!.cells).every((v) => String(v).trim() === '')) rows.pop();
  if (rows.length > MAX_ROWS_PER_TABLE) throw new UpsellSyncError('too_big', `Trang tính “${tableName}” có hơn ${MAX_ROWS_PER_TABLE} dòng, botHub không đọc hết được. Xoá bớt dòng cũ`);
  return rows;
}

const NOT_SHARED = 'Google Sheets chưa cho botHub đọc bảng tính này. Mở bảng tính, bấm Chia sẻ, ở “Quyền truy cập chung” chọn “Bất kỳ ai có đường liên kết” với quyền Người xem, rồi bấm Thử lại';

/** Đọc tối đa MAX_BYTES; quá thì dừng tải */
async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new UpsellSyncError('too_big', 'Trang tính quá lớn, botHub không đọc hết được. Xoá bớt dòng và cột thừa');
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}

async function readSheet(id: string, name: string, fetchFn: typeof fetch): Promise<string[][]> {
  // headers=1: ép hàng đầu là tiêu đề (Google tự đoán thì có khi gộp nhiều hàng đầu làm tiêu đề)
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/gviz/tq?tqx=out:csv&headers=1&sheet=${encodeURIComponent(name)}`;
  let res: Response;
  try {
    res = await fetchFn(url, { redirect: 'manual', headers: { Accept: 'text/csv' }, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  } catch {
    throw new UpsellSyncError('google', 'Không nối được tới Google, thử lại sau ít phút');
  }
  // Bảng chưa chia sẻ: Google chuyển sang trang đăng nhập (3xx), trả 401, 403 hoặc một trang HTML
  if ((res.status >= 300 && res.status < 400) || res.status === 401 || res.status === 403) throw new UpsellSyncError('no_permission', NOT_SHARED);
  if (res.status === 404) throw new UpsellSyncError('not_found', 'Không thấy bảng tính này. Kiểm lại link đã dán');
  if (res.status === 429) throw new UpsellSyncError('busy', 'Google đang hạn chế số lần gọi, botHub sẽ thử lại ở lần đồng bộ sau');
  if (!res.ok) throw new UpsellSyncError('google', `Google trả lỗi (HTTP ${res.status}), thử lại sau`);
  if (!/^text\/csv/i.test(res.headers.get('content-type') ?? '')) throw new UpsellSyncError('no_permission', NOT_SHARED);
  return parseCsv(await readCapped(res));
}

/** Đọc hai trang tính của bảng tính. Ném UpsellSyncError (có câu cho người dùng) khi chưa chia sẻ, không thấy bảng tính, sai tên trang tính hoặc thiếu cột. */
export async function readUpsellSheet(spreadsheetId: string, fetchFn: typeof fetch = fetch): Promise<BaseData> {
  const pairs = tableToRows(await readSheet(spreadsheetId, PAIR_TABLE, fetchFn), PAIR_TABLE, Object.values(PAIR_COLS));
  const promos = tableToRows(await readSheet(spreadsheetId, PROMO_TABLE, fetchFn), PROMO_TABLE, Object.values(PROMO_COLS));
  return { pairs, promos };
}
