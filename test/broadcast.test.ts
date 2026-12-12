// Gửi tin hàng loạt: khung gửi theo từng nền tảng (không thẻ tin nhắn), bỏ trùng khách, tóm tắt xem trước;
// và phân quyền API tự động hoá (luật bình luận, gửi hàng loạt chỉ Quản trị/Quản lý).
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn(), withTx: vi.fn() }));

import { one, query } from '../src/db/index.js';
import { BROADCAST_WINDOW_HOURS, broadcastEligibility, recipientSetHash, splitCandidates, summarize, type Candidate } from '../src/inbox/broadcast.js';
import { metaReply } from '../src/channels/meta/send.js';
import { startJobLoop } from '../src/worker/job-loop.js';
import { pkAutomationRoutes } from '../src/server/api/pk/automation.js';
import type { UserScope } from '../src/server/access.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';
import { withinHours } from '../web/src/pk/settings/section-broadcast.js';

const NOW = new Date('2026-12-03T10:00:00Z');
const ago = (h: number): string => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const cand = (over: Partial<Candidate>): Candidate => ({
  conversation_id: 1, page_id: 1, page_name: 'Gian', platform: 'facebook', channel_kind: 'meta', external_id: 'm:psid', source: 'inbox',
  customer_key: 'psid', customer_name: 'Lan', last_customer_at: ago(1), ...over,
});
const elig = (over: Partial<Candidate>, image = false, textLength?: number) => broadcastEligibility(cand(over), NOW, { withImage: image, textLength });

