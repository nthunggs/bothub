// Auto inbox theo từng bài viết: mô hình dữ liệu, Mẫu chung của gian, đọc/kiểm giá trị. Hàm đọc DB ở cuối file; phần trên là hàm thuần.
// - Bài không có bản ghi trong post_auto_inbox hoặc enabled = false: không bao giờ chạy. Bài mới luôn tắt.
// - Mẫu chung của gian nằm ở page_settings: khoá auto_inbox_shared (mẫu tin nhắn riêng, lời chào, biểu tượng), private_reply_comment (bộ mẫu trả lời
//   bình luận: mẫu, lời kết, xưng hô, nhãn dán; cũng dùng khi nhân viên nhắn riêng bằng tay), auto_like_comment (thích bình luận khi nhân viên trả lời tay),
//   comment_rule_limits (giãn cách, trần ngày).
import { z } from 'zod';
import { one, query } from '../db/index.js';
import { parsePrivateReplyComment, type PrivateReplyCommentValue } from './private-reply-comment.js';
import { DM_VARS, type Greetings, varLengths, type VarLengths } from './text-template.js';

export const SHARED_KEY = 'auto_inbox_shared';
export const MAX_DM_TEMPLATES = 10;
export const DM_TEMPLATE_MAX = 1000;
export const MAX_GREETINGS_PER_PERIOD = 5;
export const GREETING_MAX = 60;
export const MAX_EMOJIS = 20;
export const EMOJI_MAX = 16;
export const MAX_KEYWORDS = 30;
export const KEYWORD_MAX = 60;
export const MAX_REPLY_TEMPLATES = 10;
/** Trần ngày và giãn cách cho phép chỉnh ở Mẫu chung (chốt 11/12/2026) */
export const CAP_BOUNDS = { min: 50, max: 20_000 } as const;
export const GAP_BOUNDS = { min: 1, max: 30 } as const;

