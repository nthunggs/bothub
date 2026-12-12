// API tự động hoá, gắn ở /api/pk/automation:
// - Gửi tin hàng loạt trong khung nền tảng cho phép: chỉ Quản trị (trên mọi gian của đợt); xem trước số khách, xác nhận, dừng.
// Mọi thao tác ghi có nhật ký (audit_log).
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { one, query } from '../../../db/index.js';
import { MAX_IMAGE_BYTES, sniffFile, storeFile } from '../../../inbox/attachments.js';
import {
  createBroadcast, findUpload, loadCandidates, MAX_BROADCAST_TEXT, MAX_RECIPIENTS, recipientSetHash, splitCandidates, stopBroadcast, summarize, type Segment,
} from '../../../inbox/broadcast.js';
import { findBanned } from '../../../worker/guardrails.js';
import { pageScopeSql, requireRole, SYSTEM_SETTINGS_ROLE } from '../../access.js';
import { audit } from '../../audit.js';
import type { AppEnv, AuthUser } from '../../auth-middleware.js';
import { pageAccess } from '../../pk-settings/page-access.js';
import { applySignature } from '../../pk-settings/registry.js';
import { HttpError, idParam, parseBody, parseQuery } from '../../util.js';
import { limitedFormData } from '../inbox.js';

export const pkAutomationRoutes = new Hono<AppEnv>();

// Gửi tin hàng loạt là cài đặt hệ thống (gửi tin cho khách thật): chỉ Quản trị
const BROADCAST_MSG = 'Chỉ Quản trị gửi tin hàng loạt';

// ---- Gửi tin hàng loạt ----

const broadcasts = new Hono<AppEnv>();
broadcasts.use('*', requireRole(SYSTEM_SETTINGS_ROLE, BROADCAST_MSG));

/** Người dùng phải là Quản trị trên mọi gian của đợt. Gian không có hay ngoài phạm vi: 404 như nhau; trong phạm vi mà thiếu vai: 403. */
async function assertAdminOnPages(user: AuthUser, pageIds: number[]): Promise<void> {
  for (const id of pageIds) await pageAccess(user, id, SYSTEM_SETTINGS_ROLE, BROADCAST_MSG);
}

/** Một người chỉ tải một ảnh cùng lúc: tải dồn không làm cạn bộ nhớ máy chủ. */
const uploadingNow = new Set<number>();
/** Thân multipart của một ảnh: ảnh tối đa 8 MB cộng phần đầu, đuôi của form */
const IMAGE_BODY_MAX = MAX_IMAGE_BYTES + 64 * 1024;
const imageTooLarge = (c: Context): Response => c.json({ error: `Ảnh tối đa ${MAX_IMAGE_BYTES / 1024 / 1024} MB` }, 413);

const segmentBody = z.object({
  page_ids: z.array(z.number().int().positive()).min(1, 'Chọn ít nhất một gian').max(50, 'Tối đa 50 gian mỗi đợt'),
  label_ids: z.array(z.number().int().positive()).max(50).default([]),
  within_hours: z.number().int().min(1, 'Khoảng thời gian tối thiểu 1 giờ').max(720, 'Khoảng thời gian tối đa 30 ngày').nullable().default(null),
  image_id: z.uuid('Ảnh không hợp lệ').nullable().default(null),
  /** Nội dung tin (không bắt buộc khi xem trước): để kiểm giới hạn ký tự của từng nền tảng (Instagram 1000, kể cả chữ ký) */
  text: z.string().trim().max(MAX_BROADCAST_TEXT, `Tin tối đa ${MAX_BROADCAST_TEXT} ký tự`).optional(),
});

async function prepareSegment(user: AuthUser, b: z.infer<typeof segmentBody>) {
  const seg: Segment = { page_ids: [...new Set(b.page_ids)], label_ids: [...new Set(b.label_ids)], within_hours: b.within_hours };
  await assertAdminOnPages(user, seg.page_ids);
  if (b.image_id && !(await findUpload(b.image_id, user.id))) throw new HttpError(400, 'Ảnh đã tải lên không còn, chọn lại ảnh');
  const list = await loadCandidates(seg);
  if (list.length > MAX_RECIPIENTS) throw new HttpError(400, `Nhóm khách quá lớn (hơn ${MAX_RECIPIENTS.toLocaleString('vi-VN')} người), thu hẹp theo thẻ hoặc thời gian nhắn`);
  return { seg, split: splitCandidates(list, new Date(), b.image_id !== null, b.text ? await signedLengths(seg.page_ids, b.text) : undefined) };
}

/** Số ký tự của tin ở từng gian sau khi thêm chữ ký của gian (Cài đặt › Công cụ), đúng như lúc gửi. */
async function signedLengths(pageIds: number[], text: string): Promise<Map<number, number>> {
  const sigs = await query<{ page_id: number; value: unknown }>("SELECT page_id, value FROM page_settings WHERE key='signature' AND page_id = ANY($1::bigint[])", [pageIds]);
  const byPage = new Map(sigs.map((r) => [Number(r.page_id), r.value]));
  return new Map(pageIds.map((id) => [id, applySignature(text, byPage.get(id)).length]));
}

