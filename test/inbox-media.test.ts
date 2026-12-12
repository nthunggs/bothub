// Ảnh khách qua máy chủ bot: danh sách máy chủ cho phép (kể cả các cách đánh lừa), tải có giới hạn.
import { describe, expect, it, vi } from 'vitest';
import { allowedMediaUrl, fetchMedia, MEDIA_MAX_BYTES } from '../src/inbox/media.js';

describe('máy chủ ảnh được phép', () => {
  it('nhận tên miền con của CDN nền tảng qua https', () => {
    for (const u of [
      'https://scontent-sin6-1.xx.fbcdn.net/v/t1/a.jpg?x=1',
      'https://scontent.cdninstagram.com/a.jpg',
      'https://lookaside.fbsbx.com/a',
      'https://down-vn.img.susercontent.com/file/a',
      'https://cf.shopee.vn/file/a',
      'https://p16-oec-va.ibyteimg.com/a.jpg',
      'https://p19.tiktokcdn.com/a',
      'https://x.tiktokcdn-us.com/a',
      'https://sf16.byteimg.com/a',
      'https://SCONTENT.XX.FBCDN.NET/a.jpg',
      'https://scontent.xx.fbcdn.net:443/a.jpg',
      // Ảnh chat thật đã gặp 03/12: Shopee và Zalo OA
      'https://img.sp.mms.shopee.sg/vn-11134231-abc',
      'https://photo-stal-18.zdn.vn/abc.jpg',
    ]) expect(allowedMediaUrl(u), u).not.toBeNull();
  });
  it('từ chối tên miền giả: đuôi dính liền, tên miền mẹ nằm trong tên khác, tên miền của người khác', () => {
    for (const u of [
      'https://evil-fbcdn.net/a.jpg',
      'https://evilfbcdn.net/a.jpg',
      'https://fbcdn.net.evil.com/a.jpg',
      'https://scontent.fbcdn.net.evil.com/a.jpg',
      'https://fbcdn.net/a.jpg', // chính tên miền gốc không phải CDN ảnh
      'https://shopee.vn.attacker.io/a',
      'https://notshopee.vn/a',
      'https://example.com/fbcdn.net',
      'https://example.com/?u=https://x.fbcdn.net/a',
      'https://a.fbcdn.net.@evil.com/a.jpg', // tên miền thật là evil.com
      'https://x.fbcdn.net@evil.com/a.jpg',
      'https://scontent.fbcdn.net./a.jpg', // dấu chấm cuối
    ]) expect(allowedMediaUrl(u), u).toBeNull();
  });
  it('từ chối http, giao thức khác, tài khoản kèm theo, cổng lạ', () => {
    for (const u of ['http://scontent.xx.fbcdn.net/a.jpg', 'ftp://x.fbcdn.net/a', 'file:///etc/passwd', 'javascript:alert(1)', 'https://user:pw@x.fbcdn.net/a', 'https://x.fbcdn.net:8443/a', '//x.fbcdn.net/a']) {
      expect(allowedMediaUrl(u), u).toBeNull();
    }
  });
  it('từ chối địa chỉ IP (số, hex, thập phân, IPv6, địa chỉ nội bộ) và đầu vào lạ', () => {
    for (const u of ['https://127.0.0.1/a', 'https://169.254.169.254/latest/meta-data', 'https://10.0.0.5/a', 'https://[::1]/a', 'https://[::ffff:127.0.0.1]/a', 'https://2130706433/a', 'https://0x7f000001/a', 'https://localhost/a', 'not a url', '', 'https://']) {
      expect(allowedMediaUrl(u), u).toBeNull();
    }
    for (const v of [null, undefined, 42, {}, ['https://x.fbcdn.net/a']]) expect(allowedMediaUrl(v)).toBeNull();
    expect(allowedMediaUrl(`https://x.fbcdn.net/${'a'.repeat(2100)}`)).toBeNull();
  });
});

const png = (n = 100) => new Uint8Array(n).fill(7);
const res = (body: Uint8Array | null, init: ResponseInit & { headers?: Record<string, string> } = {}) => new Response(body as BodyInit | null, { status: 200, headers: { 'content-type': 'image/png' }, ...init });

