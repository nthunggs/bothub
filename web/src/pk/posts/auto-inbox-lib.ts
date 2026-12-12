// Phần thuần của Auto inbox ở màn Bài viết: kiểu dữ liệu khớp src/server/api/pk/auto-inbox.ts, chèn biến, chỉ chỗ sai từ lời máy chủ, chữ nhật ký.
// Không phụ thuộc React.
import type { CommentReplySticker } from '../settings/types';

export interface AutoImage {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
}

export interface Greetings {
  morning: string[];
  afternoon: string[];
  evening: string[];
}

export interface ReplySet {
  enabled: boolean;
  templates: string[];
  closings: string[];
  male: string;
  female: string;
  unknown: string;
  stickers: CommentReplySticker[];
}

export interface LogRow {
  id: number;
  post_ref: string | null;
  customer_name: string | null;
  status: 'queued' | 'running' | 'sent' | 'failed' | 'skipped';
  private_status: string | null;
  public_status: string | null;
  hide_status: string | null;
  like_status: string | null;
  error: string | null;
  comment_at: string;
  created_at: string;
  finished_at: string | null;
  deferred_at: string | null;
}

export interface Limits {
  gap_seconds: number;
  daily_cap: number;
}

export interface AutoOverview {
  supported: boolean;
  platform: string;
  can_edit: boolean;
  can_like: boolean;
  shared: { dm_templates: string[]; greetings: Greetings; emojis: string[]; saved: boolean; image: AutoImage | null };
  reply: ReplySet & { saved: boolean };
  auto_like_comment: boolean;
  limits: Limits;
  bounds: { daily_cap: { min: number; max: number }; gap_seconds: { min: number; max: number } };
  counts: { enabled_posts: number; pending: number };
  recent: LogRow[];
  text_limit: number;
}

export interface PostAuto {
  exists: boolean;
  enabled: boolean;
  use_shared_dm: boolean;
  dm_templates: string[];
  match_all: boolean;
  keywords: string[];
  match_accents: boolean;
  once_per_customer: boolean;
  hide_comment: boolean;
  auto_like: boolean;
  auto_reply: boolean;
  reply_templates: string[];
  image: AutoImage | null;
  pending: number;
  can_edit: boolean;
}

export const DM_LIMITS = { items: 10, length: 1000 } as const;
export const REPLY_LIMITS = { items: 10, length: 300 } as const;
export const CLOSING_LIMITS = { items: 10, length: 120 } as const;
export const GREETING_LIMITS = { items: 5, length: 60 } as const;
export const EMOJI_LIMITS = { items: 20, length: 16 } as const;
export const PRONOUN_MAX = 20;
export const STICKER_MAX = 12;
export const MAX_KEYWORDS = 30;
export const KEYWORD_MAX = 60;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Meta chỉ cho một tin mỗi bình luận; ảnh đi dưới dạng thẻ nên chữ chỉ đi cùng ảnh khi cả câu không quá số này. */
export const CARD_TEXT_MAX = 160;

export interface VarChip {
  token: string;
  label: string;
}

const NAME_VARS: VarChip[] = [
  { token: '#{GENDER}', label: 'Xưng hô' },
  { token: '#{FULL_NAME}', label: 'Tên khách' },
  { token: '#{PAGE_NAME}', label: 'Tên gian' },
];
const MORE_VARS: VarChip[] = [
  { token: '#{CLOSING}', label: 'Lời kết' },
  { token: '#{GREETING}', label: 'Lời chào' },
  { token: '#{EMOJI}', label: 'Biểu tượng' },
];
/** Nhóm chữ xoay vòng: mỗi lần gửi chọn ngẫu nhiên một phương án. */
export const ROTATION_CHIP: VarChip = { token: '{Dạ|Vâng}', label: 'Xoay vòng' };

