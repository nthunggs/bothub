// API Auto inbox (tự nhắn riêng khi khách bình luận), gắn ở /api/pk/auto-inbox. Chi tiết dữ liệu và từng đường dẫn: docs/ban-giao.md mục "Auto inbox".
// Đọc: ai có quyền với gian (ngoài phạm vi: 404). Sửa: Trưởng nhóm CS trở lên trên gian đó (thiếu vai: 403). Mọi thao tác ghi có nhật ký (audit_log).
// Bài không có bản ghi hoặc đang tắt thì không bao giờ chạy; bài mới luôn tắt.
import { rm } from 'node:fs/promises';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { one, query, withTx } from '../../../db/index.js';
import { MAX_IMAGE_BYTES, sniffFile, storedFullPath, storeFile } from '../../../inbox/attachments.js';
import {
  CAP_BOUNDS, DEFAULT_SHARED, dmTemplatesSchema, DM_ALLOWED, DM_TEMPLATE_MAX, MAX_DM_TEMPLATES, emojisSchema, GAP_BOUNDS, greetingsSchema, KEYWORD_MAX, lengthsFor, loadPostAutoInbox, loadReplySet,
  loadShared, MAX_KEYWORDS, MAX_REPLY_TEMPLATES, pendingByPost, POST_COLS, SHARED_KEY, toPost, type PostAutoInbox, type SharedTemplates,
} from '../../../inbox/auto-inbox.js';
import { cleanKeywords, DEFAULT_LIMITS, LIMITS_KEY, parseLimits, PLATFORM_TEXT_LIMIT } from '../../../inbox/comment-rules.js';
import { canLikeComment } from '../../../inbox/comment-staff.js';
import { COMMENT_REPLY_VARS, DEFAULT_PRIVATE_REPLY_COMMENT, privateReplyCommentSchema, renderCommentReply, TEMPLATE_MAX, type PrivateReplyCommentValue } from '../../../inbox/private-reply-comment.js';
import { buildText, CLOSING_TEXT_VARS, pick, templateProblem, type VarLengths } from '../../../inbox/text-template.js';
import { bannedPhrasesFromKb } from '../../../worker/guardrails.js';
import { loadKb } from '../../../worker/repo.js';
import { roleRank } from '../../access.js';
import { audit } from '../../audit.js';
import type { AppEnv } from '../../auth-middleware.js';
import { pageAccess } from '../../pk-settings/page-access.js';
import { recordSetting } from '../../pk-settings/history.js';
import { SETTING_UPDATE } from '../../pk-settings/history.js';
import { postExists } from '../../pk-posts/repo.js';
import { HttpError, parseBody } from '../../util.js';
import { limitedFormData } from '../inbox.js';

export const pkAutoInboxRoutes = new Hono<AppEnv>();

const EDIT_ROLE = 'lead' as const;
const EDIT_MSG = 'Chỉ Trưởng nhóm CS trở lên sửa được Auto inbox';
const FILES_BASE = '/api/pk/auto-inbox/files';

const pageIdOf = (c: Context<AppEnv>): number => {
  const n = Number(c.req.param('pageId'));
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Mã gian không hợp lệ');
  return n;
};
const postRefOf = (c: Context<AppEnv>): string => {
  const ref = c.req.param('postRef') ?? '';
  if (!/^[A-Za-z0-9_.:-]{1,200}$/.test(ref)) throw new HttpError(400, 'Mã bài viết không hợp lệ');
  return ref;
};

interface PageMeta {
  platform: string;
  channel_kind: string;
  bot_id: number | null;
}
const pageMeta = async (pageId: number): Promise<PageMeta> => (await one<PageMeta>('SELECT platform, channel_kind, bot_id FROM pages WHERE id=$1', [pageId]))!;
const isSupported = (p: PageMeta): boolean => p.channel_kind === 'meta' && (p.platform === 'facebook' || p.platform === 'instagram');
const needSupported = (p: PageMeta): void => {
  if (!isSupported(p)) throw new HttpError(400, 'Chỉ gian Facebook, Instagram nối thẳng Meta mới có Auto inbox');
};
const kbBannedOf = async (p: PageMeta): Promise<string[]> => (p.bot_id ? bannedPhrasesFromKb(await loadKb(Number(p.bot_id))) : []);

