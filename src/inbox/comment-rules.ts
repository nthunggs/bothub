// Auto inbox khi khách bình luận: khớp từ khoá tiếng Việt, giới hạn gửi của gian, và xếp việc cho worker gửi.
// Ý tưởng từ khoá + "mọi bình luận" tham khảo ChatbotX (MIT, github.com/ChatbotXIO/ChatbotX); mã viết lại, không chép.
import { one, query } from '../db/index.js';
import { normalizeVi, tokenize } from '../lib/text.js';
import { loadPostAutoInbox, type PostAutoInbox } from './auto-inbox.js';
import type { InboundMessage } from './types.js';

/** Meta chỉ cho nhắn riêng một bình luận trong 7 ngày kể từ lúc bình luận. */
export const PRIVATE_REPLY_WINDOW_MS = 7 * 86_400_000;
/** Giới hạn ký tự mỗi tin của Meta: Instagram 1000, Messenger 2000. */
export const PLATFORM_TEXT_LIMIT: Readonly<Record<string, number>> = { instagram: 1000, facebook: 2000 };
/** Lý do bỏ qua khi khách đã được nhắn riêng trên cùng bài viết (Auto inbox bật "mỗi khách một lần mỗi bài"); bình luận vẫn để bot xử lý như thường. */
export const REPEAT_ON_POST = 'da_nhan_tren_bai';

/** Giới hạn theo gian: giãn tối thiểu giữa hai lần chạy (giây) và số lần chạy tối đa mỗi ngày (giờ Việt Nam). */
export interface CommentRuleLimits {
  gap_seconds: number;
  daily_cap: number;
}
/** Mặc định (chốt 11/12/2026): giãn 1 giây, trần 5.000 lượt mỗi ngày. Màn Mẫu chung cho chỉnh giãn 1–30 giây, trần 50–20.000. */
export const DEFAULT_LIMITS: CommentRuleLimits = { gap_seconds: 1, daily_cap: 5000 };
export const LIMITS_KEY = 'comment_rule_limits';

export function parseLimits(v: unknown): CommentRuleLimits {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const int = (x: unknown, lo: number, hi: number, d: number): number => (typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi ? x : d);
  // Đọc rộng hơn mức cho chỉnh (giãn tới 60 giây, trần từ 1) để giá trị màn cũ đã lưu không bị đổi về mặc định
  return { gap_seconds: int(o.gap_seconds, 1, 60, DEFAULT_LIMITS.gap_seconds), daily_cap: int(o.daily_cap, 1, 20_000, DEFAULT_LIMITS.daily_cap) };
}

/** Tách từ giữ dấu (chữ thường, NFC) cho chế độ "khớp đúng dấu". */
const tokenizeExact = (s: string): string[] => s.normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Từ khoá có trong bình luận không: so nguyên từ (một từ hay cụm nhiều từ liền nhau), không phân biệt hoa thường.
 * Mặc định không phân biệt dấu ("giá" khớp "gia sao shop", và cả "giả", "già"); exactAccents = true thì phải đúng dấu.
 * Không khớp một phần từ ("giáp", "giaa"). Từ khoá rỗng không bao giờ khớp.
 */
export function keywordMatches(text: string, keyword: string, exactAccents = false): boolean {
  const split = exactAccents ? tokenizeExact : tokenize;
  const kw = split(keyword);
  if (!kw.length) return false;
  const words = split(text);
  for (let i = 0; i + kw.length <= words.length; i++) {
    if (kw.every((w, j) => words[i + j] === w)) return true;
  }
  return false;
}

/** Bình luận có thuộc phạm vi gửi của bài (Auto inbox) không: mọi bình luận, hoặc chứa từ khoá. */
export function autoInboxMatches(p: Pick<PostAutoInbox, 'match_all' | 'keywords' | 'match_accents'>, text: string): boolean {
  return p.match_all || p.keywords.some((k) => keywordMatches(text, k, p.match_accents));
}

/** Chuẩn hoá từ khoá để lưu: bỏ khoảng trắng thừa, bỏ trùng theo bản không dấu. */
export function cleanKeywords(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const k = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
    const key = normalizeVi(k);
    if (!k || !tokenize(k).length || seen.has(key)) continue;
    seen.add(key);
    out.push(k);
  }
  return out;
}

