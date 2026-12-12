// API Bài viết của giao diện kiểu Pancake, gắn ở /api/pk/posts.
// Danh sách bài dựng từ hội thoại bình luận (Facebook, Instagram, TikTok). "Bỏ qua bình luận" có tác dụng trong botHub: bình luận của bài
// không hiện ở danh sách hội thoại, không tính chưa đọc, bot không xử lý (src/inbox/ignored-posts.ts); không gọi nền tảng. Quyền theo bảng 13 ô: ghi cờ và chủ đề từ Trưởng nhóm CS; tải bình luận từ Trưởng nhóm CS; tải số điện thoại chỉ Quản trị.
import { Hono } from 'hono';
import { z } from 'zod';
import { audit } from '../../audit.js';
import type { AppEnv } from '../../auth-middleware.js';
import { fmtVn, toCsv } from '../../pk-posts/csv.js';
import { extractPhones } from '../../pk-posts/phone.js';
import { countAutoInboxOn, getPrefs, listComments, listPosts, listTopics, postExists, SORTS, upsertPrefs, type PostPrefs } from '../../pk-posts/repo.js';
import { hasAtLeast, requirePageRole, scopedPages } from '../../pk-posts/scope.js';
import { zaloArticleInfo, zaloArticles, zaloArticleSetComment } from '../../pk-posts/zalo-articles.js';
import { query } from '../../../db/index.js';
import { HttpError, parseBody, parseQuery } from '../../util.js';

export const pkPostsRoutes = new Hono<AppEnv>();

const MAX_EXPORT_ROWS = 50_000;

const refSchema = z.string().trim().min(1).max(200);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD');
const pageIdsSchema = z
  .string()
  .transform((s) => s.split(',').map((x) => Number(x.trim())))
  .pipe(z.array(z.number().int().positive()).min(1, 'Chọn ít nhất một gian').max(100));

/** Liên kết tới bài trên nền tảng; không dựng được (Instagram không suy được địa chỉ từ mã) thì null. */
export function postUrl(platform: string, ref: string, isVideo: boolean): string | null {
  const id = encodeURIComponent(ref);
  if (platform === 'facebook') return `https://www.facebook.com/${id}`;
  if (platform === 'tiktok' && isVideo) return `https://www.tiktok.com/@_/video/${id}`;
  return null;
}

