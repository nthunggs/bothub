// Vai trò và phạm vi theo gian. Mọi route đều hỏi ở đây, không tự so chuỗi vai.
import type { MiddlewareHandler } from 'hono';
import { one } from '../db/index.js';
import type { AppEnv, AuthUser } from './auth-middleware.js';
import { HttpError } from './util.js';

/** Vai hiệu lực trong một phạm vi. 'reviewer' (cũ) được quy về 'lead'. */
export type Role = 'agent' | 'lead' | 'manager' | 'admin';

/** Một dòng phạm vi: vai này áp dụng cho mọi gian (all) hoặc cho các ký hiệu gian trong codes. */
export interface UserScope {
  role: Role;
  all: boolean;
  codes: string[];
}

type Subject = Pick<AuthUser, 'role' | 'scopes'>;

const RANK: Record<Role, number> = { agent: 1, lead: 2, manager: 3, admin: 4 };

/** Xem Thống kê (số liệu, Dashboard Ads, đánh giá, bảng điểm bot, chấm điểm CS): Quản lý trở lên. */
export const STATS_ROLE: Role = 'manager';
/** Sửa cài đặt hệ thống của gian (ảnh hưởng mọi người, khách hoặc dữ liệu chung): chỉ Quản trị. */
export const SYSTEM_SETTINGS_ROLE: Role = 'admin';
/** Sửa tuỳ chọn mang tính cá nhân (thông báo, hiển thị, cách gõ trả lời nhanh) đang lưu theo gian. */
export const PERSONAL_SETTINGS_ROLE: Role = 'lead';

export function roleRank(role: Role): number {
  return RANK[role];
}

/** Ký hiệu gian: tiền tố 2–3 chữ hoa, dấu chấm giữa (·), rồi 2–10 chữ hoa hoặc số. */
export const PAGE_CODE_RE = /^[A-Z]{2,3}·[A-Z0-9]{2,10}$/;

/**
 * Phạm vi thật của người dùng: admin luôn mọi gian; manager và reviewer (cũ) áp dụng mọi gian;
 * các vai còn lại lấy từ user_scopes (đã nạp cùng phiên).
 */
export function effectiveScopes(user: Subject): UserScope[] {
  const out: UserScope[] = [...(user.scopes ?? [])];
  if (user.role === 'admin') out.push({ role: 'admin', all: true, codes: [] });
  else if (user.role === 'manager') out.push({ role: 'manager', all: true, codes: [] });
  else if (user.role === 'reviewer') out.push({ role: 'lead', all: true, codes: [] });
  return out;
}

function covers(s: UserScope, pageCode: string | null): boolean {
  if (s.all) return true;
  return pageCode !== null && s.codes.includes(pageCode);
}

/** Vai cao nhất của người dùng trên một gian (null = không có quyền gì với gian đó). Gian chưa có ký hiệu chỉ phạm vi "mọi gian" thấy. */
export function roleForPage(user: Subject, pageCode: string | null): Role | null {
  let best: Role | null = null;
  for (const s of effectiveScopes(user)) {
    if (!covers(s, pageCode)) continue;
    if (best === null || RANK[s.role] > RANK[best]) best = s.role;
  }
  return best;
}

/** Vai cao nhất ở bất kỳ gian nào (dùng chặn cả nhóm API). null = chưa có quyền gì. */
export function topRole(user: Subject): Role | null {
  let best: Role | null = null;
  for (const s of effectiveScopes(user)) if (best === null || RANK[s.role] > RANK[best]) best = s.role;
  return best;
}

export function hasRole(user: Subject, min: Role): boolean {
  const t = topRole(user);
  return t !== null && RANK[t] >= RANK[min];
}

export interface PageScopeSql {
  sql: string;
  params: unknown[];
}

/**
 * Mệnh đề WHERE lọc bảng pages (hoặc bảng nối có cột code) theo phạm vi.
 * `alias` là tên bảng pages trong câu SQL; `param` là số thứ tự tham số mà mệnh đề dùng (mặc định 1).
 * `minRole` chỉ tính các dòng phạm vi có vai từ mức này trở lên.
 * Phạm vi "mọi gian" cho 'TRUE' (không tham số); không có gì cho 'FALSE'. Gian chưa có ký hiệu chỉ hiện với "mọi gian".
 */
export function pageScopeSql(user: Subject, alias: string, opts: { param?: number; minRole?: Role } = {}): PageScopeSql {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('Bí danh bảng không hợp lệ');
  const min = RANK[opts.minRole ?? 'agent'];
  const scopes = effectiveScopes(user).filter((s) => RANK[s.role] >= min);
  if (scopes.some((s) => s.all)) return { sql: 'TRUE', params: [] };
  const codes = [...new Set(scopes.flatMap((s) => s.codes))];
  if (!codes.length) return { sql: 'FALSE', params: [] };
  return { sql: `${alias}.code = ANY($${opts.param ?? 1}::text[])`, params: [codes] };
}

/** Middleware: chặn người không có vai `min` ở bất kỳ gian nào. */
export function requireRole(min: Role, message?: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!hasRole(c.get('user'), min)) throw new HttpError(403, message ?? 'Bạn chưa có quyền làm việc này');
    await next();
  };
}

/** Kiểm quyền trên một gian cụ thể (theo id). Không thấy gian thì 404, không đủ vai thì 403. Trả vai hiệu lực. */
export async function assertPageRole(user: Subject, pageId: number, min: Role, message?: string): Promise<Role> {
  const row = await one<{ code: string | null }>('SELECT code FROM pages WHERE id=$1', [pageId]);
  if (!row) throw new HttpError(404, 'Không thấy page');
  const r = roleForPage(user, row.code);
  if (r === null || RANK[r] < RANK[min]) throw new HttpError(403, message ?? 'Bạn không có quyền với gian này');
  return r;
}

export const ROLE_LABEL: Record<Role | 'reviewer', string> = {
  admin: 'Quản trị',
  manager: 'Quản lý',
  lead: 'Trưởng nhóm CS',
  agent: 'Chăm sóc khách',
  reviewer: 'Duyệt',
};

/** API người Mất quyền vẫn gọi được: bảng điều khiển (hiện thông báo chưa được phân quyền), số chưa đọc và danh sách gian (đều lọc theo phạm vi, nên rỗng). */
export const NO_ROLE_PATHS = new Set(['/api/pk/dashboard', '/api/inbox/summary', '/api/pages']);

/** Tài khoản Mất quyền (đăng nhập Lark nhưng chưa được cấp vai): mọi API khác trả 403, kể cả sổ tay, bot, cài đặt chung. */
export const requireSomeRole: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (topRole(c.get('user')) === null && !NO_ROLE_PATHS.has(c.req.path)) throw new HttpError(403, 'Tài khoản chưa được phân quyền');
  await next();
};
