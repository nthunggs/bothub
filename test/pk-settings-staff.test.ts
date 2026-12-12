import { describe, expect, it } from 'vitest';
import { countByRole, filterStaff, fmtLastLogin } from '../web/src/pk/settings/section-staff.js';
import type { AccessUser } from '../web/src/pk/settings/types.js';

const u = (id: number, name: string, role: AccessUser['role'], email: string | null = null): AccessUser => ({ id, display_name: name, lark_email: email, last_login_at: null, role, scopes: [], editable: true });
const list = [u(1, 'Bình', 'agent', 'binh@x.vn'), u(2, 'An', 'admin'), u(3, 'Cường', null, 'cuong@x.vn'), u(4, 'Dung', null)];

describe('nhân viên', () => {
  it('người Mất quyền nổi lên đầu, rồi theo tên', () => {
    expect(filterStaff(list, 'all', '').map((x) => x.id)).toEqual([3, 4, 2, 1]);
  });
  it('lọc theo vai và theo tên hoặc email', () => {
    expect(filterStaff(list, 'none', '').map((x) => x.id)).toEqual([3, 4]);
    expect(filterStaff(list, 'all', 'BINH@').map((x) => x.id)).toEqual([1]);
    expect(filterStaff(list, 'admin', 'binh')).toEqual([]);
  });
  it('đếm theo vai', () => {
    expect(countByRole(list)).toEqual({ all: 4, admin: 1, manager: 0, lead: 0, agent: 1, none: 2 });
  });
  it('lần đăng nhập cuối', () => {
    expect(fmtLastLogin(null)).toBe('Chưa đăng nhập');
    expect(fmtLastLogin('not-a-date')).toBe('Chưa đăng nhập');
  });
});