broadcasts.get('/options', async (c) => {
  const user = c.get('user');
  const scope = pageScopeSql(user, 'p', { minRole: SYSTEM_SETTINGS_ROLE });
  const pages = await query<{ id: number; name: string; code: string | null; platform: string; channel_kind: string }>(
    `SELECT p.id, p.name, p.code, p.platform, p.channel_kind FROM pages p WHERE ${scope.sql} ORDER BY p.name, p.id`,
    scope.params,
  );
  const labels = await query<{ id: number; name: string; color: string | null }>('SELECT id, name, color FROM labels WHERE archived_at IS NULL ORDER BY position, id');
  return c.json({ pages: pages.map((p) => ({ ...p, id: Number(p.id) })), labels: labels.map((l) => ({ ...l, id: Number(l.id) })), max_text: MAX_BROADCAST_TEXT });
});

/** Ảnh cho tin hàng loạt (một ảnh, tối đa 8 MB). Kiểm vai trước khi đọc thân; thân bị cắt theo giới hạn chung của tải tệp. */
broadcasts.post('/image', async (c) => {
  const user = c.get('user');
  if (Number(c.req.header('content-length') ?? 0) > IMAGE_BODY_MAX) return imageTooLarge(c);
  if (uploadingNow.has(user.id)) throw new HttpError(409, 'Đang tải một ảnh lên, đợi xong rồi thử tiếp', { code: 'busy' });
  uploadingNow.add(user.id);
  try {
    return await receiveImage(c, user.id);
  } finally {
    uploadingNow.delete(user.id);
  }
});

