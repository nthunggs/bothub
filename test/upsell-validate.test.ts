// Kiểm dữ liệu Lark Base cho gợi ý bán thêm: link, ô, từng loại dòng lỗi. Hàm thuần, không gọi Lark hay Sapo.
import { describe, expect, it } from 'vitest';
import { parseBaseLink } from '../src/lib/upsell/base-link.js';
import { cellDate, cellList, cellNumber, cellText } from '../src/lib/upsell/cells.js';
import { PAIR_COLS, PROMO_COLS } from '../src/lib/upsell/columns.js';
import { buildKnownProducts, normStore, resolveProduct, validatePairs, validatePromos, type RawRow, type ValidateCtx } from '../src/lib/upsell/validate.js';

const ctx: ValidateCtx = {
  products: buildKnownProducts([
    { variant_id: '9001', sku: 'WHEY-1' }, { variant_id: '9002', sku: 'CRE-1' }, { variant_id: '9003', sku: 'DUP' }, { variant_id: '9004', sku: 'dup' }, { variant_id: '9005', sku: null },
  ]),
  stores: new Set([normStore('cuahang-a'), normStore('Gian Chính')]),
};
const P = PAIR_COLS;
const C = PROMO_COLS;
// Ngày 01/12/2026 và 31/12/2026 theo múi giờ Base (GMT+7): Lark lưu nửa đêm theo múi giờ của Base
const D1 = Date.parse('2026-12-01T00:00:00+07:00');
const D31 = Date.parse('2026-12-31T00:00:00+07:00');
const pair = (row: number, cells: Record<string, unknown>): RawRow => ({ row, cells });
const okPair = { [P.trigger]: 'WHEY-1', [P.suggest]: 'CRE-1', [P.kind]: 'Upsell', [P.pitch]: 'Anh lấy thêm creatine nhé', [P.priority]: 1, [P.enabled]: true };
const okPromo = { [C.name]: 'Xả kho', [C.pitch]: 'Đang giảm 10%', [C.from]: D1, [C.to]: D31, [C.enabled]: true };

describe('link Base', () => {
  it('nhận link Base, bỏ phần tham số', () => {
    const r = parseBaseLink(' https://example.sg.larksuite.com/base/BaseTokenMauChoTest00000001?table=tblx&view=vew ');
    expect(r).toEqual({ ok: true, link: { appToken: 'BaseTokenMauChoTest00000001', url: 'https://example.sg.larksuite.com/base/BaseTokenMauChoTest00000001' } });
  });
  it.each([
    ['không phải link', 'abc'],
    ['http thường', 'http://x.larksuite.com/base/BaseTokenMauChoTest00000001'],
    ['trang ngoài Lark', 'https://evil.example.com/base/BaseTokenMauChoTest00000001'],
    ['tên miền giả mạo', 'https://larksuite.com.evil.example/base/BaseTokenMauChoTest00000001'],
    ['link Wiki', 'https://x.larksuite.com/wiki/BaseTokenMauChoTest00000001'],
    ['thiếu mã', 'https://x.larksuite.com/base/'],
    ['mã lạ', 'https://x.larksuite.com/base/a%2F..%2Fb'],
  ])('từ chối: %s', (_n, raw) => {
    expect(parseBaseLink(raw).ok).toBe(false);
  });
});

describe('đọc ô Lark', () => {
  it('chữ: chuỗi, mảng đoạn, chọn một', () => {
    expect(cellText(' a ')).toBe('a');
    expect(cellText([{ text: 'Xin ', type: 'text' }, { text: 'chào', type: 'text' }])).toBe('Xin chào');
    expect(cellText(undefined)).toBe('');
    expect(cellList(['Facebook', 'Zalo'])).toEqual(['Facebook', 'Zalo']);
    expect(cellList('A1, B2;C3\nD4')).toEqual(['A1', 'B2', 'C3', 'D4']);
  });
  it('số: trống là null, chữ không phải số là undefined', () => {
    expect(cellNumber(null)).toBeNull();
    expect(cellNumber(3)).toBe(3);
    expect(cellNumber('2')).toBe(2);
    expect(cellNumber('abc')).toBeUndefined();
  });
  it('ngày đúng ở mọi múi giờ của Base (nửa đêm GMT+7, GMT+8, UTC, GMT-5)', () => {
    for (const tz of ['+07:00', '+08:00', '+00:00', '-05:00']) expect(cellDate(Date.parse(`2026-12-01T00:00:00${tz}`))).toBe('2026-12-01');
    expect(cellDate('2026-12-01')).toBe('2026-12-01');
    expect(cellDate('1/12/2026')).toBe('2026-12-01');
    expect(cellDate('31/02/2026')).toBeUndefined();
    expect(cellDate('hôm qua')).toBeUndefined();
    expect(cellDate(null)).toBeNull();
  });
});

