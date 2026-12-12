// Phép tính ô sửa giá một dòng (% ↔ đồng ↔ giá sau điều chỉnh, luôn trong 0…giá gốc) và ghi chú đơn Sapo có lý do giảm giá dòng (không cắt chữ nhân viên gõ).
import { describe, expect, it } from 'vitest';
import { adjustedPrice, clampDiscount, discountFromAdjusted, discountFromPercent, percentOf } from '../web/src/pk/conversation/line-price.js';
import { buildOrderBody, orderTags, sapoReference, sapoSourceName } from '../src/lib/sapo/client.js';

describe('phép tính ô sửa giá', () => {
  it('1.250.000đ giảm 10% = 125.000đ, giá sau điều chỉnh 1.125.000đ; ba ô tính qua lại khớp nhau', () => {
    const d = discountFromPercent(1_250_000, 10);
    expect(d).toBe(125_000);
    expect(adjustedPrice(1_250_000, d)).toBe(1_125_000);
    expect(percentOf(1_250_000, d)).toBe(10);
    expect(discountFromAdjusted(1_250_000, 1_125_000)).toBe(125_000);
    expect(discountFromAdjusted(1_250_000, 1_000_000)).toBe(250_000);
  });

  it('làm tròn tới đồng; kẹp trong 0…giá gốc: không âm, không cao hơn giá gốc, không tăng giá', () => {
    expect(discountFromPercent(1_000, 33.333)).toBe(333);
    expect(discountFromPercent(1_000, 150)).toBe(1_000);
    expect(discountFromPercent(1_000, -5)).toBe(0);
    expect(discountFromAdjusted(1_000, 2_000)).toBe(0);
    expect(discountFromAdjusted(1_000, -50)).toBe(1_000);
    expect(clampDiscount(1_000, 1_500.6)).toBe(1_000);
    expect(clampDiscount(1_000, Number.NaN)).toBe(0);
    expect(adjustedPrice(1_000, 5_000)).toBe(0);
    expect(percentOf(0, 10)).toBe(0);
    expect(percentOf(3, 1)).toBe(33.33);
  });
});

describe('ghi chú, nguồn đơn, mã tham chiếu và thẻ của đơn gửi Sapo', () => {
  const input = {
    customerId: '77', locationId: '800006', customer: { name: 'Lan', phone: '0901234567', address: null }, lines: [{ variant_id: '9001', qty: 1, discountPerUnit: 125000 }],
    note: ' giao giờ hành chính ', idempotencyKey: 'abc-123', conversationId: 7,
  };
  const order = (over: Record<string, unknown> = {}): Record<string, unknown> => (buildOrderBody({ ...input, ...over }) as { order: Record<string, unknown> }).order;
  it('ghi chú chỉ còn chữ nhân viên gõ; không gõ gì thì không gửi ghi chú; lý do giảm giá dòng không đưa lên Sapo', () => {
    expect(order({ creatorName: 'Tùng' }).note).toBe('giao giờ hành chính');
    expect(order({ note: null })).not.toHaveProperty('note');
    expect(order({ note: '   ' })).not.toHaveProperty('note');
    expect(JSON.stringify(order({ creatorName: 'Tùng' }))).not.toContain('Đơn tạo từ botHub');
  });
  it('nguồn đơn theo kênh của gian; kênh chưa có tên trên Sapo thì giữ nguồn mặc định', () => {
    expect(sapoSourceName('facebook')).toBe('facebook');
    expect(sapoSourceName('instagram')).toBe('instagram');
    expect(sapoSourceName('zalo_oa')).toBe('zalo-oa');
    expect(sapoSourceName('zalo_personal')).toBe('botHub');
    expect(sapoSourceName(null)).toBe('botHub');
    expect(order({ platform: 'zalo_oa' }).source_name).toBe('zalo-oa');
    expect(order().source_name).toBe('botHub');
  });
  it('mã tham chiếu là mã hội thoại, kèm link mở hội thoại khi có', () => {
    expect(sapoReference(7)).toBe('botHub-7');
    expect(order({ conversationUrl: 'https://bot.example.com/admin/p/2?c=7' })).toMatchObject({ source_identifier: 'botHub-7', source_url: 'https://bot.example.com/admin/p/2?c=7' });
    expect(order()).not.toHaveProperty('source_url');
  });
  it('thẻ: botHub, tên gian, khoá chống trùng; tên người tạo chỉ thành thẻ khi đơn không có nhân viên phụ trách; mỗi thẻ tối đa 40 ký tự, không có dấu phẩy', () => {
    expect(orderTags({ idempotencyKey: 'abc-123' })).toBe('botHub, bothub-abc123');
    expect(orderTags({ idempotencyKey: 'abc-123', pageName: 'Zalo OA Gymplaza', creatorName: 'Tùng', assigneeSapoUserId: '111' })).toBe('botHub, page_Zalo OA Gymplaza, bothub-abc123');
    expect(orderTags({ idempotencyKey: 'abc-123', pageName: 'Zalo OA Gymplaza', creatorName: 'Tùng' })).toBe('botHub, page_Zalo OA Gymplaza, Tạo bởi Tùng, bothub-abc123');
    const long = orderTags({ idempotencyKey: 'abc-123', pageName: 'Gymplaza.vn - Sports nutrition, Supplements và nhiều thứ khác nữa' }).split(', ');
    expect(long).toHaveLength(3);
    expect(long[1]!.length).toBeLessThanOrEqual(40);
    expect(long[1]!.startsWith('page_Gymplaza.vn - Sports nutrition')).toBe(true);
  });
});

describe('thân đơn gửi Sapo có giảm giá dòng', () => {
  it('mỗi dòng có giảm gửi total_discount = giảm mỗi đơn vị (không trường lạ nào khác), dòng không giảm không có trường này; discount_codes chỉ mang giảm cả đơn', () => {
    const body = buildOrderBody({
      customerId: '77', locationId: '800006', customer: { name: 'Nguyễn Thị Lan', phone: '0901234567', address: '12 Lê Lợi, TP.HCM' }, note: null, idempotencyKey: 'k-1', conversationId: 1,
      lines: [{ variant_id: '9001', qty: 2, discountPerUnit: 26_000 }, { variant_id: '9002', qty: 1, discountPerUnit: 0 }, { variant_id: '9003', qty: 1 }], discountVnd: 5_000,
    }) as { order: Record<string, unknown> };
    expect(body.order.line_items).toEqual([{ variant_id: 9001, quantity: 2, total_discount: 26_000 }, { variant_id: 9002, quantity: 1 }, { variant_id: 9003, quantity: 1 }]);
    expect(body.order.discount_codes).toEqual([{ code: 'botHub', amount: 5_000, type: 'fixed_amount' }]);
    const none = buildOrderBody({ customerId: '77', locationId: '1', customer: { name: 'A B', phone: '0901234567', address: 'x' }, note: null, idempotencyKey: 'k', conversationId: 1, lines: [{ variant_id: '1', qty: 1, discountPerUnit: 100 }] }) as { order: Record<string, unknown> };
    expect(none.order).not.toHaveProperty('discount_codes');
  });
});
