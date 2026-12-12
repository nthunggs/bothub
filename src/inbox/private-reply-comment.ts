// "Trả lời bình luận khi nhắn riêng" (Cài đặt của từng gian): nhân viên nhắn riêng người bình luận xong thì page trả lời công khai
// ngay dưới bình luận đó theo mẫu của gian, để khách biết mở hộp thư. Hàm thuần, không đụng DB.
// - Mẫu câu: gian đặt 1–10 câu, mỗi lần chọn ngẫu nhiên một câu (bình luận giống hệt nhau lặp lại dễ bị nền tảng coi là spam).
// - Biến: #{GENDER} xưng hô theo giới tính của khách (gian tự đặt chữ cho nam, nữ, chưa rõ), #{FULL_NAME} tên khách,
//   #{PAGE_NAME} tên gian, #{CLOSING} lời kết chọn ngẫu nhiên trong danh sách lời kết của gian (lời kết cũng dùng được #{GENDER}, #{FULL_NAME}),
//   #{STICKER} kèm một nhãn dán chọn ngẫu nhiên trong danh sách nhãn dán của gian. Meta không có API đăng nhãn dán thật vào bình luận:
//   hình nhãn dán được đính vào bình luận như một ảnh (chỉ Facebook; Instagram chỉ nhận chữ nên bỏ qua nhãn dán).
// - Giới tính: nhân viên chọn lúc gửi thì theo nhân viên; không thì đoán theo tên tiếng Việt; không đoán được thì dùng chữ "chưa rõ".
import { z } from 'zod';
import { buildText, pick, type Greetings } from './text-template.js';

export type Gender = 'male' | 'female';

export const COMMENT_REPLY_VARS = ['GENDER', 'FULL_NAME', 'PAGE_NAME', 'CLOSING', 'GREETING', 'EMOJI', 'STICKER'] as const;
const CLOSING_VARS = ['GENDER', 'FULL_NAME', 'PAGE_NAME'];
export const TEMPLATE_MAX = 300;
export const CLOSING_MAX = 120;
export const PRONOUN_MAX = 20;
export const LIST_MAX = 10;
export const STICKER_MAX = 12;
const STICKER_ID = /^\d{5,20}$/;

