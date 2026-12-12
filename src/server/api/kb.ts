// Sổ tay: dòng nội dung có phiên bản, lịch sử, và đề xuất chờ duyệt.
import type { PoolClient } from 'pg';
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query, withTx } from '../../db/index.js';
import { ADMIN_SECTION, KB_SECTIONS, type KbSection } from '../../shared/types.js';
import { audit } from '../audit.js';
import { requireRole } from '../access.js';
import type { AppEnv, AuthUser } from '../auth-middleware.js';
import { HttpError, idParam, parseBody, parseQuery } from '../util.js';

export const kbRoutes = new Hono<AppEnv>();

/** Sửa sổ tay: từ Trưởng nhóm CS trở lên; Chăm sóc khách chỉ đọc. */
const canEdit = requireRole('lead', 'Chỉ Trưởng nhóm CS trở lên sửa được sổ tay');

const section = z.enum(KB_SECTIONS as [KbSection, ...KbSection[]]);
const keywords = z.array(z.string().trim().min(1).max(60)).max(30);
const title = z.string().trim().min(1).max(300);
const bodyText = z.string().trim().min(1).max(8000);

interface KbRow {
  id: number;
  bot_id: number;
  section: string;
  title: string;
  body: string;
  keywords: string[];
  source_note: string | null;
  status: string;
  version: number;
  updated_at: string;
}

async function insertHistory(cl: PoolClient, row: Pick<KbRow, 'id' | 'version' | 'title' | 'body'>, userId: number, note: string): Promise<void> {
  await cl.query('INSERT INTO kb_item_history (item_id, version, title, body, changed_by, change_note) VALUES ($1,$2,$3,$4,$5,$6)', [row.id, row.version, row.title, row.body, userId, note]);
}

/** Mục Quản trị chỉ Quản trị thêm, sửa, ngưng (bot ưu tiên mục này hơn mọi mục khác nên không để vai thấp hơn đổi). */
function assertSectionWrite(user: AuthUser, sectionKey: string): void {
  if (sectionKey === ADMIN_SECTION && user.role !== 'admin') throw new HttpError(403, 'Chỉ Quản trị sửa được mục Quản trị của sổ tay');
}

async function assertBot(botId: number): Promise<void> {
  if (!(await one('SELECT 1 FROM bots WHERE id=$1', [botId]))) throw new HttpError(400, 'Bot không tồn tại');
}

// ---- Đề xuất (khai báo trước /:id để không bị nuốt) ----

kbRoutes.get('/suggestions', async (c) => {
  const q = parseQuery(c, z.object({ bot_id: z.coerce.number().int().positive().optional(), status: z.enum(['pending', 'approved', 'rejected']).default('pending') }));
  const rows = await query(
    `SELECT s.id, s.bot_id, s.section, s.item_id, s.title, s.body, s.rationale, s.source_turn_ids, s.status, s.created_at,
            i.title AS item_title, i.body AS item_body
     FROM kb_suggestions s LEFT JOIN kb_items i ON i.id = s.item_id
     WHERE s.status=$1 AND ($2::bigint IS NULL OR s.bot_id=$2) ORDER BY s.created_at DESC LIMIT 200`,
    [q.status, q.bot_id ?? null],
  );
  return c.json({ suggestions: rows });
});