const listQuery = z.object({
  page_ids: pageIdsSchema,
  q: z.string().trim().max(100).optional(),
  type: z.enum(['all', 'video']).default('all'),
  hide: z.enum(['hidden', 'visible']).optional(),
  ignore: z.enum(['ignored', 'visible']).optional(),
  /** on = chỉ bài đang bật Auto inbox; off = chỉ bài chưa bật */
  auto_inbox: z.enum(['on', 'off']).optional(),
  topics: z.string().max(500).optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  sort: z.enum(SORTS).default('latest'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

pkPostsRoutes.get('/', async (c) => {
  const user = c.get('user');
  const qs = parseQuery(c, listQuery);
  const pages = await scopedPages(user, qs.page_ids);
  const pageIds = pages.map((p) => p.id);
  const rows = await listPosts({
    pageIds,
    q: qs.q || null,
    type: qs.type,
    hide: qs.hide ?? null,
    ignore: qs.ignore ?? null,
    autoInbox: qs.auto_inbox ?? null,
    topics: qs.topics ? qs.topics.split('|').map((t) => t.trim()).filter(Boolean) : null,
    from: qs.from ?? null,
    to: qs.to ?? null,
    sort: qs.sort,
    limit: qs.limit,
    offset: qs.offset,
  });
  const byId = new Map(pages.map((p) => [p.id, p]));
  const items = rows.map(({ total: _total, ...r }) => {
    const page = byId.get(r.page_id)!;
    return {
      ...r,
      // Cột bigint về dạng chuỗi: đổi sang số cho giao diện dựng đường dẫn hội thoại
      sample_conversation_id: Number(r.sample_conversation_id),
      auto_inbox_id: r.auto_inbox_id === null ? null : Number(r.auto_inbox_id),
      kind: r.is_video ? 'video' : 'post',
      url: postUrl(r.platform, r.post_ref, r.is_video),
      can_write: hasAtLeast(page, 'lead'),
      can_export_comments: hasAtLeast(page, 'lead'),
      can_export_phones: hasAtLeast(page, 'admin'),
    };
  });
  return c.json({ items, total: rows[0]?.total ?? 0, topics: await listTopics(pageIds), auto_inbox_on: await countAutoInboxOn(pageIds) });
});

const zaloArticlesQuery = z.object({
  page_ids: pageIdsSchema,
  type: z.enum(['normal', 'video']).default('normal'),
  // Zalo nhận tối đa 10 bài mỗi lần gọi
  limit: z.coerce.number().int().min(1).max(10).default(10),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

/**
 * Bài viết của các gian Zalo OA trong phạm vi đang xem (gian nền tảng khác bị bỏ qua, không có gian Zalo OA thì trả danh sách rỗng).
 * Chỉ đọc: Zalo không có API bình luận của bài viết OA. Mỗi gian trả riêng kết quả hoặc lý do không lấy được.
 */
pkPostsRoutes.get('/zalo-articles', async (c) => {
  const qs = parseQuery(c, zaloArticlesQuery);
  const pages = await scopedPages(c.get('user'), qs.page_ids);
  const rows = await query<{ id: number; name: string; account: string | null }>(
    "SELECT id, name, external_id AS account FROM pages WHERE id = ANY($1::bigint[]) AND platform = 'zalo_oa' AND channel_kind = 'zalo' ORDER BY name",
    [pages.map((p) => p.id)],
  );
  const out = await Promise.all(rows.map(async (r) => {
    // Bật, tắt bình luận của bài gửi lại cả bài lên Zalo nên chỉ Quản trị của gian được làm
    const base = { page_id: Number(r.id), page_name: r.name, can_set_comment: hasAtLeast(pages.find((p) => Number(p.id) === Number(r.id))!, 'admin') };
    if (!r.account) return { ...base, articles: [], total: 0, reason: 'gian chưa có mã OA' };
    const v = await zaloArticles({ pageId: Number(r.id), account: r.account, type: qs.type, offset: qs.offset, limit: qs.limit });
    return v.ok ? { ...base, articles: v.articles, total: v.total, reason: null } : { ...base, articles: [], total: 0, reason: v.reason };
  }));
  c.header('Cache-Control', 'private, no-store');
  return c.json({ pages: out });
});

const zaloIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'Mã bài viết không hợp lệ');

/** Gian Zalo OA (qua cầu nối) trong phạm vi của người dùng, kèm mã OA ở cầu nối; không phải gian Zalo OA thì 404. */
async function zaloPage(user: AppEnv['Variables']['user'], pageId: number) {
  const [page] = await scopedPages(user, [pageId]);
  const row = (await query<{ account: string | null }>("SELECT external_id AS account FROM pages WHERE id = $1 AND platform = 'zalo_oa' AND channel_kind = 'zalo'", [pageId]))[0];
  if (!row?.account) throw new HttpError(404, 'Không thấy gian Zalo OA');
  return { page: page!, account: row.account };
}

/** Trạng thái bình luận của một bài viết Zalo OA và có đổi được qua API không. */
pkPostsRoutes.get('/zalo-article', async (c) => {
  const qs = parseQuery(c, z.object({ page_id: z.coerce.number().int().positive(), id: zaloIdSchema }));
  const { account } = await zaloPage(c.get('user'), qs.page_id);
  const v = await zaloArticleInfo(account, qs.id);
  c.header('Cache-Control', 'private, no-store');
  return c.json(v.ok ? { article: v.article, reason: null } : { article: null, reason: v.reason });
});

/**
 * Bật ("show") hoặc tắt ("hide") bình luận của một bài viết Zalo OA. Zalo chỉ có lệnh cập nhật cả bài, nên cầu nối đọc bài rồi gửi lại
 * nguyên nội dung với bình luận mới; bài không gửi lại nguyên vẹn được thì bị từ chối, không sửa. Chỉ Quản trị, có ghi nhật ký.
 */
pkPostsRoutes.post('/zalo-article/comment', async (c) => {
  const user = c.get('user');
  const body = await parseBody(c, z.object({ page_id: z.number().int().positive(), id: zaloIdSchema, comment: z.enum(['show', 'hide']) }));
  const { page, account } = await zaloPage(user, body.page_id);
  requirePageRole(page, 'admin', 'Chỉ Quản trị bật, tắt được bình luận của bài viết Zalo OA');
  const v = await zaloArticleSetComment(account, body.id, body.comment);
  if (!v.ok) throw new HttpError(409, `Chưa đổi được: ${v.reason}`);
  if (v.changed) await audit(user.id, 'PK_ZALO_ARTICLE_COMMENT', 'post', `${body.page_id}:${body.id}`, { comment: body.comment === 'show' ? 'hide' : 'show' }, { comment: v.comment });
  return c.json({ ok: true, comment: v.comment, changed: v.changed });
});

const patchSchema = z
  .object({
    page_id: z.number().int().positive(),
    ref: refSchema,
    topic: z.string().trim().min(1).max(40).nullable().optional(),
    ignored: z.boolean().optional(),
    hidden_comments: z.enum(['none', 'all', 'phone']).optional(),
  })
  .refine((v) => v.topic !== undefined || v.ignored !== undefined || v.hidden_comments !== undefined, 'Không có gì để đổi');

pkPostsRoutes.patch('/', async (c) => {
  const user = c.get('user');
  const { page_id, ref, ...patch } = await parseBody(c, patchSchema);
  const [page] = await scopedPages(user, [page_id]);
  requirePageRole(page!, 'lead', 'Chỉ Trưởng nhóm CS trở lên sửa được bài viết');
  if (!(await postExists(page_id, ref))) throw new HttpError(404, 'Không thấy bài viết');
  const before = await getPrefs(page_id, ref);
  const after = await upsertPrefs(page_id, ref, user.id, patch as Partial<PostPrefs>);
  await audit(user.id, 'PK_POST_UPDATE', 'post', `${page_id}:${ref}`, before, after);
  return c.json({ ok: true, ...after });
});

const commentsQuery = z.object({
  page_id: z.coerce.number().int().positive(),
  ref: refSchema,
  q: z.string().trim().max(100).optional(),
  phone: z.enum(['1']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

pkPostsRoutes.get('/comments', async (c) => {
  const qs = parseQuery(c, commentsQuery);
  await scopedPages(c.get('user'), [qs.page_id]);
  const rows = await listComments(qs.page_id, qs.ref, { q: qs.q || null, phoneOnly: qs.phone === '1', limit: qs.limit, offset: qs.offset });
  return c.json({
    items: rows.map((r) => ({ id: r.id, conversation_id: r.conversation_id, customer_name: r.customer_name, text: r.text, at: r.at, phones: extractPhones(r.text) })),
    total: rows[0]?.total ?? 0,
  });
});

const exportQuery = z.object({ page_id: z.coerce.number().int().positive(), ref: refSchema, kind: z.enum(['phones', 'comments']) });

pkPostsRoutes.get('/export', async (c) => {
  const user = c.get('user');
  const qs = parseQuery(c, exportQuery);
  const [page] = await scopedPages(user, [qs.page_id]);
  if (qs.kind === 'phones') requirePageRole(page!, 'admin', 'Chỉ Quản trị tải xuống được số điện thoại');
  else requirePageRole(page!, 'lead', 'Chỉ Trưởng nhóm CS trở lên tải xuống được bình luận');
  if (!(await postExists(qs.page_id, qs.ref))) throw new HttpError(404, 'Không thấy bài viết');
  // Cũ nhất lên đầu cho dễ đọc; lấy tối đa MAX_EXPORT_ROWS + 1 dòng để biết có bị cắt không
  const all = await listComments(qs.page_id, qs.ref, { q: null, phoneOnly: qs.kind === 'phones', limit: MAX_EXPORT_ROWS + 1, offset: 0 });
  if (all.length > MAX_EXPORT_ROWS) throw new HttpError(400, `Bài có hơn ${MAX_EXPORT_ROWS} bình luận, chưa xuất được một lần`);
  const rows = all.reverse();
  let csv: string;
  let count: number;
  if (qs.kind === 'phones') {
    // Mỗi số một dòng, lấy bình luận sớm nhất có số đó
    const seen = new Set<string>();
    const out: string[][] = [];
    for (const r of rows) {
      for (const phone of extractPhones(r.text)) {
        if (seen.has(phone)) continue;
        seen.add(phone);
        out.push([phone, r.customer_name ?? '', fmtVn(r.at), r.text]);
      }
    }
    count = out.length;
    csv = toCsv(['Số điện thoại', 'Tên khách hàng', 'Thời gian bình luận', 'Nội dung bình luận'], out);
  } else {
    count = rows.length;
    csv = toCsv(
      ['Thời gian', 'Tên khách hàng', 'Số điện thoại', 'Nội dung bình luận', 'Mã hội thoại'],
      rows.map((r) => [fmtVn(r.at), r.customer_name ?? '', extractPhones(r.text).join('; '), r.text, r.conversation_id]),
    );
  }
  await audit(user.id, 'PK_POST_EXPORT', 'post', `${qs.page_id}:${qs.ref}`, undefined, { kind: qs.kind, rows: count });
  const safe = qs.ref.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60) || 'bai-viet';
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${qs.kind === 'phones' ? 'so-dien-thoai' : 'binh-luan'}-${safe}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
});
