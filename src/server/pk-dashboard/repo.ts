// Truy vấn Bảng điều khiển: gian trong phạm vi kèm ghim/ẩn của từng người, nhóm gộp trang.
import { one, query } from '../../db/index.js';
import { pageScopeSql, type PageScopeSql } from '../access.js';
import { avatarUrlSql } from '../page-avatar.js';
import type { AuthUser } from '../auth-middleware.js';

export interface DashboardPage {
  id: number;
  name: string;
  platform: string;
  code: string | null;
  pancake_page_id: string;
  pinned: boolean;
  hidden: boolean;
  color: string | null;
  /** Địa chỉ nội bộ của logo gian, null khi chưa có */
  avatar_url: string | null;
}

export interface PageGroup {
  id: number;
  name: string;
  page_ids: number[];
}

export const MAX_GROUPS = 20;
export const MAX_GROUP_PAGES = 100; // khớp giới hạn của Hội thoại, Thống kê, Bài viết

type Subject = Pick<AuthUser, 'role' | 'scopes'>;

/** Gian trong phạm vi của người dùng, kèm ghim/ẩn/màu riêng của họ. */
export async function listPages(user: Pick<AuthUser, 'id' | 'role' | 'scopes'>): Promise<DashboardPage[]> {
  const scope: PageScopeSql = pageScopeSql(user, 'p', { param: 2 });
  return query<DashboardPage>(
    `SELECT p.id, p.name, p.platform, p.code, p.pancake_page_id, ${avatarUrlSql('p')},
            COALESCE(u.pinned, false) AS pinned, COALESCE(u.hidden, false) AS hidden, u.color
     FROM pages p LEFT JOIN user_page_prefs u ON u.page_id = p.id AND u.user_id = $1
     WHERE ${scope.sql}
     ORDER BY COALESCE(u.pinned, false) DESC, p.platform, p.name, p.id`,
    [user.id, ...scope.params],
  );
}

/** Trong các id đưa vào, trả những id người dùng thấy được (theo phạm vi). */
export async function visiblePageIds(user: Subject, ids: number[]): Promise<number[]> {
  if (!ids.length) return [];
  const scope = pageScopeSql(user, 'p', { param: 2 });
  const rows = await query<{ id: number }>(`SELECT p.id FROM pages p WHERE p.id = ANY($1::bigint[]) AND ${scope.sql}`, [ids, ...scope.params]);
  return rows.map((r) => Number(r.id));
}

export async function upsertPrefs(userId: number, pageId: number, patch: { pinned?: boolean; hidden?: boolean; color?: string | null }): Promise<{ pinned: boolean; hidden: boolean; color: string | null }> {
  const colorSet = patch.color !== undefined;
  const row = await one<{ pinned: boolean; hidden: boolean; color: string | null }>(
    `INSERT INTO user_page_prefs (user_id, page_id, pinned, hidden, color)
     VALUES ($1,$2, COALESCE($3::boolean,false), COALESCE($4::boolean,false), CASE WHEN $5::boolean THEN $6::text END)
     ON CONFLICT (user_id, page_id) DO UPDATE SET
       pinned = COALESCE($3::boolean, user_page_prefs.pinned),
       hidden = COALESCE($4::boolean, user_page_prefs.hidden),
       color = CASE WHEN $5::boolean THEN $6::text ELSE user_page_prefs.color END,
       updated_at = now()
     RETURNING pinned, hidden, color`,
    [userId, pageId, patch.pinned ?? null, patch.hidden ?? null, colorSet, patch.color ?? null],
  );
  return row!;
}

const norm = (r: { id: number | string; name: string; page_ids: (number | string)[] }): PageGroup => ({ id: Number(r.id), name: r.name, page_ids: r.page_ids.map(Number) });

/** Nhóm của người dùng; chỉ giữ gian họ còn thấy được (phạm vi có thể đã đổi). */
export async function listGroups(user: Subject & { id: number }): Promise<PageGroup[]> {
  const rows = await query<{ id: number; name: string; page_ids: number[] }>('SELECT id, name, page_ids FROM user_page_groups WHERE user_id=$1 ORDER BY id', [user.id]);
  const all = [...new Set(rows.flatMap((r) => r.page_ids.map(Number)))];
  const ok = new Set(await visiblePageIds(user, all));
  return rows.map((r) => norm({ ...r, page_ids: r.page_ids.filter((id) => ok.has(Number(id))) }));
}

export async function countGroups(userId: number): Promise<number> {
  return (await one<{ n: number }>('SELECT count(*)::int AS n FROM user_page_groups WHERE user_id=$1', [userId]))?.n ?? 0;
}

export async function insertGroup(userId: number, name: string, pageIds: number[]): Promise<PageGroup> {
  const r = await one<{ id: number; name: string; page_ids: number[] }>('INSERT INTO user_page_groups (user_id, name, page_ids) VALUES ($1,$2,$3::bigint[]) RETURNING id, name, page_ids', [userId, name, pageIds]);
  return norm(r!);
}

export async function updateGroup(userId: number, id: number, patch: { name?: string; page_ids?: number[] }): Promise<PageGroup | null> {
  const r = await one<{ id: number; name: string; page_ids: number[] }>(
    `UPDATE user_page_groups SET name = COALESCE($3::text, name), page_ids = COALESCE($4::bigint[], page_ids), updated_at = now()
     WHERE id=$1 AND user_id=$2 RETURNING id, name, page_ids`,
    [id, userId, patch.name ?? null, patch.page_ids ?? null],
  );
  return r ? norm(r) : null;
}

export async function deleteGroup(userId: number, id: number): Promise<boolean> {
  return (await query('DELETE FROM user_page_groups WHERE id=$1 AND user_id=$2 RETURNING id', [id, userId])).length > 0;
}
