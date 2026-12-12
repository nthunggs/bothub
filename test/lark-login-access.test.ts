// Đăng nhập Lark (tự tạo tài khoản chưa có quyền) và phân quyền trong bot (mục Phân quyền), với DB giả.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => {
  const query = vi.fn();
  // Giao dịch giả: client.query đi qua cùng mock query để bài kiểm đọc được các câu SQL
  const withTx = vi.fn(async (fn: (cl: unknown) => unknown) => fn({ query: async (s: string, p?: unknown[]) => ({ rows: ((await query(s, p)) as unknown[] | undefined) ?? [] }) }));
  return { one: vi.fn(), query, getSetting: vi.fn(), setSetting: vi.fn(), withTx };
});

import { one, query } from '../src/db/index.js';
import { userRoutes, topAccessRole } from '../src/server/api/users.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { larkIdentity, stateValid, userForLark } from '../src/server/lark-login.js';
import { hmac } from '../src/lib/crypto.js';
import { env } from '../src/config.js';
import { HttpError } from '../src/server/util.js';

const sqls = (): string[] => [...vi.mocked(one).mock.calls, ...vi.mocked(query).mock.calls].map((c) => String(c[0]));

describe('đăng nhập Lark', () => {
  beforeEach(() => {
    vi.mocked(one).mockReset().mockResolvedValue(null);
    vi.mocked(query).mockReset().mockResolvedValue([]);
  });

  it('state: đúng chữ ký và khớp thì nhận; sai chữ ký, lệch state, thiếu thì từ chối', () => {
    expect(stateValid(`abc.${hmac('abc')}`, 'abc')).toBe(true);
    expect(stateValid(`abc.${hmac('abd')}`, 'abc')).toBe(false);
    expect(stateValid(`abc.${hmac('abc')}`, 'abd')).toBe(false);
    expect(stateValid(undefined, 'abc')).toBe(false);
    expect(stateValid('abc', 'abc')).toBe(false);
  });

  it('đổi mã lấy danh tính: tên, email về chữ thường; sai tổ chức thì ném lỗi', async () => {
    const fake = (tenant: string) => (async (url: string) => new Response(JSON.stringify(
      String(url).includes('oauth/token') ? { access_token: 't' } : { data: { open_id: 'ou_1', name: ' Quỳnh Anh ', email: 'QA@Example.com', tenant_key: tenant } },
    ), { status: 200 })) as unknown as typeof fetch;
    expect(await larkIdentity('code', fake('t1'))).toEqual({ openId: 'ou_1', name: 'Quỳnh Anh', emails: ['qa@example.com'] });
    Object.assign(env(), { LARK_TENANT_KEY: 't1' });
    await expect(larkIdentity('code', fake('khac'))).rejects.toThrow('không thuộc tổ chức');
    Object.assign(env(), { LARK_TENANT_KEY: '' });
  });

  it('người đã có open_id: dùng luôn, không tạo mới', async () => {
    vi.mocked(one).mockResolvedValueOnce({ id: 5, active: true });
    expect(await userForLark({ openId: 'ou_1', name: 'A', emails: [] })).toEqual({ id: 5, active: true, created: false });
    expect(sqls().some((s) => s.startsWith('INSERT'))).toBe(false);
  });

  it('chưa có open_id nhưng trùng email Lark đã khai: gắn vào tài khoản đó', async () => {
    vi.mocked(one).mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 7, active: true });
    expect(await userForLark({ openId: 'ou_2', name: 'B', emails: ['b@x.vn'] })).toEqual({ id: 7, active: true, created: false });
    expect(sqls().some((s) => s.startsWith('INSERT INTO users'))).toBe(false);
  });

  it('người mới: tạo tài khoản vai agent, không có phạm vi gian nào (Mất quyền)', async () => {
    vi.mocked(one).mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 9, active: true });
    expect(await userForLark({ openId: 'ou_3', name: 'Lan', emails: ['lan@x.vn'] })).toEqual({ id: 9, active: true, created: true });
    const insert = vi.mocked(one).mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO users'))!;
    expect(String(insert[0])).toContain("'agent'");
    expect(insert[1]).toEqual(['lark-ou_3', 'Lan', 'ou_3', 'lan@x.vn']);
    expect(sqls().some((s) => s.includes('user_scopes'))).toBe(false);
  });
});

