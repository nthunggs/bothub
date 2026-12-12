// Xin đánh giá Google: ghép tên, nhận ra tên nhân viên trong lời đánh giá, mẫu tin, điểm riêng (hàm thuần, không DB).
import { describe, expect, it } from 'vitest';
import { DEFAULT_TEMPLATE, honorificOf, mentionedStaff, nameMatches, normText, pickRequest, renderAskTemplate, validTemplate } from '../src/inbox/google-review-ask.js';
import { MIN_ASKS, rateOf, reviewScore } from '../src/inbox/google-review-kpi.js';

describe('ghép tên khách với người đánh giá', () => {
  it('không phân biệt dấu, hoa thường, thứ tự', () => {
    expect(normText('Nguyễn Đức  Hùng!')).toBe('nguyen duc hung');
    expect(nameMatches('Nguyen Duc Hung', 'Nguyễn Đức Hùng')).toBe(true);
    expect(nameMatches('Hùng Nguyễn', 'Nguyễn Văn Hùng')).toBe(true);
  });
  it('thận trọng: tên một tiếng, tên khác nhau, người ẩn danh không khớp', () => {
    expect(nameMatches('Hùng', 'Hùng')).toBe(false);
    expect(nameMatches('Nguyễn Văn An', 'Nguyễn Văn Bình')).toBe(false);
    expect(nameMatches('Người dùng Google', 'Trần Thị Mai')).toBe(false);
    expect(nameMatches('', 'Trần Thị Mai')).toBe(false);
  });
});

describe('nhân viên được nhắc tên', () => {
  const staff = [{ id: 1, name: 'Nguyễn Văn Thuận' }, { id: 2, name: 'Lê Minh Châu' }, { id: 3, name: 'Phạm Hà An' }];
  it('tên gọi sau "bạn / anh / chị / em"', () => {
    expect(mentionedStaff('Bạn Thuận tư vấn rất nhiệt tình', staff)).toBe(1);
    expect(mentionedStaff('em Châu hỗ trợ tốt', staff)).toBe(2);
  });
  it('tên đầy đủ nguyên cụm, không cần từ gọi', () => {
    expect(mentionedStaff('Cảm ơn Lê Minh Châu', staff)).toBe(2);
  });
  it('không đoán: không có cue, nhiều người, tên trùng từ thường', () => {
    expect(mentionedStaff('Thuận tư vấn tốt', staff)).toBeNull();
    expect(mentionedStaff('bạn Thuận và bạn Châu đều tốt', staff)).toBeNull();
    expect(mentionedStaff('Cửa hàng ăn an toàn', staff)).toBeNull();
    expect(mentionedStaff('bạn Thuận', [...staff, { id: 9, name: 'Vũ Thuận' }])).toBeNull();
    expect(mentionedStaff('', staff)).toBeNull();
  });
});

describe('chọn lượt xin cho đánh giá', () => {
  const now = Date.parse('2026-12-09T10:00:00Z');
  const req = (id: number, staff: number, name: string, daysAgo: number) => ({ id, staff_user_id: staff, customer_name: name, sent_at: new Date(now - daysAgo * 86_400_000).toISOString() });
  const rv = { reviewer: 'Nguyen Van Hung', anonymous: false, createdAt: new Date(now).toISOString() };
  it('lấy lượt gần nhất khớp tên trong 14 ngày', () => {
    expect(pickRequest(rv, [req(1, 5, 'Nguyễn Văn Hùng', 6), req(2, 5, 'Nguyễn Văn Hùng', 2)])?.id).toBe(2);
  });
  it('quá 14 ngày, tên khác, hoặc xin sau giờ đánh giá thì bỏ', () => {
    expect(pickRequest(rv, [req(1, 5, 'Nguyễn Văn Hùng', 20)])).toBeNull();
    expect(pickRequest(rv, [req(1, 5, 'Trần Thị Mai', 1)])).toBeNull();
    expect(pickRequest(rv, [req(1, 5, 'Nguyễn Văn Hùng', -1)])).toBeNull();
  });
  it('hai nhân viên cùng khớp thì không đoán', () => {
    expect(pickRequest(rv, [req(1, 5, 'Nguyễn Văn Hùng', 3), req(2, 6, 'Nguyễn Văn Hùng', 2)])).toBeNull();
  });
  it('người ẩn danh không ghép', () => {
    expect(pickRequest({ ...rv, anonymous: true }, [req(1, 5, 'Nguyễn Văn Hùng', 1)])).toBeNull();
  });
});

