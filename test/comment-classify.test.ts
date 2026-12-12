import { describe, expect, it } from 'vitest';
import { foldText, hasExternalLink, matchesKeyword, normalizeDomain, repeatKey, spamReason } from '../src/inbox/comment-classify.js';

describe('link ra ngoài', () => {
  it('link http, https, www và tên miền trần đều tính', () => {
    for (const t of ['xem https://shop-abc.com/x', 'vào http://abc.xyz', 'www.kiemtien.vn nè', 'ib abc.top/ship nhé', 'mua tại Shop.VN/sp', 'bit.ly/3abc']) expect(hasExternalLink(t), t).toBe(true);
  });
  it('link trỏ về Facebook, Instagram, Messenger (kể cả miền con) không tính', () => {
    for (const t of ['https://www.facebook.com/shop/posts/1', 'https://m.facebook.com/x', 'm.me/shop', 'fb.com/shop', 'https://instagram.com/p/abc', 'facebook.com/shop']) expect(hasExternalLink(t), t).toBe(false);
  });
  it('miền giả mạo có đuôi trùng tên Facebook vẫn là link ngoài', () => {
    expect(hasExternalLink('https://facebook.com.evil.xyz/login')).toBe(true);
    expect(hasExternalLink('https://notfacebook.com')).toBe(true);
  });
  it('bình luận thường, số thập phân, email, tiếng Việt có dấu không bị bắt nhầm', () => {
    for (const t of ['@An shop còn hàng không', 'giá 1.5tr hay 2.5 triệu vậy shop', 'ok.ship nhé', 'liên hệ abc@gmail.com', 'Đẹp quá.Còn size M không', 'ship về Hà Nội mất mấy ngày?']) expect(hasExternalLink(t), t).toBe(false);
  });
});

describe('từ khoá', () => {
  it('không phân biệt hoa thường và dấu, gộp khoảng trắng', () => {
    expect(foldText('  CÁ   Độ  ')).toBe('ca do');
    expect(matchesKeyword('Nhận CÁ ĐỘ bóng đá uy tín', ['ca do'])).toBe(true);
    expect(matchesKeyword('nhận cá độ', ['Cá Độ'])).toBe(true);
    expect(matchesKeyword('giá tốt quá', ['cá độ'])).toBe(false);
  });
  it('danh sách rỗng hoặc cụm rỗng không khớp gì', () => {
    expect(matchesKeyword('bất kỳ', [])).toBe(false);
    expect(matchesKeyword('bất kỳ', ['', '  '])).toBe(false);
  });
});

describe('tên miền gian tự khai', () => {
  it('link tới tên miền của gian và miền con không tính là link ngoài; miền khác vẫn tính', () => {
    const own = ['cuahang.vn'];
    for (const t of ['sp này cuahang.vn/whey còn không', 'https://www.cuahang.vn/sp?x=1', 'xem m.cuahang.vn nhé']) expect(hasExternalLink(t, own), t).toBe(false);
    for (const t of ['cuahang.vn.evil.xyz/login', 'notcuahang.vn', 'cuahang.vn và bit.ly/3abc']) expect(hasExternalLink(t, own), t).toBe(true);
    expect(spamReason('đặt ở cuahang.vn/whey', [], 0, own)).toBeNull();
    expect(spamReason('đặt ở cuahang.vn/whey', [], 0)).toBe('link');
  });
  it('chuẩn hoá tên miền người dùng gõ; chữ không phải tên miền thì bỏ', () => {
    expect(normalizeDomain(' https://WWW.CuaHang.vn/san-pham?a=1 ')).toBe('cuahang.vn');
    expect(normalizeDomain('shop.cuahang.com.vn')).toBe('shop.cuahang.com.vn');
    for (const t of ['cuahang', 'cửa hàng.vn', 'a b.vn', '', 'http://']) expect(normalizeDomain(t), t).toBeNull();
    // Mục lưu sai dạng trong cài đặt bị bỏ qua, không làm mọi link thành hợp lệ
    expect(hasExternalLink('abc.xyz', ['', 'xyz'])).toBe(true);
  });
});

describe('spamReason', () => {
  it('thứ tự link, từ khoá, đăng lặp; không dính thì null', () => {
    expect(spamReason('xem abc.com cá độ', ['cá độ'], 5)).toBe('link');
    expect(spamReason('nhận cá độ', ['cá độ'], 5)).toBe('keyword');
    expect(spamReason('mua ngay giá rẻ', [], 3)).toBe('repeat');
    expect(spamReason('mua ngay giá rẻ', [], 2)).toBeNull();
    expect(spamReason('giá bao nhiêu shop', ['cá độ'], 1)).toBeNull();
  });
  it('bình luận quá ngắn không xét đăng lặp', () => {
    expect(spamReason('ok', [], 10)).toBeNull();
    expect(spamReason('Đẹp', [], 10)).toBeNull();
  });
  it('khoá nguyên văn gộp khoảng trắng và hoa thường nhưng giữ dấu', () => {
    expect(repeatKey('  Mua  NGAY ')).toBe('mua ngay');
    expect(repeatKey('mua')).not.toBe(repeatKey('múa'));
  });
});
