// Quyền với một gian trong màn Cài đặt: ngoài phạm vi thì 404, đủ phạm vi nhưng thiếu vai thì 403.
import { one, query } from '../../db/index.js';
import { roleForPage, roleRank, type Role, type UserScope } from '../access.js';
import type { AuthUser } from '../auth-middleware.js';
import { HttpError } from '../util.js';

export interface PageInfo {
  id: number;
  name: string;
  code: string | null;
  platform: string;
}

export interface PageAccess {
  page: PageInfo;
  role: Role;
}

export async function pageAccess(user: AuthUser, pageId: number, min: Role = 'agent', message?: string): Promise<PageAccess> {
  const page = await one<PageInfo>('SELECT id, name, code, platform FROM pages WHERE id=$1', [pageId]);
  const role = page ? roleForPage(user, page.code) : null;
  if (!page || role === null) throw new HttpError(404, 'Không thấy gian này');
  if (roleRank(role) < roleRank(min)) throw new HttpError(403, message ?? 'Chỉ Trưởng nhóm CS trở lên sửa được cài đặt này');
  return { page: { ...page, id: Number(page.id) }, role };
}

export interface StaffRow {
  id: number;
  display_name: string;
  username: string;
  role: Role;
  /** Hub chưa có quyền với gian này nhưng tài khoản còn hoạt động */
  active: boolean;
}

/** Người dùng đang hoạt động và vai hiệu lực của từng người trên gian (null = chưa có vai). */
export async function loadPeople(page: PageInfo): Promise<{ user: { id: number; display_name: string; username: string }; role: Role | null }[]> {
  const users = await query<{ id: number; display_name: string; username: string; role: AuthUser['role'] }>(
    'SELECT id, display_name, username, role FROM users WHERE active ORDER BY display_name, id',
  );
  const scopes = await query<{ user_id: number; role: UserScope['role']; all_pages: boolean; page_codes: string[] }>('SELECT user_id, role, all_pages, page_codes FROM user_scopes');
  const byUser = new Map<number, UserScope[]>();
  for (const s of scopes) {
    const list = byUser.get(Number(s.user_id)) ?? [];
    list.push({ role: s.role, all: s.all_pages, codes: s.page_codes });
    byUser.set(Number(s.user_id), list);
  }
  return users.map((u) => ({
    user: { id: Number(u.id), display_name: u.display_name, username: u.username },
    role: roleForPage({ role: u.role, scopes: byUser.get(Number(u.id)) ?? [] }, page.code),
  }));
}

/** Nhân viên có quyền với gian (đủ điều kiện vào danh sách xoay vòng). */
export async function loadStaff(page: PageInfo): Promise<StaffRow[]> {
  return (await loadPeople(page))
    .filter((p): p is typeof p & { role: Role } => p.role !== null)
    .map((p) => ({ ...p.user, role: p.role, active: true }));
}