describe('tải ảnh', () => {
  it('ảnh hợp lệ: trả nội dung và loại; yêu cầu không theo chuyển hướng tự động', async () => {
    const f = vi.fn(async () => res(png()));
    const r = await fetchMedia('https://x.fbcdn.net/a.png', f as unknown as typeof fetch);
    expect(r).toMatchObject({ ok: true, contentType: 'image/png' });
    expect(r.ok && r.body.length).toBe(100);
    expect(f.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' });
  });
  it('địa chỉ ngoài danh sách thì không gọi mạng', async () => {
    const f = vi.fn();
    expect(await fetchMedia('https://evil.com/a.png', f as unknown as typeof fetch)).toEqual({ ok: false, reason: 'not_allowed' });
    expect(f).not.toHaveBeenCalled();
  });
  it('chuyển hướng chỉ theo khi đích vẫn https và trong danh sách (kiểm từng bước, tối đa 3 lần)', async () => {
    for (const location of ['https://evil.com/x.png', 'http://y.fbcdn.net/x.png', 'http://169.254.169.254/', 'https://127.0.0.1/x', 'https://fbcdn.net.evil.com/x']) {
      const f = vi.fn(async () => new Response(null, { status: 302, headers: { location } }));
      expect(await fetchMedia('https://x.fbcdn.net/a', f as unknown as typeof fetch), location).toEqual({ ok: false, reason: 'not_allowed' });
    }
    // Sang máy chủ khác nhưng vẫn trong danh sách: theo
    let n = 0;
    const cross = vi.fn(async (u: unknown) => (n++ === 0 ? new Response(null, { status: 302, headers: { location: 'https://cf.shopee.vn/x.png' } }) : (String(u).includes('cf.shopee.vn') ? res(png(10)) : new Response('no', { status: 500 }))));
    expect(await fetchMedia('https://x.fbcdn.net/a', cross as unknown as typeof fetch)).toMatchObject({ ok: true });
    // Đích thứ hai bị lừa sang máy chủ ngoài: chặn ở bước đó
    let m = 0;
    const chain = vi.fn(async () => new Response(null, { status: 302, headers: { location: m++ === 0 ? 'https://y.fbcdn.net/b' : 'https://evil.com/c' } }));
    expect(await fetchMedia('https://x.fbcdn.net/a', chain as unknown as typeof fetch)).toEqual({ ok: false, reason: 'not_allowed' });
    const loop = vi.fn(async () => new Response(null, { status: 302, headers: { location: '/again' } }));
    expect(await fetchMedia('https://x.fbcdn.net/a', loop as unknown as typeof fetch)).toEqual({ ok: false, reason: 'upstream' });
    expect(loop).toHaveBeenCalledTimes(4);
  });
  it('không phải ảnh (html, svg, json) thì bỏ', async () => {
    for (const type of ['text/html', 'image/svg+xml', 'application/json', '']) {
      const f = vi.fn(async () => res(png(), { headers: { 'content-type': type } }));
      expect(await fetchMedia('https://x.fbcdn.net/a', f as unknown as typeof fetch), type).toEqual({ ok: false, reason: 'not_image' });
    }
  });
  it('quá 10 MB bị bỏ: theo Content-Length và theo số byte thực nhận', async () => {
    const declared = vi.fn(async () => res(png(10), { headers: { 'content-type': 'image/jpeg', 'content-length': String(MEDIA_MAX_BYTES + 1) } }));
    expect(await fetchMedia('https://x.fbcdn.net/a', declared as unknown as typeof fetch)).toEqual({ ok: false, reason: 'too_large' });
    const stream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        ctrl.enqueue(new Uint8Array(4 * 1024 * 1024));
      },
    });
    const real = vi.fn(async () => new Response(stream, { status: 200, headers: { 'content-type': 'image/jpeg' } }));
    expect(await fetchMedia('https://x.fbcdn.net/a', real as unknown as typeof fetch)).toEqual({ ok: false, reason: 'too_large' });
  });
  it('lỗi mạng, hết giờ, mã lỗi từ CDN thì báo upstream', async () => {
    expect(await fetchMedia('https://x.fbcdn.net/a', (async () => { throw new Error('boom'); }) as unknown as typeof fetch)).toEqual({ ok: false, reason: 'upstream' });
    expect(await fetchMedia('https://x.fbcdn.net/a', (async () => new Response('no', { status: 403 })) as unknown as typeof fetch)).toEqual({ ok: false, reason: 'upstream' });
    const f = vi.fn(async (_u: unknown, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return res(png());
    });
    await fetchMedia('https://x.fbcdn.net/a', f as unknown as typeof fetch);
  });
});
