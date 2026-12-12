// Bản xem trước link: đọc tiêu đề, mô tả, ảnh từ trang đích; chặn mọi đường gọi vào mạng nội bộ; nhớ kết quả.
import { beforeEach, describe, expect, it } from 'vitest';
import { clearLinkPreviewCache, isPrivateAddress, linkPreview, linkPreviewImage, parsePreview, publicHttpsUrl } from '../src/inbox/link-preview.js';

const html = (head: string) => new Response(`<html><head>${head}</head><body>x</body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const pub = async () => ['142.250.1.1'];
beforeEach(() => clearLinkPreviewCache());

describe('bản xem trước link', () => {
  it('chỉ nhận link https công khai: không IP, không cổng lạ, không tên một nhãn, không kèm tài khoản', () => {
    expect(publicHttpsUrl('https://maps.app.goo.gl/HhpxSQ23ho247pWeA?g_st=ic')).not.toBeNull();
    for (const bad of ['http://example.com/', 'https://127.0.0.1/', 'https://bot-cs-db/', 'https://example.com:8443/', 'https://u:p@example.com/', 'https://[::1]/', 'https://printer.local/', 'ftp://example.com/', 'x']) {
      expect(publicHttpsUrl(bad)).toBeNull();
    }
  });
  it('địa chỉ nội bộ, loopback, link-local, CGNAT, IPv6 riêng đều bị coi là không công khai', () => {
    for (const ip of ['10.0.0.5', '127.0.0.1', '169.254.169.254', '172.18.0.3', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', 'khong-phai-ip']) expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ['142.250.1.1', '8.8.8.8', '172.32.0.1', '2404:6800:4005::1']) expect(isPrivateAddress(ip)).toBe(false);
  });
  it('rút tiêu đề, mô tả, ảnh (og trước, thẻ title sau), giải mã ký tự HTML, ảnh tương đối thành địa chỉ đầy đủ; không tiêu đề thì không có bản xem trước', () => {
    const page = new URL('https://shop.example.com/sp/whey');
    expect(parsePreview('<meta content="Whey &amp; BCAA" property="og:title"><meta name="description" content="Gi&#225; t&#x1ED1;t"><meta property="og:image" content="/img/a.jpg"><meta property="og:site_name" content="Shop">', page))
      .toEqual({ url: 'https://shop.example.com/sp/whey', title: 'Whey & BCAA', description: 'Giá tốt', site: 'Shop', image: 'https://shop.example.com/img/a.jpg' });
    expect(parsePreview('<title> Google Maps </title><meta property="og:image" content="http://khong-https.example/a.jpg">', new URL('https://www.google.com/maps')))
      .toEqual({ url: 'https://www.google.com/maps', title: 'Google Maps', description: '', site: 'google.com', image: null });
    expect(parsePreview('<p>không có gì</p>', page)).toBeNull();
  });
  it('theo chuyển hướng tới trang đích, nhớ kết quả; chuyển hướng hay tên miền trỏ vào mạng nội bộ thì dừng, không gọi tiếp', async () => {
    const calls: string[] = [];
    const f = (async (url: URL) => {
      calls.push(url.toString());
      if (url.hostname === 'maps.app.goo.gl') return new Response(null, { status: 302, headers: { location: 'https://www.google.com/maps/place/x' } });
      if (url.hostname === 'www.google.com') return html('<title>Google Maps</title><meta property="og:image" content="https://maps.google.com/static.png">');
      if (url.hostname === 'maps.google.com') return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } });
      if (url.hostname === 'evil.example.com') return new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data' } });
      return html('<title>nội bộ</title>');
    }) as unknown as typeof fetch;
    const deps = { fetchFn: f, resolve: async (h: string) => (h === 'rebind.example.com' ? ['10.0.0.8'] : ['142.250.1.1']) };
    expect(await linkPreview('https://maps.app.goo.gl/abc', deps)).toMatchObject({ title: 'Google Maps', site: 'google.com', image: 'https://maps.google.com/static.png' });
    expect(await linkPreview('https://maps.app.goo.gl/abc', deps)).toMatchObject({ title: 'Google Maps' });
    expect(calls).toEqual(['https://maps.app.goo.gl/abc', 'https://www.google.com/maps/place/x']);
    expect(await linkPreviewImage('https://maps.app.goo.gl/abc', deps)).toMatchObject({ contentType: 'image/png' });
    calls.length = 0;
    expect(await linkPreview('https://evil.example.com/a', deps)).toBeNull();
    expect(await linkPreview('https://rebind.example.com/a', deps)).toBeNull();
    expect(calls).toEqual(['https://evil.example.com/a']);
  });
  it('trang không phải HTML, trang lỗi, ảnh không phải ảnh thường: không có bản xem trước, không có ảnh', async () => {
    const pdf = (async () => new Response('%PDF', { headers: { 'content-type': 'application/pdf' } })) as unknown as typeof fetch;
    expect(await linkPreview('https://a.example.com/x.pdf', { fetchFn: pdf, resolve: pub })).toBeNull();
    const err = (async () => new Response('no', { status: 403 })) as unknown as typeof fetch;
    expect(await linkPreview('https://b.example.com/', { fetchFn: err, resolve: pub })).toBeNull();
    const svg = (async (url: URL) => (url.pathname === '/i.svg' ? new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }) : html('<title>T</title><meta property="og:image" content="/i.svg">'))) as unknown as typeof fetch;
    expect(await linkPreviewImage('https://c.example.com/', { fetchFn: svg, resolve: pub })).toBeNull();
  });
});