// ---- Xếp việc (worker gọi khi có bình luận mới) ----

/**
 * queued = đã xếp nhắn riêng (bot AI không trả lời thêm); already = bình luận này đã có việc (Meta gửi lại webhook);
 * repeat = thuộc Auto inbox nhưng khách đã được nhắn trên bài này (đã ghi 'bỏ qua'), bot xử lý bình luận như thường; none = không thuộc Auto inbox nào.
 */
export type EnqueueResult = { status: 'queued'; rule: { id: number | null; name: string } } | { status: 'already' } | { status: 'repeat' } | { status: 'none' };

/**
 * Bình luận khách mới trên gian Facebook/Instagram: ghi một việc cho worker gửi (mỗi bình luận tối đa một việc).
 * Chỉ bài có bản ghi Auto inbox đang bật mới chạy; bài không có bản ghi, bản ghi đang tắt, bình luận có trước lúc bật,
 * hay bình luận không chứa từ khoá của bài thì không làm gì.
 * "Mỗi khách một lần mỗi bài" mà khách đã có việc (chờ, đang gửi, đã gửi) trên bài này: ghi 'bỏ qua' lý do da_nhan_tren_bai,
 * không nhắn, không trả lời công khai, và trả 'repeat' để bot xử lý bình luận như khi chưa có Auto inbox. Bình luận quá 7 ngày thì không xếp.
 */
export async function enqueueCommentRule(pageId: number, conversationId: number, m: InboundMessage, now: Date): Promise<EnqueueResult> {
  if (m.channel !== 'meta' || m.source !== 'comment' || m.sender !== 'customer' || !m.customerId) return { status: 'none' };
  if (m.platform !== 'facebook' && m.platform !== 'instagram') return { status: 'none' };
  if (now.getTime() - new Date(m.at).getTime() > PRIVATE_REPLY_WINDOW_MS) return { status: 'none' };
  const prior = await one<{ error: string | null }>('SELECT error FROM comment_rule_actions WHERE page_id=$1 AND comment_id=$2', [pageId, m.messageId]);
  // Lần xử lý lại cùng bình luận (lỗi giữa chừng): giữ đúng kết quả lần trước
  if (prior) return prior.error === REPEAT_ON_POST ? { status: 'repeat' } : { status: 'already' };
  const postId = typeof m.meta.post_id === 'string' ? m.meta.post_id : null;
  const auto = postId ? await loadPostAutoInbox(pageId, postId) : null;
  if (!auto) return { status: 'none' };
  // Giờ bình luận của Meta chỉ chính xác tới giây: dung sai 2 giây để bình luận ngay sau lúc bật không bị coi là cũ
  if (!auto.enabled || !auto.enabled_at || new Date(m.at).getTime() < new Date(auto.enabled_at).getTime() - 2000) return { status: 'none' };
  if (!autoInboxMatches(auto, m.text)) return { status: 'none' };
  const repeat = auto.once_per_customer && postId !== null && (await one(
    "SELECT 1 FROM comment_rule_actions WHERE page_id=$1 AND customer_id=$2 AND post_id=$3 AND status IN ('queued','running','sent') LIMIT 1",
    [pageId, m.customerId, postId],
  )) !== null;
  const threadId = m.conversationId.startsWith('c:') ? m.conversationId.slice(2) : null;
  const row = await one<{ id: number }>(
    `INSERT INTO comment_rule_actions (page_id, rule_id, auto_inbox_id, conversation_id, comment_id, comment_at, thread_id, customer_id, post_id, customer_name, status, error, finished_at)
     VALUES ($1,NULL,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $10::boolean THEN 'skipped' ELSE 'queued' END, CASE WHEN $10::boolean THEN $11 END, CASE WHEN $10::boolean THEN now() END)
     ON CONFLICT (page_id, comment_id) DO NOTHING RETURNING id`,
    [pageId, auto.id, conversationId, m.messageId, m.at, threadId, m.customerId, postId, m.customerName, repeat, REPEAT_ON_POST],
  );
  if (!row) return { status: 'already' };
  return repeat ? { status: 'repeat' } : { status: 'queued', rule: { id: null, name: 'Auto inbox' } };
}
