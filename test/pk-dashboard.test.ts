// Bảng điều khiển: phần thuần của giao diện (tìm, tab nền tảng, ghim) và luật của API (phạm vi gian, kiểm dữ liệu gửi lên).
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { one, query } from '../src/db/index.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { pkDashboardRoutes } from '../src/server/api/pk/dashboard.js';
import { HttpError } from '../src/server/util.js';
import { fold, matchPage, mergePath, pagesOfTab, pinnedFirst, PLATFORM_ORDER, platformTabs, toggleAllIn, toggleId } from '../web/src/pk/dashboard/dashboard-lib.js';
import type { DashboardPage } from '../web/src/pk/dashboard/types.js';

const page = (o: Partial<DashboardPage> & { id: number }): DashboardPage => ({
  name: `Gian ${o.id}`, platform: 'facebook', code: null, pancake_page_id: `pg-${o.id}`, pinned: false, hidden: false, color: null, avatar_url: null, ...o,
});

describe('dashboard-lib', () => {
  it('fold bỏ dấu và chữ hoa', () => {
    expect(fold('  Đại Lý Hà Nội ')).toBe('dai ly ha noi');
  });

  it('tìm theo tên, mã gian, ký hiệu; ô trống giữ hết', () => {
    const p = page({ id: 1, name: 'Gym Store Việt', code: 'SP·GVN', pancake_page_id: 'abc123' });
    const codeOf = (x: DashboardPage) => x.code ?? 'FB·X';
    expect(matchPage(p, '', codeOf)).toBe(true);
    expect(matchPage(p, 'viet', codeOf)).toBe(true);
    expect(matchPage(p, 'ABC1', codeOf)).toBe(true);
    expect(matchPage(p, 'sp·gvn', codeOf)).toBe(true);
    expect(matchPage(p, 'khác', codeOf)).toBe(false);
  });

  it('tab nền tảng: bộ cố định theo thứ tự, tab 0 gian vẫn có, đếm đúng', () => {
    const tabs = platformTabs([page({ id: 1 }), page({ id: 2, platform: 'tiktok' }), page({ id: 3 }), page({ id: 4, platform: 'shopee' })]);
    expect(tabs).toEqual([
      { key: 'all', count: 4 },
      { key: 'facebook', count: 2 },
      { key: 'instagram', count: 0 },
      { key: 'whatsapp', count: 0 },
      { key: 'shopee', count: 1 },
      { key: 'tiktok_shop', count: 0 },
      { key: 'tiktok', count: 1 },
      { key: 'zalo_oa', count: 0 },
      { key: 'zalo_personal', count: 0 },
    ]);
    expect(platformTabs([]).map((t) => t.key)).toEqual(['all', ...PLATFORM_ORDER]);
    expect(platformTabs([page({ id: 1, platform: 'threads' })]).at(-1)).toEqual({ key: 'threads', count: 1 });
  });

  it('lọc gian theo tab', () => {
    const ps = [page({ id: 1 }), page({ id: 2, platform: 'shopee' })];
    expect(pagesOfTab(ps, 'all')).toHaveLength(2);
    expect(pagesOfTab(ps, 'shopee').map((p) => p.id)).toEqual([2]);
    expect(pagesOfTab(ps, 'whatsapp')).toEqual([]);
  });

  it('bật/tắt một gian và chọn tất cả trong tab, giữ gian ở tab khác', () => {
    expect(toggleId([1], 2)).toEqual([1, 2]);
    expect(toggleId([1, 2], 1)).toEqual([2]);
    expect(toggleAllIn([9], [1, 2, 3])).toEqual([9, 1, 2, 3]);
    expect(toggleAllIn([9, 1], [1, 2])).toEqual([9, 1, 2]);
    expect(toggleAllIn([9, 1, 2], [1, 2])).toEqual([9]);
    expect(toggleAllIn([9], [])).toEqual([9]);
  });

  it('gian ghim lên đầu, giữ thứ tự cũ trong từng nhóm', () => {
    const out = pinnedFirst([page({ id: 1 }), page({ id: 2, pinned: true }), page({ id: 3 }), page({ id: 4, pinned: true })]);
    expect(out.map((p) => p.id)).toEqual([2, 4, 1, 3]);
  });

  it('đường vào chế độ gộp trang', () => {
    expect(mergePath([3, 5])).toBe('/p/multi?ids=3,5');
  });
});

function app(user: Partial<AuthUser>): Hono<AppEnv> {
  const a = new Hono<AppEnv>();
  a.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
  a.use('*', async (c, next) => {
    c.set('user', { id: 7, username: 'u', display_name: 'U', role: 'agent', scopes: [{ role: 'agent', all: false, codes: ['SP·GVN'] }], ...user });
    await next();
  });
  a.route('/', pkDashboardRoutes);
  return a;
}
const send = (method: string, body?: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

describe('API Bảng điều khiển', () => {
  beforeEach(() => {
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([]);
  });

  it('danh sách lọc bằng phạm vi: người chỉ có ký hiệu SP·GVN truyền đúng mảng ký hiệu', async () => {
    const res = await app({}).request('/');
    expect(res.status).toBe(200);
    const call = vi.mocked(query).mock.calls.find(([sql]) => String(sql).includes('FROM pages p'));
    expect(call).toBeTruthy();
    expect(String(call![0])).toContain('p.code = ANY($2::text[])');
    expect(call![1]).toEqual([7, ['SP·GVN']]);
    expect(await res.json()).toMatchObject({ can_connect: false });
  });

  it('nút Kết nối chỉ Quản trị thấy', async () => {
    const res = await app({ role: 'admin', scopes: [] }).request('/');
    expect(await res.json()).toMatchObject({ can_connect: true });
  });

  it('ghim gian ngoài phạm vi thì 404 và không ghi gì', async () => {
    vi.mocked(query).mockResolvedValue([]); // visiblePageIds rỗng
    const res = await app({}).request('/prefs/99', send('PUT', { pinned: true }));
    expect(res.status).toBe(404);
    expect(vi.mocked(query).mock.calls.some(([sql]) => String(sql).includes('INSERT INTO user_page_prefs'))).toBe(false);
  });

  it('kiểm dữ liệu: không có gì để đổi, màu sai đều 400', async () => {
    expect((await app({}).request('/prefs/1', send('PUT', {}))).status).toBe(400);
    expect((await app({}).request('/prefs/1', send('PUT', { color: 'đỏ' }))).status).toBe(400);
    expect((await app({}).request('/groups', send('POST', { name: '   ', page_ids: [] }))).status).toBe(400);
    expect((await app({}).request('/groups', send('POST', { name: 'A', page_ids: [0] }))).status).toBe(400);
  });

  it('tạo nhóm có gian ngoài phạm vi thì 404', async () => {
    vi.mocked(query).mockResolvedValue([{ id: 1 }]); // chỉ thấy 1 trong 2 gian
    const res = await app({}).request('/groups', send('POST', { name: 'Nhóm 1', page_ids: [1, 2] }));
    expect(res.status).toBe(404);
  });

  it('tên nhóm trùng thì 409', async () => {
    vi.mocked(query).mockResolvedValueOnce([{ id: 1 }]);
    vi.mocked(one).mockResolvedValueOnce({ n: 0 } as never).mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505' }));
    const res = await app({}).request('/groups', send('POST', { name: 'Nhóm 1', page_ids: [1] }));
    expect(res.status).toBe(409);
  });

  it('xoá nhóm của người khác (hoặc không có) thì 404', async () => {
    const res = await app({}).request('/groups/5', send('DELETE'));
    expect(res.status).toBe(404);
  });
});
