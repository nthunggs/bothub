// Bộ dựng câu dùng chung cho tin nhắn riêng và trả lời bình luận tự động. Hàm thuần, không đụng DB.
// - Biến #{GENDER} (xưng hô), #{FULL_NAME}, #{PAGE_NAME}, #{CLOSING} (lời kết), #{GREETING} (lời chào theo giờ Việt Nam), #{EMOJI}, #{STICKER} (chỉ trả lời bình luận).
// - Nhóm chữ xoay vòng {a|b|c}: mỗi lần dựng chọn ngẫu nhiên một phương án; trong phương án được dùng biến.
// - Giá trị của biến luôn cách chữ liền kề một dấu cách; viết hoa chữ đầu câu.
// - Kiểm lúc lưu: biến lạ, biến kiểu cũ {ten}/{gian}, ngoặc nhọn sai, độ dài lớn nhất sau khi thay biến, cụm cấm, giá tiền.
import { findBanned } from '../worker/guardrails.js';

export const TEXT_VARS = ['GENDER', 'FULL_NAME', 'PAGE_NAME', 'CLOSING', 'GREETING', 'EMOJI', 'STICKER'] as const;
export type TextVar = (typeof TEXT_VARS)[number];
/** Biến dùng được trong tin nhắn riêng: không có nhãn dán (Messenger không nhận nhãn dán trong tin trả lời bình luận). */
export const DM_VARS: readonly TextVar[] = ['GENDER', 'FULL_NAME', 'PAGE_NAME', 'CLOSING', 'GREETING', 'EMOJI'];
/** Biến dùng được trong lời kết (lời kết không lồng lời kết, lời chào hay nhãn dán). */
export const CLOSING_TEXT_VARS: readonly TextVar[] = ['GENDER', 'FULL_NAME', 'PAGE_NAME'];

export const NAME_MAX = 60;
export const PAGE_NAME_MAX = 80;

export type Period = 'morning' | 'afternoon' | 'evening';
export interface Greetings {
  morning: string[];
  afternoon: string[];
  evening: string[];
}

/** Buổi trong ngày theo giờ Việt Nam (UTC+7, không đổi giờ mùa hè): 5–11 giờ sáng, 12–17 giờ chiều, còn lại tối. */
export function periodOf(now: Date): Period {
  const hour = (now.getUTCHours() + 7) % 24;
  return hour >= 5 && hour < 12 ? 'morning' : hour >= 12 && hour < 18 ? 'afternoon' : 'evening';
}

export const pick = <T>(list: readonly T[], rand: () => number): T | undefined => list[Math.min(list.length - 1, Math.floor(rand() * list.length))];

