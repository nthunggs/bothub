// Ẩn và hiện lại bình luận Facebook, Instagram (và câu trả lời cấp 1 trên Threads, chỉ nhân viên bấm) do botHub làm: tự động khi bình luận mới về (theo Cài đặt chung của gian hoặc cấu hình riêng
// của bài ở mục Bài viết), hiện lại đúng hạn, và ẩn/hiện hàng loạt theo bài. Một bình luận đang ẩn có đúng một dòng trong comment_hides;
// hiện lại thì xoá dòng. Không ghi nội dung bình luận ra log.
import { metaHideComment, metaUnhideComment, type CommentActionResult } from '../channels/meta/comment-actions.js';
import { credentialFor } from '../channels/meta/send.js';
import { threadsSetHidden } from '../channels/threads/actions.js';
import { env } from '../config.js';
import { one, query } from '../db/index.js';
import { extractPhones } from '../server/pk-posts/phone.js';
import { REPEAT_WINDOW_MS, isRepeatEligible, repeatKey, spamReason } from './comment-classify.js';

export type HideMode = 'off' | 'with_phone' | 'without_phone' | 'all';
export type PostHideMode = 'none' | 'all' | 'phone';
export type HideReason = 'auto' | 'post' | 'rule' | 'bulk' | 'manual' | 'spam';

const DAY_MS = 86_400_000;
/** Cài đặt "bình luận đã ẩn sẽ hiển thị lại sau": số mili giây, null = không hiện lại. */
export const UNHIDE_AFTER_MS: Record<string, number | null> = { never: null, '1d': DAY_MS, '3d': 3 * DAY_MS, '7d': 7 * DAY_MS };
/** Hiện lại lỗi thì thử lại sau chừng này; quá số lần thì thôi (bình luận vẫn ẩn, Quản trị hiện tay ở Công cụ). */
export const UNHIDE_RETRY_MS = 6 * 3_600_000;
export const UNHIDE_MAX_ATTEMPTS = 3;

/**
 * Chế độ ẩn áp cho một bình luận và nguồn của nó. Bài đã cấu hình ẩn ở mục Bài viết thì theo bài; bài chưa cấu hình ('none')
 * thì theo Cài đặt chung của gian.
 */
export function hideDecision(pageMode: unknown, postMode: PostHideMode | null | undefined): { mode: HideMode; reason: 'auto' | 'post' } {
  if (postMode === 'all') return { mode: 'all', reason: 'post' };
  if (postMode === 'phone') return { mode: 'with_phone', reason: 'post' };
  const m = pageMode === 'with_phone' || pageMode === 'without_phone' || pageMode === 'all' ? pageMode : 'off';
  return { mode: m, reason: 'auto' };
}

export function shouldHide(mode: HideMode, text: string): boolean {
  if (mode === 'off') return false;
  if (mode === 'all') return true;
  const hasPhone = extractPhones(text).length > 0;
  return mode === 'with_phone' ? hasPhone : !hasPhone;
}

export interface HideApi {
  hide: (platform: string, account: string, commentId: string) => Promise<CommentActionResult>;
  unhide: (platform: string, account: string, commentId: string) => Promise<CommentActionResult>;
}

const demoOk = async (): Promise<CommentActionResult> => ({ ok: true, messageId: `demo-${Date.now()}` });
const metaDeps = { credentialFor };
/** Bản demo không gọi Meta, coi như đã làm (giống luật bình luận). */
export const defaultHideApi: HideApi = {
  hide: (p, a, c) => (env().DEMO_MODE ? demoOk() : p === 'threads' ? threadsSetHidden(a, c, true) : metaHideComment(p, a, c, metaDeps)),
  unhide: (p, a, c) => (env().DEMO_MODE ? demoOk() : p === 'threads' ? threadsSetHidden(a, c, false) : metaUnhideComment(p, a, c, metaDeps)),
};

/** Ghi một bình luận vừa ẩn xong. Đã có dòng (ẩn từ trước) thì giữ nguyên hạn cũ. */
export async function recordHide(messageId: number, pageId: number, commentId: string, reason: HideReason, unhideAt: Date | null): Promise<void> {
  await query(
    'INSERT INTO comment_hides (message_id, page_id, comment_id, reason, unhide_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (message_id) DO NOTHING',
    [messageId, pageId, commentId, reason, unhideAt],
  );
}

