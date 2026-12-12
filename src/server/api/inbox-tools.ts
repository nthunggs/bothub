// Công cụ hộp thư: mẫu trả lời nhanh, nhãn, gắn nhãn cho hội thoại, ghi chú về khách.
// Ai vào được hộp thư thì đọc và dùng được; thêm, sửa, xoá mẫu và nhãn cần Trưởng nhóm CS trở lên.
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query } from '../../db/index.js';
import { audit } from '../audit.js';
import { requireRole, SYSTEM_SETTINGS_ROLE } from '../access.js';
import type { AppEnv } from '../auth-middleware.js';
import { HttpError, idParam, parseBody } from '../util.js';
import { loadConv } from './inbox.js';
import { QUICK_REPLY_PRODUCTS_SQL, quickReplyProductsForConversation } from '../quick-reply-products.js';

export const inboxToolRoutes = new Hono<AppEnv>();

export const MAX_QUICK_REPLIES = 200;
export const MAX_LABELS = 50;
export const MAX_LABELS_PER_CONVERSATION = 8;
// Mẫu trả lời nhanh và thẻ dùng chung cho cả đội: cài đặt hệ thống, chỉ Quản trị (khớp Cài đặt › Thẻ, Hỗ trợ trả lời)
const manage = requireRole(SYSTEM_SETTINGS_ROLE, 'Chỉ Quản trị sửa được mẫu trả lời nhanh và thẻ');

/** Ai có ít nhất một gian trong phạm vi mới đọc được mẫu và nhãn. */
const inInbox = requireRole('agent');

/** Postgres báo trùng khoá duy nhất. */
const isDuplicate = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as { code?: string }).code === '23505';

// ---- Mẫu trả lời nhanh ----

/** Ảnh, tệp gắn sẵn của mẫu (bí danh bảng quick_replies là q): [{ id, kind, name, mime, size }] theo thứ tự thêm. */
export const QUICK_REPLY_FILES_SQL = `COALESCE((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'kind', f.kind, 'name', f.file_name, 'mime', f.mime, 'size', f.size_bytes) ORDER BY f.created_at, f.id)
  FROM quick_reply_files f WHERE f.quick_reply_id = q.id), '[]'::jsonb)`;
/** Số ảnh, tệp tối đa gắn vào một mẫu */
export const MAX_QUICK_REPLY_FILES = 5;

const quickReplyBody = z.object({
  shortcut: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{1,24}$/, 'Tên gõ tắt chỉ gồm chữ thường không dấu, số, gạch ngang, tối đa 24 ký tự'),
  body: z.string().trim().min(1, 'Nội dung mẫu đang trống').max(2000),
});

inboxToolRoutes.get('/quick-replies', inInbox, async (c) => {
  const items = await query<{ id: number; shortcut: string; body: string; page_groups: string[]; files: unknown; products: unknown }>(`SELECT q.id, q.shortcut, q.body, q.page_groups, ${QUICK_REPLY_FILES_SQL} AS files, ${QUICK_REPLY_PRODUCTS_SQL} AS products FROM quick_replies q ORDER BY q.shortcut`);
  return c.json({ items: items.map((r) => ({ ...r, id: Number(r.id) })) });
});
/** Sản phẩm của mẫu gửi được vào một hội thoại (tra lại danh mục lúc dùng mẫu) */
inboxToolRoutes.get('/quick-replies/:id/products', inInbox, quickReplyProductsForConversation);

inboxToolRoutes.post('/quick-replies', manage, async (c) => {
  const { shortcut, body } = await parseBody(c, quickReplyBody);
  const user = c.get('user');
  const n = await one<{ n: number }>('SELECT count(*)::int AS n FROM quick_replies');
  if ((n?.n ?? 0) >= MAX_QUICK_REPLIES) throw new HttpError(409, `Đã đủ ${MAX_QUICK_REPLIES} mẫu, xoá bớt mẫu không dùng rồi thêm`);
  try {
    const row = await one<{ id: number }>('INSERT INTO quick_replies (shortcut, body, created_by) VALUES ($1,$2,$3) RETURNING id', [shortcut, body, user.id]);
    await audit(user.id, 'QUICK_REPLY_CREATE', 'quick_reply', Number(row!.id), undefined, { shortcut });
    return c.json({ id: Number(row!.id) });
  } catch (e) {
    if (isDuplicate(e)) throw new HttpError(409, `Đã có mẫu tên /${shortcut}, đặt tên khác`);
    throw e;
  }
});

