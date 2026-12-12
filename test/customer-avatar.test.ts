// Ảnh đại diện khách: tra profile_pic cùng tên (fetch giả), route ảnh kiểm phạm vi gian, làm mới khi địa chỉ hết hạn, WhatsApp logo gian.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.BRIDGE_TIKTOK_URL = 'https://tiktok-bridge.test';
  process.env.BRIDGE_TIKTOK_SECRET = 'khoa-cau-noi-'.padEnd(40, 'x');
});
vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { fetchPageAvatarUrl } from '../src/channels/meta/graph.js';
import { metaProfile, metaProfileName } from '../src/channels/meta/send.js';
import { one, query } from '../src/db/index.js';
import { customerAvatarHandler, customerAvatarUrlSql } from '../src/server/customer-avatar.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const cred = { token: 'TOK', facebookPageId: 'p1' };
const jsonRes = (o: unknown, status = 200): Response => new Response(JSON.stringify(o), { status });
const imgRes = (): Response => new Response(new Uint8Array(PNG), { status: 200, headers: { 'content-type': 'image/png' } });

describe('tra hồ sơ khách Meta', () => {
  it('Messenger: một lượt lấy name và profile_pic; Instagram thêm username', async () => {
    const f = vi.fn(async () => jsonRes({ name: 'Lan', profile_pic: 'https://platform-lookaside.fbsbx.com/p.jpg' }));
    const p = await metaProfile('facebook', 'pg-1', 'psid-1', { credentialFor: async () => cred, fetchFn: f as unknown as typeof fetch });
    expect(p).toEqual({ name: 'Lan', avatarUrl: 'https://platform-lookaside.fbsbx.com/p.jpg' });
    expect(f).toHaveBeenCalledTimes(1);
    expect(String(f.mock.calls[0]![0])).toContain('fields=name,profile_pic');
    const ig = vi.fn(async () => jsonRes({ username: 'lan.fit', profile_pic: 'https://scontent-sin.cdninstagram.com/x.jpg' }));
    expect(await metaProfile('instagram', 'ig-1', 'igsid-1', { credentialFor: async () => cred, fetchFn: ig as unknown as typeof fetch })).toEqual({ name: 'lan.fit', avatarUrl: 'https://scontent-sin.cdninstagram.com/x.jpg' });
    expect(String(ig.mock.calls[0]![0])).toContain('fields=name,username,profile_pic');
  });
  it('địa chỉ ảnh ngoài danh sách bị bỏ nhưng vẫn lấy tên; lỗi thì null', async () => {
    const f = vi.fn(async () => jsonRes({ name: 'Lan', profile_pic: 'https://evil.example/p.jpg' }));
    expect(await metaProfileName('facebook', 'pg-2', 'psid-2', { credentialFor: async () => cred, fetchFn: f as unknown as typeof fetch })).toBe('Lan');
    expect(await metaProfile('facebook', 'pg-2', 'psid-3', { credentialFor: async () => cred, fetchFn: (async () => jsonRes({ error: { code: 100 } }, 400)) as unknown as typeof fetch })).toBeNull();
  });
  it('Messenger: hồ sơ khách bị chặn (100/33) thì lấy tên qua participants của hội thoại page, không có ảnh', async () => {
    const f = vi.fn(async (u: URL | string) => String(u).includes('/conversations')
      ? jsonRes({ data: [{ participants: { data: [{ id: 'pg-9', name: 'Gymplaza' }, { id: 'psid-9', name: 'Linh Nguyễn' }] } }] })
      : jsonRes({ error: { code: 100, error_subcode: 33 } }, 400));
    expect(await metaProfile('facebook', 'pg-9', 'psid-9', { credentialFor: async () => cred, fetchFn: f as unknown as typeof fetch })).toEqual({ name: 'Linh Nguyễn', avatarUrl: null });
    const conv = new URL(String(f.mock.calls[1]![0]));
    expect(conv.pathname).toMatch(/\/pg-9\/conversations$/);
    expect(Object.fromEntries(conv.searchParams)).toEqual({ platform: 'messenger', user_id: 'psid-9', fields: 'participants' });
    // Instagram không có đường dự phòng này
    const ig = vi.fn(async () => jsonRes({ error: { code: 100 } }, 400));
    expect(await metaProfile('instagram', 'ig-9', 'igsid-9', { credentialFor: async () => cred, fetchFn: ig as unknown as typeof fetch })).toBeNull();
    expect(ig).toHaveBeenCalledTimes(1);
  });
});

