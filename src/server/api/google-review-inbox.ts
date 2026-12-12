// Thẻ đánh giá Google trong khung chat: số sao, đã trả lời chưa, nháp AI, việc luật số sao đã làm; nút "AI soạn trả lời".
// Chỉ soạn chữ cho nhân viên sửa rồi tự gửi bằng ô soạn; không gửi gì lên Google ở đây.
import { Hono } from 'hono';
import { one, query } from '../../db/index.js';
import { draftGoogleReply } from '../../inbox/google-review-draft.js';
import { commentOfReviewText } from '../../inbox/google-review-rules.js';
import { pageGoogleReviewSettings } from '../../inbox/google-review-settings.js';
import { pageScopeSql } from '../access.js';
import { audit } from '../audit.js';
import type { AppEnv } from '../auth-middleware.js';
import { log } from '../logger.js';
import { RateLimiter } from '../rate-limit.js';
import { HttpError, idParam } from '../util.js';

export const googleReviewInboxRoutes = new Hono<AppEnv>();
/** Mỗi người tối đa 20 lần AI soạn mỗi phút (mỗi lần tốn token) */
export const draftLimiter = new RateLimiter(20, 60_000);

interface ReviewRow {
  conversation_id: number;
  page_id: number;
  page_name: string;
  review_id: string;
  stars: number;
  has_reply: boolean;
  reply_at: string | null;
  ai_draft: string | null;
  ai_draft_at: string | null;
  rule_state: string | null;
  rule_action: string | null;
  rule_note: string | null;
  customer_name: string | null;
}

async function loadReview(c: { get: (k: 'user') => AppEnv['Variables']['user'] }, id: number): Promise<ReviewRow> {
  const scope = pageScopeSql(c.get('user'), 'p', { param: 2 });
  const row = await one<ReviewRow>(
    `SELECT g.conversation_id, g.page_id, p.name AS page_name, g.review_id, g.stars, g.has_reply, g.reply_at, g.ai_draft, g.ai_draft_at, g.rule_state, g.rule_action, g.rule_note, cv.customer_name
     FROM google_reviews g JOIN pages p ON p.id = g.page_id JOIN conversations cv ON cv.id = g.conversation_id
     WHERE g.conversation_id=$1 AND ${scope.sql}`,
    [id, ...scope.params],
  );
  if (!row) throw new HttpError(404, 'Không thấy đánh giá Google của hội thoại này');
  return row;
}

const view = (r: ReviewRow) => ({
  stars: Number(r.stars), has_reply: r.has_reply, reply_at: r.reply_at, ai_draft: r.ai_draft, ai_draft_at: r.ai_draft_at,
  rule_state: r.rule_state, rule_action: r.rule_action, rule_note: r.rule_note, page_id: Number(r.page_id),
});

googleReviewInboxRoutes.get('/conversations/:id/google-review', async (c) => {
  return c.json(view(await loadReview(c, idParam(c))));
});

/** AI soạn câu trả lời theo số sao, lời khách và giọng văn của gian; lưu làm nháp mới nhất và trả về cho ô soạn. */
googleReviewInboxRoutes.post('/conversations/:id/google-review/draft', async (c) => {
  const id = idParam(c);
  if (!draftLimiter.take(String(c.get('user').id))) throw new HttpError(429, 'Bấm AI soạn nhiều quá, đợi một phút rồi thử lại');
  const r = await loadReview(c, id);
  const last = await one<{ text: string }>("SELECT text FROM messages WHERE conversation_id=$1 AND sender='customer' ORDER BY at DESC, id DESC LIMIT 1", [id]);
  const prevReply = await one<{ text: string }>("SELECT text FROM messages WHERE conversation_id=$1 AND sender IN ('staff','bot') AND send_status IS DISTINCT FROM 'failed' ORDER BY at DESC, id DESC LIMIT 1", [id]);
  const settings = await pageGoogleReviewSettings(Number(r.page_id));
  let text: string;
  try {
    text = (await draftGoogleReply({
      locationName: r.page_name, reviewer: r.customer_name ?? '', anonymous: !r.customer_name || r.customer_name === 'Người dùng Google',
      stars: Number(r.stars), comment: commentOfReviewText(last?.text ?? null), tone: settings.tone, previousReply: prevReply?.text ?? null,
    })).text;
  } catch (e) {
    log.warn({ err: (e as Error).name, conversation: id }, 'AI soạn trả lời đánh giá Google lỗi');
    throw new HttpError(502, 'AI chưa soạn được, thử lại sau hoặc trả lời tay');
  }
  await query('UPDATE google_reviews SET ai_draft=$3, ai_draft_at=now(), updated_at=now() WHERE page_id=$1 AND review_id=$2', [r.page_id, r.review_id, text]);
  await audit(c.get('user').id, 'GOOGLE_REVIEW_DRAFT', 'conversation', id, undefined, { stars: Number(r.stars) });
  return c.json({ text });
});