/** Ghi việc luật bình luận vừa ẩn một bình luận (tìm tin theo mã bình luận trong hội thoại); không thấy tin thì bỏ qua. */
export async function recordRuleHide(pageId: number, conversationId: number | null, commentId: string): Promise<void> {
  if (conversationId === null) return;
  const row = await one<{ id: number }>("SELECT id FROM messages WHERE conversation_id=$1 AND external_id=$2 AND sender='customer'", [conversationId, commentId]);
  if (row) await recordHide(Number(row.id), pageId, commentId, 'rule', null);
}

export interface NewComment {
  pageId: number;
  platform: string;
  account: string;
  conversationId: number;
  /** Mã bình luận trên nền tảng */
  commentId: string;
  text: string;
  /** Mã bài (post_id, video_id hoặc media_id) của bình luận, nếu biết */
  postRef: string | null;
}

export type AutoHideOutcome = 'hidden' | 'not_matched' | 'failed';

/**
 * Bình luận mới của khách: ẩn nếu khớp cấu hình của bài hoặc Cài đặt chung của gian. Gọi sau khi tin đã lưu.
 * Lỗi của Meta không ném ra (bình luận vẫn vào hộp thư bình thường), chỉ trả 'failed' kèm mã lỗi để ghi log.
 */
export async function autoHideComment(c: NewComment, now: Date, api: HideApi = defaultHideApi): Promise<{ outcome: AutoHideOutcome; error?: string }> {
  const cfg = await one<{ page_mode: unknown; unhide_after: unknown; post_mode: PostHideMode | null; spam_on: unknown; spam_keywords: unknown; spam_domains: unknown }>(
    `SELECT (SELECT value FROM page_settings WHERE page_id=$1 AND key='auto_hide_comments') AS page_mode,
            (SELECT value FROM page_settings WHERE page_id=$1 AND key='auto_unhide_after') AS unhide_after,
            (SELECT hidden_comments FROM post_prefs WHERE page_id=$1 AND post_ref=$2) AS post_mode,
            (SELECT value FROM page_settings WHERE page_id=$1 AND key='hide_spam_comments') AS spam_on,
            (SELECT value FROM page_settings WHERE page_id=$1 AND key='spam_keywords') AS spam_keywords,
            (SELECT value FROM page_settings WHERE page_id=$1 AND key='spam_allowed_domains') AS spam_domains`,
    [c.pageId, c.postRef ?? ''],
  );
  const d = hideDecision(cfg?.page_mode, cfg?.post_mode);
  // Luật ẩn theo cấu hình đi trước; bình luận không khớp mới xét spam (khi gian bật công tắc spam)
  let reason: HideReason = d.reason;
  if (!shouldHide(d.mode, c.text)) {
    if (cfg?.spam_on !== true) return { outcome: 'not_matched' };
    if (!(await isSpamComment(c, cfg.spam_keywords, cfg.spam_domains, now))) return { outcome: 'not_matched' };
    reason = 'spam';
  }
  const msg = await one<{ id: number }>("SELECT id FROM messages WHERE conversation_id=$1 AND external_id=$2 AND sender='customer'", [c.conversationId, c.commentId]);
  if (!msg) return { outcome: 'not_matched' };
  if (await one('SELECT 1 FROM comment_hides WHERE message_id=$1', [msg.id])) return { outcome: 'hidden' };
  const r = await api.hide(c.platform, c.account, c.commentId);
  if (!r.ok) return { outcome: 'failed', error: r.error };
  // Hạn hiện lại chỉ áp cho bình luận ẩn theo Cài đặt chung; bài cấu hình ẩn riêng và bình luận spam thì ẩn tới khi Quản trị hiện lại
  const after = reason === 'auto' && typeof cfg?.unhide_after === 'string' ? (UNHIDE_AFTER_MS[cfg.unhide_after] ?? null) : null;
  await recordHide(Number(msg.id), c.pageId, c.commentId, reason, after === null ? null : new Date(now.getTime() + after));
  return { outcome: 'hidden' };
}

/** Bình luận có phải spam: link ngoài (trừ tên miền gian tự khai), từ khoá của gian, hoặc cùng một người đăng nguyên văn từ 3 lần trong 24 giờ (chỉ đếm khi cần). */
async function isSpamComment(c: NewComment, keywordsRaw: unknown, domainsRaw: unknown, now: Date): Promise<boolean> {
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : []);
  if (spamReason(c.text, strings(keywordsRaw), 0, strings(domainsRaw)) !== null) return true;
  if (!isRepeatEligible(c.text)) return false;
  // "Cùng một người" = cùng mã người bình luận trên gian; không biết mã thì không xét đăng lặp
  const row = await one<{ n: string }>(
    `SELECT count(*) AS n FROM messages m JOIN conversations cv ON cv.id = m.conversation_id
     WHERE cv.page_id = $1 AND cv.source = 'comment' AND m.sender = 'customer'
       AND cv.customer_external_id = (SELECT customer_external_id FROM conversations WHERE id = $2 AND customer_external_id IS NOT NULL)
       AND m.at > $3
       AND lower(btrim(regexp_replace(m.text, '\\s+', ' ', 'g'))) = $4`,
    [c.pageId, c.conversationId, new Date(now.getTime() - REPEAT_WINDOW_MS), repeatKey(c.text)],
  );
  return spamReason(c.text, [], Number(row?.n ?? 0)) === 'repeat';
}

