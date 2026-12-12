// Bộ dựng câu dùng chung (tin nhắn riêng, trả lời bình luận): biến, lời chào theo giờ, nhóm xoay vòng, kiểm lúc lưu, thẻ ảnh.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { splitCardText } from '../src/channels/meta/comment-actions.js';
import { nextVnMidnight } from '../src/inbox/auto-inbox.js';
import { buildText, periodOf, resolveGroups, seededRandom, syntaxProblem, templateProblem, varLengths, worstCaseLength, type TextContext } from '../src/inbox/text-template.js';

const ctx = (over: Partial<TextContext> = {}): TextContext => ({
  male: 'anh', female: 'chị', unknown: 'bạn', closings: ['Cảm ơn #{GENDER}!'], greetings: { morning: ['Chào buổi sáng'], afternoon: ['Chào buổi chiều'], evening: ['Chào buổi tối'] },
  emojis: ['😊'], name: 'Lan', page: 'Shop A', gender: 'female', now: new Date('2026-12-11T03:00:00Z'), ...over,
});
const first = (): number => 0;

describe('bộ dựng câu', () => {
  it('thay biến theo giới tính, tên, gian, lời kết; viết hoa đầu câu', () => {
    const out = buildText('#{GENDER} #{FULL_NAME} ơi, #{PAGE_NAME} đã nhắn riêng. #{CLOSING}', ctx(), first);
    expect(out).toBe('Chị Lan ơi, Shop A đã nhắn riêng. Cảm ơn chị!');
    expect(buildText('#{GENDER} ơi', ctx({ gender: 'male' }), first)).toBe('Anh ơi');
    expect(buildText('#{GENDER} ơi', ctx({ gender: null }), first)).toBe('Bạn ơi');
  });

  it('lời chào theo giờ Việt Nam: sáng, chiều, tối', () => {
    expect(periodOf(new Date('2026-12-11T00:00:00Z'))).toBe('morning'); // 07:00
    expect(periodOf(new Date('2026-12-11T05:00:00Z'))).toBe('afternoon'); // 12:00
    expect(periodOf(new Date('2026-12-11T11:00:00Z'))).toBe('evening'); // 18:00
    expect(periodOf(new Date('2026-12-10T21:59:00Z'))).toBe('evening'); // 04:59
    expect(periodOf(new Date('2026-12-10T22:00:00Z'))).toBe('morning'); // 05:00
  });

  it('GREETING lấy theo buổi, EMOJI từ danh sách, cách chữ liền kề một dấu cách', () => {
    expect(buildText('#{GREETING}#{GENDER}!#{EMOJI}', ctx({ now: new Date('2026-12-11T00:00:00Z') }), first)).toBe('Chào buổi sáng chị! 😊');
    expect(buildText('#{GREETING} #{GENDER}', ctx({ now: new Date('2026-12-11T12:00:00Z') }), first)).toBe('Chào buổi tối chị');
    // danh sách trống: biến bỏ trống, không để lại khoảng trắng thừa
    expect(buildText('Xin chào #{EMOJI} nhé', ctx({ emojis: [] }), first)).toBe('Xin chào nhé');
  });

  it('nhóm xoay vòng {a|b|c}: chọn ngẫu nhiên, có thể chứa biến; chữ trong ngoặc không có | giữ nguyên', () => {
    expect(resolveGroups('{Dạ|Vâng} chị', first)).toBe('Dạ chị');
    expect(resolveGroups('{Dạ|Vâng} chị', () => 0.99)).toBe('Vâng chị');
    expect(buildText('{Dạ #{GENDER}|Vâng #{GENDER}} nhé', ctx(), () => 0.99)).toBe('Vâng chị nhé');
    const seen = new Set<string>();
    const rand = seededRandom('x');
    for (let i = 0; i < 40; i++) seen.add(resolveGroups('{a|b|c}', rand));
    expect(seen.size).toBe(3);
  });

  it('seededRandom: cùng chuỗi cùng dãy số, khác chuỗi khác dãy', () => {
    const a = seededRandom('1:cm1');
    const b = seededRandom('1:cm1');
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(seededRandom('1:cm2')()).not.toBe(seededRandom('1:cm1')());
  });
});

