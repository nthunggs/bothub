// Logo gian và ảnh đại diện Lark: kiểm ảnh theo nội dung, lấy từ Graph (fetch giả), đường dẫn nội bộ không lộ địa chỉ gốc, quyền xem và đổi.
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { fetchPageAvatarUrl } from '../src/channels/meta/graph.js';
import { one, query } from '../src/db/index.js';
import { pageRoutes } from '../src/server/api/pages.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { allowedLarkAvatarUrl, fetchLarkAvatar, larkIdentity, syncLarkProfile, userAvatarHandler } from '../src/server/lark-login.js';
import { avatarUrlSql, readCapped, sniffAvatar } from '../src/server/page-avatar.js';
import { HttpError } from '../src/server/util.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(64)]);
const json = (o: unknown): Response => new Response(JSON.stringify(o), { status: 200 });

describe('sniffAvatar', () => {
  it('nhận png, jpg theo byte đầu; loại gif, svg, rỗng, quá cỡ', () => {
    expect(sniffAvatar(PNG)).toMatchObject({ ok: true, image: { mime: 'image/png', ext: 'png' } });
    expect(sniffAvatar(JPG)).toMatchObject({ ok: true, image: { mime: 'image/jpeg' } });
    expect(sniffAvatar(GIF).ok).toBe(false);
    expect(sniffAvatar(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')).ok).toBe(false);
    expect(sniffAvatar(Buffer.alloc(0)).ok).toBe(false);
    expect(sniffAvatar(Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]))).toMatchObject({ ok: false, error: 'Ảnh quá 1 MB' });
  });
  it('readCapped dừng khi vượt giới hạn', async () => {
    const stream = (n: number) => new Response(Buffer.alloc(n)).body;
    expect((await readCapped(stream(50), 100))?.length).toBe(50);
    expect(await readCapped(stream(500), 100)).toBeNull();
  });
});

describe('lấy logo Meta (fetch giả)', () => {
  it('Facebook: dùng /picture?redirect=false, trả địa chỉ CDN; ảnh mặc định thì null', async () => {
    const f = vi.fn(async () => json({ data: { url: 'https://scontent.xx.fbcdn.net/v/a.jpg', is_silhouette: false } }));
    expect(await fetchPageAvatarUrl('123456', 'facebook', 'TOKEN', f as unknown as typeof fetch)).toBe('https://scontent.xx.fbcdn.net/v/a.jpg');
    const url = new URL(String((f.mock.calls[0] as unknown[])[0]));
    expect(url.pathname).toMatch(/\/123456\/picture$/);
    expect(url.searchParams.get('redirect')).toBe('false');
    expect(url.searchParams.get('type')).toBe('large');
    const sil = vi.fn(async () => json({ data: { url: 'https://scontent.xx.fbcdn.net/s.jpg', is_silhouette: true } }));
    expect(await fetchPageAvatarUrl('123456', 'facebook', 'T', sil as unknown as typeof fetch)).toBeNull();
  });
  it('Instagram: đọc profile_picture_url; địa chỉ ngoài CDN Meta bị bỏ; Meta báo lỗi thì ném', async () => {
    const ig = vi.fn(async () => json({ profile_picture_url: 'https://scontent.cdninstagram.com/p.jpg' }));
    expect(await fetchPageAvatarUrl('999999', 'instagram', 'T', ig as unknown as typeof fetch)).toBe('https://scontent.cdninstagram.com/p.jpg');
    expect(new URL(String((ig.mock.calls[0] as unknown[])[0])).searchParams.get('fields')).toBe('profile_picture_url');
    const evil = vi.fn(async () => json({ profile_picture_url: 'https://evil.example/p.jpg' }));
    expect(await fetchPageAvatarUrl('999999', 'instagram', 'T', evil as unknown as typeof fetch)).toBeNull();
    const bad = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Token hết hạn', code: 190 } }), { status: 400 }));
    await expect(fetchPageAvatarUrl('1', 'facebook', 'T', bad as unknown as typeof fetch)).rejects.toThrow('Meta báo lỗi 190');
  });
});

