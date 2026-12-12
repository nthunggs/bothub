// Đọc hai bảng của Lark Base qua API bitable bằng token của app Lark botHub (chỉ đọc, không ghi vào Base).
// Mỗi lần đọc: 1 lần lấy token (có đệm), 1 lần liệt kê bảng, 2 lần liệt kê cột, từ 2 lần đọc dòng (mỗi trang tối đa 500 dòng).
// Bảng và cột nhận dạng theo TÊN. Lỗi trả về UpsellSyncError với câu tiếng Việt cho màn Cài đặt; không ghi token, mã Base hay nội dung ô ra log.
import { LARK_API, larkTenantToken } from '../lark-alert.js';
import { PAIR_COLS, PAIR_TABLE, PROMO_COLS, PROMO_TABLE } from './columns.js';
import type { RawRow } from './validate.js';

export type SyncFailure = 'no_app' | 'no_permission' | 'not_found' | 'busy' | 'lark' | 'missing_table' | 'missing_column' | 'too_big' | 'no_sapo' | 'sapo' | 'google';

export class UpsellSyncError extends Error {
  constructor(public readonly kind: SyncFailure, message: string) {
    super(message);
  }
}

const CALL_TIMEOUT_MS = 10_000;
const PAGE_SIZE = 500;
const MAX_ROWS_PER_TABLE = 5000;
const MAX_PAGES = 12;

/** Mã lỗi của Lark: thiếu quyền (app chưa được cấp scope, hoặc Base chưa chia sẻ cho app) */
const PERMISSION_CODES = new Set([91403, 1254302, 1254304, 99991672, 99991676, 99991679, 99991401]);
/** Không thấy Base hoặc bảng */
const NOT_FOUND_CODES = new Set([91402, 1254004, 1254040, 1254041]);

export const NO_PERMISSION_TEXT = 'botHub chưa được cấp quyền đọc Base này';
const NO_APP_TEXT = 'Chưa cấu hình app Lark của botHub (App ID và App Secret ở trang Kết nối)';

const norm = (s: string): string => s.normalize('NFC').trim().toLowerCase();

async function get(path: string, params: Record<string, string>, token: string, fetchFn: typeof fetch): Promise<Record<string, unknown>> {
  const url = new URL(`${LARK_API}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetchFn(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  } catch {
    throw new UpsellSyncError('lark', 'Không nối được tới Lark, thử lại sau ít phút');
  }
  const body = (await res.json().catch(() => null)) as { code?: unknown; data?: unknown } | null;
  const code = typeof body?.code === 'number' ? body.code : null;
  if (res.ok && code === 0 && body?.data && typeof body.data === 'object') return body.data as Record<string, unknown>;
  if (res.status === 403 || (code !== null && PERMISSION_CODES.has(code))) throw new UpsellSyncError('no_permission', NO_PERMISSION_TEXT);
  if (res.status === 404 || (code !== null && NOT_FOUND_CODES.has(code))) throw new UpsellSyncError('not_found', 'Không thấy Base này. Kiểm lại link đã dán');
  if (res.status === 429 || code === 99991400) throw new UpsellSyncError('busy', 'Lark đang hạn chế số lần gọi, botHub sẽ thử lại ở lần đồng bộ sau');
  throw new UpsellSyncError('lark', `Lark trả lỗi${code !== null ? ` (mã ${code})` : ` (HTTP ${res.status})`}, thử lại sau`);
}

const items = (d: Record<string, unknown>): Record<string, unknown>[] => (Array.isArray(d.items) ? d.items.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);

/** Đọc mọi trang của một danh sách (bảng, cột, dòng) */
async function getAll(path: string, params: Record<string, string>, token: string, fetchFn: typeof fetch, limit: number): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let pageToken = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const d = await get(path, pageToken ? { ...params, page_token: pageToken } : params, token, fetchFn);
    out.push(...items(d));
    if (out.length > limit) throw new UpsellSyncError('too_big', `Bảng có hơn ${limit} dòng, botHub không đọc hết được. Xoá bớt dòng cũ`);
    if (d.has_more !== true || typeof d.page_token !== 'string' || !d.page_token) return out;
    pageToken = d.page_token;
  }
  throw new UpsellSyncError('too_big', `Bảng có hơn ${limit} dòng, botHub không đọc hết được. Xoá bớt dòng cũ`);
}

async function readTable(appToken: string, tableId: string, tableName: string, cols: readonly string[], token: string, fetchFn: typeof fetch): Promise<RawRow[]> {
  const base = `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}`;
  const fields = await getAll(`${base}/fields`, { page_size: '100' }, token, fetchFn, 500);
  const have = new Set(fields.map((f) => norm(String(f.field_name ?? ''))));
  const missing = cols.filter((c) => !have.has(norm(c)));
  if (missing.length) throw new UpsellSyncError('missing_column', `Bảng “${tableName}” thiếu cột: ${missing.map((m) => `“${m}”`).join(', ')}`);
  const records = await getAll(`${base}/records`, { page_size: String(PAGE_SIZE) }, token, fetchFn, MAX_ROWS_PER_TABLE);
  // Khoá ô theo tên cột chuẩn, để đổi hoa thường hay dấu cách thừa ở Base không làm lệch
  const canon = new Map(cols.map((c) => [norm(c), c]));
  const rows = records.map((rec, i) => {
    const raw = rec.fields && typeof rec.fields === 'object' ? (rec.fields as Record<string, unknown>) : {};
    const cells: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      const name = canon.get(norm(k));
      if (name) cells[name] = v;
    }
    return { row: i + 1, cells };
  });
  return rows;
}

/** Hai bảng của một nguồn (Lark Base hoặc Google Sheets), dòng thô chưa kiểm */
export interface BaseData {
  pairs: RawRow[];
  promos: RawRow[];
}

/** Đọc hai bảng của Base. Ném UpsellSyncError (có câu cho người dùng) khi thiếu quyền, không thấy Base, thiếu bảng hoặc cột. */
export async function readUpsellBase(appToken: string, app: { appId: string; appSecret: string }, fetchFn: typeof fetch = fetch): Promise<BaseData> {
  if (!app.appId || !app.appSecret) throw new UpsellSyncError('no_app', NO_APP_TEXT);
  const token = await larkTenantToken(app, fetchFn);
  if (!token) throw new UpsellSyncError('no_app', 'Không lấy được quyền của app Lark botHub. Kiểm App ID, App Secret ở trang Kết nối, hoặc thử lại sau ít phút');
  const tables = await getAll(`/bitable/v1/apps/${encodeURIComponent(appToken)}/tables`, { page_size: '100' }, token, fetchFn, 200);
  const idOf = (name: string): string => {
    const t = tables.find((x) => norm(String(x.name ?? '')) === norm(name));
    if (!t || typeof t.table_id !== 'string') throw new UpsellSyncError('missing_table', `Base chưa có bảng “${name}”`);
    return t.table_id;
  };
  const pairId = idOf(PAIR_TABLE);
  const promoId = idOf(PROMO_TABLE);
  const pairs = await readTable(appToken, pairId, PAIR_TABLE, Object.values(PAIR_COLS), token, fetchFn);
  const promos = await readTable(appToken, promoId, PROMO_TABLE, Object.values(PROMO_COLS), token, fetchFn);
  return { pairs, promos };
}
