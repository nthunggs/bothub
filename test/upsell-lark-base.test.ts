// Đọc Lark Base bằng API bitable giả lập (không gọi Lark thật): lấy token, liệt kê bảng và cột, đọc dòng nhiều trang, và các lỗi
// thiếu quyền, không thấy Base, thiếu bảng, thiếu cột. Token app giữ trong bộ nhớ đệm chung nên mỗi bài xoá đệm trước.
import { beforeEach, describe, expect, it } from 'vitest';
import { resetLarkAlertTokenCache } from '../src/lib/lark-alert.js';
import { PAIR_COLS, PROMO_COLS } from '../src/lib/upsell/columns.js';
import { NO_PERMISSION_TEXT, readUpsellBase, UpsellSyncError } from '../src/lib/upsell/lark-base.js';

const APP = { appId: 'cli_test12345', appSecret: 'secret-test-123' };
const TOKEN = 'BaseTokenMauChoTest00000001';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown) => json(200, { code: 0, msg: 'success', data });

interface Fake {
  tables: { table_id: string; name: string }[];
  fields: Record<string, string[]>;
  records: Record<string, Record<string, unknown>[]>;
  /** HTTP/mã lỗi trả cho mọi lệnh đọc Base (sau khi lấy token) */
  fail?: { status: number; code: number };
  calls: string[];
}

const full = (): Fake => ({
  tables: [{ table_id: 'tblA', name: 'Gợi ý bán thêm' }, { table_id: 'tblB', name: 'CTKM' }],
  fields: { tblA: Object.values(PAIR_COLS), tblB: Object.values(PROMO_COLS) },
  records: {
    tblA: [{ [PAIR_COLS.trigger]: [{ text: 'WHEY-1', type: 'text' }], [PAIR_COLS.kind]: 'Upsell' }, { [PAIR_COLS.trigger]: 'B' }],
    tblB: [{ [PROMO_COLS.name]: 'Xả kho', [PROMO_COLS.channels]: ['Facebook'] }],
  },
  calls: [],
});

function fetchOf(f: Fake, pageSize?: number): typeof fetch {
  return (async (input: URL | string, init: RequestInit = {}) => {
    const u = new URL(String(input));
    f.calls.push(u.pathname + (u.search ? '?' + u.searchParams.toString() : ''));
    if (u.pathname.endsWith('/auth/v3/tenant_access_token/internal')) return json(200, { code: 0, tenant_access_token: 't-abc', expire: 7200 });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer t-abc');
    if (f.fail) return json(f.fail.status, { code: f.fail.code, msg: 'x' });
    const m = u.pathname.match(/^\/open-apis\/bitable\/v1\/apps\/([^/]+)(?:\/tables(?:\/([^/]+)\/(fields|records))?)?$/);
    if (!m || m[1] !== TOKEN) return json(404, { code: 1254004, msg: 'wrong token' });
    if (!m[2]) return ok({ items: f.tables, has_more: false });
    if (m[3] === 'fields') return ok({ items: (f.fields[m[2]] ?? []).map((n) => ({ field_name: n })), has_more: false });
    const rows = (f.records[m[2]] ?? []).map((fields, i) => ({ record_id: `rec${i}`, fields }));
    const size = pageSize ?? 500;
    const start = Number(u.searchParams.get('page_token') ?? 0);
    const slice = rows.slice(start, start + size);
    return ok({ items: slice, has_more: start + size < rows.length, page_token: String(start + size) });
  }) as unknown as typeof fetch;
}

const failure = async (p: Promise<unknown>): Promise<UpsellSyncError> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(UpsellSyncError);
    return e as UpsellSyncError;
  }
  throw new Error('lẽ ra phải lỗi');
};

beforeEach(() => resetLarkAlertTokenCache());