export const DM_VARS: VarChip[] = [...NAME_VARS, ...MORE_VARS, ROTATION_CHIP];
export const REPLY_VARS: VarChip[] = [...NAME_VARS, ...MORE_VARS, { token: '#{STICKER}', label: 'Nhãn dán' }, ROTATION_CHIP];
export const CLOSING_VARS: VarChip[] = NAME_VARS;

/** Chèn biến vào chữ tại vị trí con trỏ [a, b); biến dính giữa chữ thì tự cách ra hai bên. Cắt theo giới hạn ký tự. */
export function insertToken(text: string, token: string, a: number, b: number, max: number): string {
  const head = text.slice(0, a);
  const tail = text.slice(b);
  const spaced = `${/[\p{L}\p{N}}]$/u.test(head) ? ' ' : ''}${token}${/^[\p{L}\p{N}#{]/u.test(tail) ? ' ' : ''}`;
  return (head + spaced + tail).slice(0, max);
}

export type SlotKey = 'dm' | 'reply' | 'post_reply' | 'closing' | 'greeting' | 'emoji' | 'pronoun' | 'limits' | 'keywords' | 'image';
export interface ErrorSlot {
  slot: SlotKey | null;
  /** Vị trí dòng sai trong danh sách (0 là dòng đầu); null khi lỗi chung của danh sách */
  index: number | null;
  text: string;
}

const PATH_TAIL = /\s\(([A-Za-z_]+(?:\.[A-Za-z0-9_]+)*)\)\s*$/;
const index = (s: string | undefined): number | null => (s !== undefined && /^\d+$/.test(s) ? Number(s) : null);

/**
 * Chỉ ra ô sai từ lời máy chủ trả về khi lưu hoặc xem trước. Máy chủ nêu chỗ sai bằng đuôi "(đường.dẫn)" của lỗi nhập liệu
 * hoặc bằng nhãn đầu câu ("Mẫu tin nhắn riêng 2: …"); đuôi đường dẫn được bỏ khỏi chữ hiện cho người dùng.
 */
export function locateError(raw: string): ErrorSlot {
  const m = PATH_TAIL.exec(raw);
  const text = m ? raw.slice(0, m.index) : raw;
  const parts = (m?.[1] ?? '').split('.');
  const hit = (slot: SlotKey, i: number | null = null): ErrorSlot => ({ slot, index: i, text });
  switch (parts[0]) {
    case 'dm_templates': return hit('dm', index(parts[1]));
    case 'reply_templates': return hit('post_reply', index(parts[1]));
    case 'keywords': return hit('keywords', index(parts[1]));
    case 'greetings': return hit('greeting');
    case 'emojis': return hit('emoji', index(parts[1]));
    case 'limits': return hit('limits');
    case 'reply':
      if (parts[1] === 'templates') return hit('reply', index(parts[2]));
      if (parts[1] === 'closings') return hit('closing', index(parts[2]));
      if (parts[1] === 'male' || parts[1] === 'female' || parts[1] === 'unknown') return hit('pronoun');
      break;
    default:
  }
  const label = /^(Mẫu tin nhắn riêng|Mẫu trả lời bình luận|Lời kết) (\d+)\b/.exec(text);
  if (label) {
    const i = Number(label[2]) - 1;
    return hit(label[1] === 'Mẫu tin nhắn riêng' ? 'dm' : label[1] === 'Lời kết' ? 'closing' : 'reply', i);
  }
  if (/từ khoá/i.test(text)) return hit('keywords');
  if (/giãn cách|trần mỗi ngày/i.test(text)) return hit('limits');
  if (/lời chào/i.test(text)) return hit('greeting');
  if (/biểu tượng/i.test(text)) return hit('emoji');
  if (/xưng hô/i.test(text)) return hit('pronoun');
  if (/ảnh/i.test(text)) return hit('image');
  return { slot: null, index: null, text };
}

/** Bỏ dòng trống và khoảng trắng hai đầu, giống cách máy chủ chuẩn hoá trước khi kiểm. */
export const cleanLines = (list: string[]): string[] => list.map((t) => t.trim()).filter(Boolean);