describe('logo gian WhatsApp', () => {
  it('lấy profile_picture_url từ whatsapp_business_profile, chỉ nhận CDN cho phép', async () => {
    const f = vi.fn(async () => jsonRes({ data: [{ profile_picture_url: 'https://pps.whatsapp.net/v/logo.jpg', messaging_product: 'whatsapp' }] }));
    expect(await fetchPageAvatarUrl('1555000', 'whatsapp', 'T', f as unknown as typeof fetch)).toBe('https://pps.whatsapp.net/v/logo.jpg');
    const url = new URL(String(f.mock.calls[0]![0]));
    expect(url.pathname).toMatch(/\/1555000\/whatsapp_business_profile$/);
    expect(url.searchParams.get('fields')).toBe('profile_picture_url');
    const evil = vi.fn(async () => jsonRes({ data: [{ profile_picture_url: 'https://evil.example/a.jpg' }] }));
    expect(await fetchPageAvatarUrl('1555000', 'whatsapp', 'T', evil as unknown as typeof fetch)).toBeNull();
    const empty = vi.fn(async () => jsonRes({ data: [] }));
    expect(await fetchPageAvatarUrl('1555000', 'whatsapp', 'T', empty as unknown as typeof fetch)).toBeNull();
  });
});

describe('GET /conversations/:id/avatar', () => {
  const mk = (fetchFn?: typeof fetch): Hono<AppEnv> => {
    const a = new Hono<AppEnv>();
    a.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: String(e) }, 500)));
    a.use('*', async (c, next) => {
      c.set('user', { id: 1, username: 'u', display_name: 'U', role: 'agent', scopes: [{ role: 'agent', all: false, codes: ['SP·GVN'] }] } as AuthUser);
      await next();
    });
    a.get('/conversations/:id/avatar', customerAvatarHandler({ fetchFn, credentialFor: async () => cred }));
    return a;
  };
  const row = (over: Record<string, unknown> = {}) => ({ url: 'https://platform-lookaside.fbsbx.com/old.jpg', at: new Date(Date.now() - 86_400_000), platform: 'facebook', channel_kind: 'meta', account: 'pg-9', customer_id: 'psid-9', ...over });
  beforeEach(() => {
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([]);
  });

  it('ngoài phạm vi gian hoặc chưa có ảnh thì 404; câu SQL lọc theo phạm vi', async () => {
    vi.mocked(one).mockResolvedValue(null);
    const res = await mk().request('/conversations/5/avatar');
    expect(res.status).toBe(404);
    const [sql, params] = vi.mocked(one).mock.calls[0]!;
    expect(String(sql)).toContain('p.code = ANY($2::text[])');
    expect(params).toEqual([5, ['SP·GVN']]);
    vi.mocked(one).mockResolvedValue(row({ url: null }) as never);
    expect((await mk().request('/conversations/5/avatar')).status).toBe(404);
  });
  it('có ảnh: trả ảnh, cache riêng tư 1 giờ, không lộ địa chỉ gốc', async () => {
    vi.mocked(one).mockResolvedValue(row() as never);
    const f = vi.fn(async () => imgRes());
    const res = await mk(f as unknown as typeof fetch).request('/conversations/5/avatar');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(customerAvatarUrlSql('c')).toContain("'/api/inbox/conversations/' || c.id || '/avatar?v='");
  });
  it('hết hạn (CDN báo lỗi): hỏi Meta lấy địa chỉ mới đúng một lần, lưu lại rồi trả ảnh mới', async () => {
    vi.mocked(one).mockResolvedValue(row() as never);
    const calls: string[] = [];
    const f = vi.fn(async (u: unknown) => {
      const s = String(u);
      calls.push(s);
      if (s.includes('graph.facebook.com')) return jsonRes({ name: 'Lan', profile_pic: 'https://platform-lookaside.fbsbx.com/new.jpg' });
      return s.endsWith('old.jpg') ? new Response('', { status: 403 }) : imgRes();
    });
    const res = await mk(f as unknown as typeof fetch).request('/conversations/5/avatar');
    expect(res.status).toBe(200);
    expect(calls.filter((s) => s.includes('graph.facebook.com'))).toHaveLength(1);
    expect(calls.at(-1)).toContain('new.jpg');
    const upd = vi.mocked(query).mock.calls.find(([sql]) => String(sql).includes('customer_avatar_url'))!;
    expect(upd[1]).toEqual([5, 'Lan', 'https://platform-lookaside.fbsbx.com/new.jpg']);
  });
  it('bình luận TikTok hết hạn ảnh: hỏi lịch sử hội thoại qua cầu nối (có ký) lấy ảnh hồ sơ mới của khách, lưu lại, giữ nguyên tên', async () => {
    vi.mocked(one).mockResolvedValue(row({ channel_kind: 'tiktok', platform: 'tiktok', source: 'comment', account: 'kenh-a', conversation: 'v1:c1', customer_id: null, url: 'https://p16-sign.tiktokcdn.com/old.jpeg' }) as never);
    const calls: { url: string; signed: boolean }[] = [];
    const f = vi.fn(async (u: unknown, init?: RequestInit) => {
      const s = String(u);
      calls.push({ url: s, signed: Boolean((init?.headers as Record<string, string> | undefined)?.['X-Bot-Signature']) });
      if (s.startsWith('https://tiktok-bridge.test/')) {
        return jsonRes({ ok: true, events: [
          { source: 'tiktok_comment', account: 'kenh-a', conversation_id: 'v1:c1', message_id: 's1', sender: 'shop_staff', text: 'dạ', created_at: 2, meta: {} },
          { source: 'tiktok_comment', account: 'kenh-a', conversation_id: 'v1:c1', message_id: 'c1', sender: 'customer', text: 'giá?', created_at: 1, meta: { customer_name: 'Lan' }, customerAvatar: 'https://p16-sign.tiktokcdn.com/new.jpeg' },
        ] });
      }
      return s.endsWith('old.jpeg') ? new Response('', { status: 403 }) : imgRes();
    });
    const res = await mk(f as unknown as typeof fetch).request('/conversations/5/avatar');
    expect(res.status).toBe(200);
    const bridge = calls.filter((c) => c.url.startsWith('https://tiktok-bridge.test/'));
    expect(bridge).toEqual([{ url: 'https://tiktok-bridge.test/internal/bot/history?source=tiktok_comment&account=kenh-a&conversation_id=v1%3Ac1&limit=20', signed: true }]);
    expect(calls.at(-1)!.url).toContain('new.jpeg');
    const upd = vi.mocked(query).mock.calls.find(([sql]) => String(sql).includes('customer_avatar_url'))!;
    expect(upd[1]).toEqual([5, null, 'https://p16-sign.tiktokcdn.com/new.jpeg']);
  });
  it('WhatsApp quét mã hết hạn ảnh: hỏi cầu nối (có ký) một lần, nhận địa chỉ CDN WhatsApp mới, lưu lại rồi trả ảnh; địa chỉ lạ thì bỏ', async () => {
    vi.mocked(one).mockResolvedValue(row({ channel_kind: 'whatsapp_qr', platform: 'whatsapp_qr', source: 'inbox', account: 'wa_84901234567', conversation: 'm:84901234567', customer_id: '84901234567', url: 'https://pps.whatsapp.net/v/old.jpg' }) as never);
    const calls: { url: string; signed: boolean }[] = [];
    const f = vi.fn(async (u: unknown, init?: RequestInit) => {
      const s = String(u);
      calls.push({ url: s, signed: Boolean((init?.headers as Record<string, string> | undefined)?.['X-Bot-Signature']) });
      if (s.includes('/internal/wa/avatar')) return jsonRes({ ok: true, url: 'https://pps.whatsapp.net/v/new.jpg' });
      return s.endsWith('old.jpg') ? new Response('', { status: 403 }) : imgRes();
    });
    const res = await mk(f as unknown as typeof fetch).request('/conversations/5/avatar');
    expect(res.status).toBe(200);
    const bridge = calls.filter((c) => c.url.includes('/internal/wa/avatar'));
    expect(bridge).toHaveLength(1);
    expect(bridge[0]!.signed).toBe(true);
    expect(bridge[0]!.url).toContain('account=wa_84901234567');
    expect(bridge[0]!.url).toContain('conversation_id=m%3A84901234567');
    expect(calls.at(-1)!.url).toContain('new.jpg');
    const upd = vi.mocked(query).mock.calls.find(([sql]) => String(sql).includes('customer_avatar_url'))!;
    expect(upd[1]).toEqual([5, null, 'https://pps.whatsapp.net/v/new.jpg']);
    // Cầu nối trả địa chỉ ngoài danh sách CDN: không lưu, 404
    vi.mocked(query).mockClear();
    const evil = vi.fn(async (u: unknown) => (String(u).includes('/internal/wa/avatar') ? jsonRes({ ok: true, url: 'https://evil.example/a.jpg' }) : new Response('', { status: 403 })));
    expect((await mk(evil as unknown as typeof fetch).request('/conversations/5/avatar')).status).toBe(404);
    expect(vi.mocked(query).mock.calls.some(([sql]) => String(sql).includes('customer_avatar_url'))).toBe(false);
  });
  it('lỗi mà địa chỉ vừa lấy chưa tới 10 phút, hoặc kênh cầu nối: 404, không hỏi nền tảng', async () => {
    const f = vi.fn(async () => new Response('', { status: 403 }));
    vi.mocked(one).mockResolvedValue(row({ at: new Date() }) as never);
    expect((await mk(f as unknown as typeof fetch).request('/conversations/5/avatar')).status).toBe(404);
    vi.mocked(one).mockResolvedValue(row({ channel_kind: 'tiktok', platform: 'tiktok_shop', url: 'https://p16-sign.tiktokcdn.com/a.jpg' }) as never);
    expect((await mk(f as unknown as typeof fetch).request('/conversations/5/avatar')).status).toBe(404);
    expect(f.mock.calls.every(([u]) => !String(u).includes('graph.facebook.com'))).toBe(true);
  });
});