async function storedLimits(pageId: number) {
  return parseLimits((await one<{ value: unknown }>('SELECT value FROM page_settings WHERE page_id=$1 AND key=$2', [pageId, LIMITS_KEY]))?.value);
}
const writeSetting = (pageId: number, key: string, value: unknown, userId: number): Promise<unknown> =>
  query(
    `INSERT INTO page_settings (page_id, key, value, updated_by, updated_at) VALUES ($1,$2,$3,$4, now())
     ON CONFLICT (page_id, key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [pageId, key, JSON.stringify(value), userId],
  );

interface ImageRow {
  id: string;
  file_name: string;
  mime: string;
  size_bytes: number;
}
const imageOut = (r: ImageRow | null) => (r ? { id: r.id, name: r.file_name, mime: r.mime, size: r.size_bytes, url: `${FILES_BASE}/${r.id}` } : null);
const imageOf = (pageId: number, postRef: string | null): Promise<ImageRow | null> =>
  one<ImageRow>('SELECT id, file_name, mime, size_bytes FROM auto_inbox_files WHERE page_id=$1 AND post_ref IS NOT DISTINCT FROM $2::text', [pageId, postRef]);

const VARIABLES = [
  { name: 'GENDER', text: 'Xưng hô theo giới tính khách (nam, nữ, chưa rõ)', dm: true, reply: true, closing: true },
  { name: 'FULL_NAME', text: 'Tên khách', dm: true, reply: true, closing: true },
  { name: 'PAGE_NAME', text: 'Tên gian', dm: true, reply: true, closing: true },
  { name: 'CLOSING', text: 'Lời kết ngẫu nhiên trong danh sách lời kết', dm: true, reply: true, closing: false },
  { name: 'GREETING', text: 'Lời chào theo buổi (sáng 5–11 giờ, chiều 12–17 giờ, tối còn lại, giờ Việt Nam)', dm: true, reply: true, closing: false },
  { name: 'EMOJI', text: 'Biểu tượng cảm xúc ngẫu nhiên trong danh sách của gian', dm: true, reply: true, closing: false },
  { name: 'STICKER', text: 'Kèm một nhãn dán ngẫu nhiên (chỉ trả lời bình luận Facebook, không dùng trong tin nhắn riêng)', dm: false, reply: true, closing: false },
];
const ROTATION_HELP = 'Nhóm chữ xoay vòng: {Dạ|Vâng|Vâng ạ}, mỗi lần chọn ngẫu nhiên một phương án (có thể chứa biến, không lồng nhau)';

// ---- Tổng quan và Mẫu chung của gian ----

/** Số bài đang bật và số bình luận đang chờ của cả gian. */
async function counts(pageId: number): Promise<{ enabled_posts: number; pending: number }> {
  const e = await one<{ n: number }>('SELECT count(*)::int AS n FROM post_auto_inbox WHERE page_id=$1 AND enabled', [pageId]);
  const p = await one<{ n: number }>(
    "SELECT count(*)::int AS n FROM comment_rule_actions WHERE page_id=$1 AND auto_inbox_id IS NOT NULL AND status IN ('queued','running') AND comment_at > now() - interval '7 days'", [pageId]);
  return { enabled_posts: e?.n ?? 0, pending: p?.n ?? 0 };
}

const LOG_SQL = `SELECT a.id, a.auto_inbox_id, p.post_ref, a.rule_id, a.customer_name, a.status, a.private_status, a.public_status, a.hide_status, a.like_status, a.error,
       a.comment_at, a.created_at, a.finished_at, a.deferred_at
     FROM comment_rule_actions a LEFT JOIN post_auto_inbox p ON p.id = a.auto_inbox_id
     WHERE a.page_id=$1 AND ($2::text IS NULL OR p.post_ref = $2) ORDER BY a.id DESC LIMIT 20`;

pkAutoInboxRoutes.get('/:pageId', async (c) => {
  const { page, role } = await pageAccess(c.get('user'), pageIdOf(c));
  const meta = await pageMeta(page.id);
  const shared = await loadShared(page.id);
  const reply = await loadReplySet(page.id);
  const like = await one<{ value: unknown }>("SELECT value FROM page_settings WHERE page_id=$1 AND key='auto_like_comment'", [page.id]);
  return c.json({
    supported: isSupported(meta),
    platform: meta.platform,
    can_edit: roleRank(role) >= roleRank(EDIT_ROLE),
    can_like: canLikeComment(meta.platform),
    shared: { ...shared.value, saved: shared.saved, image: imageOut(await imageOf(page.id, null)) },
    reply: { ...reply.value, saved: reply.saved },
    auto_like_comment: like?.value === true,
    limits: await storedLimits(page.id),
    bounds: { daily_cap: CAP_BOUNDS, gap_seconds: GAP_BOUNDS },
    defaults: { shared: DEFAULT_SHARED, reply: DEFAULT_PRIVATE_REPLY_COMMENT, limits: DEFAULT_LIMITS },
    variables: VARIABLES,
    rotation_help: ROTATION_HELP,
    text_limit: PLATFORM_TEXT_LIMIT[meta.platform] ?? 2000,
    counts: await counts(page.id),
    recent: await query(LOG_SQL, [page.id, null]),
  });
});

const sharedBody = z.object({
  dm_templates: dmTemplatesSchema.optional(),
  greetings: greetingsSchema.optional(),
  emojis: emojisSchema.optional(),
  reply: privateReplyCommentSchema.optional(),
  auto_like_comment: z.boolean().optional(),
  limits: z.object({
    gap_seconds: z.number().int().min(GAP_BOUNDS.min, `Giãn cách tối thiểu ${GAP_BOUNDS.min} giây`).max(GAP_BOUNDS.max, `Giãn cách tối đa ${GAP_BOUNDS.max} giây`),
    daily_cap: z.number().int().min(CAP_BOUNDS.min, `Trần mỗi ngày tối thiểu ${CAP_BOUNDS.min}`).max(CAP_BOUNDS.max, `Trần mỗi ngày tối đa ${CAP_BOUNDS.max.toLocaleString('vi-VN')}`),
  }).optional(),
}).refine((b) => Object.values(b).some((v) => v !== undefined), 'Chưa có giá trị nào để lưu');

/** Kiểm câu chữ của Mẫu chung (biến, ngoặc, độ dài sau khi thay biến, cụm cấm, giá). Trả lỗi đầu tiên hoặc null. */
function sharedProblem(v: { dm: SharedTemplates; reply: PrivateReplyCommentValue }, platform: string, kbBanned: string[]): string | null {
  const lengths: VarLengths = lengthsFor(v.dm, v.reply);
  const limit = PLATFORM_TEXT_LIMIT[platform];
  for (const [i, t] of v.dm.dm_templates.entries()) {
    const p = templateProblem(`Mẫu tin nhắn riêng ${i + 1}`, t, { allowed: DM_ALLOWED, lengths, limit, kbBanned });
    if (p) return p;
  }
  for (const [i, t] of v.reply.templates.entries()) {
    const p = templateProblem(`Mẫu trả lời bình luận ${i + 1}`, t, { allowed: COMMENT_REPLY_VARS, lengths, kbBanned });
    if (p) return p;
  }
  for (const [i, t] of v.reply.closings.entries()) {
    const p = templateProblem(`Lời kết ${i + 1}`, t, { allowed: CLOSING_TEXT_VARS, lengths, kbBanned });
    if (p) return p;
  }
  return null;
}

pkAutoInboxRoutes.put('/:pageId/shared', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), EDIT_ROLE, EDIT_MSG);
  const meta = await pageMeta(page.id);
  const b = await parseBody(c, sharedBody);
  const curShared = await loadShared(page.id);
  const curReply = await loadReplySet(page.id);
  const nextShared: SharedTemplates = {
    dm_templates: b.dm_templates ?? curShared.value.dm_templates,
    greetings: b.greetings ?? curShared.value.greetings,
    emojis: b.emojis ?? curShared.value.emojis,
  };
  const nextReply = b.reply ?? curReply.value;
  const dmTouched = b.dm_templates !== undefined || b.greetings !== undefined || b.emojis !== undefined;
  const problem = dmTouched || b.reply ? sharedProblem({ dm: nextShared, reply: nextReply }, meta.platform, await kbBannedOf(meta)) : null;
  if (problem) throw new HttpError(400, problem);

  if (dmTouched) {
    await writeSetting(page.id, SHARED_KEY, nextShared, user.id);
    await audit(user.id, 'AUTO_INBOX_SHARED_UPDATE', 'page', page.id, curShared.saved ? curShared.value : undefined, nextShared);
  }
  // Bộ mẫu trả lời và ô tự thích là cài đặt cũ của gian: ghi như màn Cài đặt chung để lịch sử và khôi phục dùng được
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  if (b.reply && JSON.stringify(b.reply) !== JSON.stringify(curReply.value)) {
    before.private_reply_comment = curReply.value;
    after.private_reply_comment = b.reply;
    await writeSetting(page.id, 'private_reply_comment', b.reply, user.id);
  }
  if (b.auto_like_comment !== undefined) {
    const cur = (await one<{ value: unknown }>("SELECT value FROM page_settings WHERE page_id=$1 AND key='auto_like_comment'", [page.id]))?.value === true;
    if (cur !== b.auto_like_comment) {
      before.auto_like_comment = cur;
      after.auto_like_comment = b.auto_like_comment;
      await writeSetting(page.id, 'auto_like_comment', b.auto_like_comment, user.id);
    }
  }
  if (Object.keys(after).length) await recordSetting(user.id, 'general', page.id, SETTING_UPDATE, before, after);
  if (b.limits) {
    const cur = await storedLimits(page.id);
    await writeSetting(page.id, LIMITS_KEY, b.limits, user.id);
    await audit(user.id, 'COMMENT_RULE_LIMITS', 'page', page.id, cur, b.limits);
  }
  return c.json({ ok: true });
});

// ---- Ảnh đính kèm tin nhắn riêng (Mẫu chung hoặc riêng từng bài) ----

async function uploadImage(c: Context<AppEnv>, pageId: number, postRef: string | null, userId: number): Promise<ReturnType<typeof imageOut>> {
  const read = await limitedFormData(c, MAX_IMAGE_BYTES + 1024 * 1024);
  if (read instanceof Response) throw new HttpError(400, 'Ảnh quá lớn hoặc không đọc được');
  const part = read.get('file');
  if (!part || typeof part === 'string') throw new HttpError(400, 'Chưa chọn ảnh');
  const data = Buffer.from(await part.arrayBuffer());
  const sniffed = sniffFile(data, part.name);
  if (!sniffed.ok) throw new HttpError(400, sniffed.error);
  // Messenger nhận ảnh jpg, png, gif trong thẻ; webp và các loại khác không
  if (sniffed.kind !== 'image' || !['image/jpeg', 'image/png', 'image/gif'].includes(sniffed.mime)) throw new HttpError(400, 'Chỉ nhận ảnh jpg, png, gif');
  const f = await storeFile(data, sniffed, part.name);
  let old: { storage_path: string } | null = null;
  try {
    old = await withTx(async (cx) => {
      const prev = await cx.query<{ storage_path: string }>('DELETE FROM auto_inbox_files WHERE page_id=$1 AND post_ref IS NOT DISTINCT FROM $2::text RETURNING storage_path', [pageId, postRef]);
      await cx.query(
        'INSERT INTO auto_inbox_files (id, page_id, post_ref, file_name, mime, size_bytes, sha256, storage_path, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [f.id, pageId, postRef, f.name, f.mime, f.size, f.sha256, f.path, userId],
      );
      return prev.rows[0] ?? null;
    });
  } catch (e) {
    await rm(storedFullPath(f.path), { force: true }).catch(() => undefined);
    throw e;
  }
  if (old) await rm(storedFullPath(old.storage_path), { force: true }).catch(() => undefined);
  await audit(userId, 'AUTO_INBOX_IMAGE', 'page', pageId, undefined, { post_ref: postRef, action: 'set', size: f.size });
  return imageOut({ id: f.id, file_name: f.name, mime: f.mime, size_bytes: f.size });
}

async function removeImage(pageId: number, postRef: string | null, userId: number): Promise<void> {
  const old = await one<{ storage_path: string }>('DELETE FROM auto_inbox_files WHERE page_id=$1 AND post_ref IS NOT DISTINCT FROM $2::text RETURNING storage_path', [pageId, postRef]);
  if (!old) throw new HttpError(404, 'Chưa có ảnh nào để gỡ');
  await rm(storedFullPath(old.storage_path), { force: true }).catch(() => undefined);
  await audit(userId, 'AUTO_INBOX_IMAGE', 'page', pageId, undefined, { post_ref: postRef, action: 'remove' });
}

pkAutoInboxRoutes.put('/:pageId/shared/image', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), EDIT_ROLE, EDIT_MSG);
  return c.json({ image: await uploadImage(c, page.id, null, user.id) });
});
pkAutoInboxRoutes.delete('/:pageId/shared/image', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), EDIT_ROLE, EDIT_MSG);
  await removeImage(page.id, null, user.id);
  return c.json({ ok: true });
});

/** Xem ảnh đã tải lên (người có quyền với gian). */
pkAutoInboxRoutes.get('/files/:id', async (c) => {
  const id = c.req.param('id');
  const row = /^[0-9a-f-]{36}$/.test(id) ? await one<{ page_id: number; file_name: string; mime: string; storage_path: string }>('SELECT page_id, file_name, mime, storage_path FROM auto_inbox_files WHERE id=$1', [id]) : null;
  if (!row) throw new HttpError(404, 'Không thấy ảnh');
  await pageAccess(c.get('user'), Number(row.page_id));
  const { readFile } = await import('node:fs/promises');
  let data: Buffer;
  try {
    data = await readFile(storedFullPath(row.storage_path));
  } catch {
    throw new HttpError(404, 'Không thấy ảnh');
  }
  return new Response(new Uint8Array(data), { headers: { 'Content-Type': row.mime, 'Cache-Control': 'private, max-age=300', 'Content-Security-Policy': "default-src 'none'; sandbox" } });
});

// ---- Auto inbox theo từng bài ----

const postBody = z.object({
  use_shared_dm: z.boolean().default(true),
  dm_templates: z.array(z.string().trim().min(1, 'Mẫu tin nhắn riêng đang trống').max(DM_TEMPLATE_MAX, `Mẫu tin nhắn riêng tối đa ${DM_TEMPLATE_MAX} ký tự`)).max(MAX_DM_TEMPLATES, `Tối đa ${MAX_DM_TEMPLATES} mẫu tin nhắn riêng`).default([]),
  match_all: z.boolean().default(true),
  keywords: z.array(z.string().max(KEYWORD_MAX, `Từ khoá tối đa ${KEYWORD_MAX} ký tự`)).max(MAX_KEYWORDS, `Tối đa ${MAX_KEYWORDS} từ khoá`).default([]),
  match_accents: z.boolean().default(false),
  once_per_customer: z.boolean().default(true),
  hide_comment: z.boolean().default(false),
  auto_like: z.boolean().default(false),
  auto_reply: z.boolean().default(false),
  reply_templates: z.array(z.string().trim().min(1, 'Mẫu trả lời đang trống').max(TEMPLATE_MAX, `Mẫu trả lời tối đa ${TEMPLATE_MAX} ký tự`)).max(MAX_REPLY_TEMPLATES, `Tối đa ${MAX_REPLY_TEMPLATES} mẫu trả lời`).default([]),
  /** Có gửi thì đổi bật/tắt cùng lúc; bỏ trống thì giữ trạng thái hiện tại (bài mới: tắt) */
  enabled: z.boolean().optional(),
});

type PostConfig = Pick<PostAutoInbox, 'use_shared_dm' | 'dm_templates' | 'match_all' | 'keywords' | 'match_accents' | 'once_per_customer' | 'hide_comment' | 'auto_like' | 'auto_reply' | 'reply_templates'>;
const DEFAULT_POST: PostConfig = {
  use_shared_dm: true, dm_templates: [], match_all: true, keywords: [], match_accents: false, once_per_customer: true, hide_comment: false, auto_like: false, auto_reply: false, reply_templates: [],
};
const snap = (p: PostConfig & { enabled: boolean }) => ({
  enabled: p.enabled, use_shared_dm: p.use_shared_dm, dm_templates: p.dm_templates, match_all: p.match_all, keywords: p.keywords, match_accents: p.match_accents,
  once_per_customer: p.once_per_customer, hide_comment: p.hide_comment, auto_like: p.auto_like, auto_reply: p.auto_reply, reply_templates: p.reply_templates,
});

/** Kiểm cấu hình một bài trước khi lưu: từ khoá, câu chữ của mẫu riêng, Instagram không thích bình luận. Trả cấu hình đã chuẩn hoá. */
async function checkPost(b: z.infer<typeof postBody>, meta: PageMeta): Promise<PostConfig> {
  const keywords = cleanKeywords(b.keywords);
  if (!b.match_all && !keywords.length) throw new HttpError(400, 'Cần ít nhất một từ khoá, hoặc chọn "Mọi bình luận"');
  if (!b.use_shared_dm && !b.dm_templates.length) throw new HttpError(400, 'Nội dung riêng cần ít nhất một mẫu tin nhắn riêng, hoặc chọn dùng Mẫu chung');
  if (b.auto_like && !canLikeComment(meta.platform)) throw new HttpError(400, 'Instagram không có API thích bình luận');
  return {
    use_shared_dm: b.use_shared_dm, dm_templates: b.use_shared_dm ? [] : b.dm_templates, match_all: b.match_all, keywords: b.match_all ? [] : keywords, match_accents: b.match_accents,
    once_per_customer: b.once_per_customer, hide_comment: b.hide_comment, auto_like: b.auto_like, auto_reply: b.auto_reply, reply_templates: b.reply_templates,
  };
}

/** Câu chữ của mẫu riêng theo biến và giới hạn của gian. */
async function checkPostText(pageId: number, cfg: PostConfig, meta: PageMeta): Promise<void> {
  if (!cfg.dm_templates.length && !cfg.reply_templates.length) return;
  const shared = (await loadShared(pageId)).value;
  const reply = (await loadReplySet(pageId)).value;
  const lengths = lengthsFor(shared, reply);
  const kbBanned = await kbBannedOf(meta);
  for (const [i, t] of cfg.dm_templates.entries()) {
    const p = templateProblem(`Mẫu tin nhắn riêng ${i + 1}`, t, { allowed: DM_ALLOWED, lengths, limit: PLATFORM_TEXT_LIMIT[meta.platform], kbBanned });
    if (p) throw new HttpError(400, p);
  }
  for (const [i, t] of cfg.reply_templates.entries()) {
    const p = templateProblem(`Mẫu trả lời bình luận ${i + 1}`, t, { allowed: COMMENT_REPLY_VARS, lengths, kbBanned });
    if (p) throw new HttpError(400, p);
  }
}

/** Bật được khi có nội dung để gửi: mẫu riêng của bài, hoặc Mẫu chung đã lưu. */
async function assertCanEnable(pageId: number, cfg: PostConfig, meta: PageMeta): Promise<void> {
  needSupported(meta);
  if (cfg.use_shared_dm && !(await loadShared(pageId)).saved) throw new HttpError(409, 'Gian chưa soạn Mẫu chung. Soạn và lưu Mẫu chung, hoặc dùng nội dung riêng cho bài này, rồi bật lại');
  if (cfg.auto_like && !canLikeComment(meta.platform)) throw new HttpError(400, 'Instagram không có API thích bình luận');
}

const postOut = (r: PostAutoInbox | null, image: ReturnType<typeof imageOut>, pending: number) => ({
  exists: r !== null,
  id: r?.id ?? null,
  enabled_at: r?.enabled_at ?? null,
  ...(r ? snap(r) : snap({ ...DEFAULT_POST, enabled: false })),
  image,
  pending,
});

pkAutoInboxRoutes.get('/:pageId/posts', async (c) => {
  const { page } = await pageAccess(c.get('user'), pageIdOf(c));
  const rows = (await query<PostAutoInbox>(`SELECT ${POST_COLS} FROM post_auto_inbox WHERE page_id=$1 ORDER BY enabled DESC, updated_at DESC`, [page.id])).map(toPost);
  const pending = await pendingByPost([page.id]);
  return c.json({ items: rows.map((r) => ({ id: r.id, post_ref: r.post_ref, enabled: r.enabled, auto_like: r.auto_like, auto_reply: r.auto_reply, hide_comment: r.hide_comment, pending: pending.get(`${page.id}:${r.post_ref}`) ?? 0 })), counts: await counts(page.id) });
});

pkAutoInboxRoutes.get('/:pageId/posts/:postRef', async (c) => {
  const { page, role } = await pageAccess(c.get('user'), pageIdOf(c));
  const ref = postRefOf(c);
  const rec = await loadPostAutoInbox(page.id, ref);
  const pending = await pendingByPost([page.id]);
  return c.json({ ...postOut(rec, imageOut(await imageOf(page.id, ref)), pending.get(`${page.id}:${ref}`) ?? 0), can_edit: roleRank(role) >= roleRank(EDIT_ROLE) });
});

async function savePost(c: Context<AppEnv>, enabledOverride: boolean | undefined, body: z.infer<typeof postBody>): Promise<Response> {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), EDIT_ROLE, EDIT_MSG);
  const ref = postRefOf(c);
  const meta = await pageMeta(page.id);
  needSupported(meta);
  if (!(await postExists(page.id, ref))) throw new HttpError(404, 'Không thấy bài viết này ở gian');
  const old = await loadPostAutoInbox(page.id, ref);
  const cfg = await checkPost(body, meta);
  await checkPostText(page.id, cfg, meta);
  const enabled = enabledOverride ?? body.enabled ?? old?.enabled ?? false;
  if (enabled) await assertCanEnable(page.id, cfg, meta);
  const row = await one<PostAutoInbox>(
    `INSERT INTO post_auto_inbox (page_id, post_ref, enabled, enabled_at, use_shared_dm, dm_templates, match_all, keywords, match_accents, once_per_customer, hide_comment, auto_like, auto_reply, reply_templates, created_by, updated_by)
     VALUES ($1,$2,$3, CASE WHEN $3 THEN now() END, $4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)
     ON CONFLICT (page_id, post_ref) DO UPDATE SET
       enabled=EXCLUDED.enabled,
       enabled_at = CASE WHEN EXCLUDED.enabled AND NOT post_auto_inbox.enabled THEN now() ELSE post_auto_inbox.enabled_at END,
       use_shared_dm=EXCLUDED.use_shared_dm, dm_templates=EXCLUDED.dm_templates, match_all=EXCLUDED.match_all, keywords=EXCLUDED.keywords, match_accents=EXCLUDED.match_accents,
       once_per_customer=EXCLUDED.once_per_customer, hide_comment=EXCLUDED.hide_comment, auto_like=EXCLUDED.auto_like, auto_reply=EXCLUDED.auto_reply,
       reply_templates=EXCLUDED.reply_templates, updated_by=EXCLUDED.updated_by, updated_at=now()
     RETURNING ${POST_COLS}`,
    [page.id, ref, enabled, cfg.use_shared_dm, cfg.dm_templates, cfg.match_all, cfg.keywords, cfg.match_accents, cfg.once_per_customer, cfg.hide_comment, cfg.auto_like, cfg.auto_reply, cfg.reply_templates, user.id],
  );
  const rec = toPost(row!);
  // Tắt: việc đang chờ (kể cả bị dồn sang hôm sau) đến hạn ngay để worker bỏ qua và chuyển hội thoại cho nhân viên, không còn tin nào được gửi
  if (!enabled) await query("UPDATE comment_rule_actions SET not_before = now() WHERE auto_inbox_id=$1 AND status='queued' AND not_before > now()", [rec.id]);
  const was = old ? snap(old) : undefined;
  await audit(user.id, 'AUTO_INBOX_POST_UPDATE', 'post_auto_inbox', rec.id, was, { page_id: page.id, post_ref: ref, ...snap(rec) });
  const pending = await pendingByPost([page.id]);
  return c.json({ ...postOut(rec, imageOut(await imageOf(page.id, ref)), pending.get(`${page.id}:${ref}`) ?? 0), can_edit: true });
}

pkAutoInboxRoutes.put('/:pageId/posts/:postRef', async (c) => savePost(c, undefined, await parseBody(c, postBody)));

/** Bật, tắt nhanh một bài giữ nguyên cấu hình (bài chưa có bản ghi: tạo với cấu hình mặc định, dùng Mẫu chung). */
pkAutoInboxRoutes.put('/:pageId/posts/:postRef/enabled', async (c) => {
  const { enabled } = await parseBody(c, z.object({ enabled: z.boolean() }));
  const page = pageIdOf(c);
  const old = await loadPostAutoInbox(page, postRefOf(c));
  const base = old ? { ...DEFAULT_POST, ...old } : DEFAULT_POST;
  const parsed = postBody.safeParse({ ...base, enabled });
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Cấu hình của bài không hợp lệ, mở cấu hình và lưu lại');
  return savePost(c, enabled, parsed.data);
});

pkAutoInboxRoutes.put('/:pageId/posts/:postRef/image', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), EDIT_ROLE, EDIT_MSG);
  const ref = postRefOf(c);
  if (!(await postExists(page.id, ref))) throw new HttpError(404, 'Không thấy bài viết này ở gian');
  return c.json({ image: await uploadImage(c, page.id, ref, user.id) });
});
pkAutoInboxRoutes.delete('/:pageId/posts/:postRef/image', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), EDIT_ROLE, EDIT_MSG);
  await removeImage(page.id, postRefOf(c), user.id);
  return c.json({ ok: true });
});

// ---- Nhật ký và xem trước ----

/** 20 lần chạy gần nhất của gian; ?post_ref= chỉ lấy của một bài. */
pkAutoInboxRoutes.get('/:pageId/log', async (c) => {
  const { page } = await pageAccess(c.get('user'), pageIdOf(c));
  const ref = c.req.query('post_ref');
  if (ref !== undefined && !/^[A-Za-z0-9_.:-]{1,200}$/.test(ref)) throw new HttpError(400, 'Mã bài viết không hợp lệ');
  return c.json({ items: await query(LOG_SQL, [page.id, ref ?? null]), counts: await counts(page.id) });
});

const previewBody = z.object({
  kind: z.enum(['dm', 'reply']),
  /** Mẫu đang soạn (chưa lưu); bỏ trống thì lấy mẫu đã lưu của gian (hoặc của bài nếu có post_ref) */
  templates: z.array(z.string().trim().min(1).max(1000)).min(1).max(10).optional(),
  post_ref: z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/).optional(),
  /** Danh sách biến đang soạn (chưa lưu) */
  variables: z.object({
    male: z.string().trim().min(1).max(20).optional(), female: z.string().trim().min(1).max(20).optional(), unknown: z.string().trim().min(1).max(20).optional(),
    closings: z.array(z.string().trim().min(1).max(120)).max(10).optional(), greetings: greetingsSchema.optional(), emojis: emojisSchema.optional(),
  }).optional(),
  full_name: z.string().trim().max(60).default('Lan'),
  /** Số câu mỗi loại khách */
  count: z.number().int().min(1).max(5).default(2),
});

/** Xem trước câu sinh ra với khách nam, nữ, chưa rõ giới tính. Không gửi gì, không ghi gì. */
pkAutoInboxRoutes.post('/:pageId/preview', async (c) => {
  const { page } = await pageAccess(c.get('user'), pageIdOf(c));
  const b = await parseBody(c, previewBody);
  const meta = await pageMeta(page.id);
  const shared = (await loadShared(page.id)).value;
  const reply = (await loadReplySet(page.id)).value;
  const rec = b.post_ref ? await loadPostAutoInbox(page.id, b.post_ref) : null;
  const v = b.variables ?? {};
  const lists = { male: v.male ?? reply.male, female: v.female ?? reply.female, unknown: v.unknown ?? reply.unknown, closings: v.closings ?? reply.closings };
  const greetings = v.greetings ?? shared.greetings;
  const emojis = v.emojis ?? shared.emojis;
  const templates = b.templates ?? (b.kind === 'dm' ? (rec && !rec.use_shared_dm ? rec.dm_templates : shared.dm_templates) : rec?.reply_templates.length ? rec.reply_templates : reply.templates);
  const lengths = lengthsFor({ ...shared, greetings, emojis }, { ...reply, ...lists });
  const kbBanned = await kbBannedOf(meta);
  for (const [i, t] of templates.entries()) {
    const p = templateProblem(`Mẫu ${i + 1}`, t, {
      allowed: b.kind === 'dm' ? DM_ALLOWED : COMMENT_REPLY_VARS, lengths, limit: b.kind === 'dm' ? PLATFORM_TEXT_LIMIT[meta.platform] : undefined, kbBanned,
    });
    if (p) throw new HttpError(400, p);
  }
  const now = new Date();
  const sample = (gender: 'male' | 'female' | null): string[] => Array.from({ length: b.count }, () => {
    const ctx = { ...lists, greetings, emojis, name: gender === null ? null : b.full_name, page: page.name, gender, now };
    if (b.kind === 'dm') return buildText(pick(templates, Math.random) ?? '', ctx, Math.random);
    const cfg: PrivateReplyCommentValue = { ...reply, ...lists, templates };
    return renderCommentReply(cfg, { name: ctx.name, page: ctx.page, gender, greetings, emojis, now }).text;
  });
  return c.json({ male: sample('male'), female: sample('female'), unknown: sample(null) });
});
