// Ký hiệu gợi ý cho gian chưa đặt ký hiệu: phải luôn đúng dạng mà máy chủ nhận (PAGE_CODE_RE), vì hộp "Chọn gian" dùng nó để đặt ký hiệu khi lưu quyền.
import { describe, expect, it } from 'vitest';
import { PAGE_CODE_RE } from '../src/server/access.js';
import { shopCode, suggestCode } from '../web/src/pages/inbox/platform.js';

describe('suggestCode', () => {
  it('lấy chữ đầu mỗi từ, bỏ dấu, giữ số, tối đa 4 ký tự', () => {
    expect(suggestCode('shopee', 'Gymplaza Việt Nam')).toBe('SP·GVN');
    expect(suggestCode('facebook', 'Gymplaza.vn - Dinh Dưỡng Thể Hình')).toBe('FB·GVDD');
    expect(suggestCode('tiktok_shop', 'Gymplaza Hà Nội 2')).toBe('TTS·GHN2');
  });

  it('tên một từ lấy 4 ký tự đầu; tên quá ngắn hoặc rỗng vẫn đủ 2 ký tự', () => {
    expect(suggestCode('tiktok_shop', 'FitLife')).toBe('TTS·FITL');
    expect(suggestCode('instagram', 'nutrishopvietnam')).toBe('IG·NUTR');
    expect(suggestCode('zalo_oa', 'A')).toBe('ZL·AX');
    expect(suggestCode('nen-tang-la', '')).toBe('KH·XX');
  });

  it('mọi tên gian thật đều ra ký hiệu máy chủ chấp nhận', () => {
    const pages: [string, string][] = [
      ['shopee', 'Nutri Foods HCM'], ['instagram', 'sampleplus.vn'], ['zalo_personal', 'Zalo SPL'], ['tiktok', 'Gymplaza Offical'],
      ['facebook', 'Sample Plus International - Nhà phân phối'], ['whatsapp', '0850 000 001'], ['threads', 'đ'],
    ];
    for (const [platform, name] of pages) expect(suggestCode(platform, name)).toMatch(PAGE_CODE_RE);
  });

  it('shopCode ưu tiên ký hiệu đã đặt', () => {
    expect(shopCode('shopee', 'Gymplaza Việt Nam', 'SP·GVN1')).toBe('SP·GVN1');
    expect(shopCode('shopee', 'Gymplaza Việt Nam', null)).toBe('SP·GVN');
  });
});
