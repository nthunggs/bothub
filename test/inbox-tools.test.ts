// Quyền và kiểm dữ liệu của công cụ hộp thư (mẫu, nhãn, gắn nhãn, ghi chú) với DB giả.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { one, query } from '../src/db/index.js';
import { inboxToolRoutes } from '../src/server/api/inbox-tools.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';

const user = (role: AuthUser['role'], codes: string[] = []): AuthUser => ({ id: 7, username: 'u', display_name: 'U', role, scopes: codes.length ? [{ role: role === 'lead' ? 'lead' : 'agent', all: false, codes }] : [] });

function appAs(u: AuthUser): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: (e as Error).message }, 500)));
  app.use('*', async (c, next) => (c.set('user', u), next()));
  app.route('/inbox', inboxToolRoutes);
  return app;
}
const send = (app: Hono<AppEnv>, method: string, path: string, body?: unknown) =>
  app.request(`/inbox${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const sqlCalls = (): string[] => [...vi.mocked(one).mock.calls, ...vi.mocked(query).mock.calls].map((c) => String(c[0]));

describe('công cụ hộp thư', () => {
  beforeEach(() => {
    vi.mocked(one).mockReset().mockResolvedValue(null);
    vi.mocked(query).mockReset().mockResolvedValue([]);
  });

  it('Chăm sóc khách đọc được mẫu và nhãn nhưng không thêm, sửa, xoá được', async () => {
    const app = appAs(user('agent', ['SP·GVN']));
    expect((await send(app, 'GET', '/quick-replies')).status).toBe(200);
    expect((await send(app, 'GET', '/labels')).status).toBe(200);
    // Tài khoản không có gian nào trong phạm vi: không đọc được mẫu và nhãn
    const outsider = appAs(user('agent'));
    expect((await send(outsider, 'GET', '/quick-replies')).status).toBe(403);
    expect((await send(outsider, 'GET', '/labels')).status).toBe(403);
    for (const [method, path, body] of [
      ['POST', '/quick-replies', { shortcut: 'chao', body: 'Chào' }],
      ['PUT', '/quick-replies/1', { shortcut: 'chao', body: 'Chào' }],
      ['DELETE', '/quick-replies/1', undefined],
      ['POST', '/labels', { name: 'Khách sỉ', tone: 1 }],
      ['PUT', '/labels/1', { name: 'Khách sỉ', tone: 1 }],
      ['DELETE', '/labels/1', undefined],
    ] as const) {
      expect((await send(app, method, path, body)).status, `${method} ${path}`).toBe(403);
      // Mẫu và nhãn dùng chung là cài đặt hệ thống: Trưởng nhóm CS và Quản lý cũng 403
      for (const who of [user('lead', ['SP·GVN']), user('manager')]) expect((await send(appAs(who), method, path, body)).status, `${who.role} ${method} ${path}`).toBe(403);
    }
    expect(sqlCalls().some((s) => /INSERT|UPDATE|DELETE/.test(s))).toBe(false);
  });

  it('Quản trị thêm được mẫu; tên gõ tắt về chữ thường; tên sai dạng hoặc nội dung trống bị từ chối', async () => {
    const app = appAs(user('admin'));
    vi.mocked(one).mockImplementation(async (sql: string) => (sql.includes('count(*)') ? { n: 3 } : sql.startsWith('INSERT') ? { id: 11 } : null));
    const ok = await send(app, 'POST', '/quick-replies', { shortcut: ' Chao ', body: ' Dạ em chào {ten} ' });
    expect(ok.status).toBe(200);
    const insert = vi.mocked(one).mock.calls.find((c) => String(c[0]).startsWith('INSERT'))!;
    expect(insert[1]).toEqual(['chao', 'Dạ em chào {ten}', 7]);
    expect((await send(app, 'POST', '/quick-replies', { shortcut: 'chào', body: 'x' })).status).toBe(400);
    expect((await send(app, 'POST', '/quick-replies', { shortcut: 'co dau cach', body: 'x' })).status).toBe(400);
    expect((await send(app, 'POST', '/quick-replies', { shortcut: 'ok', body: '   ' })).status).toBe(400);
    expect((await send(app, 'POST', '/quick-replies', { shortcut: 'ok', body: 'x'.repeat(2001) })).status).toBe(400);
  });

  it('tên gõ tắt hoặc tên nhãn trùng: 409 kèm lời nhắn, không phải lỗi 500', async () => {
    const app = appAs(user('admin'));
    vi.mocked(one).mockImplementation(async (sql: string) => {
      if (sql.includes('count(*)')) return { n: 0 };
      throw Object.assign(new Error('duplicate key'), { code: '23505' });
    });
    const a = await send(app, 'POST', '/quick-replies', { shortcut: 'chao', body: 'x' });
    expect(a.status).toBe(409);
    expect(((await a.json()) as { error: string }).error).toContain('/chao');
    expect((await send(app, 'PUT', '/quick-replies/2', { shortcut: 'chao', body: 'x' })).status).toBe(409);
    expect((await send(app, 'POST', '/labels', { name: 'Khách sỉ', tone: 0 })).status).toBe(409);
    expect((await send(app, 'PUT', '/labels/2', { name: 'Khách sỉ', tone: 0 })).status).toBe(409);
  });

  it('sửa hoặc xoá mẫu, nhãn không tồn tại: 404', async () => {
    const app = appAs(user('admin'));
    expect((await send(app, 'PUT', '/quick-replies/99', { shortcut: 'a', body: 'x' })).status).toBe(404);
    expect((await send(app, 'DELETE', '/quick-replies/99')).status).toBe(404);
    expect((await send(app, 'PUT', '/labels/99', { name: 'A', tone: 0 })).status).toBe(404);
    expect((await send(app, 'DELETE', '/labels/99')).status).toBe(404);
  });

  it('nhãn: màu ngoài 0–5, tên trống hoặc dài quá 24 ký tự bị từ chối', async () => {
    const app = appAs(user('admin'));
    expect((await send(app, 'POST', '/labels', { name: 'A', tone: 6 })).status).toBe(400);
    expect((await send(app, 'POST', '/labels', { name: '  ', tone: 0 })).status).toBe(400);
    expect((await send(app, 'POST', '/labels', { name: 'x'.repeat(25), tone: 0 })).status).toBe(400);
  });

  it('gắn nhãn và ghi chú: hội thoại ngoài phạm vi gian trả 404 và không ghi gì', async () => {
    const app = appAs(user('agent', ['FB·SPL']));
    // loadConv thấy hội thoại thuộc gian SP·GVN, người gọi chỉ có FB·SPL
    vi.mocked(one).mockImplementation(async (sql: string) => (sql.includes('FROM conversations c JOIN pages p') ? { code: 'SP·GVN', id: 5, assignee_user_id: null, draft_turn_id: null } : null));
    expect((await send(app, 'PUT', '/conversations/5/labels', { label_ids: [1] })).status).toBe(404);
    expect((await send(app, 'PUT', '/conversations/5/note', { note: 'khách sỉ' })).status).toBe(404);
    expect(sqlCalls().some((s) => /INSERT|UPDATE|DELETE/.test(s))).toBe(false);
  });

  it('gắn nhãn: quá 8 nhãn bị từ chối; nhãn đã bị xoá báo tải lại; ghi chú quá 1.000 ký tự bị từ chối, chuỗi rỗng là xoá', async () => {
    const app = appAs(user('agent', ['SP·GVN']));
    vi.mocked(one).mockImplementation(async (sql: string) => (sql.includes('FROM conversations c JOIN pages p') ? { code: 'SP·GVN', id: 5, assignee_user_id: null, draft_turn_id: null } : null));
    expect((await send(app, 'PUT', '/conversations/5/labels', { label_ids: [1, 2, 3, 4, 5, 6, 7, 8, 9] })).status).toBe(400);
    vi.mocked(query).mockImplementation(async (sql: string) => (sql.startsWith('SELECT id FROM labels') ? [{ id: 1 }] : []));
    expect((await send(app, 'PUT', '/conversations/5/labels', { label_ids: [1, 2] })).status).toBe(400);
    expect((await send(app, 'PUT', '/conversations/5/labels', { label_ids: [1, 1] })).status).toBe(200);
    const write = vi.mocked(query).mock.calls.find((c) => String(c[0]).includes('INSERT INTO conversation_labels'))!;
    expect(write[1]).toEqual([5, [1], 7]);
    // Nhãn bị xoá đúng lúc gắn: báo tải lại, không phải lỗi 500
    vi.mocked(query).mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT id FROM labels')) return [{ id: 1 }];
      if (sql.includes('INSERT INTO conversation_labels')) throw Object.assign(new Error('fk'), { code: '23503' });
      return [];
    });
    expect((await send(app, 'PUT', '/conversations/5/labels', { label_ids: [1] })).status).toBe(400);
    vi.mocked(query).mockReset().mockResolvedValue([]);

    expect((await send(app, 'PUT', '/conversations/5/note', { note: 'x'.repeat(1001) })).status).toBe(400);
    expect((await send(app, 'PUT', '/conversations/5/note', { note: '  ' })).status).toBe(200);
    const note = vi.mocked(query).mock.calls.find((c) => String(c[0]).startsWith('UPDATE conversations SET note'))!;
    expect(note[1]).toEqual([5, null, 7]);
    // Nhật ký không chép nội dung ghi chú
    const auditCall = vi.mocked(query).mock.calls.find((c) => String(c[0]).includes('audit_log') && (c[1] as unknown[])[1] === 'INBOX_NOTE')!;
    expect(JSON.stringify(auditCall[1])).not.toContain('khách');
  });
});
