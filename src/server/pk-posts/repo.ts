// Truy vấn Bài viết: dựng danh sách bài từ hội thoại bình luận (nhóm theo post_id / video_id / media_id trong meta).
import { one, query } from '../../db/index.js';
import { PHONE_SQL } from './phone.js';

/** Mã bài trong meta của hội thoại bình luận: Facebook, Instagram gửi post_id (hoặc media_id), TikTok gửi video_id. */
const REF_SQL = "COALESCE(NULLIF(c.meta->>'post_id',''), NULLIF(c.meta->>'video_id',''), NULLIF(c.meta->>'media_id',''))";
const IS_VIDEO_SQL = "(NULLIF(c.meta->>'post_id','') IS NULL AND NULLIF(c.meta->>'video_id','') IS NOT NULL)";
const DAY_START = (p: string): string => `((${p}::date)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')`;

export const SORTS = ['latest', 'most_comments', 'least_comments', 'most_phones', 'least_phones'] as const;
export type PostSort = (typeof SORTS)[number];
const ORDER: Record<PostSort, string> = {
  latest: 'a.last_at DESC',
  most_comments: 'a.comment_count DESC, a.last_at DESC',
  least_comments: 'a.comment_count ASC, a.last_at DESC',
  most_phones: 'a.phone_count DESC, a.last_at DESC',
  least_phones: 'a.phone_count ASC, a.last_at DESC',
};

export interface PostRow {
  page_id: number;
  page_name: string;
  platform: string;
  post_ref: string;
  is_video: boolean;
  comment_count: number;
  phone_count: number;
  conversation_count: number;
  /** Một hội thoại bình luận của bài: giao diện dùng để hỏi nội dung và ảnh bài qua /conversations/:id/post */
  sample_conversation_id: number;
  first_at: string;
  last_at: string;
  topic: string | null;
  ignored: boolean;
  hidden_comments: 'none' | 'all' | 'phone';
  /** Auto inbox: bài chưa có bản ghi thì tắt */
  auto_inbox_id: number | null;
  auto_inbox_enabled: boolean;
  /** Bình luận đang chờ nhắn riêng của bài (đã xếp hoặc đang gửi, còn trong hạn 7 ngày) */
  auto_inbox_pending: number;
  total: number;
}

export interface PostFilter {
  pageIds: number[];
  q: string | null;
  type: 'all' | 'video';
  hide: 'hidden' | 'visible' | null;
  ignore: 'ignored' | 'visible' | null;
  topics: string[] | null;
  /** 'on' = chỉ bài đang bật Auto inbox, 'off' = chỉ bài chưa bật */
  autoInbox?: 'on' | 'off' | null;
  from: string | null;
  to: string | null;
  sort: PostSort;
  limit: number;
  offset: number;
}

/** Thoát ký tự đại diện của ILIKE để người dùng gõ % hoặc _ vẫn tìm đúng chữ đó. */
export const likeEscape = (s: string): string => s.replace(/[\\%_]/g, '\\$&');

export async function listPosts(f: PostFilter): Promise<PostRow[]> {
  const q = f.q ? `%${likeEscape(f.q)}%` : null;
  return query<PostRow>(
    `WITH base AS (
       SELECT c.page_id, ${REF_SQL} AS post_ref, ${IS_VIDEO_SQL} AS is_video, c.id AS conv_id, m.at, m.text
       FROM conversations c JOIN messages m ON m.conversation_id = c.id AND m.sender = 'customer'
       WHERE c.source = 'comment' AND c.page_id = ANY($1::bigint[]) AND ${REF_SQL} IS NOT NULL
         AND ($2::text IS NULL OR m.at >= ${DAY_START('$2')})
         AND ($3::text IS NULL OR m.at < ${DAY_START('$3')} + interval '1 day')
     ), agg AS (
       SELECT b.page_id, b.post_ref, bool_or(b.is_video) AS is_video, count(*)::int AS comment_count,
              count(*) FILTER (WHERE b.text ~ $4::text)::int AS phone_count, count(DISTINCT b.conv_id)::int AS conversation_count, max(b.conv_id) AS sample_conversation_id,
              min(b.at) AS first_at, max(b.at) AS last_at,
              ($5::text IS NOT NULL AND bool_or(b.text ILIKE $5::text)) AS text_hit
       FROM base b GROUP BY b.page_id, b.post_ref
     )
     SELECT a.page_id, p.name AS page_name, p.platform, a.post_ref, a.is_video, a.comment_count, a.phone_count, a.conversation_count, a.sample_conversation_id,
            a.first_at, a.last_at, pp.topic, COALESCE(pp.ignored, false) AS ignored, COALESCE(pp.hidden_comments, 'none') AS hidden_comments,
            ai.id AS auto_inbox_id, COALESCE(ai.enabled, false) AS auto_inbox_enabled,
            CASE WHEN ai.id IS NULL THEN 0 ELSE (SELECT count(*)::int FROM comment_rule_actions ca WHERE ca.auto_inbox_id = ai.id AND ca.status IN ('queued','running') AND ca.comment_at > now() - interval '7 days') END AS auto_inbox_pending,
            count(*) OVER ()::int AS total
     FROM agg a JOIN pages p ON p.id = a.page_id LEFT JOIN post_prefs pp ON pp.page_id = a.page_id AND pp.post_ref = a.post_ref
       LEFT JOIN post_auto_inbox ai ON ai.page_id = a.page_id AND ai.post_ref = a.post_ref
     WHERE ($5::text IS NULL OR a.text_hit OR a.post_ref ILIKE $5::text OR pp.topic ILIKE $5::text)
       AND (NOT $6::boolean OR a.is_video)
       AND ($7::text IS NULL OR ($7::text = 'hidden') = (COALESCE(pp.hidden_comments, 'none') <> 'none'))
       AND ($8::text IS NULL OR ($8::text = 'ignored') = COALESCE(pp.ignored, false))
       AND ($9::text[] IS NULL OR pp.topic = ANY($9::text[]))
       AND ($12::text IS NULL OR ($12::text = 'on') = COALESCE(ai.enabled, false))
     ORDER BY ${ORDER[f.sort]}, a.post_ref
     LIMIT $10 OFFSET $11`,
    [f.pageIds, f.from, f.to, PHONE_SQL, q, f.type === 'video', f.hide, f.ignore, f.topics, f.limit, f.offset, f.autoInbox ?? null],
  );
}

