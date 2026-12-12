// Gian trong phạm vi cho màn Bài viết: không thấy gian thì 404, thiếu vai thì 403.
import { query } from '../../db/index.js';
import { pageScopeSql, roleForPage, roleRank, type Role } from '../access.js';
import type { AuthUser } from '../auth-middleware.js';
import { HttpError } from '../util.js';

export interface ScopedPage {
  id: number;
  name: string;
  platform: string;
  code: string | null;
  role: Role;
}

type Subject = Pick<AuthUser, 'role' | 'scopes'>;

/** Trả các gian đã yêu cầu kèm vai hiệu lực. Có gian ngoài phạm vi (hoặc không tồn tại) thì 404. */
export async function scopedPages(user: Subject, ids: number[]): Promise<ScopedPage[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) throw new HttpError(404, 'Không thấy gian');
  const scope = pageScopeSql(user, 'p', { param: 2 });
  const rows = await query<{ id: number; name: string; platform: string; code: string | null }>(
    `SELECT p.id, p.name, p.platform, p.code FROM pages p WHERE p.id = ANY($1::bigint[]) AND ${scope.sql} ORDER BY p.id`,
    [unique, ...scope.params],
  );
  if (rows.length !== unique.length) throw new HttpError(404, 'Không thấy gian');
  return rows.map((r) => ({ ...r, role: roleForPage(user, r.code) ?? 'agent' }));
}

export const hasAtLeast = (p: ScopedPage, min: Role): boolean => roleRank(p.role) >= roleRank(min);

export function requirePageRole(p: ScopedPage, min: Role, message: string): void {
  if (!hasAtLeast(p, min)) throw new HttpError(403, message);
}