describe('quy mã sản phẩm', () => {
  it('chỉ nhận SKU (không phân biệt hoa thường), không nhận mã nội bộ của biến thể; SKU trùng thì báo', () => {
    expect(resolveProduct('whey-1', ctx.products)).toEqual({ id: '9001' });
    expect(resolveProduct('9002', ctx.products)).toHaveProperty('error');
    expect(resolveProduct('9005', ctx.products)).toHaveProperty('error');
    expect(resolveProduct('DUP', ctx.products)).toMatchObject({ error: expect.stringContaining('trùng nhiều sản phẩm') });
    expect(resolveProduct('KHONG-CO', ctx.products)).toMatchObject({ error: expect.stringContaining('không có trong dữ liệu sản phẩm botHub biết') });
    expect(resolveProduct('777', ctx.products)).toHaveProperty('error');
  });
});

describe('kiểm bảng Gợi ý bán thêm', () => {
  it('dòng đúng được giữ, dòng trống bị bỏ qua, ưu tiên để trống là 99', () => {
    const r = validatePairs([pair(1, okPair), pair(2, {}), pair(3, { ...okPair, [P.trigger]: 'cre-1', [P.suggest]: 'whey-1', [P.priority]: null, [P.kind]: 'Cross-sell', [P.enabled]: false })], ctx);
    expect(r.errors).toEqual([]);
    expect(r.ok).toEqual([
      { trigger: '9001', suggest: '9002', kind: 'upsell', pitch: 'Anh lấy thêm creatine nhé', priority: 1, enabled: true },
      { trigger: '9002', suggest: '9001', kind: 'cross_sell', pitch: 'Anh lấy thêm creatine nhé', priority: 99, enabled: false },
    ]);
  });

  it.each([
    ['thiếu sản phẩm trong đơn', { [P.trigger]: '' }, 'thiếu sản phẩm trong đơn'],
    ['thiếu sản phẩm gợi ý', { [P.suggest]: undefined }, 'thiếu sản phẩm gợi ý'],
    ['mã không có trong dữ liệu sản phẩm', { [P.suggest]: 'MA-LA' }, 'không có trong dữ liệu sản phẩm botHub biết'],
    ['mã SKU trùng nhiều sản phẩm', { [P.trigger]: 'DUP' }, 'trùng nhiều sản phẩm'],
    ['gợi ý chính sản phẩm trong đơn', { [P.suggest]: 'WHEY-1' }, 'trùng sản phẩm trong đơn'],
    ['loại sai', { [P.kind]: 'Bán chéo' }, 'không hợp lệ'],
    ['thiếu loại', { [P.kind]: undefined }, 'thiếu loại'],
    ['thiếu câu mời', { [P.pitch]: '  ' }, 'thiếu câu mời'],
    ['câu mời quá dài', { [P.pitch]: 'x'.repeat(501) }, 'dài quá 500'],
    ['ưu tiên không phải số nguyên', { [P.priority]: 1.5 }, 'ưu tiên phải là số nguyên'],
    ['ưu tiên bằng 0', { [P.priority]: 0 }, 'ưu tiên phải là số nguyên'],
    ['ưu tiên là chữ', { [P.priority]: 'cao' }, 'ưu tiên phải là số nguyên'],
  ])('dòng lỗi và không được dùng: %s', (_n, patch, reason) => {
    const r = validatePairs([pair(7, { ...okPair, ...patch })], ctx);
    expect(r.ok).toEqual([]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatchObject({ table: 'Gợi ý bán thêm', row: 7 });
    expect(r.errors[0]!.reasons.join(' | ')).toContain(reason);
  });

  it('trùng cặp sản phẩm: dòng đầu giữ, dòng sau lỗi (kể cả viết hoa thường khác nhau)', () => {
    const r = validatePairs([pair(1, okPair), pair(2, { ...okPair, [P.trigger]: 'whey-1', [P.suggest]: 'CRE-1' })], ctx);
    expect(r.ok).toHaveLength(1);
    expect(r.errors).toEqual([{ table: 'Gợi ý bán thêm', row: 2, label: 'whey-1 → CRE-1', reasons: ['trùng cặp sản phẩm với dòng 1'] }]);
  });

  it('một dòng sai nhiều chỗ thì ghi đủ các lý do', () => {
    const r = validatePairs([pair(1, { [P.trigger]: 'A-LA', [P.suggest]: 'B-LA', [P.enabled]: true })], ctx);
    expect(r.errors[0]!.reasons).toHaveLength(4);
  });

  it('dòng chỉ có ô tích bật vẫn là lỗi, không bị coi là dòng trống', () => {
    expect(validatePairs([pair(1, { [P.enabled]: true })], ctx).errors).toHaveLength(1);
  });
});

describe('kiểm bảng CTKM', () => {
  it('dòng đúng: kênh, cửa hàng và sản phẩm trống là tất cả', () => {
    const r = validatePromos([pair(1, okPromo)], ctx);
    expect(r.errors).toEqual([]);
    expect(r.ok[0]).toMatchObject({ name: 'Xả kho', dateFrom: '2026-12-01', dateTo: '2026-12-31', channels: [], stores: [], variantIds: [], offer: '', enabled: true });
  });

  it('đọc sản phẩm, kênh, cửa hàng', () => {
    const good = validatePromos([pair(1, { ...okPromo, [C.products]: 'WHEY-1, cre-1', [C.channels]: ['Zalo', 'Facebook'], [C.stores]: 'Cuahang-A, gian chinh', [C.offer]: 'Giảm 10%' })], ctx);
    expect(good.errors).toEqual([]);
    expect(good.ok[0]).toMatchObject({ variantIds: ['9001', '9002'], channels: ['zalo', 'facebook'], stores: [normStore('cuahang-a'), normStore('gian chinh')], offer: 'Giảm 10%' });
  });

  it.each([
    ['thiếu tên', { [C.name]: '' }, 'thiếu tên chương trình'],
    ['thiếu câu nói', { [C.pitch]: undefined }, 'thiếu câu nói với khách'],
    ['thiếu ngày bắt đầu', { [C.from]: undefined }, 'thiếu ngày bắt đầu'],
    ['thiếu ngày kết thúc', { [C.to]: null }, 'thiếu ngày kết thúc'],
    ['ngày kết thúc trước ngày bắt đầu', { [C.from]: D31, [C.to]: D1 }, 'ngày kết thúc trước ngày bắt đầu'],
    ['ngày không đọc được', { [C.from]: 'mai' }, 'ngày bắt đầu không đọc được'],
    ['mã sản phẩm không có', { [C.products]: 'WHEY-1, KHONG-CO' }, 'mã sản phẩm “KHONG-CO” không có trong dữ liệu sản phẩm botHub biết'],
    ['kênh không hợp lệ', { [C.channels]: ['Lazada'] }, 'kênh “Lazada” không hợp lệ'],
    ['cửa hàng không có trong botHub', { [C.stores]: 'Cửa hàng ma' }, 'không có trong botHub'],
    ['ưu đãi quá dài', { [C.offer]: 'x'.repeat(301) }, 'ưu đãi dài quá 300'],
  ])('dòng lỗi và không được dùng: %s', (_n, patch, reason) => {
    const r = validatePromos([pair(4, { ...okPromo, ...patch })], ctx);
    expect(r.ok).toEqual([]);
    expect(r.errors[0]).toMatchObject({ table: 'CTKM', row: 4 });
    expect(r.errors[0]!.reasons.join(' | ')).toContain(reason);
  });
});

describe('cột Kênh của bảng CTKM', () => {
  it('để trống là mọi gian của bot (mảng rỗng)', () => {
    const r = validatePromos([pair(1, okPromo), pair(2, { ...okPromo, [C.channels]: [] }), pair(3, { ...okPromo, [C.channels]: ' , ' })], ctx);
    expect(r.errors).toEqual([]);
    expect(r.ok.map((p) => p.channels)).toEqual([[], [], []]);
  });
  it('nhận Facebook, Instagram, Zalo, Shopee, TikTok, TikTok Shop, không phân biệt hoa thường và khoảng trắng', () => {
    const r = validatePromos([pair(1, { ...okPromo, [C.channels]: 'facebook, INSTAGRAM, zalo, Shopee, tiktok, TIKTOK  shop, Tiktok_Shop' })], ctx);
    expect(r.errors).toEqual([]);
    expect(r.ok[0]!.channels).toEqual(['facebook', 'instagram', 'zalo', 'shopee', 'tiktok', 'tiktok_shop']);
  });
  it('nhãn lạ vào danh sách lỗi, liệt kê các nhãn hợp lệ', () => {
    const r = validatePromos([pair(1, { ...okPromo, [C.channels]: ['Lazada'] })], ctx);
    expect(r.ok).toEqual([]);
    expect(r.errors[0]!.reasons[0]).toContain('kênh “Lazada” không hợp lệ (chỉ Facebook, Instagram, Zalo, Shopee, TikTok, TikTok Shop');
  });
});

describe('ô của Google Sheets (chữ)', () => {
  it.each(['TRUE', 'true', ' x ', 'X', 'có', 'Có', 'yes', '1'])('"%s" là bật', (v) => {
    expect(validatePairs([pair(1, { ...okPair, [P.enabled]: v })], ctx).ok[0]!.enabled).toBe(true);
  });
  it.each(['FALSE', '', '0', 'không', 'tắt'])('"%s" là tắt', (v) => {
    expect(validatePairs([pair(1, { ...okPair, [P.enabled]: v })], ctx).ok[0]!.enabled).toBe(false);
  });
  it('ngày dd/mm/yyyy và yyyy-mm-dd; nhiều giá trị ngăn bằng dấu phẩy; ưu tiên là chữ số', () => {
    const r = validatePromos([pair(1, { ...okPromo, [C.from]: '01/12/2026', [C.to]: '2026-12-31', [C.products]: 'WHEY-1,CRE-1', [C.channels]: 'Zalo,Shopee', [C.enabled]: 'TRUE' })], ctx);
    expect(r.errors).toEqual([]);
    expect(r.ok[0]).toMatchObject({ dateFrom: '2026-12-01', dateTo: '2026-12-31', variantIds: ['9001', '9002'], channels: ['zalo', 'shopee'], enabled: true });
    expect(validatePairs([pair(1, { ...okPair, [P.priority]: '3' })], ctx).ok[0]!.priority).toBe(3);
  });
});
