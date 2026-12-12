// Tự sửa câu chữ tin nhân viên gõ (không cần DB): từ gõ tắt, viết hoa đầu câu, dấu chấm cuối tin, và những thứ phải giữ nguyên.
import { describe, expect, it } from 'vitest';
import { DEFAULT_FIX_WORDS, fixStaffText, fixWordsSchema } from '../src/inbox/text-fix.js';

const fix = (s: string): string => fixStaffText(s, DEFAULT_FIX_WORDS);

describe('tự sửa câu chữ tin nhân viên', () => {
  it('viết hoa đầu câu và thêm dấu chấm cuối tin', () => {
    expect(fix('dạ vâng ạ')).toBe('Dạ vâng ạ.');
    expect(fix('dạ em chào anh. anh cần tư vấn gì ạ')).toBe('Dạ em chào anh. Anh cần tư vấn gì ạ.');
    expect(fix('anh đợi em chút nhé! em kiểm tra kho')).toBe('Anh đợi em chút nhé! Em kiểm tra kho.');
    expect(fix('ạ')).toBe('Ạ.');
    expect(fix('đã gửi anh ạ')).toBe('Đã gửi anh ạ.');
  });

  it('tin đã có dấu câu, biểu tượng hay mặt cười ở cuối thì không thêm dấu chấm', () => {
    expect(fix('Anh cần tư vấn gì ạ?')).toBe('Anh cần tư vấn gì ạ?');
    expect(fix('dạ em cảm ơn anh ❤️')).toBe('Dạ em cảm ơn anh ❤️');
    expect(fix('dạ vâng :D')).toBe('Dạ vâng :D');
    expect(fix('dạ vâng ạ...')).toBe('Dạ vâng ạ...');
    expect(fix('em cảm ơn anh (đã nhận)')).toBe('Em cảm ơn anh (đã nhận)');
  });

  it('không đụng tới link, email, số điện thoại, mã đơn, mã hàng', () => {
    expect(fix('anh xem ở gymplaza.vn/whey-gold')).toBe('Anh xem ở gymplaza.vn/whey-gold');
    expect(fix('https://gymplaza.vn/sp/ko-duong anh xem nhé')).toBe('https://gymplaza.vn/sp/ko-duong anh xem nhé.');
    expect(fix('anh gọi 0330000011')).toBe('Anh gọi 0330000011');
    expect(fix('mã đơn của anh là SON360144')).toBe('Mã đơn của anh là SON360144');
    expect(fix('gửi mail info@sampleplus.vn giúp em')).toBe('Gửi mail info@sampleplus.vn giúp em.');
    expect(fix('iPhone của anh nhận được tin chưa ạ')).toBe('iPhone của anh nhận được tin chưa ạ.');
    expect(fix('5lbs vị socola còn hàng ạ')).toBe('5lbs vị socola còn hàng ạ.');
  });

  it('dấu ba chấm không mở câu mới; mỗi dòng và mỗi gạch đầu dòng viết hoa chữ đầu', () => {
    expect(fix('dạ... em kiểm tra ngay')).toBe('Dạ... em kiểm tra ngay.');
    expect(fix('bên em có:\n- vị socola\n- vị vani')).toBe('Bên em có:\n- Vị socola\n- Vị vani.');
    expect(fix('1. vị socola 2. vị vani')).toBe('1. Vị socola 2. Vị vani.');
  });

  it('đổi từ gõ tắt đứng riêng, không phân biệt hoa thường, không đổi khi dính vào mã hay từ khác', () => {
    expect(fix('ko có sp này ạ')).toBe('Không có sản phẩm này ạ.');
    expect(fix('Anh cho em xin SDT vs địa chỉ nhé')).toBe('Anh cho em xin số điện thoại với địa chỉ nhé.');
    expect(fix('hàng đc ship trong ngày, ko mất phí')).toBe('Hàng được ship trong ngày, không mất phí.');
    expect(fix('mã sp-01 và spx')).toBe('Mã sp-01 và spx.');
    expect(fix('koko')).toBe('Koko.');
    // Danh sách do Quản trị sửa: từ không có trong danh sách thì giữ nguyên
    expect(fixStaffText('dc ạ', [{ from: 'dc', to: 'được' }])).toBe('Được ạ.');
    expect(fix('dc ạ')).toBe('Dc ạ.');
    expect(fixStaffText('ko có ạ', [])).toBe('Ko có ạ.');
  });

  it('chạy lại trên kết quả thì không đổi; tin trống giữ nguyên', () => {
    for (const s of ['dạ vâng ạ', 'ko có sp này. anh xem gymplaza.vn nhé', 'bên em có:\n- vị socola', 'dạ em cảm ơn anh ❤️']) expect(fix(fix(s))).toBe(fix(s));
    expect(fix('')).toBe('');
    expect(fix('   ')).toBe('   ');
  });

  it('danh sách từ gõ tắt: từ viết liền chỉ gồm chữ và số, không lặp', () => {
    expect(fixWordsSchema.safeParse([{ from: ' ko ', to: ' không ' }]).data).toEqual([{ from: 'ko', to: 'không' }]);
    expect(fixWordsSchema.safeParse([{ from: 'k o', to: 'không' }]).success).toBe(false);
    expect(fixWordsSchema.safeParse([{ from: 'ko', to: '' }]).success).toBe(false);
    expect(fixWordsSchema.safeParse([{ from: 'ko', to: 'không' }, { from: 'KO', to: 'khong' }]).success).toBe(false);
  });
});