const STATUS_TEXT: Record<LogRow['status'], string> = { queued: 'Đang chờ', running: 'Đang gửi', sent: 'Đã nhắn', failed: 'Lỗi', skipped: 'Bỏ qua' };
export const logStatusText = (s: LogRow['status']): string => STATUS_TEXT[s] ?? s;

/** Lý do hiện cạnh một lần chạy: mã nội bộ đổi thành lời thường, lời máy chủ giữ nguyên. */
export function logReason(r: Pick<LogRow, 'error' | 'status' | 'deferred_at'>): string {
  if (r.error === 'da_nhan_tren_bai') return 'Khách đã được nhắn riêng trên bài này';
  if (r.error) return r.error;
  if (r.status === 'queued' && r.deferred_at) return 'Chờ nhắn từ 00:00 hôm sau';
  return '';
}

/** Việc phụ của một lần chạy: thích, trả lời công khai, ẩn; chỉ liệt kê việc đã chạy hoặc đã lỗi. */
export function logExtras(r: Pick<LogRow, 'like_status' | 'public_status' | 'hide_status'>): string[] {
  const one = (name: string, s: string | null): string | null => (s === 'sent' ? `${name} xong` : s === 'failed' ? `${name} lỗi` : null);
  return [one('Thích', r.like_status), one('Trả lời', r.public_status), one('Ẩn', r.hide_status)].filter((x): x is string => x !== null);
}

/** Số tin tối đa mỗi giờ với một giãn cách (giây) cho trước. */
export const perHour = (gapSeconds: number): number => (gapSeconds > 0 ? Math.floor(3600 / gapSeconds) : 0);

/** Thêm dấu chấm phân cách hàng nghìn kiểu Việt Nam. */
export const fmtInt = (n: number): string => n.toLocaleString('vi-VN');