inboxToolRoutes.put('/quick-replies/:id', manage, async (c) => {
  const id = idParam(c);
  const { shortcut, body } = await parseBody(c, quickReplyBody);
  const user = c.get('user');
  try {
    const row = await one<{ id: number }>('UPDATE quick_replies SET shortcut=$2, body=$3, updated_at=now() WHERE id=$1 RETURNING id', [id, shortcut, body]);
    if (!row) throw new HttpError(404, 'Không thấy mẫu này');
  } catch (e) {
    if (isDuplicate(e)) throw new HttpError(409, `Đã có mẫu tên /${shortcut}, đặt tên khác`);
    throw e;
  }
  await audit(user.id, 'QUICK_REPLY_UPDATE', 'quick_reply', id, undefined, { shortcut });
  return c.json({ ok: true });
});

inboxToolRoutes.delete('/quick-replies/:id', manage, async (c) => {
  const id = idParam(c);
  const row = await one<{ shortcut: string }>('DELETE FROM quick_replies WHERE id=$1 RETURNING shortcut', [id]);
  if (!row) throw new HttpError(404, 'Không thấy mẫu này');
  await audit(c.get('user').id, 'QUICK_REPLY_DELETE', 'quick_reply', id, { shortcut: row.shortcut });
  return c.json({ ok: true });
});

// ---- Nhãn ----

/** Khoá so trùng tên nhãn: không phân biệt hoa thường, kể cả chữ có dấu. */
export const labelKey = (name: string): string => name.normalize('NFC').toLocaleLowerCase('vi-VN');

const labelBody = z.object({
  name: z.string().trim().min(1, 'Tên nhãn đang trống').max(24, 'Tên nhãn tối đa 24 ký tự').transform((s) => s.normalize('NFC')),
  tone: z.number().int().min(0).max(5).default(0),
});

inboxToolRoutes.get('/labels', inInbox, async (c) => {
  // Thẻ đã "ngưng sử dụng" ở Cài đặt không hiện để gắn mới
  const labels = await query<{ id: number; name: string; tone: number }>('SELECT id, name, tone FROM labels WHERE archived_at IS NULL ORDER BY position, name_key');
  return c.json({ labels: labels.map((l) => ({ ...l, id: Number(l.id) })) });
});

inboxToolRoutes.post('/labels', manage, async (c) => {
  const { name, tone } = await parseBody(c, labelBody);
  const user = c.get('user');
  const n = await one<{ n: number }>('SELECT count(*)::int AS n FROM labels');
  if ((n?.n ?? 0) >= MAX_LABELS) throw new HttpError(409, `Đã đủ ${MAX_LABELS} nhãn, xoá bớt nhãn không dùng rồi thêm`);
  try {
    const row = await one<{ id: number }>('INSERT INTO labels (name, name_key, tone, created_by) VALUES ($1,$2,$3,$4) RETURNING id', [name, labelKey(name), tone, user.id]);
    await audit(user.id, 'LABEL_CREATE', 'label', Number(row!.id), undefined, { name, tone });
    return c.json({ id: Number(row!.id) });
  } catch (e) {
    if (isDuplicate(e)) throw new HttpError(409, `Đã có nhãn "${name}"`);
    throw e;
  }
});

inboxToolRoutes.put('/labels/:id', manage, async (c) => {
  const id = idParam(c);
  const { name, tone } = await parseBody(c, labelBody);
  try {
    const row = await one<{ id: number }>('UPDATE labels SET name=$2, name_key=$3, tone=$4 WHERE id=$1 RETURNING id', [id, name, labelKey(name), tone]);
    if (!row) throw new HttpError(404, 'Không thấy nhãn này');
  } catch (e) {
    if (isDuplicate(e)) throw new HttpError(409, `Đã có nhãn "${name}"`);
    throw e;
  }
  await audit(c.get('user').id, 'LABEL_UPDATE', 'label', id, undefined, { name, tone });
  return c.json({ ok: true });
});

