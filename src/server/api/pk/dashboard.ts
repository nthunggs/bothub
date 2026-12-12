// API Bảng điều khiển của giao diện kiểu Pancake, gắn ở /api/pk/dashboard.
// Chỉ trả gian trong phạm vi của người dùng; ghim, ẩn, nhóm gộp trang lưu riêng từng người.
import { Hono } from 'hono';
import { z } from 'zod';
import { audit } from '../../audit.js';
import type { AppEnv } from '../../auth-middleware.js';
import { countGroups, deleteGroup, insertGroup, listGroups, listPages, MAX_GROUP_PAGES, MAX_GROUPS, updateGroup, upsertPrefs, visiblePageIds } from '../../pk-dashboard/repo.js';
import { HttpError, idParam, parseBody } from '../../util.js';

export const pkDashboardRoutes = new Hono<AppEnv>();

pkDashboardRoutes.get('/', async (c) => {
  const user = c.get('user');
  const [pages, groups] = await Promise.all([listPages(user), listGroups(user)]);
  // Nút "Kết nối" dẫn tới trang Kênh cũ, chỉ Quản trị thấy
  return c.json({ pages, groups, can_connect: user.role === 'admin' });
});

const prefsSchema = z
  .object({
    pinned: z.boolean(),
    hidden: z.boolean(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Màu dạng #RRGGBB').nullable(),
  })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Không có gì để đổi');

pkDashboardRoutes.put('/prefs/:pageId', async (c) => {
  const user = c.get('user');
  const pageId = idParam(c, 'pageId');
  const patch = await parseBody(c, prefsSchema);
  if (!(await visiblePageIds(user, [pageId])).length) throw new HttpError(404, 'Không thấy gian');
  const prefs = await upsertPrefs(user.id, pageId, patch);
  await audit(user.id, 'PK_PAGE_PREF', 'page', pageId, undefined, patch);
  return c.json({ ok: true, ...prefs });
});

const nameSchema = z.string().trim().min(1, 'Nhập tên nhóm').max(40, 'Tên nhóm tối đa 40 ký tự');
const idsSchema = z.array(z.number().int().positive()).max(MAX_GROUP_PAGES).transform((a) => [...new Set(a)]);

/** Mọi gian đưa vào phải nằm trong phạm vi; có gian ngoài phạm vi thì 404, không tiết lộ gian đó có tồn tại. */
async function assertAllVisible(user: Parameters<typeof visiblePageIds>[0], ids: number[]): Promise<void> {
  if ((await visiblePageIds(user, ids)).length !== ids.length) throw new HttpError(404, 'Không thấy gian');
}

pkDashboardRoutes.post('/groups', async (c) => {
  const user = c.get('user');
  const body = await parseBody(c, z.object({ name: nameSchema, page_ids: idsSchema }));
  await assertAllVisible(user, body.page_ids);
  if ((await countGroups(user.id)) >= MAX_GROUPS) throw new HttpError(409, `Mỗi người tối đa ${MAX_GROUPS} nhóm`);
  try {
    const g = await insertGroup(user.id, body.name, body.page_ids);
    await audit(user.id, 'PK_GROUP_CREATE', 'page_group', g.id, undefined, { name: g.name, page_ids: g.page_ids });
    return c.json({ ok: true, group: g });
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Đã có nhóm tên này');
    throw e;
  }
});

pkDashboardRoutes.patch('/groups/:id', async (c) => {
  const user = c.get('user');
  const id = idParam(c);
  const body = await parseBody(c, z.object({ name: nameSchema, page_ids: idsSchema }).partial().refine((v) => v.name !== undefined || v.page_ids !== undefined, 'Không có gì để đổi'));
  if (body.page_ids) await assertAllVisible(user, body.page_ids);
  try {
    const g = await updateGroup(user.id, id, body);
    if (!g) throw new HttpError(404, 'Không thấy nhóm');
    await audit(user.id, 'PK_GROUP_UPDATE', 'page_group', id, undefined, body);
    return c.json({ ok: true, group: g });
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Đã có nhóm tên này');
    throw e;
  }
});

pkDashboardRoutes.delete('/groups/:id', async (c) => {
  const user = c.get('user');
  const id = idParam(c);
  if (!(await deleteGroup(user.id, id))) throw new HttpError(404, 'Không thấy nhóm');
  await audit(user.id, 'PK_GROUP_DELETE', 'page_group', id);
  return c.json({ ok: true });
});