// ---- Độ dài lớn nhất của câu sau khi thay biến (khớp worstCaseLength, varLengths ở src/inbox/text-template.ts) ----
const NAME_MAX = 60;
const PAGE_NAME_MAX = 80;
const GROUP = /\{([^{}]*\|[^{}]*)\}/g;
const VAR_RE = /#\{(GENDER|FULL_NAME|PAGE_NAME|CLOSING|GREETING|EMOJI|STICKER)\}/g;
const protectVars = (s: string): string => s.replace(/#\{([^{}]*)\}/g, (_, n: string) => `\u0005${n}\u0006`);
const restoreVars = (s: string): string => s.replace(/\u0005([^\u0005\u0006]*)\u0006/g, (_, n: string) => `#{${n}}`);

export interface VarLengths {
  gender: number;
  closing: number;
  greeting: number;
  emoji: number;
}

/** Độ dài lớn nhất của câu sau khi thay biến: nhánh dài nhất của nhóm xoay vòng, tên khách 60, tên gian 80, biến dài nhất trong danh sách. */
export function worstCaseLength(tpl: string, v: VarLengths): number {
  const expandVars = (s: string): number =>
    s.replace(VAR_RE, (_, k: string) => 'x'.repeat((({ GENDER: v.gender, FULL_NAME: NAME_MAX, PAGE_NAME: PAGE_NAME_MAX, CLOSING: v.closing, GREETING: v.greeting, EMOJI: v.emoji, STICKER: -2 } as Record<string, number>)[k] ?? 0) + 2)).length;
  const withGroups = restoreVars(protectVars(tpl).replace(GROUP, (_, body: string) => 'x'.repeat(Math.max(0, ...body.split('|').map((o) => expandVars(restoreVars(o.trim())))))));
  return expandVars(withGroups);
}

const maxLen = (xs: string[]): number => xs.reduce((m, s) => Math.max(m, s.length), 0);

/** Độ dài lớn nhất của từng biến theo danh sách đang soạn (xưng hô, lời kết đã thay biến tên, lời chào, biểu tượng). */
export function varLengths(c: { male: string; female: string; unknown: string; closings: string[]; greetings: Greetings; emojis: string[] }): VarLengths {
  const pronoun = maxLen([c.male.trim(), c.female.trim(), c.unknown.trim()]);
  return {
    gender: pronoun,
    closing: Math.max(0, ...cleanLines(c.closings).map((x) => worstCaseLength(x, { gender: pronoun, closing: 0, greeting: 0, emoji: 0 }))),
    greeting: maxLen([...c.greetings.morning, ...c.greetings.afternoon, ...c.greetings.evening].map((x) => x.trim())),
    emoji: maxLen(c.emojis.map((x) => x.trim())),
  };
}

/** Số ký tự vượt giới hạn của mẫu dài nhất; 0 nếu không mẫu nào vượt. */
export function overBy(templates: string[], v: VarLengths, limit: number): number {
  return Math.max(0, ...cleanLines(templates).map((t) => worstCaseLength(t, v) - limit));
}

// ---- Xem trước dạng bong bóng chat và các dòng tóm tắt ở hộp của bài ----
export interface PreviewSamples {
  male: string[];
  female: string[];
}
export interface Bubble {
  who: 'male' | 'female';
  text: string;
}

/** Xếp xen kẽ khách nam, khách nữ (nam trước) và lấy tối đa `max` câu để vẽ bong bóng. */
export function pickBubbles(s: PreviewSamples, max: number): Bubble[] {
  const out: Bubble[] = [];
  for (let i = 0; out.length < max && (i < s.male.length || i < s.female.length); i += 1) {
    const m = s.male[i];
    const f = s.female[i];
    if (m !== undefined && out.length < max) out.push({ who: 'male', text: m });
    if (f !== undefined && out.length < max) out.push({ who: 'female', text: f });
  }
  return out;
}

/** Dòng nhỏ dưới nhánh "Mẫu chung": khách nhận một trong N mẫu. */
export function sharedSummary(count: number): string {
  return count <= 1 ? 'Khách sẽ nhận mẫu này' : `Khách sẽ nhận một trong ${count} mẫu, chọn ngẫu nhiên`;
}

/** Chữ nhạt cạnh ô "Trả lời bình luận": ngẫu nhiên cả bộ mẫu của gian hoặc số mẫu đã chọn riêng cho bài. */
export function replySummary(picked: number, total: number): string {
  return picked > 0 ? `${picked} mẫu đã chọn` : `ngẫu nhiên trong ${total} mẫu`;
}

/** Số mẫu trả lời đã chọn còn nằm trong danh sách để chọn (mẫu đã chọn từ trước mà bộ mẫu không còn vẫn tính). */
export const pickedCount = (picked: string[], options: string[]): number => picked.filter((p) => options.includes(p)).length;

/** Chữ ở chân hộp: "Nhật ký của bài" kèm số bình luận đang chờ nếu có. */
export function logLabel(pending: number, open = false): string {
  const head = open ? 'Ẩn nhật ký' : 'Nhật ký của bài';
  return pending > 0 ? `${head} · ${fmtInt(pending)} đang chờ` : head;
}

/** Dòng đầu nội dung bài: gộp khoảng trắng; trống thì dùng mã bài. */
export function postHeadline(message: string | undefined, isVideo: boolean, postRef: string): string {
  const t = (message ?? '').trim().replace(/\s+/g, ' ');
  return t || `${isVideo ? 'Video' : 'Bài viết'} ${postRef}`;
}

/** Đổi bài chọn mẫu: bật/tắt một mẫu trong danh sách đã chọn, giữ thứ tự theo bộ mẫu. */
export function togglePick(picked: string[], options: string[], value: string, on: boolean): string[] {
  const set = new Set(on ? [...picked, value] : picked.filter((p) => p !== value));
  return [...options, ...picked.filter((p) => !options.includes(p))].filter((o) => set.has(o));
}