describe('ảnh Lark', () => {
  it('chỉ nhận https của tên miền Lark/Feishu', () => {
    expect(allowedLarkAvatarUrl('https://s16-imfile-sg.larksuitecdn.com/a~?image_size=72x72')).not.toBeNull();
    expect(allowedLarkAvatarUrl('https://s1-imfile.feishucdn.com/a')).not.toBeNull();
    for (const u of ['http://s1.larksuitecdn.com/a', 'https://larksuitecdn.com.evil.com/a', 'https://evil.example/a', 'https://127.0.0.1/a', 'khong-phai-url']) expect(allowedLarkAvatarUrl(u), u).toBeNull();
  });
  it('tải ảnh: đạt khi png ≤ 100 KB; từ chối quá cỡ, sai nội dung, sai tên miền, lỗi HTTP', async () => {
    const ok = vi.fn(async () => new Response(PNG, { status: 200 }));
    expect((await fetchLarkAvatar('https://x.larksuitecdn.com/a', ok as unknown as typeof fetch))?.mime).toBe('image/png');
    const big = vi.fn(async () => new Response(Buffer.concat([PNG, Buffer.alloc(120 * 1024)]), { status: 200 }));
    expect(await fetchLarkAvatar('https://x.larksuitecdn.com/a', big as unknown as typeof fetch)).toBeNull();
    const html = vi.fn(async () => new Response('<html>', { status: 200 }));
    expect(await fetchLarkAvatar('https://x.larksuitecdn.com/a', html as unknown as typeof fetch)).toBeNull();
    const off = vi.fn();
    expect(await fetchLarkAvatar('https://evil.example/a', off as unknown as typeof fetch)).toBeNull();
    expect(off).not.toHaveBeenCalled();
    const e404 = vi.fn(async () => new Response('', { status: 404 }));
    expect(await fetchLarkAvatar('https://x.larksuitecdn.com/a', e404 as unknown as typeof fetch)).toBeNull();
  });
  it('larkIdentity lấy avatar_thumb (ưu tiên hơn avatar_url)', async () => {
    const fake = (async (url: string) => new Response(JSON.stringify(
      String(url).includes('oauth/token') ? { access_token: 't' } : { data: { open_id: 'ou_1', name: 'Admin', avatar_thumb: 'https://a.larksuitecdn.com/t', avatar_url: 'https://a.larksuitecdn.com/u' } },
    ), { status: 200 })) as unknown as typeof fetch;
    expect((await larkIdentity('c', fake)).avatarUrl).toBe('https://a.larksuitecdn.com/t');
  });
  it('đồng bộ hồ sơ mỗi lần đăng nhập: đặt tên Lark làm tên hiển thị, lưu ảnh; ảnh lỗi không ném lỗi', async () => {
    vi.mocked(query).mockReset().mockResolvedValue([]);
    const f = vi.fn(async () => new Response(PNG, { status: 200 })) as unknown as typeof fetch;
    await syncLarkProfile(3, { openId: 'o', name: 'Nguyễn Tiến Hưng', emails: ['h@x.vn'], avatarUrl: 'https://a.larksuitecdn.com/t' }, f);
    const calls = vi.mocked(query).mock.calls;
    expect(String(calls[0]![0])).toContain('display_name = COALESCE($2, display_name)');
    expect(calls[0]![1]).toEqual([3, 'Nguyễn Tiến Hưng', 'h@x.vn']);
    expect(String(calls[1]![0])).toContain('lark_avatar=$2');
    const boom = vi.fn(async () => { throw new Error('mạng'); }) as unknown as typeof fetch;
    await expect(syncLarkProfile(3, { openId: 'o', name: 'A', emails: [], avatarUrl: 'https://a.larksuitecdn.com/t' }, boom)).resolves.toBeUndefined();
  });
  it('GET /users/:id/avatar: có ảnh trả đúng loại và cache 1 ngày; không có thì 404', async () => {
    const a = new Hono<AppEnv>();
    a.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: 'x' }, 500)));
    a.get('/users/:id/avatar', userAvatarHandler);
    vi.mocked(one).mockReset().mockResolvedValueOnce({ lark_avatar: PNG, lark_avatar_type: 'image/png' } as never).mockResolvedValueOnce(null);
    const ok = await a.request('/users/5/avatar');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect(ok.headers.get('cache-control')).toContain('max-age=86400');
    expect((await a.request('/users/6/avatar')).status).toBe(404);
    expect((await a.request('/users/abc/avatar')).status).toBe(404);
  });
});