describe('đọc Lark Base', () => {
  it('đọc hai bảng, số dòng theo thứ tự, ô theo tên cột chuẩn', async () => {
    const f = full();
    const d = await readUpsellBase(TOKEN, APP, fetchOf(f));
    expect(d.pairs).toEqual([
      { row: 1, cells: { [PAIR_COLS.trigger]: [{ text: 'WHEY-1', type: 'text' }], [PAIR_COLS.kind]: 'Upsell' } },
      { row: 2, cells: { [PAIR_COLS.trigger]: 'B' } },
    ]);
    expect(d.promos[0]!.cells[PROMO_COLS.channels]).toEqual(['Facebook']);
    // 1 token + 1 liệt kê bảng + 2 cột + 2 dòng
    expect(f.calls).toHaveLength(6);
  });

  it('nhận dạng bảng và cột theo tên, không phân biệt hoa thường hay dấu cách thừa', async () => {
    const f = full();
    f.tables = [{ table_id: 'tblA', name: ' gợi ý bán thêm ' }, { table_id: 'tblB', name: 'ctkm' }];
    f.fields.tblA = Object.values(PAIR_COLS).map((n) => ` ${n.toUpperCase()} `);
    f.records.tblA = [{ [` ${PAIR_COLS.trigger.toUpperCase()} `]: 'A' }];
    const d = await readUpsellBase(TOKEN, APP, fetchOf(f));
    expect(d.pairs[0]!.cells).toEqual({ [PAIR_COLS.trigger]: 'A' });
  });

  it('cột lạ (tên sản phẩm, ghi chú…) bị bỏ qua, không báo lỗi', async () => {
    const f = full();
    f.fields.tblA = [...Object.values(PAIR_COLS), 'Tên sản phẩm trong đơn', 'Ghi chú'];
    f.records.tblA = [{ [PAIR_COLS.trigger]: 'A', 'Tên sản phẩm trong đơn': 'Whey', 'Ghi chú': 'x' }];
    const d = await readUpsellBase(TOKEN, APP, fetchOf(f));
    expect(d.pairs[0]!.cells).toEqual({ [PAIR_COLS.trigger]: 'A' });
  });

  it('đọc nhiều trang', async () => {
    const f = full();
    f.records.tblA = Array.from({ length: 5 }, (_, i) => ({ [PAIR_COLS.trigger]: `P${i}` }));
    const d = await readUpsellBase(TOKEN, APP, fetchOf(f, 2));
    expect(d.pairs.map((r) => r.cells[PAIR_COLS.trigger])).toEqual(['P0', 'P1', 'P2', 'P3', 'P4']);
    expect(d.pairs.map((r) => r.row)).toEqual([1, 2, 3, 4, 5]);
  });

  it('báo rõ khi thiếu bảng', async () => {
    const f = full();
    f.tables = [{ table_id: 'tblA', name: 'Gợi ý bán thêm' }];
    const e = await failure(readUpsellBase(TOKEN, APP, fetchOf(f)));
    expect(e).toMatchObject({ kind: 'missing_table', message: 'Base chưa có bảng “CTKM”' });
  });

  it('báo rõ khi thiếu cột, kể tên từng cột', async () => {
    const f = full();
    f.fields.tblB = Object.values(PROMO_COLS).filter((c) => c !== 'Từ ngày' && c !== 'Kênh');
    const e = await failure(readUpsellBase(TOKEN, APP, fetchOf(f)));
    expect(e.kind).toBe('missing_column');
    expect(e.message).toBe('Bảng “CTKM” thiếu cột: “Từ ngày”, “Kênh”');
  });

  it.each([
    ['HTTP 403', 403, 91403],
    ['app chưa có quyền đọc Base', 400, 99991672],
    ['Base chưa chia sẻ cho app', 200, 1254302],
  ])('thiếu quyền (%s) thì nói dễ hiểu, không lộ mã kỹ thuật', async (_n, status, code) => {
    const f = full();
    f.fail = { status, code };
    const e = await failure(readUpsellBase(TOKEN, APP, fetchOf(f)));
    expect(e.kind).toBe('no_permission');
    expect(e.message).toBe(NO_PERMISSION_TEXT);
    expect(e.message).toBe('botHub chưa được cấp quyền đọc Base này');
  });

  it('không thấy Base, bị giới hạn gọi, lỗi khác', async () => {
    const f = full();
    expect((await failure(readUpsellBase('SaiMaBase1234567', APP, fetchOf(f)))).kind).toBe('not_found');
    f.fail = { status: 429, code: 99991400 };
    expect((await failure(readUpsellBase(TOKEN, APP, fetchOf(f)))).kind).toBe('busy');
    f.fail = { status: 500, code: 1254290 };
    const e = await failure(readUpsellBase(TOKEN, APP, fetchOf(f)));
    expect(e).toMatchObject({ kind: 'lark', message: expect.stringContaining('1254290') });
  });

  it('không lấy được token app (mất mạng hay sai khoá) hoặc chưa cấu hình app thì báo rõ, không ném lỗi thô', async () => {
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    expect((await failure(readUpsellBase(TOKEN, APP, down)))).toMatchObject({ kind: 'no_app' });
    expect((await failure(readUpsellBase(TOKEN, { appId: '', appSecret: '' }, fetchOf(full()))))).toMatchObject({ kind: 'no_app', message: expect.stringContaining('app Lark') });
  });
});