describe('mẫu lời xin', () => {
  it('mẫu mặc định hợp lệ, không hứa quà hay xin 5 sao', () => {
    expect(validTemplate(DEFAULT_TEMPLATE)).toBeNull();
    expect(DEFAULT_TEMPLATE.toLowerCase()).not.toMatch(/quà|giảm giá|5 sao|năm sao|khuyến mãi/);
  });
  it('thiếu {link} hoặc rỗng thì từ chối', () => {
    expect(validTemplate('Cảm ơn bạn')).toMatch(/\{link\}/);
    expect(validTemplate('  ')).not.toBeNull();
  });
  it('{xung_ho}: anh, chị, bạn; viết hoa khi đứng đầu câu; mẫu không có biến vẫn chạy', () => {
    expect(honorificOf('male')).toBe('anh');
    expect(honorificOf('female')).toBe('chị');
    expect(honorificOf(null)).toBe('bạn');
    const v = { ten_khach: '', co_so: 'A', link: 'https://x.vn' };
    expect(renderAskTemplate('{xung_ho} ơi. Cảm ơn {xung_ho}!\n{xung_ho} nhé {link}', { ...v, xung_ho: 'chị' })).toBe('Chị ơi. Cảm ơn chị!\nChị nhé https://x.vn');
    expect(renderAskTemplate('Cảm ơn {link}', v)).toBe('Cảm ơn https://x.vn');
    expect(renderAskTemplate(DEFAULT_TEMPLATE, { ...v, xung_ho: 'anh' })).toMatch(/^Chào anh, cảm ơn anh đã ghé A\./);
  });
  it('điền tên khách, cửa hàng, link; không có tên thì gọi "bạn"', () => {
    expect(renderAskTemplate('Chào {ten_khach} ở {co_so}: {link}', { ten_khach: 'Mai', co_so: 'Cửa hàng A', link: 'https://g.page/r/x/review' })).toBe('Chào Mai ở Cửa hàng A: https://g.page/r/x/review');
    expect(renderAskTemplate('Chào {ten_khach} {link}', { ten_khach: ' ', co_so: '', link: 'https://x.vn' })).toBe('Chào bạn https://x.vn');
  });
});

describe('điểm riêng Đánh giá Google', () => {
  it('chưa đủ lượt xin thì không chấm', () => {
    expect(reviewScore({ asks: MIN_ASKS - 1, reviews: 2, avgStars: 5 }, 0.5)).toBeNull();
  });
  it('người cao nhất cửa hàng, 5 sao: 100', () => {
    expect(reviewScore({ asks: 10, reviews: 5, avgStars: 5 }, 0.5)).toBe(100);
  });
  it('nửa tỉ lệ so với người cao nhất, 4 sao: 50% × 50 + 75 × 50%', () => {
    expect(reviewScore({ asks: 10, reviews: 2.5, avgStars: 4 }, 0.5)).toBe(62.5);
  });
  it('xin đủ mà không có đánh giá nào về: 0', () => {
    expect(reviewScore({ asks: 8, reviews: 0, avgStars: null }, 0.5)).toBe(0);
    expect(reviewScore({ asks: 8, reviews: 0, avgStars: null }, 0)).toBe(0);
  });
  it('tỉ lệ tối đa 100%', () => {
    expect(rateOf({ asks: 2, reviews: 5 })).toBe(1);
  });
});