const unknownVars = (text: string, allowed: readonly string[]): string[] =>
  [...text.matchAll(/#\{([^{}]*)\}/g)].map((m) => m[1]!).filter((v) => !allowed.includes(v));

const line = (max: number, allowed: readonly string[], what: string) =>
  z.string().trim().min(1, `${what} đang trống`).max(max, `${what} tối đa ${max} ký tự`)
    .refine((s) => !/[\r\n]/.test(s), `${what} chỉ viết trên một dòng`)
    .refine((s) => unknownVars(s, allowed).length === 0, `${what} có biến lạ, chỉ dùng: ${allowed.map((v) => `#{${v}}`).join(', ')}`);
const pronoun = z.string().trim().min(1, 'Xưng hô đang trống').max(PRONOUN_MAX, `Xưng hô tối đa ${PRONOUN_MAX} ký tự`).refine((s) => !/[#{}\r\n]/.test(s), 'Xưng hô chỉ gồm chữ thường');

export const privateReplyCommentSchema = z.object({
  /** Dấu tích của gian: tắt thì nhắn riêng không kèm trả lời bình luận */
  enabled: z.boolean(),
  templates: z.array(line(TEMPLATE_MAX, COMMENT_REPLY_VARS, 'Mẫu câu')).min(1, 'Cần ít nhất một mẫu câu').max(LIST_MAX, `Tối đa ${LIST_MAX} mẫu câu`),
  closings: z.array(line(CLOSING_MAX, CLOSING_VARS, 'Lời kết')).max(LIST_MAX, `Tối đa ${LIST_MAX} lời kết`),
  male: pronoun,
  female: pronoun,
  unknown: pronoun,
  /** Nhãn dán của kho Messenger gian đã chọn (mã nhãn dán và mã bộ; địa chỉ hình có hạn nên tra lại lúc gửi). Giá trị lưu trước khi có trường này coi như chưa chọn. */
  stickers: z.array(z.object({ id: z.string().regex(STICKER_ID), pack: z.string().regex(STICKER_ID), name: z.string().max(200).default('') }))
    .max(STICKER_MAX, `Tối đa ${STICKER_MAX} nhãn dán`).default([]),
});
export type CommentReplySticker = PrivateReplyCommentValue['stickers'][number];
export type PrivateReplyCommentValue = z.infer<typeof privateReplyCommentSchema>;

export const DEFAULT_PRIVATE_REPLY_COMMENT: PrivateReplyCommentValue = {
  enabled: false,
  templates: ['Dạ #{GENDER} kiểm tra tin nhắn giúp em nha. #{CLOSING}', 'Dạ em đã nhắn riêng, #{GENDER} xem hộp thư giúp em ạ. #{CLOSING}'],
  closings: ['Cảm ơn #{GENDER}!', 'Trân trọng!', 'Chúc #{GENDER} ngày mới tốt lành!'],
  male: 'anh',
  female: 'chị',
  unknown: 'bạn',
  stickers: [],
};

/** Giá trị đã lưu (hoặc mặc định khi chưa lưu, hỏng). */
export function parsePrivateReplyComment(v: unknown): PrivateReplyCommentValue {
  const p = privateReplyCommentSchema.safeParse(v);
  return p.success ? p.data : DEFAULT_PRIVATE_REPLY_COMMENT;
}

// ---- Đoán giới tính theo tên tiếng Việt ----
// Chỉ nhận khi khá chắc: chữ lót "Thị"/"Văn", danh xưng đứng đầu, hoặc tên gọi gần như chỉ một giới dùng. Tên dùng chung (Anh, Linh, Minh,
// Hà, An, Thanh, Ngọc, Phương…), biệt danh và tên không phải tiếng Việt thì trả null: câu trả lời dùng xưng hô "chưa rõ" của gian.
// Tên sau khi bỏ dấu. Không liệt kê tên mà bỏ dấu xong trùng tên giới kia (Dung/Dũng, Tiên/Tiến, Hoa/Hòa, Hiền/Hiển, Quyên/Quyền, Vân/Văn, Thơ/Thọ).
const FEMALE_NAMES = new Set(
  ('lan huong hong hue nga nhung trang thao thuy yen oanh loan lien ly mai my nhi nhu quynh thu tuyet uyen vy diem diep dao hanh hang huyen kieu '
    + 'ngan nguyet thom tham thoa tram trinh cuc dieu lieu luyen na sen suong tra truc vui nu').split(' '),
);
const MALE_NAMES = new Set(
  ('hung cuong manh tuan thang dat duc huy hieu hoang khoa kien long nam nghia phong phu quan quang son tai thinh toan trung truong tung viet vu '
    + 'vinh bao chien cong dai dong duy hai hao khai loc luan luc nhat phat quyet sang tan thien thuan tin tri bach bang canh chinh danh dinh doan '
    + 'giap hiep khang loi luong phuoc phuc sinh thach thai').split(' '),
);
const FEMALE_TITLES = new Set(['chi', 'co', 'ba', 'me', 'ms', 'mrs', 'miss']);
const MALE_TITLES = new Set(['anh', 'chu', 'ong', 'bo', 'mr']);

/** Bỏ dấu tiếng Việt, về chữ thường, chỉ giữ chữ cái và khoảng trắng. */
function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function guessGender(name: string | null | undefined): Gender | null {
  const words = fold(name ?? '').split(' ').filter(Boolean);
  if (!words.length) return null;
  // Chữ lót rõ giới: "Nguyễn Thị …", "Trần Văn …" (không tính khi là chữ đầu hay chữ cuối: đó là họ hoặc tên)
  const middle = words.slice(1, -1);
  if (middle.includes('thi')) return 'female';
  if (middle.includes('van')) return 'male';
  // Danh xưng đứng đầu tên hiển thị: "Chị Lan", "Mr Tuấn"
  if (words.length > 1) {
    if (FEMALE_TITLES.has(words[0]!)) return 'female';
    if (MALE_TITLES.has(words[0]!)) return 'male';
  }
  if (words.length < 2) return null; // một chữ (biệt danh): không đủ căn cứ
  const given = words[words.length - 1]!;
  return FEMALE_NAMES.has(given) ? 'female' : MALE_NAMES.has(given) ? 'male' : null;
}

export interface CommentReplyVars {
  /** Tên khách (có thể trống) */
  name: string | null;
  page: string;
  gender: Gender | null;
  /** Danh sách lời chào theo buổi và biểu tượng của gian (Mẫu chung Auto inbox); không có thì #{GREETING}, #{EMOJI} bỏ trống */
  greetings?: Greetings;
  emojis?: string[];
  now?: Date;
}

export interface RenderedCommentReply {
  text: string;
  /** Nhãn dán kèm theo (mẫu câu có #{STICKER} và gian đã chọn nhãn dán); null = chỉ có chữ */
  sticker: CommentReplySticker | null;
}

/**
 * Câu trả lời công khai cho một bình luận: chọn ngẫu nhiên một mẫu, một lời kết, một nhãn dán; thay biến, dọn khoảng trắng.
 * Giá trị của biến luôn cách chữ liền kề một dấu cách (mẫu gõ "#{FULL_NAME}xem" vẫn ra "… Hùng xem").
 * `rand` (0 ≤ x < 1) tiêm được để kiểm thử.
 */
export function renderCommentReply(cfg: PrivateReplyCommentValue, vars: CommentReplyVars, rand: () => number = Math.random): RenderedCommentReply {
  const closing = pick(cfg.closings, rand) ?? '';
  const tpl = pick(cfg.templates, rand) ?? '';
  const sticker = tpl.includes('#{STICKER}') && cfg.stickers.length ? pick(cfg.stickers, rand) ?? null : null;
  const text = buildText(tpl, { male: cfg.male, female: cfg.female, unknown: cfg.unknown, closings: cfg.closings, greetings: vars.greetings, emojis: vars.emojis, name: vars.name, page: vars.page, gender: vars.gender, now: vars.now }, rand, closing);
  return { text, sticker };
}
