// Người đang đăng nhập, cấp cho mọi trang qua context.
import { createContext, useContext } from 'react';
import type { Role, User } from './types';

export const AuthCtx = createContext<User | null>(null);

const RANK: Record<Role, number> = { agent: 1, lead: 2, reviewer: 2, manager: 3, admin: 4 };
export const ROLE_LABEL: Record<Role, string> = { admin: 'Quản trị', manager: 'Quản lý', lead: 'Trưởng nhóm CS', agent: 'Chăm sóc khách', reviewer: 'Duyệt' };

/** Người dùng có vai từ `min` trở lên không (khớp thứ bậc ở máy chủ; 'reviewer' cũ = Trưởng nhóm). */
export function atLeast(user: Pick<User, 'role'>, min: Role): boolean {
  return RANK[user.role] >= RANK[min];
}

/** Vai cao nhất của người dùng: vai tài khoản hoặc vai cao nhất trong các phạm vi gian (khớp topRole ở máy chủ). */
export function topRank(user: Pick<User, 'role' | 'scopes'>): number {
  return Math.max(RANK[user.role], ...(user.scopes ?? []).map((s) => RANK[s.role]));
}

/** Xem Thống kê: Quản lý trở lên ở ít nhất một gian (máy chủ kiểm lại theo từng gian đang xem). */
export function canSeeStats(user: Pick<User, 'role' | 'scopes'>): boolean {
  return topRank(user) >= RANK.manager;
}

export function useUser(): User {
  const u = useContext(AuthCtx);
  if (!u) throw new Error('Chưa đăng nhập');
  return u;
}