const dmTemplate = z.string().trim().min(1, 'Mẫu tin nhắn riêng đang trống').max(DM_TEMPLATE_MAX, `Mẫu tin nhắn riêng tối đa ${DM_TEMPLATE_MAX} ký tự`);
const periodList = (what: string) =>
  z.array(z.string().trim().min(1, `${what} đang trống`).max(GREETING_MAX, `${what} tối đa ${GREETING_MAX} ký tự`).refine((s) => !/[\r\n#{}|]/.test(s), `${what} chỉ viết chữ trên một dòng, không dùng biến`))
    .min(1, `Cần ít nhất một ${what.toLowerCase()}`).max(MAX_GREETINGS_PER_PERIOD, `Tối đa ${MAX_GREETINGS_PER_PERIOD} ${what.toLowerCase()} mỗi buổi`);

export const greetingsSchema = z.object({
  morning: periodList('Lời chào buổi sáng'),
  afternoon: periodList('Lời chào buổi chiều'),
  evening: periodList('Lời chào buổi tối'),
});
export const emojisSchema = z.array(z.string().trim().min(1, 'Biểu tượng đang trống').max(EMOJI_MAX, `Mỗi biểu tượng tối đa ${EMOJI_MAX} ký tự`).refine((s) => !/[\r\n#{}|]/.test(s), 'Biểu tượng không chứa dấu #, { }, |'))
  .max(MAX_EMOJIS, `Tối đa ${MAX_EMOJIS} biểu tượng`);
export const dmTemplatesSchema = z.array(dmTemplate).min(1, 'Cần ít nhất một mẫu tin nhắn riêng').max(MAX_DM_TEMPLATES, `Tối đa ${MAX_DM_TEMPLATES} mẫu tin nhắn riêng`);

export interface SharedTemplates {
  dm_templates: string[];
  greetings: Greetings;
  emojis: string[];
}

export const sharedSchema = z.object({ dm_templates: dmTemplatesSchema, greetings: greetingsSchema, emojis: emojisSchema });

/** Gợi ý ban đầu khi gian chưa soạn Mẫu chung (không tự dùng để gửi: bật Auto inbox cần Mẫu chung đã lưu hoặc nội dung riêng của bài). */
export const DEFAULT_SHARED: SharedTemplates = {
  dm_templates: [
    '#{GREETING} #{GENDER}! #{PAGE_NAME} đã nhận được bình luận của #{GENDER} và nhắn riêng để hỗ trợ nhanh hơn ạ. #{GENDER} nhắn lại tin này giúp #{PAGE_NAME} nhé. #{CLOSING}',
    '{Dạ|Vâng} #{GENDER} #{FULL_NAME}, #{PAGE_NAME} nhắn riêng để tư vấn cho #{GENDER} chi tiết hơn ạ. #{GENDER} cần gì cứ nhắn lại tin này nhé #{EMOJI}',
  ],
  greetings: { morning: ['Chào buổi sáng'], afternoon: ['Chào buổi chiều'], evening: ['Chào buổi tối'] },
  emojis: ['😊', '🌸', '💕'],
};

export function parseShared(v: unknown): { value: SharedTemplates; saved: boolean } {
  const p = sharedSchema.safeParse(v);
  return p.success ? { value: p.data, saved: true } : { value: DEFAULT_SHARED, saved: false };
}

/** Độ dài lớn nhất của biến theo Mẫu chung và bộ mẫu trả lời của gian (để kiểm độ dài sau khi thay biến). */
export function lengthsFor(shared: SharedTemplates, reply: PrivateReplyCommentValue): VarLengths {
  return varLengths({ male: reply.male, female: reply.female, unknown: reply.unknown, closings: reply.closings, greetings: shared.greetings, emojis: shared.emojis });
}
export const DM_ALLOWED: readonly string[] = DM_VARS;

// ---- Bản ghi theo bài ----

export interface PostAutoInbox {
  id: number;
  page_id: number;
  post_ref: string;
  enabled: boolean;
  enabled_at: string | null;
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
}

export const POST_COLS = 'id, page_id, post_ref, enabled, enabled_at, use_shared_dm, dm_templates, match_all, keywords, match_accents, once_per_customer, hide_comment, auto_like, auto_reply, reply_templates';
export const toPost = (r: PostAutoInbox): PostAutoInbox => ({ ...r, id: Number(r.id), page_id: Number(r.page_id) });

/** Bản ghi Auto inbox của một bài (null = chưa từng cấu hình, tức là tắt). */
export async function loadPostAutoInbox(pageId: number, postRef: string): Promise<PostAutoInbox | null> {
  const r = await one<PostAutoInbox>(`SELECT ${POST_COLS} FROM post_auto_inbox WHERE page_id=$1 AND post_ref=$2`, [pageId, postRef]);
  return r ? toPost(r) : null;
}

/** Mẫu chung đã lưu của gian (hoặc gợi ý mặc định, saved = false). */
export async function loadShared(pageId: number): Promise<{ value: SharedTemplates; saved: boolean }> {
  return parseShared((await one<{ value: unknown }>('SELECT value FROM page_settings WHERE page_id=$1 AND key=$2', [pageId, SHARED_KEY]))?.value);
}

/** Bộ mẫu trả lời bình luận của gian, kể cả khi ô "áp dụng khi nhân viên nhắn riêng tay" đang tắt. */
export async function loadReplySet(pageId: number): Promise<{ value: PrivateReplyCommentValue; saved: boolean }> {
  const row = await one<{ value: unknown }>("SELECT value FROM page_settings WHERE page_id=$1 AND key='private_reply_comment'", [pageId]);
  return { value: parsePrivateReplyComment(row?.value), saved: row !== null };
}

/** Giờ 00:00 ngày hôm sau theo giờ Việt Nam (UTC+7): mốc trần ngày reset, việc bị dồn được nhắn tiếp từ đây. */
export function nextVnMidnight(now: Date): Date {
  const shift = 7 * 3_600_000;
  const day = Math.floor((now.getTime() + shift) / 86_400_000) + 1;
  return new Date(day * 86_400_000 - shift);
}

/** Số bình luận đang chờ nhắn của từng bài (đã xếp hoặc đang gửi, còn trong hạn 7 ngày của Meta). */
export async function pendingByPost(pageIds: number[]): Promise<Map<string, number>> {
  const rows = await query<{ page_id: number; post_ref: string; n: number }>(
    `SELECT p.page_id, p.post_ref, count(*)::int AS n
     FROM comment_rule_actions a JOIN post_auto_inbox p ON p.id = a.auto_inbox_id
     WHERE p.page_id = ANY($1::bigint[]) AND a.status IN ('queued','running') AND a.comment_at > now() - interval '7 days'
     GROUP BY p.page_id, p.post_ref`,
    [pageIds],
  );
  return new Map(rows.map((r) => [`${Number(r.page_id)}:${r.post_ref}`, r.n]));
}