/** Đọc thân có cắt theo luồng ở 8 MB (cả khi không có Content-Length), nhận dạng ảnh theo nội dung rồi lưu. */
async function receiveImage(c: Context<AppEnv>, userId: number): Promise<Response> {
  const read = await limitedFormData(c, IMAGE_BODY_MAX, imageTooLarge);
  if (read instanceof Response) return read;
  const part = read.get('file');
  if (!part || typeof part === 'string') throw new HttpError(400, 'Chưa chọn ảnh');
  if (part.size > MAX_IMAGE_BYTES) throw new HttpError(400, `Ảnh tối đa ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
  const data = Buffer.from(await part.arrayBuffer());
  const sniffed = sniffFile(data, part.name);
  if (!sniffed.ok) throw new HttpError(400, sniffed.error);
  if (sniffed.kind !== 'image') throw new HttpError(400, 'Chỉ gửi kèm được ảnh (jpg, png, webp, gif)');
  const f = await storeFile(data, sniffed, part.name);
  await query(
    'INSERT INTO broadcast_uploads (id, kind, file_name, mime, size_bytes, sha256, storage_path, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [f.id, 'image', f.name, f.mime, f.size, f.sha256, f.path, userId],
  );
  return c.json({ id: f.id, name: f.name, mime: f.mime, size: f.size });
}

broadcasts.post('/preview', async (c) => {
  const { split } = await prepareSegment(c.get('user'), await parseBody(c, segmentBody));
  return c.json(summarize(split));
});

const createBody = segmentBody.extend({
  text: z.string().trim().min(1, 'Nội dung tin đang trống').max(MAX_BROADCAST_TEXT, `Tin tối đa ${MAX_BROADCAST_TEXT} ký tự`),
  confirm_eligible: z.number().int().min(0),
  /** Dấu danh sách khách nhận được do màn xem trước trả về (set_hash) */
  confirm_hash: z.string().regex(/^[0-9a-f]{64}$/, 'Thiếu dấu danh sách khách, bấm xem lại số khách rồi gửi'),
});

broadcasts.post('/', async (c) => {
  const user = c.get('user');
  const b = await parseBody(c, createBody);
  const banned = findBanned(b.text);
  if (banned.length) throw new HttpError(400, `Tin có cụm cấm: ${banned.map((x) => `"${x}"`).join(', ')}`);
  const { seg, split } = await prepareSegment(user, b);
  if (split.eligible.length === 0) throw new HttpError(400, 'Không có khách nào còn trong khung gửi được');
  // Người dùng phải đã thấy đúng danh sách khách sẽ nhận (không chỉ đúng số): danh sách đổi (khách vừa quá khung, khách khác vừa nhắn)
  // thì xem lại rồi xác nhận lần nữa
  const hash = recipientSetHash(split);
  if (split.eligible.length !== b.confirm_eligible || hash !== b.confirm_hash) {
    throw new HttpError(409, `Danh sách khách nhận được vừa đổi (nay ${split.eligible.length} khách), xem lại rồi xác nhận`, { code: 'count_changed', eligible: split.eligible.length, set_hash: hash });
  }
  // Bấm đúp, hai tab: kiểm đợt trùng trong cùng giao dịch tạo đợt, có khoá theo người tạo
  const id = await createBroadcast({ ...seg, text: b.text, image_id: b.image_id, created_by: user.id }, split);
  if (id === null) throw new HttpError(409, 'Đợt gửi này vừa được tạo');
  await audit(user.id, 'BROADCAST_CREATE', 'broadcast', id, undefined, {
    page_ids: seg.page_ids, label_ids: seg.label_ids, within_hours: seg.within_hours, eligible: split.eligible.length, skipped: split.skipped.length,
    image: b.image_id !== null, text_length: b.text.length,
  });
  return c.json({ id, eligible: split.eligible.length, skipped: split.skipped.length });
});

interface BroadcastRow {
  id: number;
  text: string;
  status: string;
  total: number;
  eligible: number;
  page_ids: number[];
  label_ids: number[];
  within_hours: number | null;
  has_image: boolean;
  image_id: string | null;
  created_by_name: string | null;
  created_at: string;
  finished_at: string | null;
  counts: Record<string, number> | null;
}

const BROADCAST_COLS = `b.id, b.text, b.status, b.total, b.eligible, b.page_ids, b.label_ids, b.within_hours, b.image_id, b.image_id IS NOT NULL AS has_image,
  u.display_name AS created_by_name, b.created_at, b.finished_at,
  (SELECT jsonb_object_agg(s.status, s.n) FROM (SELECT status, count(*)::int AS n FROM broadcast_recipients WHERE broadcast_id = b.id GROUP BY status) s) AS counts`;

const shapeBroadcast = (b: BroadcastRow) => ({ ...b, id: Number(b.id), page_ids: b.page_ids.map(Number), label_ids: b.label_ids.map(Number), counts: b.counts ?? {} });

broadcasts.get('/', async (c) => {
  const user = c.get('user');
  const q = parseQuery(c, z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) }));
  const scope = pageScopeSql(user, 'p', { minRole: SYSTEM_SETTINGS_ROLE, param: 2 });
  // Chỉ đợt mà mọi gian đều trong phạm vi Quản trị của người xem
  const rows = await query<BroadcastRow>(
    `SELECT ${BROADCAST_COLS} FROM broadcasts b LEFT JOIN users u ON u.id = b.created_by
     WHERE NOT EXISTS (SELECT 1 FROM unnest(b.page_ids) AS x(pid) LEFT JOIN pages p ON p.id = x.pid WHERE p.id IS NULL OR NOT (${scope.sql}))
     ORDER BY b.id DESC LIMIT $1`,
    [q.limit, ...scope.params],
  );
  return c.json({ broadcasts: rows.map(shapeBroadcast) });
});

async function loadBroadcast(user: AuthUser, id: number): Promise<BroadcastRow> {
  const b = await one<BroadcastRow>(`SELECT ${BROADCAST_COLS} FROM broadcasts b LEFT JOIN users u ON u.id = b.created_by WHERE b.id=$1`, [id]);
  if (!b) throw new HttpError(404, 'Không thấy đợt gửi này');
  try {
    await assertAdminOnPages(user, b.page_ids.map(Number));
  } catch (e) {
    // Thiếu quyền với một gian của đợt: coi như không có đợt này. Lỗi khác (DB…) thì báo đúng lỗi
    if (e instanceof HttpError) throw new HttpError(404, 'Không thấy đợt gửi này');
    throw e;
  }
  return b;
}

broadcasts.get('/:id', async (c) => {
  const b = await loadBroadcast(c.get('user'), idParam(c));
  const recipients = await query(
    `SELECT r.id, r.conversation_id, r.page_id, p.name AS page_name, p.platform, r.customer_name, r.status, r.reason, r.finished_at
     FROM broadcast_recipients r JOIN pages p ON p.id = r.page_id WHERE r.broadcast_id=$1
     ORDER BY CASE r.status WHEN 'sending' THEN 0 WHEN 'queued' THEN 1 WHEN 'failed' THEN 2 WHEN 'unknown' THEN 3 WHEN 'sent' THEN 4 ELSE 5 END, r.id LIMIT 2000`,
    [b.id],
  );
  return c.json({ broadcast: shapeBroadcast(b), recipients });
});

broadcasts.post('/:id/stop', async (c) => {
  const user = c.get('user');
  const b = await loadBroadcast(user, idParam(c));
  const stopped = await stopBroadcast(Number(b.id), user.id);
  if (!stopped) throw new HttpError(409, 'Đợt gửi này đã dừng hoặc đã xong');
  const left = await one<{ n: number }>("SELECT count(*)::int AS n FROM broadcast_recipients WHERE broadcast_id=$1 AND status='cancelled'", [b.id]);
  await audit(user.id, 'BROADCAST_STOP', 'broadcast', b.id, { status: 'running' }, { status: 'stopped', cancelled: left?.n ?? 0 });
  return c.json({ ok: true, cancelled: left?.n ?? 0 });
});

// Gắn sau khi đã khai báo hết đường của nhóm (Hono chép danh sách đường lúc gọi route)
pkAutomationRoutes.route('/broadcasts', broadcasts);
