// Thử bot tạo đơn (không DB, không mạng): kho trong bộ nhớ, trạng thái thử có chữ ký (đúng người, đúng bot, đúng gian, còn hạn),
// Sapo chỉ đọc, tóm tắt "bot đã làm gì" không lộ số điện thoại hay địa chỉ.
import { describe, expect, it, vi } from 'vitest';
import { createSapoClient } from '../src/lib/sapo/client.js';
import { decodeDryState, DRY_STATE_TTL_MS, dryStore, emptyDryState, encodeDryState, readOnlySapo } from '../src/inbox/order-bot/dry.js';
import { createToolbox } from '../src/inbox/order-bot/tools.js';
import { describeToolUse } from '../src/server/try-order.js';
import { fakeCatalog } from './helpers/order-bot-fakes.js';

const SECRET = 'test-session-secret-0123456789abcdef';
const KEY = { userId: 7, botId: 1, pageId: 3 };

describe('kho trong bộ nhớ của lần thử', () => {
  it('nguồn gốc mã, giỏ, đơn nháp, lần tra đơn sai chỉ nằm trong trạng thái; không có đơn đã duyệt', async () => {
    let t = 1_000_000;
    const st = emptyDryState(t);
    const tb = createToolbox({ convId: 0, pageId: 0, catalog: fakeCatalog(), sapo: null, store: dryStore(st, () => t), kb: [] });
    await tb.handler('tim_san_pham', { q: 'whey' });
    expect(st.seen.map((s) => s.item_id)).toEqual(['9001', '9002']);
    await tb.handler('them_vao_gio', { id: '9001', so_luong: 2 });
    await tb.handler('them_vao_gio', { id: '9001', so_luong: 2 });
    expect(st.cart).toMatchObject([{ variant_id: '9001', qty: 2 }]);
    expect(await tb.handler('dung_don_nhap', { ten: 'Lan', so_dien_thoai: '0901234567', dia_chi: '12 Tôn Thất Tùng, Đống Đa, Hà Nội', ghi_chu: null })).toMatchObject({ trang_thai: 'da_dung_don_nhap', tong_vnd: 3300000 });
    expect(st.draft).toMatchObject({ customer: { phone: '0901234567' }, lines: [{ variant_id: '9001', qty: 2 }] });
    const store = dryStore(st, () => t);
    expect(await store.approvedSapoOrderIds(0, 3)).toEqual([]);
    await store.recordLookupFailure(0);
    await store.recordLookupFailure(0);
    expect(await store.lookupFailuresLastHour(0)).toBe(2);
    t += 3_600_001;
    expect(await store.lookupFailuresLastHour(0)).toBe(0);
  });
  it('Sapo chỉ đọc: tạo khách, tạo đơn bị từ chối mà không gọi mạng', async () => {
    const fetchFn = vi.fn();
    const c = readOnlySapo(createSapoClient(() => ({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' }), fetchFn as unknown as typeof fetch));
    await expect(c.createOrder({ customerId: '1', locationId: '1', customer: { name: 'A B', phone: '0901234567', address: 'x' }, lines: [], note: null, idempotencyKey: 'k', conversationId: 0 })).rejects.toThrow();
    await expect(c.createCustomer({ name: 'A B', phone: '0901234567', address: 'x' })).rejects.toThrow();
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('trạng thái thử có chữ ký', () => {
  const st = () => ({ ...emptyDryState(1_000_000), cart: [{ variant_id: '9001', product_id: null, sku: null, title: 'Whey', price_vnd: 1650000, qty: 2 }] });
  it('đóng gói rồi mở lại được; sai chữ ký, khác người, khác bot, khác gian, quá hạn, sai mẫu thì về trống', () => {
    const now = 2_000_000;
    const blob = encodeDryState(st(), KEY, SECRET, now);
    expect(decodeDryState(blob, KEY, SECRET, now + 1000).cart).toHaveLength(1);
    const empty = (b: string | null, k = KEY, at = now + 1000) => decodeDryState(b, k, SECRET, at).cart.length === 0;
    const [body, mac] = blob.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, 'base64url').toString()), cart: [] })).toString('base64url');
    expect(empty(`${forged}.${mac}`)).toBe(true);
    expect(empty(blob, { ...KEY, userId: 8 })).toBe(true);
    expect(empty(blob, { ...KEY, botId: 2 })).toBe(true);
    expect(empty(blob, { ...KEY, pageId: null })).toBe(true);
    expect(empty(blob, KEY, now + DRY_STATE_TTL_MS + 1)).toBe(true);
    expect(empty('rác')).toBe(true);
    expect(empty(null)).toBe(true);
    expect(empty('x'.repeat(200_000))).toBe(true);
    // Chữ ký đúng nhưng nội dung sai mẫu (số lượng 500) cũng bỏ
    const bad = encodeDryState({ ...st(), cart: [{ variant_id: '9001', product_id: null, sku: null, title: 'Whey', price_vnd: 1, qty: 500 }] }, KEY, SECRET, now);
    expect(empty(bad)).toBe(true);
    expect(decodeDryState(blob, KEY, 'secret-khac-0123456789abcdef', now).cart).toEqual([]);
  });
});

describe('tóm tắt bot đã làm gì', () => {
  it('tên công cụ và kết quả ngắn, không có số điện thoại hay địa chỉ', () => {
    const st = {
      ...emptyDryState(),
      seen: [{ source: 'sapo' as const, item_id: '9001', product_id: null, title: 'ISO100 5lb Vani', sku: null, price_vnd: 1690000, stock: 3 }],
      cart: [{ variant_id: '9001', product_id: null, sku: null, title: 'ISO100 5lb Vani', price_vnd: 1690000, qty: 2 }],
      draft: { customer: { name: 'Lan', phone: '0901234567', address: '12 Tôn Thất Tùng', note: null }, lines: [{ variant_id: '9001', product_id: null, sku: null, title: 'ISO100 5lb Vani', price_vnd: 1690000, qty: 2 }] },
    };
    const lines = [
      describeToolUse({ name: 'tim_san_pham', args: { q: 'whey' }, count: 6 }, st),
      describeToolUse({ name: 'them_vao_gio', args: { id: '9001', so_luong: 2 }, count: 1 }, st),
      describeToolUse({ name: 'them_vao_gio', args: { id: '777' }, count: 0 }, st),
      describeToolUse({ name: 'dung_don_nhap', args: { co_ten: true, co_so_dien_thoai: true, co_dia_chi: true, ma_don_nhap: 1 }, count: 1 }, st),
      describeToolUse({ name: 'tra_trang_thai_don', args: { ma_don: 'SON1', sdt_cuoi: '567' }, count: 0 }, st),
      describeToolUse({ name: 'xyz', args: null, count: 0 }, st),
    ];
    expect(lines).toEqual([
      'Tìm "whey" → 6 sản phẩm',
      'Đặt giỏ: ISO100 5lb Vani ×2',
      'Đặt giỏ mã 777: bị chặn (mã chưa tìm thấy hoặc quá giới hạn)',
      'Đơn nháp: 1 dòng, 3.380.000 đ',
      'Tra đơn SON1: chưa xác minh hoặc cần thêm mã đơn, số điện thoại',
      'xyz: bị chặn',
    ]);
    expect(lines.join()).not.toMatch(/0901234567|Tôn Thất Tùng/);
  });
});
