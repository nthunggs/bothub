// Tự gắn người dùng botHub với tài khoản Sapo khi bấm "Đồng bộ Sapo" ở Cài đặt › Nhân viên. Chỉ gắn khi chắc:
// (a) email Lark khớp đúng email Sapo (không phân biệt hoa thường); không thì (b) tên khớp: bỏ dấu, chữ thường, tách từ; tập từ của một bên
// là tập con của bên kia và có ít nhất 2 từ chung (vd "Lan Nguyễn" với "Nguyễn Thị Lan").
// Chỉ gắn khi khớp duy nhất ở cả hai phía: người đó chỉ có một tài khoản Sapo ứng viên, và tài khoản Sapo đó không là ứng viên của ai khác.
// Tài khoản Sapo đã tắt hoặc đã gắn cho người khác không là ứng viên; không bao giờ đổi liên kết có sẵn.
import type { SapoStaffUser } from '../lib/sapo/client.js';

export interface LinkUser {
  id: number;
  display_name: string;
  lark_name: string | null;
  lark_email: string | null;
  sapo_user_id: string | null;
}

export type LinkStatus = 'linked' | 'already_linked' | 'ambiguous' | 'no_match';
export interface LinkOutcome {
  user_id: number;
  display_name: string;
  status: LinkStatus;
  /** Tài khoản Sapo đã gắn (linked) */
  sapo?: { id: string; name: string };
  /** Các tài khoản Sapo nghi ngờ (ambiguous), để Quản trị chọn tay */
  candidates?: { id: string; name: string }[];
}

/** Bỏ dấu, chữ thường, tách từ (chữ và số). */
export function nameTokens(name: string | null | undefined): Set<string> {
  const plain = (name ?? '').normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase();
  return new Set(plain.split(/[^a-z0-9]+/).filter(Boolean));
}

const subset = (a: Set<string>, b: Set<string>): boolean => [...a].every((t) => b.has(t));

/** Hai tên khớp: ít nhất 2 từ chung và một tập là tập con của tập kia. */
export function namesMatch(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared >= 2 && (subset(a, b) || subset(b, a));
}

/** Quyết định gắn cho các người dùng đang hoạt động (đã có liên kết thì giữ nguyên). */
export function matchStaff(users: LinkUser[], sapo: SapoStaffUser[]): LinkOutcome[] {
  const taken = new Set(users.map((u) => u.sapo_user_id).filter((x): x is string => !!x));
  const pool = sapo.filter((s) => s.active && !taken.has(s.id));
  const sapoTokens = new Map(pool.map((s) => [s.id, nameTokens(s.name)]));
  const candidatesOf = new Map<number, SapoStaffUser[]>();
  for (const u of users) {
    if (u.sapo_user_id) continue;
    const email = u.lark_email?.trim().toLowerCase() ?? '';
    const byEmail = email ? pool.filter((s) => s.email === email) : [];
    if (byEmail.length) {
      candidatesOf.set(u.id, byEmail);
      continue;
    }
    const mine = [nameTokens(u.display_name), nameTokens(u.lark_name)];
    candidatesOf.set(u.id, pool.filter((s) => mine.some((m) => namesMatch(m, sapoTokens.get(s.id)!))));
  }
  const usersOf = new Map<string, number>();
  for (const list of candidatesOf.values()) for (const s of list) usersOf.set(s.id, (usersOf.get(s.id) ?? 0) + 1);

  return users.map((u): LinkOutcome => {
    const base = { user_id: u.id, display_name: u.display_name };
    if (u.sapo_user_id) return { ...base, status: 'already_linked' };
    const c = candidatesOf.get(u.id) ?? [];
    if (c.length === 0) return { ...base, status: 'no_match' };
    if (c.length === 1 && usersOf.get(c[0]!.id) === 1) return { ...base, status: 'linked', sapo: { id: c[0]!.id, name: c[0]!.name } };
    return { ...base, status: 'ambiguous', candidates: c.map((s) => ({ id: s.id, name: s.name })) };
  });
}