kbRoutes.post('/suggestions/:id/approve', canEdit, async (c) => {
  const id = idParam(c);
  const edit = await parseBody(c, z.object({ title: title.optional(), body: bodyText.optional() }));
  const user = c.get('user');
  const result = await withTx(async (cl) => {
    const sug = (await cl.query<{ id: number; bot_id: number; section: string; item_id: number | null; title: string; body: string; status: string }>('SELECT * FROM kb_suggestions WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!sug) throw new HttpError(404, 'Không thấy đề xuất');
    if (sug.status !== 'pending') throw new HttpError(409, 'Đề xuất này đã được xử lý');
    assertSectionWrite(user, sug.section);
    const newTitle = edit.title ?? sug.title;
    const newBody = edit.body ?? sug.body;
    let itemId = sug.item_id;
    let item: KbRow | undefined;
    if (itemId) {
      item = (await cl.query<KbRow>('UPDATE kb_items SET title=$2, body=$3, version=version+1, status=\'active\', updated_by=$4, updated_at=now() WHERE id=$1 RETURNING *', [itemId, newTitle, newBody, user.id])).rows[0];
    }
    if (!item) {
      if (!(KB_SECTIONS as string[]).includes(sug.section)) throw new HttpError(400, 'Đề xuất có mục sổ tay không hợp lệ');
      item = (await cl.query<KbRow>('INSERT INTO kb_items (bot_id, section, title, body, updated_by) VALUES ($1,$2,$3,$4,$5) RETURNING *', [sug.bot_id, sug.section, newTitle, newBody, user.id])).rows[0];
      itemId = item!.id;
    }
    await insertHistory(cl, item!, user.id, `Duyệt đề xuất #${id}`);
    await cl.query("UPDATE kb_suggestions SET status='approved', decided_by=$2, decided_at=now(), item_id=$3 WHERE id=$1", [id, user.id, itemId]);
    return { itemId: itemId!, version: item!.version };
  });
  await audit(user.id, 'KB_SUGGESTION_APPROVE', 'kb_suggestion', id, undefined, { item_id: result.itemId, edited: !!(edit.title || edit.body) });
  return c.json({ ok: true, item_id: result.itemId });
});

kbRoutes.post('/suggestions/:id/reject', canEdit, async (c) => {
  const id = idParam(c);
  const row = await one<{ id: number }>("UPDATE kb_suggestions SET status='rejected', decided_by=$2, decided_at=now() WHERE id=$1 AND status='pending' RETURNING id", [id, c.get('user').id]);
  if (!row) throw new HttpError(409, 'Không thấy đề xuất đang chờ');
  await audit(c.get('user').id, 'KB_SUGGESTION_REJECT', 'kb_suggestion', id);
  return c.json({ ok: true });
});

// ---- Dòng sổ tay ----

kbRoutes.get('/', async (c) => {
  const q = parseQuery(c, z.object({ bot_id: z.coerce.number().int().positive(), section: section.optional() }));
  const rows = await query<KbRow>(
    `SELECT id, bot_id, section, title, body, keywords, source_note, status, version, updated_at FROM kb_items
     WHERE bot_id=$1 AND ($2::text IS NULL OR section=$2) ORDER BY section, status, title LIMIT 1000`,
    [q.bot_id, q.section ?? null],
  );
  return c.json({ items: rows });
});

kbRoutes.get('/:id/history', async (c) => {
  const rows = await query(
    `SELECT h.version, h.title, h.body, h.change_note, h.changed_at, u.display_name AS changed_by
     FROM kb_item_history h LEFT JOIN users u ON u.id = h.changed_by WHERE h.item_id=$1 ORDER BY h.version DESC LIMIT 50`,
    [idParam(c)],
  );
  return c.json({ history: rows });
});

kbRoutes.post('/', canEdit, async (c) => {
  const b = await parseBody(c, z.object({ bot_id: z.coerce.number().int().positive(), section, title, body: bodyText, keywords: keywords.optional(), source_note: z.string().trim().max(300).nullish() }));
  await assertBot(b.bot_id);
  const user = c.get('user');
  assertSectionWrite(user, b.section);
  const item = await withTx(async (cl) => {
    const row = (await cl.query<KbRow>('INSERT INTO kb_items (bot_id, section, title, body, keywords, source_note, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [b.bot_id, b.section, b.title, b.body, b.keywords ?? [], b.source_note ?? null, user.id])).rows[0]!;
    await insertHistory(cl, row, user.id, 'Tạo mới');
    return row;
  });
  await audit(user.id, 'KB_CREATE', 'kb_item', item.id, undefined, { section: item.section, title: item.title });
  return c.json({ item });
});

kbRoutes.patch('/:id', canEdit, async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, z.object({ title: title.optional(), body: bodyText.optional(), keywords: keywords.optional(), source_note: z.string().trim().max(300).nullish(), status: z.enum(['active', 'disabled']).optional(), change_note: z.string().trim().max(200).optional() }));
  const user = c.get('user');
  const out = await withTx(async (cl) => {
    const old = (await cl.query<KbRow>('SELECT * FROM kb_items WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!old) throw new HttpError(404, 'Không thấy dòng sổ tay');
    assertSectionWrite(user, old.section);
    const contentChanged = (b.title !== undefined && b.title !== old.title) || (b.body !== undefined && b.body !== old.body);
    const row = (
      await cl.query<KbRow>(
        `UPDATE kb_items SET title=$2, body=$3, keywords=$4, source_note=$5, status=$6, version=version+$7, updated_by=$8, updated_at=now() WHERE id=$1 RETURNING *`,
        [id, b.title ?? old.title, b.body ?? old.body, b.keywords ?? old.keywords, b.source_note === undefined ? old.source_note : b.source_note, b.status ?? old.status, contentChanged ? 1 : 0, user.id],
      )
    ).rows[0]!;
    if (contentChanged) await insertHistory(cl, row, user.id, b.change_note ?? 'Sửa nội dung');
    return { old, row };
  });
  await audit(user.id, 'KB_UPDATE', 'kb_item', id, { title: out.old.title, status: out.old.status, version: out.old.version }, { title: out.row.title, status: out.row.status, version: out.row.version });
  return c.json({ item: out.row });
});

// Không xoá hẳn: chỉ ngưng dùng để còn lịch sử
kbRoutes.delete('/:id', canEdit, async (c) => {
  const id = idParam(c);
  const cur = await one<{ section: string }>('SELECT section FROM kb_items WHERE id=$1', [id]);
  if (cur) assertSectionWrite(c.get('user'), cur.section);
  const row = await one<KbRow>("UPDATE kb_items SET status='disabled', updated_by=$2, updated_at=now() WHERE id=$1 RETURNING *", [id, c.get('user').id]);
  if (!row) throw new HttpError(404, 'Không thấy dòng sổ tay');
  await audit(c.get('user').id, 'KB_DISABLE', 'kb_item', id, { status: 'active' }, { status: 'disabled' });
  return c.json({ item: row });
});
