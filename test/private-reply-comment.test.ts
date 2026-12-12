// "Trả lời bình luận khi nhắn riêng": đoán giới tính theo tên, thay biến, chọn ngẫu nhiên mẫu câu và lời kết, kiểm giá trị cài đặt.
import { describe, expect, it } from 'vitest';
import { DEFAULT_PRIVATE_REPLY_COMMENT, guessGender, parsePrivateReplyComment, privateReplyCommentSchema, renderCommentReply, type PrivateReplyCommentValue } from '../src/inbox/private-reply-comment.js';

const renderText = (...a: Parameters<typeof renderCommentReply>): string => renderCommentReply(...a).text;
const cfg = (over: Partial<PrivateReplyCommentValue> = {}): PrivateReplyCommentValue => ({ ...DEFAULT_PRIVATE_REPLY_COMMENT, enabled: true, ...over });

describe('đoán giới tính theo tên', () => {
  it('chữ lót Thị, Văn; danh xưng đứng đầu; tên gọi rõ giới', () => {
    expect(guessGender('Nguyễn Thị Kim Chi')).toBe('female');
    expect(guessGender('TRẦN VĂN AN')).toBe('male');
    expect(guessGender('Chị Hà')).toBe('female');
    expect(guessGender('Mr Minh')).toBe('male');
    expect(guessGender('Phạm Thế Thắng')).toBe('male');
    expect(guessGender('Đặng Kim Oanh')).toBe('female');
    expect(guessGender('Bùi Toàn Lộc')).toBe('male');
  });

  it('tên dùng chung, biệt danh, tên nước ngoài, tên trống: không đoán', () => {
    for (const name of ['Nguyễn Ngọc Anh', 'Lê Minh', 'Trần Thanh Hà', 'Hùng', 'Sữa Đẹp Trai', 'David Nguyen', 'Rezal Ibrahim', 'Thị Nở', 'Văn', '', null, '   ', '🔥🔥']) {
      expect(guessGender(name), String(name)).toBeNull();
    }
  });
});

describe('dựng câu trả lời', () => {
  const one = cfg({ templates: ['Dạ #{GENDER} #{FULL_NAME} kiểm tra tin nhắn của #{PAGE_NAME} giúp em nha. #{CLOSING}'], closings: ['cảm ơn #{GENDER}!'] });

  it('thay xưng hô theo giới tính, tên khách, tên gian, lời kết; viết hoa đầu câu', () => {
    expect(renderText(one, { name: 'Lan', page: 'Cửa hàng A', gender: 'female' })).toBe('Dạ chị Lan kiểm tra tin nhắn của Cửa hàng A giúp em nha. Cảm ơn chị!');
    expect(renderText(one, { name: 'Tuấn', page: 'Cửa hàng A', gender: 'male' })).toBe('Dạ anh Tuấn kiểm tra tin nhắn của Cửa hàng A giúp em nha. Cảm ơn anh!');
    expect(renderText(cfg({ templates: ['#{GENDER} xem hộp thư nhé'], closings: [] }), { name: null, page: 'A', gender: null })).toBe('Bạn xem hộp thư nhé');
  });

  it('không có tên khách hay lời kết: bỏ biến và khoảng trắng thừa; tên có "$&" không bị hiểu là mẫu thay', () => {
    expect(renderText(cfg({ templates: ['Dạ #{GENDER} #{FULL_NAME} , xem tin nhắn giúp em. #{CLOSING}'], closings: [] }), { name: '  ', page: 'A', gender: 'male' }))
      .toBe('Dạ anh, xem tin nhắn giúp em.');
    expect(renderText(cfg({ templates: ['Chào #{FULL_NAME}'], closings: [] }), { name: '$& $1', page: 'A', gender: null })).toBe('Chào $& $1');
  });

  it('chọn mẫu câu và lời kết theo số ngẫu nhiên; gian đổi chữ xưng hô', () => {
    const many = cfg({ templates: ['A #{CLOSING}', 'B #{CLOSING}', 'C #{CLOSING}'], closings: ['x', 'y'], male: 'anh trai', unknown: 'anh/chị' });
    const seq = (...xs: number[]) => () => xs.shift() ?? 0;
    // Lượt đầu chọn lời kết, lượt sau chọn mẫu câu
    expect(renderText(many, { name: null, page: '', gender: null }, seq(0, 0))).toBe('A x');
    expect(renderText(many, { name: null, page: '', gender: null }, seq(0.99, 0.5))).toBe('B y');
    expect(renderText(many, { name: null, page: '', gender: null }, seq(0.5, 0.999999))).toBe('C y');
    expect(renderText(cfg({ templates: ['dạ #{GENDER} ơi'], closings: [], male: 'anh trai', unknown: 'anh/chị' }), { name: null, page: '', gender: null })).toBe('Dạ anh/chị ơi');
    const texts = new Set(Array.from({ length: 200 }, () => renderText(many, { name: null, page: '', gender: null })));
    expect(texts.size).toBe(6);
  });
});

