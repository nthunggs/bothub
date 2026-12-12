// Đọc Google Sheets làm nguồn Up AOV: link, CSV, tên trang tính, cột, chưa chia sẻ, giới hạn dung lượng; chạy với fetch giả, không gọi mạng.
import { describe, expect, it } from 'vitest';
import { PAIR_COLS, PAIR_TABLE, PROMO_COLS, PROMO_TABLE } from '../src/lib/upsell/columns.js';
import { parseCsv, parseSheetLink, readUpsellSheet, tableToRows } from '../src/lib/upsell/google-sheet.js';
import { UpsellSyncError } from '../src/lib/upsell/lark-base.js';
import { parseSourceLink } from '../src/lib/upsell/source-link.js';
import { buildKnownProducts, normStore, validatePairs, validatePromos } from '../src/lib/upsell/validate.js';

const ID = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';
const csvCell = (v: string): string => (/[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
const csv = (rows: string[][]): string => rows.map((r) => r.map(csvCell).join(',')).join('\n');
const PAIRS = csv([Object.values(PAIR_COLS), ['WHEY-1', 'CRE-1', 'Upsell', 'Lấy thêm "creatine", nhé\nrất tốt', '1', 'TRUE'], ['', '', '', '', '', '']]);
const PROMOS = csv([Object.values(PROMO_COLS), ['Xả kho', 'Giảm 10%', 'WHEY-1, CRE-1', 'Giảm 10%', '01/12/2026', '2026-12-31', 'Zalo,Shopee', '', 'x']]);

interface Reply { status?: number; type?: string; body?: string }
/** fetch giả: ghi lại địa chỉ gọi, trả theo tên trang tính (đã giải mã) */
function fakeFetch(bySheet: Record<string, Reply>, seen: { url: string; init?: RequestInit }[] = []): typeof fetch {
  return (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, init });
    const sheet = new URL(url).searchParams.get('sheet') ?? '';
    const r = bySheet[sheet] ?? { status: 404, type: 'text/html', body: '<html></html>' };
    return new Response(r.body ?? '', { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'text/csv; charset=utf-8' } });
  }) as unknown as typeof fetch;
}
const good = { [PAIR_TABLE]: { body: PAIRS }, [PROMO_TABLE]: { body: PROMOS } };
const fail = async (p: Promise<unknown>): Promise<UpsellSyncError> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(UpsellSyncError);
    return e as UpsellSyncError;
  }
  throw new Error('đáng lẽ phải lỗi');
};

describe('link Google Sheets', () => {
  it.each([
    [`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`],
    [`https://docs.google.com/spreadsheets/d/${ID}/edit?usp=sharing`],
    [`https://docs.google.com/spreadsheets/u/0/d/${ID}/edit`],
    [`  https://docs.google.com/spreadsheets/d/${ID}  `],
  ])('nhận %s, chuẩn hoá về link gọn', (raw) => {
    expect(parseSheetLink(raw)).toEqual({ ok: true, link: { spreadsheetId: ID, url: `https://docs.google.com/spreadsheets/d/${ID}` } });
  });
  it.each([
    ['địa chỉ nội bộ', `http://127.0.0.1:3410/spreadsheets/d/${ID}`],
    ['http thường', `http://docs.google.com/spreadsheets/d/${ID}`],
    ['host giả', `https://docs.google.com.evil.example/spreadsheets/d/${ID}`],
    ['host giả dạng userinfo', `https://docs.google.com@evil.example/spreadsheets/d/${ID}`],
    ['cổng lạ', `https://docs.google.com:8443/spreadsheets/d/${ID}`],
    ['Google Docs', `https://docs.google.com/document/d/${ID}/edit`],
    ['host khác của Google', `https://drive.google.com/spreadsheets/d/${ID}`],
    ['mã quá ngắn', 'https://docs.google.com/spreadsheets/d/abc/edit'],
    ['không phải link', 'không phải link'],
    ['metadata đám mây', 'http://169.254.169.254/latest/meta-data'],
  ])('chặn %s', (_n, raw) => {
    expect(parseSheetLink(raw).ok).toBe(false);
    expect(parseSourceLink(raw).ok).toBe(false);
  });
  it('link xuất bản lên web bị từ chối kèm hướng dẫn', () => {
    const r = parseSheetLink('https://docs.google.com/spreadsheets/d/e/2PACX-1vQabcdefghijklmnopqrstuvwxyz0123456789/pubhtml');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('Xuất bản lên web');
  });
  it('tự nhận loại nguồn: Google Sheets hay Lark Base; Lark sai dạng thì báo lỗi riêng của Lark', () => {
    expect(parseSourceLink(`https://docs.google.com/spreadsheets/d/${ID}/edit`)).toMatchObject({ ok: true, link: { kind: 'google_sheets', sourceId: ID } });
    expect(parseSourceLink('https://example.sg.larksuite.com/base/BaseTokenMauChoTest00000001?table=tblx')).toMatchObject({ ok: true, link: { kind: 'lark_base', sourceId: 'BaseTokenMauChoTest00000001', url: 'https://example.sg.larksuite.com/base/BaseTokenMauChoTest00000001' } });
    const wiki = parseSourceLink('https://x.larksuite.com/wiki/abcdefghij12345');
    expect(wiki.ok).toBe(false);
    if (!wiki.ok) expect(wiki.error).toContain('Wiki');
  });
});