/** Xoá nhãn: nhãn cũng rời khỏi mọi hội thoại đang gắn (trả về số hội thoại đó). */
inboxToolRoutes.delete('/labels/:id', manage, async (c) => {
  const id = idParam(c);
  const used = await one<{ n: number }>('SELECT count(*)::int AS n FROM conversation_labels WHERE label_id=$1', [id]);
  const row = await one<{ name: string }>('DELETE FROM labels WHERE id=$1 RETURNING name', [id]);
  if (!row) throw new HttpError(404, 'Không thấy nhãn này');
  await audit(c.get('user').id, 'LABEL_DELETE', 'label', id, { name: row.name, conversations: used?.n ?? 0 });
  return c.json({ ok: true, removed_from: used?.n ?? 0 });
});

// ---- Trên một hội thoại (ai có quyền với gian của hội thoại đó) ----

/** Đặt lại toàn bộ nhãn của hội thoại theo danh sách gửi lên. */
inboxToolRoutes.put('/conversations/:id/labels', async (c) => {
  const id = idParam(c);
  const { label_ids } = await parseBody(c, z.object({ label_ids: z.array(z.number().int().positive()).max(MAX_LABELS_PER_CONVERSATION, `Mỗi hội thoại gắn tối đa ${MAX_LABELS_PER_CONVERSATION} nhãn`) }));
  const user = c.get('user');
  await loadConv(id, user);
  const ids = [...new Set(label_ids)];
  if (ids.length) {
    const found = await query<{ id: number }>('SELECT id FROM labels WHERE id = ANY($1::bigint[])', [ids]);
    if (found.length !== ids.length) throw new HttpError(400, 'Có nhãn đã bị xoá, tải lại rồi thử tiếp');
  }
  // Một câu lệnh: gỡ nhãn không còn trong danh sách, thêm nhãn mới, giữ nguyên nhãn đã có (và người gắn cũ),
  // rồi ghi lịch sử gắn/gỡ vào label_events để màn mới và thống kê thấy cả thao tác từ hộp thư cũ
  try {
    await query(
      `WITH gone AS (DELETE FROM conversation_labels WHERE conversation_id=$1 AND NOT (label_id = ANY($2::bigint[])) RETURNING label_id),
       ins AS (INSERT INTO conversation_labels (conversation_id, label_id, added_by)
               SELECT $1, x, $3 FROM unnest($2::bigint[]) AS x ON CONFLICT DO NOTHING RETURNING label_id),
       ev AS (SELECT label_id, 'remove' AS action FROM gone UNION ALL SELECT label_id, 'add' FROM ins)
       INSERT INTO label_events (conversation_id, label_id, label_name, action, user_id)
       SELECT $1, l.id, l.name, ev.action, $3 FROM ev JOIN labels l ON l.id = ev.label_id`,
      [id, ids, user.id],
    );
  } catch (e) {
    // Nhãn bị xoá đúng lúc đang gắn (vi phạm khoá ngoại)
    if (typeof e === 'object' && e !== null && (e as { code?: string }).code === '23503') throw new HttpError(400, 'Có nhãn đã bị xoá, tải lại rồi thử tiếp');
    throw e;
  }
  await audit(user.id, 'INBOX_LABELS', 'conversation', id, undefined, { label_ids: ids });
  return c.json({ ok: true });
});

/** Ghi chú về khách. Chuỗi rỗng = xoá ghi chú. */
inboxToolRoutes.put('/conversations/:id/note', async (c) => {
  const id = idParam(c);
  const { note } = await parseBody(c, z.object({ note: z.string().trim().max(1000, 'Ghi chú tối đa 1.000 ký tự') }));
  const user = c.get('user');
  await loadConv(id, user);
  await query('UPDATE conversations SET note=$2, note_by=$3, note_at=now() WHERE id=$1', [id, note === '' ? null : note, user.id]);
  // Nhật ký chỉ ghi có sửa và độ dài, không chép nội dung ghi chú
  await audit(user.id, 'INBOX_NOTE', 'conversation', id, undefined, { length: note.length });
  return c.json({ ok: true });
});
