import { describe, expect, it } from 'vitest';
import { classifyStaffAction } from '../src/worker/staff-action.js';

const draft = 'Dạ Whey Gold Standard 5lbs đang có giá 1.650.000đ, còn hàng ạ.';

describe('classifyStaffAction', () => {
  it('giống từng chữ (bỏ qua khoảng trắng thừa) là verbatim', () => {
    expect(classifyStaffAction(draft, `  ${draft}  `)).toBe('verbatim');
  });
  it('sửa nhẹ là edited', () => {
    expect(classifyStaffAction(draft, 'Dạ Whey Gold Standard 5lbs giá 1.650.000đ còn hàng nha anh')).toBe('edited');
  });
  it('viết hẳn câu khác là discarded', () => {
    expect(classifyStaffAction(draft, 'Anh cho em xin số điện thoại để em gọi tư vấn ạ')).toBe('discarded');
  });
});