/** Chủ đề đang dùng ở các gian, kèm số bài (để vẽ danh sách "Lọc chủ đề"). */
export async function listTopics(pageIds: number[]): Promise<{ topic: string; posts: number }[]> {
  return query<{ topic: string; posts: number }>(
    'SELECT topic, count(*)::int AS posts FROM post_prefs WHERE page_id = ANY($1::bigint[]) AND topic IS NOT NULL GROUP BY topic ORDER BY topic',
    [pageIds],
  );
}

/** Bài có tồn tại (có ít nhất một hội thoại bình luận mang mã bài này) ở gian đó không. */
export async function postExists(pageId: number, ref: string): Promise<boolean> {
  return (await one(`SELECT 1 FROM conversations c WHERE c.page_id=$1 AND c.source='comment' AND ${REF_SQL} = $2 LIMIT 1`, [pageId, ref])) !== null;
}

export interface PostPrefs {
  topic: string | null;
  ignored: boolean;
  hidden_comments: 'none' | 'all' | 'phone';
}

export async function getPrefs(pageId: number, ref: string): Promise<PostPrefs> {
  return (await one<PostPrefs>('SELECT topic, ignored, hidden_comments FROM post_prefs WHERE page_id=$1 AND post_ref=$2', [pageId, ref])) ?? { topic: null, ignored: false, hidden_comments: 'none' };
}

export async function upsertPrefs(pageId: number, ref: string, userId: number, patch: Partial<PostPrefs>): Promise<PostPrefs> {
  const topicSet = patch.topic !== undefined;
  const row = await one<PostPrefs>(
    `INSERT INTO post_prefs (page_id, post_ref, topic, ignored, hidden_comments, updated_by)
     VALUES ($1,$2, CASE WHEN $3::boolean THEN $4::text END, COALESCE($5::boolean,false), COALESCE($6::text,'none'), $7)
     ON CONFLICT (page_id, post_ref) DO UPDATE SET
       topic = CASE WHEN $3::boolean THEN $4::text ELSE post_prefs.topic END,
       ignored = COALESCE($5::boolean, post_prefs.ignored),
       hidden_comments = COALESCE($6::text, post_prefs.hidden_comments),
       updated_by = $7, updated_at = now()
     RETURNING topic, ignored, hidden_comments`,
    [pageId, ref, topicSet, patch.topic ?? null, patch.ignored ?? null, patch.hidden_comments ?? null, userId],
  );
  return row!;
}

export interface CommentRow {
  id: number;
  conversation_id: number;
  customer_name: string | null;
  text: string;
  at: string;
  total: number;
}

/** Bình luận của khách ở một bài. phoneOnly: chỉ bình luận có SĐT. limit null = lấy hết (xuất file). */
export async function listComments(pageId: number, ref: string, o: { q: string | null; phoneOnly: boolean; limit: number | null; offset: number }): Promise<CommentRow[]> {
  return query<CommentRow>(
    `SELECT m.id, c.id AS conversation_id, c.customer_name, m.text, m.at, count(*) OVER ()::int AS total
     FROM conversations c JOIN messages m ON m.conversation_id = c.id AND m.sender = 'customer'
     WHERE c.page_id = $1 AND c.source = 'comment' AND ${REF_SQL} = $2
       AND ($3::text IS NULL OR m.text ILIKE $3::text OR c.customer_name ILIKE $3::text)
       AND (NOT $4::boolean OR m.text ~ $5::text)
     ORDER BY m.at DESC, m.id DESC
     LIMIT $6::int OFFSET $7::int`,
    [pageId, ref, o.q ? `%${likeEscape(o.q)}%` : null, o.phoneOnly, PHONE_SQL, o.limit, o.offset],
  );
}

/** Số bài đang bật Auto inbox ở các gian (không phụ thuộc bộ lọc của danh sách). */
export async function countAutoInboxOn(pageIds: number[]): Promise<number> {
  return (await one<{ n: number }>('SELECT count(*)::int AS n FROM post_auto_inbox WHERE page_id = ANY($1::bigint[]) AND enabled', [pageIds]))?.n ?? 0;
}