describe('phân quyền trong bot', () => {
  const admin: AuthUser = { id: 1, username: 'a', display_name: 'Anh', role: 'admin', scopes: [] };
  const app = (u: AuthUser = admin): Hono<AppEnv> => {
    const h = new Hono<AppEnv>();
    h.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: (e as Error).message }, 500)));
    h.use('*', async (c, next) => (c.set('user', u), next()));
    h.route('/users', userRoutes);
    return h;
  };
  const put = (id: number, body: unknown, u?: AuthUser) => app(u).request(`/users/${id}/access`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  beforeEach(() => {
    vi.mocked(one).mockReset().mockResolvedValue(null);
    vi.mocked(query).mockReset().mockResolvedValue([]);
  });

  it('vai cao nhất: Quản trị, Quản lý theo vai tài khoản; còn lại theo phạm vi; không có gì là Mất quyền', () => {
    expect(topAccessRole('admin', [])).toBe('admin');
    expect(topAccessRole('manager', [{ role: 'agent' }])).toBe('manager');
    expect(topAccessRole('agent', [{ role: 'agent' }, { role: 'lead' }])).toBe('lead');
    expect(topAccessRole('agent', [])).toBeNull();
  });

  it('chỉ Quản trị gọi được', async () => {
    expect((await app({ ...admin, role: 'lead' }).request('/users/access')).status).toBe(403);
  });

  it('cấp Trưởng nhóm CS cho 2 gian: ghi phạm vi nguồn bot, đặt lại vai tài khoản, bắt đăng nhập lại', async () => {
    vi.mocked(one).mockResolvedValueOnce({ role: 'agent', active: true, hub: false });
    vi.mocked(query).mockImplementation(async (sql: string) => (sql.startsWith('SELECT code FROM pages') ? [{ code: 'SP·GVN' }, { code: 'TTS·GVN' }] : []) as never);
    const r = await put(9, { role: 'lead', all_pages: false, page_codes: ['SP·GVN', 'TTS·GVN', 'SP·GVN'] });
    expect(r.status).toBe(200);
    const calls = vi.mocked(query).mock.calls.map((c) => [String(c[0]), c[1]] as const);
    expect(calls.find(([s]) => s.startsWith('UPDATE users SET role'))![1]).toEqual([9, 'agent']);
    expect(calls.find(([s]) => s.startsWith('DELETE FROM user_scopes'))![0]).toContain("source='bot'");
    expect(calls.find(([s]) => s.startsWith('INSERT INTO user_scopes'))![1]).toEqual([9, 'lead', false, ['SP·GVN', 'TTS·GVN']]);
    expect(calls.some(([s]) => s.startsWith('DELETE FROM sessions'))).toBe(true);
  });

  it('Mất quyền: xoá phạm vi nguồn bot, không thêm phạm vi mới', async () => {
    vi.mocked(one).mockResolvedValueOnce({ role: 'agent', active: true, hub: false });
    expect((await put(9, { role: null })).status).toBe(200);
    expect(sqls().some((s) => s.startsWith('INSERT INTO user_scopes'))).toBe(false);
  });

  it('từ chối: tự đổi quyền mình, người vào từ Hub, gian không tồn tại, vai theo gian mà không chọn gian, bỏ Quản trị cuối cùng', async () => {
    expect((await put(1, { role: 'agent', all_pages: true })).status).toBe(409);
    vi.mocked(one).mockResolvedValueOnce({ role: 'agent', active: true, hub: true });
    expect((await put(9, { role: 'lead', all_pages: true })).status).toBe(409);
    vi.mocked(one).mockResolvedValueOnce({ role: 'agent', active: true, hub: false });
    vi.mocked(query).mockResolvedValueOnce([] as never);
    expect((await put(9, { role: 'agent', page_codes: ['SP·KHONG'] })).status).toBe(400);
    vi.mocked(one).mockResolvedValueOnce({ role: 'agent', active: true, hub: false });
    expect((await put(9, { role: 'agent', page_codes: [] })).status).toBe(400);
    vi.mocked(one).mockResolvedValueOnce({ role: 'admin', active: true, hub: false });
    vi.mocked(query).mockResolvedValueOnce([{ id: '2' }] as never);
    expect((await put(2, { role: 'manager' })).status).toBe(409);
  });
});