describe('dấu cách quanh biến và nhãn dán', () => {
  it('biến gõ dính liền chữ hoặc dính liền biến khác vẫn ra câu có dấu cách; dấu câu sau biến giữ nguyên', () => {
    const c = cfg({ templates: ['Dạ #{GENDER}#{FULL_NAME}xem hộp thư giúp em ạ.#{CLOSING}'], closings: ['Cảm ơn#{GENDER}!'] });
    expect(renderCommentReply(c, { name: 'Nguyễn Văn An', page: 'A', gender: 'male' }).text).toBe('Dạ anh Nguyễn Văn An xem hộp thư giúp em ạ. Cảm ơn anh!');
    // Không có tên: không sinh dấu cách thừa
    expect(renderCommentReply(c, { name: null, page: 'A', gender: 'female' }).text).toBe('Dạ chị xem hộp thư giúp em ạ. Cảm ơn chị!');
  });

  it('#{STICKER}: mẫu có biến và gian đã chọn nhãn dán thì kèm một nhãn dán ngẫu nhiên, chữ không còn biến; không chọn nhãn dán hoặc mẫu không có biến thì chỉ có chữ', () => {
    const stickers = [{ id: '11111', pack: '99999', name: 'cười' }, { id: '22222', pack: '99999', name: 'cảm ơn' }];
    const withVar = cfg({ templates: ['Dạ #{GENDER} xem tin nhắn nha #{STICKER}'], closings: [], stickers });
    const seq = (...xs: number[]) => () => xs.shift() ?? 0;
    expect(renderCommentReply(withVar, { name: null, page: '', gender: 'male' }, seq(0, 0, 0))).toEqual({ text: 'Dạ anh xem tin nhắn nha', sticker: stickers[0] });
    expect(renderCommentReply(withVar, { name: null, page: '', gender: 'male' }, seq(0, 0, 0.9))).toEqual({ text: 'Dạ anh xem tin nhắn nha', sticker: stickers[1] });
    expect(renderCommentReply(cfg({ templates: ['Dạ xem tin nhắn nha #{STICKER}'], closings: [] }), { name: null, page: '', gender: null })).toEqual({ text: 'Dạ xem tin nhắn nha', sticker: null });
    expect(renderCommentReply(cfg({ templates: ['Dạ xem tin nhắn nha'], closings: [], stickers }), { name: null, page: '', gender: null }).sticker).toBeNull();
  });

  it('giá trị lưu trước khi có nhãn dán vẫn hợp lệ (coi như chưa chọn); nhãn dán sai mã, quá 12 cái, hoặc đặt trong lời kết bị từ chối', () => {
    const { stickers: _drop, ...old } = cfg();
    expect(parsePrivateReplyComment(old)).toEqual(cfg());
    expect(privateReplyCommentSchema.safeParse(cfg({ stickers: [{ id: 'abc', pack: '99999', name: '' }] })).success).toBe(false);
    expect(privateReplyCommentSchema.safeParse(cfg({ stickers: Array.from({ length: 13 }, (_, i) => ({ id: String(10000 + i), pack: '99999', name: '' })) })).success).toBe(false);
    expect(privateReplyCommentSchema.safeParse(cfg({ closings: ['Cảm ơn #{STICKER}'] })).success).toBe(false);
  });
});

describe('giá trị cài đặt', () => {
  it('mặc định tắt và hợp lệ; giá trị hỏng thì dùng mặc định', () => {
    expect(DEFAULT_PRIVATE_REPLY_COMMENT.enabled).toBe(false);
    expect(privateReplyCommentSchema.safeParse(DEFAULT_PRIVATE_REPLY_COMMENT).success).toBe(true);
    expect(parsePrivateReplyComment({ enabled: true })).toEqual(DEFAULT_PRIVATE_REPLY_COMMENT);
    expect(parsePrivateReplyComment(null)).toEqual(DEFAULT_PRIVATE_REPLY_COMMENT);
  });

  it('từ chối: không có mẫu câu, biến lạ, lời kết chứa #{CLOSING}, xuống dòng, quá dài, quá 10 dòng, xưng hô trống', () => {
    const bad = (over: Partial<PrivateReplyCommentValue>): string => {
      const r = privateReplyCommentSchema.safeParse(cfg(over));
      return r.success ? '' : r.error.issues[0]!.message;
    };
    expect(bad({ templates: [] })).toContain('ít nhất một mẫu câu');
    expect(bad({ templates: ['Dạ #{TEN}'] })).toContain('biến lạ');
    expect(bad({ closings: ['#{CLOSING}'] })).toContain('biến lạ');
    expect(bad({ templates: ['a\nb'] })).toContain('một dòng');
    expect(bad({ templates: ['x'.repeat(301)] })).toContain('tối đa 300');
    expect(bad({ closings: Array.from({ length: 11 }, () => 'x') })).toContain('Tối đa 10 lời kết');
    expect(bad({ male: ' ' })).toContain('Xưng hô');
    expect(bad({ female: '#{GENDER}' })).toContain('Xưng hô');
    expect(bad({})).toBe('');
  });
});
