import { describe, expect, it } from 'vitest';
import type { AiReply, KbItem } from '../src/shared/types.js';
import { amountsFromKb, checkReply, extractPrices, findBanned } from '../src/worker/guardrails.js';

const reply = (over: Partial<AiReply> = {}): AiReply => ({
  tra_loi: 'Dạ sản phẩm giá 450.000đ ạ.',
  gia_nhac_toi: [{ san_pham: 'Creatine', gia_vnd: 450000 }],
  do_chac: 'cao',
  can_nhan_vien: false,
  ly_do: 'ok',
  ...over,
});
const ctx = { toolPrices: [450000], bannedPhrases: [] as string[] };

describe('extractPrices', () => {
  it('đọc các kiểu viết giá', () => {
    expect(extractPrices('giá 450.000đ')).toEqual([450000]);
    expect(extractPrices('chỉ 450k thôi')).toEqual([450000]);
    expect(extractPrices('khoảng 1,2 triệu')).toEqual([1200000]);
    expect(extractPrices('1.650.000 đ')).toEqual([1650000]);
    expect(extractPrices('450000đ')).toEqual([450000]);
  });
  it('bỏ qua số nhỏ và số điện thoại', () => {
    expect(extractPrices('còn 5 hộp, 2 vị, gọi 0901234567')).toEqual([]);
  });
});

describe('checkReply', () => {
  it('cho qua khi giá khớp công cụ', () => {
    expect(checkReply(reply(), ctx)).toEqual({ ok: true, reasons: [] });
  });
  it('chặn giá sai so với công cụ', () => {
    const r = checkReply(reply({ tra_loi: 'Dạ giá 400.000đ ạ.', gia_nhac_toi: [{ san_pham: 'Creatine', gia_vnd: 400000 }] }), ctx);
    expect(r.ok).toBe(false);
    expect(r.reasons.join(' ')).toContain('400000');
  });
  it('chặn giá trong câu mà gia_nhac_toi không khai', () => {
    const r = checkReply(reply({ gia_nhac_toi: [] }), ctx);
    expect(r.ok).toBe(false);
  });
  it('số tiền chính sách có trong sổ tay (phí ship, ngưỡng miễn phí ship) được nhắc mà không cần tra công cụ; giá lạ vẫn bị chặn', () => {
    const kb = [
      { id: 1, bot_id: 1, section: 'policy', title: 'Phí giao hàng', body: 'Phí ship 30.000đ, miễn phí cho đơn từ 1.500.000đ.', keywords: [], status: 'active' },
      { id: 2, bot_id: 1, section: 'banned', title: 'Giá đại lý', body: 'Không báo giá 999.000đ', keywords: [], status: 'active' },
      { id: 3, bot_id: 1, section: 'policy', title: 'Cũ', body: 'Phí 55.000đ', keywords: [], status: 'disabled' },
    ] as KbItem[];
    const withKb = { toolPrices: [], bannedPhrases: [], kbAmounts: amountsFromKb(kb) };
    expect(withKb.kbAmounts.sort((a, b) => a - b)).toEqual([30000, 1500000]);
    const ship = reply({ tra_loi: 'Dạ ship Hà Giang 30.000đ, đơn từ 1.500.000đ được miễn phí ship ạ.', gia_nhac_toi: [] });
    expect(checkReply(ship, withKb)).toEqual({ ok: true, reasons: [] });
    // Không có sổ tay thì vẫn chặn như cũ; giá sản phẩm không có trong sổ tay vẫn phải tra công cụ
    expect(checkReply(ship, { toolPrices: [], bannedPhrases: [] }).ok).toBe(false);
    expect(checkReply(reply({ tra_loi: 'Dạ whey giá 1.650.000đ, ship 30.000đ ạ.', gia_nhac_toi: [] }), withKb).reasons).toEqual(['giá 1650000 trong câu không có trong gia_nhac_toi']);
    // AI khai một số tiền của sổ tay là giá sản phẩm: vẫn so với công cụ
    expect(checkReply(reply({ tra_loi: 'Dạ giá 30.000đ ạ.', gia_nhac_toi: [{ san_pham: 'X', gia_vnd: 30000 }] }), withKb).ok).toBe(false);
  });
  it('chặn khi không có công cụ nào trả giá', () => {
    expect(checkReply(reply(), { ...ctx, toolPrices: [] }).ok).toBe(false);
  });
  it('chặn câu cấm cứng và câu cấm của sổ tay', () => {
    expect(checkReply(reply({ tra_loi: 'Sản phẩm này chữa đau lưng', gia_nhac_toi: [] }), ctx).ok).toBe(false);
    expect(checkReply(reply({ tra_loi: 'Em có giá đại lý nhé', gia_nhac_toi: [] }), ctx).ok).toBe(false);
    expect(checkReply(reply({ tra_loi: 'Đảm bảo hiệu quả ngay', gia_nhac_toi: [] }), { ...ctx, bannedPhrases: ['đảm bảo hiệu quả'] }).ok).toBe(false);
  });
  it('"chưa" không bị nhầm với "chữa"', () => {
    expect(findBanned('Dạ chưa có hàng ạ')).toEqual([]);
  });
  it('chặn câu quá 600 ký tự', () => {
    expect(checkReply(reply({ tra_loi: 'a'.repeat(601), gia_nhac_toi: [] }), ctx).ok).toBe(false);
  });
  it('độ chắc thấp hoặc cần nhân viên thì không ok', () => {
    expect(checkReply(reply({ do_chac: 'thap' }), ctx).ok).toBe(false);
    expect(checkReply(reply({ can_nhan_vien: true }), ctx).ok).toBe(false);
  });
});

describe('findBanned với câu khuyến cáo bắt buộc', () => {
  it('câu khuyến cáo đúng mẫu không bị coi là câu cấm', () => {
    expect(findBanned('Whey hỗ trợ bổ sung protein. Thực phẩm này không phải là thuốc và không có tác dụng thay thế thuốc chữa bệnh.')).toEqual([]);
    expect(findBanned('Sản phẩm này không phải là thuốc và không có tác dụng thay thế thuốc chữa bệnh')).toEqual([]);
  });
  it('chữ "thuốc", "chữa" ở chỗ khác vẫn bị chặn dù có câu khuyến cáo', () => {
    const text = 'Uống thay thuốc được ạ. Thực phẩm này không phải là thuốc và không có tác dụng thay thế thuốc chữa bệnh.';
    expect(findBanned(text)).toContain('thuốc');
    expect(findBanned('Sản phẩm chữa đau khớp. Thực phẩm này không phải là thuốc và không có tác dụng thay thế thuốc chữa bệnh.')).toContain('chữa');
  });
});