describe('kiểm câu chữ lúc lưu', () => {
  const lengths = varLengths({ male: 'anh', female: 'chị', unknown: 'bạn', closings: ['Cảm ơn #{GENDER}!'], greetings: { morning: ['Chào buổi sáng'], afternoon: ['x'], evening: ['y'] }, emojis: ['😊'] });
  const dm = ['GENDER', 'FULL_NAME', 'PAGE_NAME', 'CLOSING', 'GREETING', 'EMOJI'];

  it('biến lạ, biến kiểu cũ {ten} {gian}, ngoặc sai, nhóm có phương án trống', () => {
    expect(syntaxProblem('Mẫu', 'Chào #{TEN}', dm)).toContain('biến lạ #{TEN}');
    expect(syntaxProblem('Mẫu', 'Chào {ten}', dm)).toContain('#{FULL_NAME}');
    expect(syntaxProblem('Mẫu', 'Từ {gian}', dm)).toContain('#{PAGE_NAME}');
    expect(syntaxProblem('Mẫu', 'Chào {abc}', dm)).toContain('không phải biến');
    expect(syntaxProblem('Mẫu', 'Chào {a|}', dm)).toContain('phương án trống');
    expect(syntaxProblem('Mẫu', 'Chào {a|{b|c}}', dm)).toContain('không khớp');
    expect(syntaxProblem('Mẫu', 'Chào #{STICKER}', dm)).toContain('biến lạ #{STICKER}');
    expect(syntaxProblem('Mẫu', '{Dạ|Vâng} #{GENDER} #{EMOJI}', dm)).toBeNull();
  });

  it('độ dài lớn nhất sau khi thay biến theo giới hạn nền tảng', () => {
    const long = 'x'.repeat(940) + ' #{PAGE_NAME}';
    expect(worstCaseLength(long, lengths)).toBeGreaterThan(1000);
    expect(templateProblem('Mẫu', long, { allowed: dm, lengths, limit: 1000 })).toContain('dài tới');
    expect(templateProblem('Mẫu', long, { allowed: dm, lengths, limit: 2000 })).toBeNull();
    // phương án dài nhất của nhóm xoay vòng được tính
    expect(worstCaseLength('{a|bbbbbbbbbb}', lengths)).toBe(10);
  });

  it('cụm cấm bị chặn; giá tiền được phép vì mẫu do nhân viên soạn', () => {
    expect(templateProblem('Mẫu', 'Sản phẩm chữa đau lưng', { allowed: dm, lengths })).toContain('cụm cấm');
    expect(templateProblem('Mẫu', 'Giá chỉ 199.000đ thôi', { allowed: dm, lengths })).toBeNull();
    expect(templateProblem('Mẫu', 'PVL Creatine 300g chỉ 299K, giá sale 299.000đ', { allowed: dm, lengths })).toBeNull();
    expect(templateProblem('Mẫu', '#{GREETING} #{GENDER}, shop nhắn riêng nhé', { allowed: dm, lengths })).toBeNull();
  });
});

describe('thẻ ảnh của tin nhắn riêng', () => {
  it('chữ ngắn vào tiêu đề, vừa hai dòng thì chia ở dấu cách, dài hơn 160 ký tự thì không vừa', () => {
    expect(splitCardText('Chào chị')).toEqual({ title: 'Chào chị' });
    const t = `${'a'.repeat(40)} ${'b'.repeat(30)} ${'c'.repeat(30)}`;
    const s = splitCardText(t)!;
    expect(s.title.length).toBeLessThanOrEqual(80);
    expect(s.subtitle!.length).toBeLessThanOrEqual(80);
    expect(`${s.title} ${s.subtitle}`).toBe(t);
    expect(splitCardText('x'.repeat(161))).toBeNull();
  });
});

describe('mốc 00:00 hôm sau giờ Việt Nam', () => {
  it('trước và sau nửa đêm Việt Nam', () => {
    expect(nextVnMidnight(new Date('2026-12-11T10:00:00Z')).toISOString()).toBe('2026-12-11T17:00:00.000Z');
    expect(nextVnMidnight(new Date('2026-12-11T17:30:00Z')).toISOString()).toBe('2026-12-12T17:00:00.000Z');
  });
});