describe('khung gửi hàng loạt theo nền tảng', () => {
  it('Messenger, Instagram, WhatsApp: chỉ trong 24 giờ từ tin cuối của khách', () => {
    for (const platform of ['facebook', 'instagram', 'whatsapp']) {
      expect(elig({ platform, last_customer_at: ago(23.9) }).ok, platform).toBe(true);
      const out = elig({ platform, last_customer_at: ago(24.1) });
      expect(out.ok, platform).toBe(false);
      expect(!out.ok && out.reason).toContain('quá 24 giờ');
    }
  });
  it('Zalo OA: 48 giờ tin tư vấn như zalo-agent', () => {
    expect(BROADCAST_WINDOW_HOURS.zalo_oa).toBe(48);
    expect(elig({ platform: 'zalo_oa', channel_kind: 'zalo', last_customer_at: ago(47) }).ok).toBe(true);
    expect(elig({ platform: 'zalo_oa', channel_kind: 'zalo', last_customer_at: ago(49) }).ok).toBe(false);
  });
  it('Shopee, TikTok Shop qua cầu nối: chỉ khi khách nhắn trong 24 giờ', () => {
    expect(elig({ platform: 'shopee', channel_kind: 'shopee', last_customer_at: ago(20) }).ok).toBe(true);
    expect(elig({ platform: 'shopee', channel_kind: 'shopee', last_customer_at: ago(25) }).ok).toBe(false);
    expect(elig({ platform: 'tiktok_shop', channel_kind: 'tiktok', last_customer_at: ago(2) }).ok).toBe(true);
    expect(elig({ platform: 'tiktok_shop', channel_kind: 'tiktok', last_customer_at: ago(30) }).ok).toBe(false);
  });
  it('không bao giờ gửi: Zalo cá nhân, bình luận, khách chưa nhắn, kênh Pancake, nền tảng không có khung', () => {
    const reason = (o: Partial<Candidate>) => { const e = elig(o); return e.ok ? null : e.reason; };
    expect(reason({ platform: 'zalo_personal', channel_kind: 'zalo', last_customer_at: ago(0.1) })).toContain('Zalo cá nhân');
    expect(reason({ source: 'comment' })).toContain('bình luận');
    expect(reason({ last_customer_at: null })).toContain('chưa nhắn');
    expect(reason({ channel_kind: 'pancake' })).toContain('chưa gửi được');
    expect(reason({ platform: 'tiktok', channel_kind: 'tiktok' })).toContain('không gửi hàng loạt');
  });
  it('có ảnh: kênh chưa nhận ảnh (Instagram, sàn chưa bật) thì bỏ qua; Messenger nhận', () => {
    expect(elig({ platform: 'facebook' }, true).ok).toBe(true);
    const ig = elig({ platform: 'instagram' }, true);
    expect(!ig.ok && ig.reason).toContain('chưa nhận ảnh');
    expect(elig({ platform: 'shopee', channel_kind: 'shopee' }, true).ok).toBe(false);
  });
  it('Instagram nhận tối đa 1000 ký tự (kể cả chữ ký): dài hơn thì khách Instagram bỏ qua kèm lý do, Messenger vẫn gửi', () => {
    expect(elig({ platform: 'instagram' }, false, 1000).ok).toBe(true);
    const ig = elig({ platform: 'instagram' }, false, 1001);
    expect(!ig.ok && ig.reason).toContain('tối đa 1.000');
    expect(elig({ platform: 'facebook' }, false, 1500).ok).toBe(true);
    const sum = summarize(splitCandidates([cand({ conversation_id: 1, platform: 'instagram' }), cand({ conversation_id: 2, customer_key: 'b' })], NOW, false, new Map([[1, 1200]])));
    expect(sum).toMatchObject({ eligible: 1, skipped_count: 1 });
    expect(sum.warnings.join(' ')).toContain('Instagram');
  });
  it('dấu danh sách khách: không phụ thuộc thứ tự, đổi khi đổi người dù cùng số', () => {
    const a = recipientSetHash({ eligible: [cand({ conversation_id: 3 }), cand({ conversation_id: 1 })] });
    expect(a).toBe(recipientSetHash({ eligible: [cand({ conversation_id: 1 }), cand({ conversation_id: 3 })] }));
    expect(a).not.toBe(recipientSetHash({ eligible: [cand({ conversation_id: 1 }), cand({ conversation_id: 4 })] }));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
  it('gian đang tắt bot: xem trước báo tin của gian đó sẽ chờ', () => {
    const sum = summarize(splitCandidates([cand({ page_enabled: false, page_name: 'Gian tắt' })], NOW, false));
    expect(sum.warnings.join(' ')).toContain('Gian tắt');
  });
  it('khoảng "khách nhắn trong" đổi ra giờ', () => {
    expect(withinHours(2, 'd')).toBe(48);
    expect(withinHours(6, 'h')).toBe(6);
    expect(withinHours(null, 'h')).toBeNull();
    expect(withinHours(0, 'd')).toBeNull();
  });
});

describe('Messenger: loại tin của Send API', () => {
  it('mặc định RESPONSE như cũ; gửi hàng loạt dùng UPDATE', async () => {
    const bodies: string[] = [];
    const fetchFn = (async (_u: unknown, init?: RequestInit) => (bodies.push(String(init?.body)), new Response(JSON.stringify({ message_id: 'm' }), { status: 200 }))) as typeof fetch;
    const deps = { credentialFor: async () => ({ token: 't', facebookPageId: 'p' }), fetchFn };
    await metaReply({ platform: 'facebook', account: 'p', conversationExternalId: 'm:psid', text: 'a' }, deps);
    await metaReply({ platform: 'facebook', account: 'p', conversationExternalId: 'm:psid', text: 'a', messagingType: 'UPDATE' }, deps);
    expect(bodies.map((b) => JSON.parse(b).messaging_type)).toEqual(['RESPONSE', 'UPDATE']);
  });
});

describe('chia nhóm khách', () => {
  it('một khách một lần mỗi đợt (cùng gian, cùng mã khách); khác gian là người khác', () => {
    const s = splitCandidates([
      cand({ conversation_id: 1, customer_key: 'a' }),
      cand({ conversation_id: 2, customer_key: 'a' }),
      cand({ conversation_id: 3, customer_key: 'a', page_id: 2 }),
      cand({ conversation_id: 4, customer_key: 'b', last_customer_at: ago(30) }),
    ], NOW, false);
    expect(s.eligible.map((c) => c.conversation_id)).toEqual([1, 3]);
    expect(s.skipped.map((c) => c.conversation_id)).toEqual([4]);
  });
  it('tóm tắt theo lý do và theo gian', () => {
    const sum = summarize(splitCandidates([
      cand({ conversation_id: 1, customer_key: 'a' }),
      cand({ conversation_id: 2, customer_key: 'b', last_customer_at: ago(30) }),
      cand({ conversation_id: 3, customer_key: 'c', last_customer_at: ago(40) }),
      cand({ conversation_id: 4, customer_key: 'd', platform: 'zalo_personal', channel_kind: 'zalo', page_id: 2, page_name: 'Zalo' }),
    ], NOW, false));
    expect(sum).toMatchObject({ total: 4, eligible: 1, skipped_count: 3 });
    expect(sum.by_reason[0]).toEqual({ reason: 'quá 24 giờ từ tin cuối của khách (Messenger)', count: 2 });
    expect(sum.by_page).toEqual([
      { page_id: 1, page_name: 'Gian', platform: 'facebook', eligible: 1, skipped: 2 },
      { page_id: 2, page_name: 'Zalo', platform: 'zalo_personal', eligible: 0, skipped: 1 },
    ]);
    expect(sum.skipped).toHaveLength(3);
  });
});

describe('phân quyền API tự động hoá', () => {
  const PAGE = { id: 7, name: 'Gymplaza FB', code: 'GS·FB', platform: 'facebook' };
  function app(role: AuthUser['role'], scopes: UserScope[]) {
    const user: AuthUser = { id: 3, username: 'u', display_name: 'U', role, scopes };
    const a = new Hono<AppEnv>();
    a.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
    a.use('*', async (c, next) => (c.set('user', user), next()));
    a.route('/a', pkAutomationRoutes);
    return (method: string, url: string, body?: unknown) =>
      a.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  }
  const sc = (r: UserScope['role']): UserScope[] => [{ role: r, all: false, codes: ['GS·FB'] }];
  beforeEach(() => {
    vi.mocked(one).mockReset().mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT id, name, code, platform FROM pages')) return PAGE;
      if (sql.includes('SELECT code FROM pages')) return { code: PAGE.code };
      if (sql.includes('SELECT platform, channel_kind, bot_id FROM pages')) return { platform: 'facebook', channel_kind: 'meta', bot_id: null };
      return null;
    });
    vi.mocked(query).mockReset().mockResolvedValue([]);
  });

  it('gửi hàng loạt: Chăm sóc khách, Trưởng nhóm CS, Quản lý bị chặn ở mọi đường; gian ngoài phạm vi trả 404 như gian không có', async () => {
    for (const r of ['agent', 'lead', 'manager'] as const) {
      const call = app('agent', sc(r));
      expect((await call('GET', '/a/broadcasts/options')).status, r).toBe(403);
      expect((await call('POST', '/a/broadcasts/preview', { page_ids: [7] })).status, r).toBe(403);
      expect((await call('POST', '/a/broadcasts', { page_ids: [7], text: 'x', confirm_eligible: 1 })).status, r).toBe(403);
      expect((await call('POST', '/a/broadcasts/1/stop')).status, r).toBe(403);
      expect((await call('POST', '/a/broadcasts/image')).status, r).toBe(403);
    }
    const other = app('agent', [{ role: 'admin', all: false, codes: ['KHAC·X'] }]);
    expect((await other('POST', '/a/broadcasts/preview', { page_ids: [7] })).status).toBe(404);
    expect(vi.mocked(query).mock.calls.some(([s]) => /broadcast_recipients|INSERT/.test(String(s)))).toBe(false);
  });

  it('Quản trị của gian xem trước được; tin có cụm cấm bị từ chối trước khi chọn khách', async () => {
    const call = app('agent', sc('admin'));
    const p = await call('POST', '/a/broadcasts/preview', { page_ids: [7], within_hours: 24 });
    expect(p.status).toBe(200);
    expect(await p.json()).toMatchObject({ total: 0, eligible: 0, set_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const noHash = await call('POST', '/a/broadcasts', { page_ids: [7], text: 'Tin mới', confirm_eligible: 0 });
    expect(noHash.status).toBe(400);
    const bad = await call('POST', '/a/broadcasts', { page_ids: [7], text: 'Sản phẩm chữa mất ngủ', confirm_eligible: 0, confirm_hash: 'a'.repeat(64) });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toContain('cụm cấm');
  });
});

describe('tải ảnh cho tin hàng loạt', () => {
  const user: AuthUser = { id: 9, username: 'u', display_name: 'U', role: 'admin', scopes: [] };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/a', pkAutomationRoutes);
  /** Thân multipart phát theo luồng, không có Content-Length (như chunked); `hold` = chưa đóng luồng tới khi gọi release */
  function streamed(bytes: number, hold = false) {
    let release: () => void = () => undefined;
    const head = new TextEncoder().encode('--b\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n');
    const body = new ReadableStream<Uint8Array>({
      async start(ctl) {
        ctl.enqueue(head);
        for (let sent = 0; sent < bytes; sent += 1024 * 1024) ctl.enqueue(new Uint8Array(Math.min(1024 * 1024, bytes - sent)));
        if (hold) await new Promise<void>((r) => { release = r; });
        ctl.enqueue(new TextEncoder().encode('\r\n--b--\r\n'));
        ctl.close();
      },
    });
    const req = new Request('http://x/a/broadcasts/image', { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=b' }, body, duplex: 'half' } as RequestInit);
    return { req, release: () => release() };
  }
  beforeEach(() => {
    vi.mocked(one).mockReset().mockResolvedValue(null);
    vi.mocked(query).mockReset().mockResolvedValue([]);
  });

  it('thân không có Content-Length mà quá 8 MB: cắt khi đang đọc, báo 413, không lưu gì', async () => {
    const r = await app.request(streamed(9 * 1024 * 1024).req);
    expect(r.status).toBe(413);
    expect((await r.json()).error).toContain('8 MB');
    expect(vi.mocked(query)).not.toHaveBeenCalled();
  });
  it('một người chỉ tải một ảnh cùng lúc: lần thứ hai trong lúc lần đầu chưa xong bị từ chối', async () => {
    const first = streamed(1024, true);
    const p1 = app.request(first.req);
    await new Promise((r) => setTimeout(r, 20));
    const second = await app.request(streamed(1024).req);
    expect(second.status).toBe(409);
    first.release();
    expect((await p1).status).toBe(400); // tệp toàn số 0: không phải ảnh
    expect((await app.request(streamed(1024).req)).status).toBe(400); // xong rồi thì tải tiếp được
  });
});

describe('vòng việc nền khi tắt worker', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  it('hàm dừng chờ lần gửi đang dở xong rồi mới trả về, không nhận việc mới', async () => {
    let started = 0;
    let finished = 0;
    const stop = startJobLoop('t', async () => { started++; await sleep(60); finished++; return true; }, { pollMs: 1 });
    await sleep(20);
    expect(started).toBe(1);
    await stop();
    expect(finished).toBe(1);
    await sleep(20);
    expect(started).toBe(1);
  });
  it('chờ có hạn: việc treo thì dừng sau drainMs', async () => {
    const stop = startJobLoop('t', () => new Promise<boolean>(() => undefined), { pollMs: 1, drainMs: 30 });
    await sleep(10);
    const t = Date.now();
    await stop();
    expect(Date.now() - t).toBeLessThan(500);
  });
  it('việc định kỳ (thu hồi dòng kẹt) chạy xen giữa các lượt', async () => {
    const periodic = vi.fn(async () => undefined);
    const stop = startJobLoop('t', async () => false, { pollMs: 5, periodic, periodicMs: 10 });
    await sleep(60);
    await stop();
    expect(periodic.mock.calls.length).toBeGreaterThan(0);
  });
});