describe('API logo gian', () => {
  const dir = path.join(os.tmpdir(), `botcs-avatar-${process.pid}`);
  let root = '';
  const app = (u: Partial<AuthUser> = {}): Hono<AppEnv> => {
    const a = new Hono<AppEnv>();
    a.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: String(e) }, 500)));
    a.use('*', async (c, next) => {
      c.set('user', { id: 1, username: 'u', display_name: 'U', role: 'agent', scopes: [{ role: 'agent', all: false, codes: ['SP·GVN'] }], ...u } as AuthUser);
      await next();
    });
    a.route('/', pageRoutes);
    return a;
  };
  const admin = { role: 'admin', scopes: [] } as Partial<AuthUser>;
  const put = (body: BodyInit, type: string) => ({ method: 'PUT', headers: { 'Content-Type': type }, body });

  beforeEach(async () => {
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([]);
    root = await mkdtemp(dir);
    process.env.UPLOAD_DIR = root;
  });
  afterAll(async () => {
    delete process.env.UPLOAD_DIR;
    await rm(root, { recursive: true, force: true });
  });

  it('logo chỉ xem được trong phạm vi gian; ngoài phạm vi hoặc chưa có thì 404', async () => {
    vi.mocked(one).mockResolvedValue(null);
    const res = await app().request('/5/avatar');
    expect(res.status).toBe(404);
    const [sql, params] = vi.mocked(one).mock.calls[0]!;
    expect(String(sql)).toContain('p.code = ANY($2::text[])');
    expect(params).toEqual([5, ['SP·GVN']]);
  });

  it('danh sách gian trả địa chỉ nội bộ, không bao giờ chọn cột địa chỉ gốc trần', () => {
    const sql = avatarUrlSql('p');
    expect(sql).toContain("'/api/pages/' || p.id || '/avatar?v='");
    expect(sql).not.toMatch(/^p\.avatar_url/);
  });

  it('chỉ Quản trị đổi logo', async () => {
    expect((await app().request('/5/avatar', put(PNG, 'image/png'))).status).toBe(403);
    expect((await app().request('/5/avatar', { method: 'DELETE' })).status).toBe(403);
  });

  it('tải ảnh lên: png hợp lệ được lưu vào uploads/avatars và ghi nhật ký; gif, quá 1 MB, loại lạ bị từ chối', async () => {
    vi.mocked(one).mockResolvedValue({ avatar_url: null } as never);
    const ok = await app(admin).request('/5/avatar', put(PNG, 'image/png'));
    expect(ok.status).toBe(200);
    expect(await readdir(path.join(root, 'avatars'))).toHaveLength(1);
    const upd = vi.mocked(query).mock.calls.find(([s]) => String(s).startsWith('UPDATE pages SET avatar_url'))!;
    expect(String(upd[1]![1])).toMatch(/^local:avatars\/5-[0-9a-f-]+\.png$/);
    expect(vi.mocked(query).mock.calls.some(([s]) => String(s).includes('audit_log'))).toBe(true);
    expect((await app(admin).request('/5/avatar', put(GIF, 'image/gif'))).status).toBe(400);
    expect((await app(admin).request('/5/avatar', put(Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]), 'image/png'))).status).toBe(400);
    expect((await app(admin).request('/5/avatar', put('x', 'text/plain'))).status).toBe(400);
  });

  it('dán đường dẫn ngoài danh sách máy chủ ảnh thì 400 và không tải', async () => {
    vi.mocked(one).mockResolvedValue({ avatar_url: null } as never);
    const f = vi.spyOn(globalThis, 'fetch');
    const res = await app(admin).request('/5/avatar', put(JSON.stringify({ url: 'https://evil.example/a.png' }), 'application/json'));
    expect(res.status).toBe(400);
    expect(f).not.toHaveBeenCalled();
    f.mockRestore();
  });

  it('dán đường dẫn Shopee hợp lệ: tải về, kiểm byte, lưu thành tệp', async () => {
    vi.mocked(one).mockResolvedValue({ avatar_url: null } as never);
    const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } }));
    const res = await app(admin).request('/5/avatar', put(JSON.stringify({ url: 'https://down-vn.img.susercontent.com/file/abc' }), 'application/json'));
    expect(res.status).toBe(200);
    expect(await readdir(path.join(root, 'avatars'))).toHaveLength(1);
    f.mockRestore();
  });
});