/** Hiện lại các bình luận đã tới hạn. Trả số bình luận đã hiện và số lỗi. */
export async function unhideDue(now: Date, api: HideApi = defaultHideApi, limit = 50): Promise<{ shown: number; failed: number }> {
  const rows = await query<{ message_id: number; comment_id: string; platform: string; account: string; unhide_attempts: number }>(
    `SELECT h.message_id, h.comment_id, p.platform, p.external_id AS account, h.unhide_attempts
     FROM comment_hides h JOIN pages p ON p.id = h.page_id
     WHERE h.unhide_at IS NOT NULL AND h.unhide_at <= $1 AND p.external_id IS NOT NULL ORDER BY h.unhide_at LIMIT $2`,
    [now, limit],
  );
  let shown = 0;
  let failed = 0;
  for (const r of rows) {
    const res = await api.unhide(r.platform, r.account, r.comment_id);
    if (res.ok) {
      await query('DELETE FROM comment_hides WHERE message_id=$1', [r.message_id]);
      shown++;
      continue;
    }
    failed++;
    const attempts = Number(r.unhide_attempts) + 1;
    await query('UPDATE comment_hides SET unhide_attempts=$2, unhide_error=$3, unhide_at=$4 WHERE message_id=$1', [
      r.message_id, attempts, res.error, attempts >= UNHIDE_MAX_ATTEMPTS ? null : new Date(now.getTime() + UNHIDE_RETRY_MS),
    ]);
  }
  return { shown, failed };
}

export interface BulkResult {
  done: number;
  failed: number;
  /** Còn bình luận chưa làm vì vượt giới hạn một lượt: bấm lại để làm tiếp */
  remaining: number;
}

/** Số bình luận xử lý tối đa trong một lượt ẩn/hiện hàng loạt (mỗi bình luận một lệnh gọi Meta). */
export const BULK_LIMIT = 200;
const BULK_PARALLEL = 5;

/**
 * Ẩn hoặc hiện hàng loạt bình luận khách của một bài. Ẩn: mọi bình luận chưa được botHub ẩn. Hiện: các bình luận botHub đang ẩn
 * (bình luận ẩn tay trên Facebook thì botHub không biết). Mới nhất làm trước.
 */
export async function bulkCommentVisibility(page: { id: number; platform: string; account: string }, postRef: string, action: 'hide' | 'show', api: HideApi = defaultHideApi): Promise<BulkResult> {
  const rows = await query<{ id: number; comment_id: string }>(
    `SELECT m.id, m.external_id AS comment_id
     FROM messages m JOIN conversations c ON c.id = m.conversation_id LEFT JOIN comment_hides h ON h.message_id = m.id
     WHERE c.page_id = $1 AND c.source = 'comment' AND m.sender = 'customer' AND m.external_id IS NOT NULL
       AND COALESCE(NULLIF(c.meta->>'post_id',''), NULLIF(c.meta->>'video_id',''), NULLIF(c.meta->>'media_id','')) = $2
       AND (h.message_id IS ${action === 'hide' ? 'NULL' : 'NOT NULL'})
     ORDER BY m.at DESC LIMIT $3`,
    [page.id, postRef, BULK_LIMIT + 1],
  );
  const batch = rows.slice(0, BULK_LIMIT);
  let done = 0;
  let failed = 0;
  for (let i = 0; i < batch.length; i += BULK_PARALLEL) {
    await Promise.all(batch.slice(i, i + BULK_PARALLEL).map(async (r) => {
      const res = action === 'hide' ? await api.hide(page.platform, page.account, r.comment_id) : await api.unhide(page.platform, page.account, r.comment_id);
      if (!res.ok) {
        failed++;
        return;
      }
      if (action === 'hide') await recordHide(Number(r.id), page.id, r.comment_id, 'bulk', null);
      else await query('DELETE FROM comment_hides WHERE message_id=$1', [r.id]);
      done++;
    }));
  }
  return { done, failed, remaining: rows.length > BULK_LIMIT ? rows.length - BULK_LIMIT : 0 };
}