/** Số ngẫu nhiên [0,1) lặp lại được từ một chuỗi (cùng bình luận thì cùng câu khi gửi lại; khác bình luận thì khác). */
export function seededRandom(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = (Math.imul(h ^ (h >>> 16), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- Bảo vệ biến khi xử lý nhóm chữ ----
const V_OPEN = '\u0005';
const V_CLOSE = '\u0006';
const protectVars = (s: string): string => s.replace(/#\{([^{}]*)\}/g, (_, n: string) => `${V_OPEN}${n}${V_CLOSE}`);
const restoreVars = (s: string): string => s.replace(/\u0005([^\u0005\u0006]*)\u0006/g, (_, n: string) => `#{${n}}`);
const GROUP = /\{([^{}]*\|[^{}]*)\}/g;

/** Chọn một phương án cho mỗi nhóm {a|b|c}. Chữ trong ngoặc không có dấu | giữ nguyên. */
export function resolveGroups(tpl: string, rand: () => number): string {
  if (!tpl.includes('|')) return tpl;
  return restoreVars(protectVars(tpl).replace(GROUP, (_, body: string) => pick(body.split('|').map((o) => o.trim()), rand) ?? ''));
}

/** Viết hoa chữ đầu câu: đầu tin và sau dấu chấm, chấm than, chấm hỏi (xưng hô "anh" đứng đầu câu thành "Anh"). */
export const capitalize = (s: string): string => s.replace(/(^|[.!?]\s+)(\p{Ll})/gu, (_, pre: string, ch: string) => pre + ch.toLocaleUpperCase('vi-VN'));

export type VarValues = Partial<Record<TextVar, string>>;
const VAR_RE = /#\{(GENDER|FULL_NAME|PAGE_NAME|CLOSING|GREETING|EMOJI|STICKER)\}/g;

/**
 * Thay biến. Giá trị được kẹp giữa hai dấu mốc để biết chỗ nào dính liền chữ khác rồi chèn dấu cách; hàm thay thế (không phải chuỗi)
 * để tên có "$&", "$1"… không bị hiểu là mẫu thay của String.replace. Biến không có giá trị (hoặc rỗng) thì bỏ.
 */
export function fillVars(tpl: string, values: VarValues): string {
  return tpl
    .replace(VAR_RE, (_, k: string) => {
      const value = values[k as TextVar] ?? '';
      return value ? `\u0001${value}\u0002` : '';
    })
    .replace(/([\p{L}\p{N}\u0002.,!?;:])\u0001/gu, '$1 \u0001')
    .replace(/\u0002([\p{L}\p{N}])/gu, '\u0002 $1')
    .replace(/[\u0001\u0002]/g, '');
}

export const tidy = (s: string): string => s.replace(/[ \t]{2,}/g, ' ').replace(/ ([,.!?])/g, '$1').trim();

/** Mọi thứ cần để dựng một câu. Danh sách rỗng thì biến tương ứng bỏ trống. */
export interface TextContext {
  male: string;
  female: string;
  unknown: string;
  closings: string[];
  greetings?: Greetings;
  emojis?: string[];
  /** Tên khách (có thể trống) */
  name: string | null;
  page: string;
  gender: 'male' | 'female' | null;
  now?: Date;
}

const clean = (v: string): string => v.replace(/[\u0001\u0002\u0005\u0006]/g, '').trim();

/**
 * Dựng câu từ một mẫu: nhóm xoay vòng, lời kết ngẫu nhiên, lời chào theo giờ, biểu tượng ngẫu nhiên, thay biến, dọn khoảng trắng.
 * `sticker` (id nhãn dán trong mẫu) được bỏ khỏi chữ; nơi gọi tự chọn nhãn dán. `rand` (0 ≤ x < 1) tiêm được để kiểm thử.
 * Thứ tự gọi `rand`: lời kết trước, nhóm xoay vòng, lời chào, biểu tượng; chỉ gọi khi mẫu thực sự dùng.
 */
export function buildText(tpl: string, ctx: TextContext, rand: () => number, closingTpl?: string): string {
  const who = ctx.gender === 'male' ? ctx.male : ctx.gender === 'female' ? ctx.female : ctx.unknown;
  const base: VarValues = { GENDER: who, FULL_NAME: clean(ctx.name ?? '').slice(0, NAME_MAX), PAGE_NAME: clean(ctx.page).slice(0, PAGE_NAME_MAX) };
  const closing = closingTpl !== undefined ? closingTpl : pick(ctx.closings, rand) ?? '';
  const closingText = tidy(fillVars(resolveGroups(closing, rand), base));
  const body = resolveGroups(tpl, rand);
  const greeting = body.includes('#{GREETING}') && ctx.greetings ? pick(ctx.greetings[periodOf(ctx.now ?? new Date())], rand) ?? '' : '';
  const emoji = body.includes('#{EMOJI}') && ctx.emojis ? pick(ctx.emojis, rand) ?? '' : '';
  return capitalize(tidy(fillVars(body, { ...base, CLOSING: closingText, GREETING: greeting, EMOJI: emoji })));
}

// ---- Kiểm lúc lưu ----

/** Độ dài lớn nhất của từng biến khi thay vào câu (để kiểm giới hạn ký tự của nền tảng lúc lưu). */
export interface VarLengths {
  gender: number;
  closing: number;
  greeting: number;
  emoji: number;
}

const maxLen = (xs: string[]): number => xs.reduce((m, s) => Math.max(m, s.length), 0);

/** Số ký tự lớn nhất của một lời kết sau khi thay biến (xưng hô dài nhất, tên 60, gian 80). */
function closingWorst(closing: string, pronoun: number): number {
  return worstCaseLength(closing, { gender: pronoun, closing: 0, greeting: 0, emoji: 0 });
}

export function varLengths(c: { male: string; female: string; unknown: string; closings: string[]; greetings?: Greetings; emojis?: string[] }): VarLengths {
  const pronoun = maxLen([c.male, c.female, c.unknown]);
  return {
    gender: pronoun,
    closing: Math.max(0, ...c.closings.map((x) => closingWorst(x, pronoun))),
    greeting: c.greetings ? maxLen([...c.greetings.morning, ...c.greetings.afternoon, ...c.greetings.evening]) : 0,
    emoji: c.emojis ? maxLen(c.emojis) : 0,
  };
}

/** Độ dài lớn nhất của câu sau khi thay biến (phương án dài nhất của mỗi nhóm xoay vòng, tên và gian dài nhất cho phép). */
export function worstCaseLength(tpl: string, v: VarLengths): number {
  const expandVars = (s: string): number =>
    // Mỗi biến cộng thêm 2: chỗ chèn dấu cách giữa giá trị biến và chữ liền kề
    s.replace(VAR_RE, (_, k: string) => 'x'.repeat((({ GENDER: v.gender, FULL_NAME: NAME_MAX, PAGE_NAME: PAGE_NAME_MAX, CLOSING: v.closing, GREETING: v.greeting, EMOJI: v.emoji, STICKER: -2 } as Record<string, number>)[k] ?? 0) + 2)).length;
  const withGroups = restoreVars(protectVars(tpl).replace(GROUP, (_, body: string) => 'x'.repeat(Math.max(0, ...body.split('|').map((o) => expandVars(restoreVars(o.trim())))))));
  return expandVars(withGroups);
}

/** Lỗi cú pháp của mẫu (null = đạt): biến lạ, biến kiểu cũ, ngoặc nhọn sai, phương án trống. */
export function syntaxProblem(label: string, tpl: string, allowed: readonly string[]): string | null {
  const vars = [...tpl.matchAll(/#\{([^{}]*)\}/g)].map((m) => m[1]!);
  const unknown = vars.find((v) => !allowed.includes(v));
  if (unknown !== undefined) {
    return `${label} có biến lạ #{${unknown}}, chỉ dùng: ${allowed.map((v) => `#{${v}}`).join(', ')}`;
  }
  const rest = protectVars(tpl);
  for (const m of rest.matchAll(/\{([^{}]*)\}/g)) {
    const body = m[1]!;
    if (!body.includes('|')) {
      return body === 'ten' || body === 'gian'
        ? `${label} dùng biến kiểu cũ {${body}}, nay dùng ${body === 'ten' ? '#{FULL_NAME}' : '#{PAGE_NAME}'}`
        : `${label} có {${body}} không phải biến hay nhóm chữ xoay vòng. Nhóm chữ viết dạng {chữ một|chữ hai}, biến viết dạng #{TÊN_BIẾN}`;
    }
    if (body.split('|').some((o) => !o.trim())) return `${label} có nhóm chữ xoay vòng {${body}} với phương án trống`;
  }
  if (/[{}]/.test(rest.replace(GROUP, ''))) return `${label} có ngoặc nhọn { } không khớp (nhóm chữ xoay vòng không lồng nhau)`;
  return null;
}

export interface TemplateCheck {
  allowed: readonly string[];
  lengths: VarLengths;
  /** Giới hạn ký tự của nền tảng (Instagram 1000, Messenger 2000); bỏ trống thì không kiểm */
  limit?: number;
  kbBanned?: string[];
}

/**
 * Lỗi của một mẫu khi lưu (null = đạt): cú pháp, độ dài lớn nhất, cụm cấm quảng cáo.
 * Giá tiền được phép: mẫu do nhân viên tự soạn cho bài viết (thường là bài khuyến mãi có giá), không phải câu AI tự sinh nên không qua lưới kiểm giá.
 */
export function templateProblem(label: string, tpl: string, c: TemplateCheck): string | null {
  const syntax = syntaxProblem(label, tpl, c.allowed);
  if (syntax) return syntax;
  if (c.limit !== undefined) {
    const n = worstCaseLength(tpl, c.lengths);
    if (n > c.limit) return `${label} có thể dài tới ${n.toLocaleString('vi-VN')} ký tự khi thay biến (tối đa ${c.limit.toLocaleString('vi-VN')}), rút ngắn lại`;
  }
  const flat = tpl.replace(/[{}|]/g, ' ');
  const banned = findBanned(flat, c.kbBanned ?? []);
  if (banned.length) return `${label} có cụm cấm: ${banned.map((b) => `"${b}"`).join(', ')}`;
  return null;
}
