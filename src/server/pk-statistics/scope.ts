// Kiểm phạm vi gian cho thống kê: gian ngoài phạm vi (hoặc không tồn tại) là 404, vai thấp hơn mức cần là 403.
import { query } from '../../db/index.js';
import { ROLE_LABEL, roleForPage, roleRank, STATS_ROLE, type Role } from '../access.js';
import type { AuthUser } from '../auth-middleware.js';
import { HttpError } from '../util.js';

export interface ResolvedPages {
  ids: number[];
  pages: { id: number; name: string; code: string | null }[];
  /** Vai thấp nhất của người dùng trên các gian đang xem (quyền chỉ rộng bằng gian hẹp nhất) */
  role: Role;
  userId: number;
}

export const STATS_DENIED = `Chỉ ${ROLE_LABEL[STATS_ROLE]} trở lên xem được Thống kê`;

export async function resolvePages(user: AuthUser, ids: number[]): Promise<ResolvedPages> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) throw new HttpError(400, 'Chưa chọn gian');
  const rows = await query<{ id: number; name: string; code: string | null }>('SELECT id, name, code FROM pages WHERE id = ANY($1::bigint[]) ORDER BY id', [uniq]);
  const pages = rows.map((r) => ({ id: Number(r.id), name: r.name, code: r.code }));
  let role: Role | null = null;
  for (const p of pages) {
    const r = roleForPage(user, p.code);
    if (r === null) throw new HttpError(404, 'Không thấy gian');
    if (role === null || roleRank(r) < roleRank(role)) role = r;
  }
  if (pages.length !== uniq.length || role === null) throw new HttpError(404, 'Không thấy gian');
  // Thống kê và chấm điểm CS: chỉ Quản lý trở lên, xét trên gian hẹp quyền nhất đang xem
  if (roleRank(role) < roleRank(STATS_ROLE)) throw new HttpError(403, STATS_DENIED);
  return { ids: pages.map((p) => p.id), pages, role, userId: user.id };
}

export function assertPageRoleMany(scope: ResolvedPages, min: Role, message: string): void {
  if (roleRank(scope.role) < roleRank(min)) throw new HttpError(403, message);
}

/** Mọi gian người dùng có vai từ `min` trở lên (và đủ quyền xem Thống kê). */
export async function pagesWithRole(user: AuthUser, min: Role): Promise<number[]> {
  const need = Math.max(roleRank(min), roleRank(STATS_ROLE));
  const rows = await query<{ id: number; code: string | null }>('SELECT id, code FROM pages ORDER BY id');
  return rows.filter((p) => { const r = roleForPage(user, p.code); return r !== null && roleRank(r) >= need; }).map((p) => Number(p.id));
}