describe('đọc CSV', () => {
  it('ô có ngoặc kép, dấu phẩy và xuống dòng trong ô, ngoặc kép đôi, BOM, CRLF', () => {
    expect(parseCsv('﻿a,"b,c","d ""x"" e","f\ng"\r\n1,2,3,4\r\n')).toEqual([['a', 'b,c', 'd "x" e', 'f\ng'], ['1', '2', '3', '4']]);
  });
});

describe('đọc hai trang tính', () => {
  it('đủ cột: dòng thô theo tên cột chuẩn, số dòng theo dòng trên bảng tính, bỏ dòng trống ở cuối', async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const d = await readUpsellSheet(ID, fakeFetch(good, seen));
    expect(d.pairs).toHaveLength(1);
    expect(d.pairs[0]).toMatchObject({ row: 2, cells: { [PAIR_COLS.trigger]: 'WHEY-1', [PAIR_COLS.pitch]: 'Lấy thêm "creatine", nhé\nrất tốt', [PAIR_COLS.enabled]: 'TRUE' } });
    expect(d.promos[0]).toMatchObject({ row: 2, cells: { [PROMO_COLS.name]: 'Xả kho', [PROMO_COLS.channels]: 'Zalo,Shopee' } });
    // Chỉ gọi docs.google.com theo đúng đường xuất CSV, mỗi trang tính một lần, không đi theo chuyển hướng
    expect(seen).toHaveLength(2);
    for (const s of seen) {
      const u = new URL(s.url);
      expect([u.protocol, u.hostname, u.pathname]).toEqual(['https:', 'docs.google.com', `/spreadsheets/d/${ID}/gviz/tq`]);
      expect(u.searchParams.get('tqx')).toBe('out:csv');
      expect(s.init?.redirect).toBe('manual');
      expect(s.init?.signal).toBeDefined();
    }
    expect(seen.map((s) => new URL(s.url).searchParams.get('sheet'))).toEqual([PAIR_TABLE, PROMO_TABLE]);
  });

  it('dữ liệu đọc từ CSV qua bộ kiểm chung ra đúng kết quả (ngày dd/mm/yyyy, ô tích x, nhiều giá trị, kênh mới)', async () => {
    const d = await readUpsellSheet(ID, fakeFetch(good));
    const ctx = { products: buildKnownProducts([{ variant_id: '9001', sku: 'WHEY-1' }, { variant_id: '9002', sku: 'CRE-1' }]), stores: new Set([normStore('gian')]) };
    const pairs = validatePairs(d.pairs, ctx);
    const promos = validatePromos(d.promos, ctx);
    expect(pairs.errors).toEqual([]);
    expect(pairs.ok[0]).toMatchObject({ trigger: '9001', suggest: '9002', kind: 'upsell', priority: 1, enabled: true });
    expect(promos.errors).toEqual([]);
    expect(promos.ok[0]).toMatchObject({ dateFrom: '2026-12-01', dateTo: '2026-12-31', channels: ['zalo', 'shopee'], variantIds: ['9001', '9002'], enabled: true });
  });

  it('cột sắp xếp lại, thêm cột lạ, tiêu đề hoa thường khác: vẫn nhận theo tên cột', () => {
    const header = ['Ghi chú', ...Object.values(PAIR_COLS).reverse().map((c) => `  ${c.toUpperCase()} `)];
    const row = ['ghi chú', 'TRUE', '5', 'Câu mời', 'Cross-sell', 'CRE-1', 'WHEY-1'];
    const rows = tableToRows([header, row], PAIR_TABLE, Object.values(PAIR_COLS));
    expect(rows[0]!.cells).toMatchObject({ [PAIR_COLS.trigger]: 'WHEY-1', [PAIR_COLS.suggest]: 'CRE-1', [PAIR_COLS.kind]: 'Cross-sell', [PAIR_COLS.priority]: '5', [PAIR_COLS.enabled]: 'TRUE' });
  });

  it('thiếu cột: nói rõ trang tính nào thiếu cột nào', async () => {
    const noDates = csv([Object.values(PROMO_COLS).filter((c) => c !== 'Từ ngày' && c !== 'Kênh'), ['a', 'b', 'c', 'd', 'e', 'f', 'g']]);
    const e = await fail(readUpsellSheet(ID, fakeFetch({ ...good, [PROMO_TABLE]: { body: noDates } })));
    expect(e.kind).toBe('missing_column');
    expect(e.message).toBe('Trang tính “CTKM” thiếu cột: “Từ ngày”, “Kênh”');
  });

  it('sai tên trang tính: Google trả trang tính đầu tiên nên hàng tiêu đề không khớp, báo phải đặt đúng tên', async () => {
    // Google không báo lỗi khi tên trang tính không có mà trả trang tính đầu: ở đây trang "CTKM" trả về bảng gợi ý
    const e = await fail(readUpsellSheet(ID, fakeFetch({ ...good, [PROMO_TABLE]: { body: PAIRS } })));
    expect(e.kind).toBe('missing_table');
    expect(e.message).toContain('chưa có trang tính “CTKM”');
    expect(e.message).toContain('chữ và dấu');
    const empty = await fail(readUpsellSheet(ID, fakeFetch({ ...good, [PAIR_TABLE]: { body: '' } })));
    expect(empty.kind).toBe('missing_table');
  });

  it.each([
    ['chuyển sang trang đăng nhập (302)', { status: 302, type: 'text/html', body: '' }],
    ['401', { status: 401, type: 'text/html', body: '' }],
    ['403', { status: 403, type: 'text/html', body: '' }],
    ['trả trang HTML đăng nhập', { status: 200, type: 'text/html; charset=utf-8', body: '<html>Sign in</html>' }],
  ])('chưa chia sẻ (%s): báo cách chia sẻ bằng lời thường', async (_n, reply) => {
    const e = await fail(readUpsellSheet(ID, fakeFetch({ [PAIR_TABLE]: reply })));
    expect(e.kind).toBe('no_permission');
    expect(e.message).toContain('Bất kỳ ai có đường liên kết');
    expect(e.message).toContain('Người xem');
  });

  it('không thấy bảng tính (404), Google hạn chế (429), lỗi khác, mất mạng', async () => {
    expect((await fail(readUpsellSheet(ID, fakeFetch({ [PAIR_TABLE]: { status: 404, type: 'text/html' } })))).kind).toBe('not_found');
    expect((await fail(readUpsellSheet(ID, fakeFetch({ [PAIR_TABLE]: { status: 429, type: 'text/html' } })))).kind).toBe('busy');
    expect((await fail(readUpsellSheet(ID, fakeFetch({ [PAIR_TABLE]: { status: 500, type: 'text/html' } })))).kind).toBe('google');
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    const e = await fail(readUpsellSheet(ID, down));
    expect(e.kind).toBe('google');
    expect(e.message).toBe('Không nối được tới Google, thử lại sau ít phút');
  });

  it('tải quá dung lượng cho phép thì dừng và báo; quá nhiều dòng thì báo', async () => {
    const big = `${Object.values(PAIR_COLS).join(',')}\n${'a'.repeat(2_100_000)}`;
    expect((await fail(readUpsellSheet(ID, fakeFetch({ [PAIR_TABLE]: { body: big } })))).kind).toBe('too_big');
    const many = csv([Object.values(PAIR_COLS), ...Array.from({ length: 5001 }, (_, i) => [`S${i}`, `T${i}`, 'Upsell', 'x', '1', 'TRUE'])]);
    expect((await fail(readUpsellSheet(ID, fakeFetch({ [PAIR_TABLE]: { body: many } })))).kind).toBe('too_big');
  });
});
