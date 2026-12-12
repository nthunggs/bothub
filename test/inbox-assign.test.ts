// Chia việc hộp thư: ai được làm gì theo vai và người đang giữ; gửi không đè nhau; giao việc; đóng và mở lại; chưa đọc theo người; phạm vi gian.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));
vi.mock('../src/server/audit.js', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('../src/inbox/send.js', async (orig) => ({ ...(await orig<typeof import('../src/inbox/send.js')>()), sendToChannel: vi.fn(async () => ({ ok: true, messageId: 'm-out' })) }));
// Kho giả giữ trạng thái hội thoại trong bộ nhớ, giữ đúng nghĩa của các câu UPDATE có điều kiện ở bản thật
const world = vi.hoisted(() => ({
  conv: null as null | { assignee_user_id: number | null; assignee_name: string | null; assigned_at: string | null; status: string; code: string },
  reads: [] as [number, number][],
}));
vi.mock('../src/inbox/repo.js', () => ({
  inboxRepo: {
    claimForReply: vi.fn(async (_id: number, uid: number, toStaff: boolean) => {
      const c = world.conv!;
      if (c.assignee_user_id !== null && c.assignee_user_id !== uid) return false;
      if (c.assignee_user_id === null) c.assigned_at = '2026-12-01T03:30:00.000Z';
      c.assignee_user_id = uid;
      c.assignee_name = uid === 11 ? 'An' : 'Bình';
      if (toStaff) c.status = 'staff';
      return true;
    }),
    setStatus: vi.fn(async (_id: number, status: string, o: { assignee?: number | null; expectAssignee?: number | null } = {}) => {
      const c = world.conv!;
      if (o.expectAssignee !== undefined && c.assignee_user_id !== o.expectAssignee) return false;
      c.status = status;
      if (status === 'bot' || status === 'draft') c.assignee_user_id = null;
      else if (o.assignee !== undefined) c.assignee_user_id = o.assignee;
      return true;
    }),
    markRead: vi.fn(async (id: number, uid: number) => void world.reads.push([id, uid])),
    insertOutgoing: vi.fn(async () => 99),
    markOutgoing: vi.fn(async () => undefined),
    flagCheck: vi.fn(async () => undefined),
  },
}));

import { one, query } from '../src/db/index.js';
import { checkAction, fmtHm, heldBy, type Holder, type InboxAction } from '../src/inbox/assign-rules.js';
import { inboxRepo } from '../src/inbox/repo.js';
import { sendToChannel } from '../src/inbox/send.js';
import { roleRank, type Role, type UserScope } from '../src/server/access.js';
import { audit } from '../src/server/audit.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { inboxRoutes } from '../src/server/api/inbox.js';
import { HttpError } from '../src/server/util.js';

const AN = 11;
const BINH = 12;
const LAN = 13;
const holder = (id: number | null): Holder => ({ id, name: id === null ? null : id === AN ? 'An' : 'Bình', since: id === null ? null : '2026-12-01T03:30:00.000Z' });

describe('quy tắc theo vai và người giữ', () => {
  const run = (role: Role, action: InboxAction, h: Holder, me = AN) => checkAction(role, action, h, me);
  it('giờ hiện theo giờ Việt Nam, thiếu thì bỏ', () => {
    expect(fmtHm('2026-12-01T03:30:00.000Z')).toBe('10:30');
    expect(heldBy(holder(AN))).toBe('Đang do An xử lý từ 10:30');
    expect(heldBy({ id: 5, name: null, since: null })).toBe('Đang do một nhân viên xử lý');
    expect(fmtHm('rác')).toBeNull();
  });
  it('gửi tin: người giữ hoặc chưa ai giữ thì được; người khác 409 kể cả trưởng nhóm', () => {
    for (const role of ['agent', 'lead', 'manager', 'admin'] as Role[]) {
      expect(run(role, 'reply', holder(AN)).ok).toBe(true);
      expect(run(role, 'reply', holder(null)).ok).toBe(true);
      expect(run(role, 'reply', holder(BINH))).toMatchObject({ ok: false, status: 409, message: 'Đang do Bình xử lý từ 10:30' });
    }
  });
  it('Chăm sóc khách: nhận chỗ chưa ai nhận, không nhận lại của người khác, không giao việc', () => {
    expect(run('agent', 'take', holder(null))).toEqual({ ok: true, takeover: false });
    expect(run('agent', 'take', holder(AN))).toEqual({ ok: true, takeover: false });
    expect(run('agent', 'take', holder(BINH))).toMatchObject({ ok: false, status: 403, message: expect.stringContaining('Nhờ trưởng nhóm giao lại nếu cần') });
    expect(run('agent', 'assign', holder(null))).toMatchObject({ ok: false, status: 403 });
  });
  it('Chăm sóc khách: nhả, giao bot, đóng chỉ phần mình đang giữ; chỗ chưa ai nhận phải nhận trước', () => {
    for (const a of ['release', 'to_bot', 'close'] as InboxAction[]) {
      expect(run('agent', a, holder(AN)).ok, a).toBe(true);
      expect(run('agent', a, holder(BINH)), a).toMatchObject({ ok: false, status: 403 });
      expect(run('agent', a, holder(null)), a).toMatchObject({ ok: false, status: 403, message: expect.stringContaining('Nhận xử lý') });
      expect(run('lead', a, holder(null), LAN).ok, a).toBe(true);
    }
  });
  it('Chăm sóc khách mở lại: chỉ hội thoại của mình', () => {
    expect(run('agent', 'reopen', holder(AN)).ok).toBe(true);
    expect(run('agent', 'reopen', holder(BINH))).toMatchObject({ ok: false, status: 403 });
    expect(run('agent', 'reopen', holder(null))).toMatchObject({ ok: false, status: 403 });
  });
  it('Trưởng nhóm trở lên: nhận lại từ bất kỳ ai (đánh dấu takeover), giao, nhả, giao bot, đóng, mở lại', () => {
    for (const role of ['lead', 'manager', 'admin'] as Role[]) {
      expect(run(role, 'take', holder(BINH), LAN)).toEqual({ ok: true, takeover: true });
      expect(run(role, 'take', holder(null), LAN)).toEqual({ ok: true, takeover: false });
      expect(run(role, 'assign', holder(BINH), LAN)).toEqual({ ok: true, takeover: true });
      for (const a of ['release', 'to_bot', 'close', 'reopen'] as InboxAction[]) expect(run(role, a, holder(BINH), LAN).ok, `${role} ${a}`).toBe(true);
    }
    expect(roleRank('lead')).toBeGreaterThan(roleRank('agent'));
  });
});

// ---- Đường API ----
const scope = (role: UserScope['role'], ...codes: string[]): UserScope[] => [{ role, all: false, codes }];
const user = (id: number, name: string, role: AuthUser['role'], scopes: UserScope[]): AuthUser => ({ id, username: name, display_name: name, role, scopes });
const U = {
  an: user(AN, 'An', 'agent', scope('agent', 'SP·GVN')),
  binh: user(BINH, 'Bình', 'agent', scope('agent', 'SP·GVN')),
  lan: user(LAN, 'Lan', 'lead', scope('lead', 'SP·GVN')),
  khac: user(14, 'Khác', 'agent', scope('agent', 'SP·OTH')),
};

function appFor(u: AuthUser): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message, ...err.extra }, err.status) : c.json({ error: String(err) }, 500)));
  app.use('*', async (c, next) => {
    c.set('user', u);
    await next();
  });
  app.route('/inbox', inboxRoutes);
  return app;
}
const post = (u: AuthUser, path: string, body: unknown = {}) => appFor(u).request(`/inbox${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const reply = (u: AuthUser, text = 'Dạ shop trả lời ạ') => post(u, '/conversations/5/reply', { text, client_key: `key-${u.id}-0001` });

function setConv(over: Partial<NonNullable<typeof world.conv>> = {}): void {
  world.conv = { assignee_user_id: null, assignee_name: null, assigned_at: null, status: 'bot', code: 'SP·GVN', ...over };
}
const heldByAn = { assignee_user_id: AN, assignee_name: 'An', assigned_at: '2026-12-01T03:30:00.000Z', status: 'staff' };

beforeEach(() => {
  vi.clearAllMocks();
  world.reads.length = 0;
  setConv();
  vi.mocked(one).mockReset().mockImplementation(async (sql: string) => {
    const c = world.conv!;
    if (sql.includes('c.assignee_user_id, u.display_name AS assignee_name')) {
      return { code: c.code, id: 5, page_id: 1, external_id: 'ext-5', status: c.status, draft_turn_id: null, channel_kind: 'shopee', platform: 'shopee', account: 'acc', page_name: 'Gym VN', assignee_user_id: c.assignee_user_id, assignee_name: c.assignee_name, assigned_at: c.assigned_at } as never;
    }
    return null;
  });
  vi.mocked(query).mockReset().mockResolvedValue([]);
});

describe('gửi không đè nhau', () => {
  it('chưa ai giữ: người gửi tự nhận rồi gửi, hội thoại sang nhân viên và ghi đã đọc', async () => {
    const r = await reply(U.an);
    expect(r.status).toBe(200);
    expect(inboxRepo.claimForReply).toHaveBeenCalledWith(5, AN, true);
    expect(sendToChannel).toHaveBeenCalledOnce();
    expect(world.conv).toMatchObject({ assignee_user_id: AN, status: 'staff' });
    expect(world.reads).toEqual([[5, AN]]);
  });
  it('người khác đang giữ: 409 kèm tên và giờ, không gửi gì, không đổi người giữ', async () => {
    setConv(heldByAn);
    const r = await reply(U.binh);
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: 'Đang do An xử lý từ 10:30', code: 'held' });
    expect(sendToChannel).not.toHaveBeenCalled();
    expect(inboxRepo.insertOutgoing).not.toHaveBeenCalled();
    expect(world.conv!.assignee_user_id).toBe(AN);
  });
  it('trưởng nhóm cũng phải "Nhận lại" trước: gửi thẳng thì 409, nhận lại rồi gửi được', async () => {
    setConv(heldByAn);
    expect((await reply(U.lan)).status).toBe(409);
    expect((await post(U.lan, '/conversations/5/take')).status).toBe(200);
    expect(world.conv!.assignee_user_id).toBe(LAN);
    expect((await reply(U.lan)).status).toBe(200);
    expect(sendToChannel).toHaveBeenCalledOnce();
    // Gửi từ người cũ bây giờ bị chặn
    expect((await reply(U.an)).status).toBe(409);
  });
  it('hai người gửi cùng lúc vào hội thoại chưa ai giữ: một người gửi được, người kia 409', async () => {
    const [a, b] = await Promise.all([reply(U.an), reply(U.binh)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(sendToChannel).toHaveBeenCalledOnce();
    const loser = a.status === 409 ? a : b;
    expect((await loser.json()).error).toMatch(/^Đang do (An|Bình) xử lý/);
  });
  it('thua cuộc đua ngay lúc nhận (kiểm trước thấy trống, nhưng người kia nhận trước): vẫn 409', async () => {
    vi.mocked(inboxRepo.claimForReply).mockImplementationOnce(async () => {
      setConv(heldByAn);
      return false;
    });
    const r = await reply(U.binh);
    expect(r.status).toBe(409);
    expect((await r.json()).error).toBe('Đang do An xử lý từ 10:30');
    expect(sendToChannel).not.toHaveBeenCalled();
  });
  it('duyệt nháp cũng phải qua kiểm này, và giữ trạng thái chờ tới khi gửi xong', async () => {
    setConv({ ...heldByAn, status: 'draft' });
    expect((await post(U.binh, '/conversations/5/reply', { text: 'ok', approve_draft: true, client_key: 'key-binh-0002' })).status).toBe(409);
    setConv({ status: 'draft' });
    expect((await post(U.an, '/conversations/5/reply', { text: 'ok', approve_draft: true, client_key: 'key-an-00002' })).status).toBe(200);
    expect(inboxRepo.claimForReply).toHaveBeenLastCalledWith(5, AN, false);
  });
  it('bỏ nháp cũng không đè người đang giữ', async () => {
    setConv(heldByAn);
    expect((await post(U.binh, '/conversations/5/discard-draft')).status).toBe(409);
  });
});

describe('nhận, nhả, giao bot, giao người khác', () => {
  it('Chăm sóc khách nhận chỗ chưa ai nhận; không nhận lại của người khác (403)', async () => {
    expect((await post(U.an, '/conversations/5/take')).status).toBe(200);
    expect(world.conv!.assignee_user_id).toBe(AN);
    const r = await post(U.binh, '/conversations/5/take');
    expect(r.status).toBe(403);
    expect((await r.json()).error).toContain('Nhờ trưởng nhóm giao lại nếu cần');
    expect(world.conv!.assignee_user_id).toBe(AN);
  });
  it('trưởng nhóm nhận lại: ghi nhật ký INBOX_TAKEOVER có người cũ và người mới', async () => {
    setConv(heldByAn);
    expect((await post(U.lan, '/conversations/5/take')).status).toBe(200);
    expect(audit).toHaveBeenCalledWith(LAN, 'INBOX_TAKEOVER', 'conversation', 5, { assignee: AN }, { assignee: LAN });
    vi.mocked(audit).mockClear();
    setConv();
    await post(U.lan, '/conversations/5/take');
    expect(audit).toHaveBeenCalledWith(LAN, 'INBOX_TAKE', 'conversation', 5, expect.anything(), expect.anything());
  });
  it('nhận lúc người khác vừa nhận trước (người giữ đổi giữa chừng): 409 không ghi đè', async () => {
    setConv(heldByAn);
    vi.mocked(inboxRepo.setStatus).mockResolvedValueOnce(false);
    const r = await post(U.lan, '/conversations/5/take');
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: 'held' });
  });
  it('hội thoại đã xong thì không nhận được, phải mở lại', async () => {
    setConv({ status: 'closed' });
    expect((await post(U.an, '/conversations/5/take')).status).toBe(409);
  });
  it('nhả lại: người giữ về "Chờ nhân viên" (staff, chưa ai giữ); người khác 403', async () => {
    setConv(heldByAn);
    expect((await post(U.binh, '/conversations/5/release')).status).toBe(403);
    expect((await post(U.an, '/conversations/5/release')).status).toBe(200);
    expect(inboxRepo.setStatus).toHaveBeenCalledWith(5, 'staff', expect.objectContaining({ assignee: null, expectAssignee: AN }));
    expect(world.conv).toMatchObject({ status: 'staff', assignee_user_id: null });
  });
  it('giao lại bot: chỉ phần của mình (Chăm sóc khách); trưởng nhóm giao được của người khác', async () => {
    setConv(heldByAn);
    expect((await post(U.binh, '/conversations/5/to-bot')).status).toBe(403);
    expect((await post(U.lan, '/conversations/5/to-bot')).status).toBe(200);
    expect(world.conv).toMatchObject({ status: 'bot', assignee_user_id: null });
  });
  describe('giao cho người khác', () => {
    const mockUsers = (rows: Record<string, unknown>) => {
      vi.mocked(one).mockImplementation(async (sql: string, params?: unknown[]) => {
        const c = world.conv!;
        if (sql.includes('c.assignee_user_id, u.display_name AS assignee_name')) {
          return { code: c.code, id: 5, page_id: 1, external_id: 'e', status: c.status, draft_turn_id: null, channel_kind: 'shopee', platform: 'shopee', account: 'a', page_name: 'G', assignee_user_id: c.assignee_user_id, assignee_name: c.assignee_name, assigned_at: c.assigned_at } as never;
        }
        if (sql.includes('FROM users WHERE id=$1 AND active')) return (rows[String(params?.[0])] ?? null) as never;
        return null;
      });
    };
    it('người nhận phải có quyền với gian: có thì giao được, thiếu thì 400, không tồn tại thì 400', async () => {
      mockUsers({ '12': { id: BINH, display_name: 'Bình', role: 'agent' }, '14': { id: 14, display_name: 'Khác', role: 'agent' } });
      vi.mocked(query).mockImplementation(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM user_scopes')) return (params?.[0] === 14 ? [{ role: 'agent', all_pages: false, page_codes: ['SP·OTH'] }] : [{ role: 'agent', all_pages: false, page_codes: ['SP·GVN'] }]) as never;
        return [] as never;
      });
      setConv(heldByAn);
      expect((await post(U.lan, '/conversations/5/assign', { user_id: 14 })).status).toBe(400);
      expect((await post(U.lan, '/conversations/5/assign', { user_id: 999 })).status).toBe(400);
      expect(world.conv!.assignee_user_id).toBe(AN);
      expect((await post(U.lan, '/conversations/5/assign', { user_id: BINH })).status).toBe(200);
      expect(world.conv).toMatchObject({ assignee_user_id: BINH, status: 'staff' });
      expect(audit).toHaveBeenCalledWith(LAN, 'INBOX_ASSIGN', 'conversation', 5, { assignee: AN }, { assignee: BINH });
    });
    it('Chăm sóc khách không giao được; đang đóng thì không giao', async () => {
      mockUsers({ '12': { id: BINH, display_name: 'Bình', role: 'agent' } });
      expect((await post(U.an, '/conversations/5/assign', { user_id: BINH })).status).toBe(403);
      setConv({ status: 'closed' });
      expect((await post(U.lan, '/conversations/5/assign', { user_id: BINH })).status).toBe(409);
    });
    it('người có vai ở mọi gian (quản lý, quản trị) cũng giao được', async () => {
      mockUsers({ '20': { id: 20, display_name: 'Quản lý', role: 'manager' } });
      vi.mocked(query).mockResolvedValue([]);
      expect((await post(U.lan, '/conversations/5/assign', { user_id: 20 })).status).toBe(200);
    });
  });
});

describe('xong và mở lại', () => {
  it('"Xong" đóng hội thoại và giữ người xử lý; người khác không đóng được phần của mình', async () => {
    setConv(heldByAn);
    expect((await post(U.binh, '/conversations/5/close')).status).toBe(403);
    expect((await post(U.an, '/conversations/5/close')).status).toBe(200);
    expect(world.conv).toMatchObject({ status: 'closed', assignee_user_id: AN });
    expect(inboxRepo.setStatus).toHaveBeenCalledWith(5, 'closed', { expectAssignee: AN });
  });
  it('đóng chỗ chưa ai nhận: Chăm sóc khách 403 (phải nhận trước), trưởng nhóm được; đóng lại lần nữa không đổi gì', async () => {
    expect((await post(U.an, '/conversations/5/close')).status).toBe(403);
    expect((await post(U.lan, '/conversations/5/close')).status).toBe(200);
    vi.mocked(inboxRepo.setStatus).mockClear();
    expect((await post(U.an, '/conversations/5/close')).status).toBe(200);
    expect(inboxRepo.setStatus).not.toHaveBeenCalled();
  });
  it('nhả lại chỉ khi hội thoại đang do nhân viên xử lý (409 ở trạng thái khác)', async () => {
    setConv({ ...heldByAn, status: 'bot' });
    expect((await post(U.an, '/conversations/5/release')).status).toBe(409);
    setConv({ ...heldByAn, status: 'closed' });
    expect((await post(U.an, '/conversations/5/release')).status).toBe(409);
  });
  it('duyệt nháp mà gửi lỗi: người duyệt giữ hội thoại ở trạng thái nhân viên (bot không chen)', async () => {
    vi.mocked(sendToChannel).mockResolvedValueOnce({ ok: false, error: 'platform_policy', retryable: false, unknownOutcome: false } as never);
    setConv({ status: 'draft' });
    const r = await post(U.an, '/conversations/5/reply', { text: 'ok', approve_draft: true, client_key: 'key-an-00009' });
    expect(r.status).toBe(502);
    expect(inboxRepo.setStatus).toHaveBeenCalledWith(5, 'staff', expect.objectContaining({ assignee: AN }));
    expect(world.conv).toMatchObject({ status: 'staff', assignee_user_id: AN });
  });
  it('nhận hội thoại đang có nháp chờ duyệt: nháp được ghi là bỏ', async () => {
    vi.mocked(one).mockImplementation(async (sql: string) => (sql.includes('c.assignee_user_id, u.display_name AS assignee_name')
      ? ({ code: 'SP·GVN', id: 5, page_id: 1, external_id: 'e', status: 'draft', draft_turn_id: 77, channel_kind: 'shopee', platform: 'shopee', account: 'a', page_name: 'G', assignee_user_id: null, assignee_name: null, assigned_at: null } as never)
      : null));
    expect((await post(U.an, '/conversations/5/take')).status).toBe(200);
    const upd = vi.mocked(query).mock.calls.find(([sql]) => String(sql).includes("staff_action='discarded'"));
    expect(upd?.[1]).toEqual([77]);
  });
  it('mở lại: chủ hội thoại và trưởng nhóm được; Chăm sóc khách khác thì không; chưa đóng thì 409', async () => {
    setConv({ ...heldByAn, status: 'closed' });
    expect((await post(U.binh, '/conversations/5/reopen')).status).toBe(403);
    expect((await post(U.an, '/conversations/5/reopen')).status).toBe(200);
    expect(world.conv).toMatchObject({ status: 'staff', assignee_user_id: AN });
    expect((await post(U.an, '/conversations/5/reopen')).status).toBe(409);
    setConv({ ...heldByAn, status: 'closed' });
    expect((await post(U.lan, '/conversations/5/reopen')).status).toBe(200);
  });
});

describe('phạm vi gian và chưa đọc theo người', () => {
  it('người không có quyền với gian nhận 404 ở mọi thao tác, không lộ là hội thoại có tồn tại', async () => {
    setConv(heldByAn);
    for (const p of ['take', 'release', 'to-bot', 'close', 'reopen', 'read', 'checked', 'discard-draft']) {
      expect((await post(U.khac, `/conversations/5/${p}`)).status, p).toBe(404);
    }
    expect((await reply(U.khac)).status).toBe(404);
    expect((await post(U.khac, '/conversations/5/assign', { user_id: 12 })).status).toBe(404);
    expect(world.conv!.assignee_user_id).toBe(AN);
    expect(sendToChannel).not.toHaveBeenCalled();
  });
  it('ảnh: ngoài phạm vi 404, chỉ số lạ 404, địa chỉ không được phép 404, không tải gì', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    vi.mocked(one).mockImplementation(async (sql: string) => (sql.includes('FROM messages m JOIN conversations c') ? ({ attachments: [{ type: 'image', url: 'https://evil.example.com/a.jpg' }, { type: 'image' }], code: 'SP·GVN' } as never) : null));
    const get = (u: AuthUser, p: string) => appFor(u).request(`/inbox/media/${p}`);
    expect((await get(U.khac, '7/0')).status).toBe(404);
    expect((await get(U.an, '7/0')).status).toBe(404); // máy chủ lạ
    expect((await get(U.an, '7/1')).status).toBe(404); // không có địa chỉ
    expect((await get(U.an, '7/5')).status).toBe(404);
    expect((await get(U.an, 'x/0')).status).toBe(404);
    expect((await get(U.an, '7/-1')).status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
  it('ảnh hợp lệ trong phạm vi: trả ảnh với Cache-Control private, không cho script chạy', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } }));
    vi.mocked(one).mockImplementation(async () => ({ attachments: [{ type: 'image', url: 'https://scontent.xx.fbcdn.net/a.jpg' }], code: 'SP·GVN' }) as never);
    const r = await appFor(U.an).request('/inbox/media/7/0');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/jpeg');
    expect(r.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect((await r.arrayBuffer()).byteLength).toBe(3);
    fetchSpy.mockRestore();
  });
  it('danh thiếp Zalo: ảnh tải là ảnh đại diện trên danh thiếp, không phải đường link chung của tệp đính kèm; ảnh ở máy chủ lạ thì 404', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1, 2]), { status: 200, headers: { 'content-type': 'image/jpeg' } }));
    vi.mocked(one).mockImplementation(async () => ({ attachments: [{ type: 'link', url: 'https://zaloapp.com' }], card_thumb: 'https://s160-ava-talk.zadn.vn/4/a.jpg?key=k', code: 'SP·GVN' }) as never);
    const r = await appFor(U.an).request('/inbox/media/7/0');
    expect(r.status).toBe(200);
    expect(String(fetchSpy.mock.calls[0]![0])).toBe('https://s160-ava-talk.zadn.vn/4/a.jpg?key=k');
    fetchSpy.mockClear();
    vi.mocked(one).mockImplementation(async () => ({ attachments: [{ type: 'link', url: 'https://zaloapp.com' }], card_thumb: 'https://evil.example.com/a.jpg', code: 'SP·GVN' }) as never);
    expect((await appFor(U.an).request('/inbox/media/7/0')).status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
  it('mở hội thoại đánh dấu đã đọc cho đúng người đó', async () => {
    await post(U.an, '/conversations/5/read');
    await post(U.binh, '/conversations/5/read');
    expect(world.reads).toEqual([[5, AN], [5, BINH]]);
  });
  it('danh sách, chi tiết và tổng hợp tính chưa đọc theo id người đang xem', async () => {
    vi.mocked(one).mockImplementation(async () => ({ id: 5, page_code: 'SP·GVN' }) as never);
    vi.mocked(query).mockResolvedValue([] as never);
    await appFor(U.an).request('/inbox/conversations?mine=1');
    const listCall = vi.mocked(query).mock.calls.at(-1)!;
    expect(String(listCall[0])).toContain('conversation_reads');
    expect(listCall[1]).toContain(AN);
    await appFor(U.binh).request('/inbox/conversations/5');
    const detailCall = vi.mocked(one).mock.calls.find(([sql]) => String(sql).includes('conversation_reads'))!;
    expect(detailCall[1]).toContain(BINH);
    vi.mocked(query).mockClear();
    await appFor(U.lan).request('/inbox/summary');
    const pageCall = vi.mocked(query).mock.calls.find(([sql]) => String(sql).includes('conversation_reads'))!;
    expect(pageCall[1]).toContain(LAN);
  });
  it('lọc Của tôi, Chưa ai nhận, Người xử lý đi vào câu truy vấn; Chăm sóc khách không xem được danh sách người xử lý', async () => {
    vi.mocked(query).mockResolvedValue([] as never);
    await appFor(U.an).request('/inbox/conversations?unassigned=1&assignee=12');
    const call = vi.mocked(query).mock.calls.at(-1)!;
    // 4 tham số sau "người xử lý": chưa trả lời, sắp quá hạn, nhãn, khách nhắn trong N ngày
    expect(call[1]).toEqual([null, null, null, false, null, 50, AN, false, true, 12, false, false, null, null, expect.anything()]);
    await appFor(U.an).request('/inbox/conversations?unanswered=1&due=1&label=3&since_days=7');
    expect(vi.mocked(query).mock.calls.at(-1)![1]).toEqual([null, null, null, false, null, 50, AN, false, false, null, true, true, 3, 7, expect.anything()]);
    expect((await appFor(U.an).request('/inbox/conversations?since_days=0')).status).toBe(400);
    expect((await appFor(U.an).request('/inbox/conversations?label=abc')).status).toBe(400);
    expect((await appFor(U.an).request('/inbox/assignees')).status).toBe(403);
    expect((await appFor(U.lan).request('/inbox/assignees')).status).toBe(200);
  });
  it('tổng hợp trả ngưỡng chờ (mặc định 15 phút) để giao diện báo đỏ', async () => {
    const { getSetting } = await import('../src/db/index.js');
    vi.mocked(one).mockResolvedValue({ mine: 0, unassigned: 0, needs_check: 0, id: null } as never);
    vi.mocked(getSetting).mockResolvedValueOnce(undefined as never);
    expect(((await (await appFor(U.an).request('/inbox/summary')).json()) as { wait_minutes: number }).wait_minutes).toBe(15);
    vi.mocked(getSetting).mockResolvedValueOnce(30 as never);
    expect(((await (await appFor(U.an).request('/inbox/summary')).json()) as { wait_minutes: number }).wait_minutes).toBe(30);
  });
});
