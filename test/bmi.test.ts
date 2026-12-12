// Tư vấn cân nặng theo BMI: máy tính, AI chỉ diễn đạt. Kiểm số, mức phân loại, ranh giới an toàn và việc không vướng lưới chặn.
import { describe, expect, it } from 'vitest';
import { ORDER_RULES } from '../src/inbox/order-bot/decide.js';
import { bmiAdvice, BMI_TOOL, type BmiAdvice } from '../src/worker/bmi.js';
import { extractPrices, findBanned } from '../src/worker/guardrails.js';
import { buildSystemPrompt } from '../src/worker/prompt.js';

const ok = (h: unknown, w: unknown): BmiAdvice => {
  const r = bmiAdvice(h, w);
  if ('loi' in r) throw new Error(r.loi);
  return r;
};

describe('bmiAdvice', () => {
  it('thừa cân: báo số kg nên giảm để về khoảng hợp lý, đạm tính theo cân nặng hợp lý', () => {
    const r = ok(165, 75);
    expect(r.bmi).toBe(27.5);
    expect(r.phan_loai).toBe('béo phì độ I');
    expect(r.huong).toBe('giam');
    expect(r.can_nang_hop_ly_kg).toEqual({ tu: 50.4, den: 62.3 });
    expect(r.can_giam_kg).toBe(12.7);
    expect(r.can_tang_kg).toBe(0);
    expect(r.dam_moi_ngay_g).toEqual({ tu: 100, den: 125 });
    expect(r.nhom_san_pham.nhom).toBe('fat');
    expect(r.can_nhan_vien).toBe(false);
    expect(r.goi_y_an_uong.join(' ')).toContain('100–125 g');
  });
  it('thiếu cân: báo số kg nên tăng, gợi ý nhóm sữa tăng cân', () => {
    const r = ok(170, 50);
    expect(r.bmi).toBe(17.3);
    expect(r.phan_loai).toBe('thiếu cân');
    expect(r.huong).toBe('tang');
    expect(r.can_tang_kg).toBe(3.5);
    expect(r.nhom_san_pham).toMatchObject({ nhom: 'mass', tu_khoa_tim: ['mass', 'gainer'] });
  });
  it('đang trong khoảng hợp lý: không bịa số kg, nhắc chỉ nên thay đổi trong khoảng', () => {
    const r = ok(165, 58);
    expect(r).toMatchObject({ bmi: 21.3, phan_loai: 'bình thường', huong: 'giu', can_tang_kg: 0, can_giam_kg: 0 });
    expect(r.luu_y).toContain('50,4–62,3 kg');
  });
  it('các mốc phân loại theo thang người châu Á', () => {
    const at = (bmi: number): string => ok(100 * Math.sqrt(60 / bmi), 60).phan_loai;
    expect([18.4, 18.5, 22.9, 23, 24.9, 25, 29.9, 30].map(at)).toEqual(['thiếu cân', 'bình thường', 'bình thường', 'thừa cân', 'thừa cân', 'béo phì độ I', 'béo phì độ I', 'béo phì độ II']);
  });
  it('BMI quá thấp hoặc quá cao: không tư vấn bán, chuyển nhân viên', () => {
    expect(ok(170, 45)).toMatchObject({ bmi: 15.6, can_nhan_vien: true });
    expect(ok(160, 95)).toMatchObject({ bmi: 37.1, can_nhan_vien: true });
    expect(ok(160, 95).luu_y).toContain('không gợi ý sản phẩm');
  });
  it('chiều cao viết theo mét tự đổi sang cm; số vô lý thì báo hỏi lại khách', () => {
    expect(ok(1.65, 75).bmi).toBe(27.5);
    expect(ok('165', '75').bmi).toBe(27.5);
    for (const [h, w] of [[165, 0], [50, 60], [165, 400], ['cao', 60], [null, null]] as const) expect(bmiAdvice(h, w)).toHaveProperty('loi');
  });
  it('mọi câu công cụ trả về đều qua lưới chặn: không có cụm cấm, không có số bị đọc thành giá', () => {
    for (const [h, w] of [[165, 75], [170, 50], [165, 58], [160, 95], [180, 120]] as const) {
      const r = ok(h, w);
      const text = [...r.goi_y_an_uong, r.luu_y, r.nhom_san_pham.vai_tro, r.phan_loai].join(' ');
      expect(findBanned(text)).toEqual([]);
      expect(extractPrices(text)).toEqual([]);
    }
  });
});

describe('luật tư vấn cân nặng và icon trong lời nhắc của hai bot', () => {
  it('bot thường và bot tạo đơn đều có luật xin chiều cao cân nặng, gọi tinh_bmi và luật icon', () => {
    for (const p of [buildSystemPrompt([]), ORDER_RULES]) {
      expect(p).toContain('gọi tinh_bmi (không tự tính)');
      expect(p).toContain('xin hai số đó trong một câu');
      expect(p).toContain('tối đa một icon mỗi tin');
      expect(p).toContain('Không dùng icon khi khách đang phàn nàn');
    }
    expect(buildSystemPrompt([])).toContain('tìm bằng tra_gia_ton_kho');
    expect(ORDER_RULES).toContain('tìm bằng tim_san_pham hoặc xem_danh_muc');
    // Luật tư vấn chung của bot tạo đơn không còn bảo gợi ý sản phẩm ngay khi khách hỏi tăng cân, giảm mỡ
    expect(ORDER_RULES).not.toContain('tăng cơ, tăng cân, giảm mỡ');
    expect(BMI_TOOL.name).toBe('tinh_bmi');
  });
});
