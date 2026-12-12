// Trang trung gian đánh giá Google: nhận ra thiết bị, dựng link, kiểm tên miền, mã trong link, route /r/<mã> (DB giả).
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(async () => false) }));
vi.mock('../src/inbox/google-review-ask.js', () => ({ storeLink: vi.fn() }));
vi.stubEnv('SESSION_SECRET', 'test-secret-test-secret-123');
vi.stubEnv('DATABASE_URL', 'postgres://x');

const { androidIntent, bridgeSlug, buildLinks, cleanAccent, detectDevice, featureIdOf, isLinkPreviewBot, mapsPlaceUrl, mapsReviewUrl, parseBrand, parseBridgeSlug, placeIdOf, safeGoogleUrl, textOnAccent, xSafari } = await import('../src/inbox/google-review-bridge.js');
const { one, getSetting } = await import('../src/db/index.js');
const { storeLink } = await import('../src/inbox/google-review-ask.js');
const { reviewBridgeRoutes } = await import('../src/server/review-bridge.js');

const REVIEW = 'https://search.google.com/local/writereview?placeid=ChIJabcdefghijk123';
const UA = {
  desktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  safariIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  messengerIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/450.0.0.0.0;FBBV/1;FBDV/iPhone14,2]',
  messengerAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/440.0.0.0;]',
  zaloIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Zalo/23.1',
  instagramIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0.0.0',
};

describe('nhận ra thiết bị', () => {
  it('trình duyệt thường không phải trình duyệt nhúng', () => {
    for (const k of ['desktop', 'safariIos', 'chromeAndroid'] as const) expect(detectDevice(UA[k]).inApp).toBe(false);
    expect(detectDevice(UA.safariIos).os).toBe('ios');
    expect(detectDevice(UA.chromeAndroid).os).toBe('android');
    expect(detectDevice(null)).toEqual({ os: 'other', inApp: false });
  });
  it('Messenger, Zalo, Instagram, WebView trần là trình duyệt nhúng', () => {
    expect(detectDevice(UA.messengerIos)).toEqual({ os: 'ios', inApp: true });
    expect(detectDevice(UA.messengerAndroid)).toEqual({ os: 'android', inApp: true });
    expect(detectDevice(UA.zaloIos)).toEqual({ os: 'ios', inApp: true });
    expect(detectDevice(UA.instagramIos)).toEqual({ os: 'ios', inApp: true });
  });
});

describe('dựng link', () => {
  const review = new URL(REVIEW);
  it('Android: intent có gói app và đường lui là link đánh giá', () => {
    const i = androidIntent(review, 'com.android.chrome');
    expect(i.startsWith('intent://search.google.com/local/writereview?placeid=ChIJabcdefghijk123#Intent;scheme=https;package=com.android.chrome;')).toBe(true);
    expect(i).toContain(`S.browser_fallback_url=${encodeURIComponent(REVIEW)};end`);
    const l = buildLinks({ os: 'android', inApp: true }, review, 'Gymplaza Xã Đàn');
    expect(l.primary).toContain('package=com.google.android.apps.maps');
    expect(l.secondary).toContain('package=com.android.chrome');
    expect(l.fallback).toBe(REVIEW);
  });
  it('iOS: mã địa điểm không đổi được ra mã Maps thì nút chính mở trang cửa hàng, nút phụ là form trên web', () => {
    expect(placeIdOf(review)).toBe('ChIJabcdefghijk123');
    const u = new URL(mapsPlaceUrl('Gymplaza Xã Đàn', 'ChIJabcdefghijk123'));
    expect(u.origin + u.pathname).toBe('https://www.google.com/maps/search/');
    expect(u.searchParams.get('query')).toBe('Gymplaza Xã Đàn');
    expect(u.searchParams.get('query_place_id')).toBe('ChIJabcdefghijk123');
    expect(xSafari(review)).toBe('x-safari-https://search.google.com/local/writereview?placeid=ChIJabcdefghijk123');
    const l = buildLinks({ os: 'ios', inApp: true }, review, 'Gymplaza');
    expect(l.primary.startsWith('https://www.google.com/maps/search/')).toBe(true);
    expect(l.secondary).toBe(REVIEW);
    expect(l.fallback).toBe(REVIEW);
  });
  it('iOS: mã địa điểm thật đổi ra mã Maps, nút chính mở thẳng khung viết đánh giá trong app', () => {
    expect(featureIdOf('ChIJHwTSEIGrNTER14kh117oqwI')).toBe('0x3135ab8110d2041f:0x2abe85ed72189d7');
    for (const bad of [null, '', 'ChIJabcdefghijk123', 'GhIJQWDl0CIeQUARxks3icF8U8A', 'ChIJHwTSEIGrNTER14kh117oqw!']) expect(featureIdOf(bad)).toBeNull();
    expect(mapsReviewUrl('ChIJHwTSEIGrNTER14kh117oqwI')).toBe('https://www.google.com/maps/place//data=!4m3!3m2!1s0x3135ab8110d2041f:0x2abe85ed72189d7!12e1?source=g.page.m._&laa=merchant-review-solicitation');
    const real = new URL('https://search.google.com/local/writereview?placeid=ChIJHwTSEIGrNTER14kh117oqwI');
    const l = buildLinks({ os: 'ios', inApp: true }, real, 'Gymplaza');
    expect(l.primary.startsWith('https://www.google.com/maps/place//data=!4m3!3m2!1s0x3135ab8110d2041f')).toBe(true);
    expect(l.direct).toBe(true);
    expect(l.secondary).toBe(real.toString());
  });
  it('Android: mã địa điểm thật thì nút chính gọi app Maps tới khung viết đánh giá, đường lui là form trên web', () => {
    const real = new URL('https://search.google.com/local/writereview?placeid=ChIJHwTSEIGrNTER14kh117oqwI');
    const l = buildLinks({ os: 'android', inApp: true }, real, 'Gymplaza');
    expect(l.primary.startsWith('intent://www.google.com/maps/place//data=!4m3!3m2!1s0x3135ab8110d2041f:0x2abe85ed72189d7!12e1?')).toBe(true);
    expect(l.primary).toContain(';package=com.google.android.apps.maps;');
    expect(l.primary).toContain(`S.browser_fallback_url=${encodeURIComponent(real.toString())};end`);
    expect(l.secondary.startsWith('intent://search.google.com/local/writereview')).toBe(true);
  });
  it('không có mã địa điểm thì chỉ tìm theo tên', () => {
    expect(placeIdOf(new URL('https://g.page/r/abc/review'))).toBeNull();
    expect(new URL(mapsPlaceUrl('A', null)).searchParams.has('query_place_id')).toBe(false);
  });
});

describe('chỉ chuyển tới Google', () => {
  it('nhận tên miền Google, từ chối còn lại', () => {
    for (const ok of [REVIEW, 'https://www.google.com/maps/place/x', 'https://g.page/r/abc/review', 'https://maps.app.goo.gl/abc', 'https://www.google.com.vn/maps']) expect(safeGoogleUrl(ok)).not.toBeNull();
    for (const bad of ['http://www.google.com/', 'https://evil.com/?u=google.com', 'https://google.com.evil.com/', 'https://notgoogle.com/', 'https://user:pw@www.google.com/', 'https://www.google.com:8443/', 'javascript:alert(1)', 'intent://x', '', null, undefined]) expect(safeGoogleUrl(bad as string)).toBeNull();
  });
});

describe('mã trong link', () => {
  it('khứ hồi đúng, sai chữ ký hay sai dạng thì từ chối', () => {
    const s = bridgeSlug(25);
    expect(parseBridgeSlug(s)).toBe(25);
    expect(bridgeSlug(25)).toBe(s);
    expect(bridgeSlug(26)).not.toBe(s);
    expect(parseBridgeSlug(`${(26).toString(36)}.${s.split('.')[1]}`)).toBeNull();
    for (const bad of ['', '25', 'p.', 'p.short', '../etc', `${s}x`, '0.AAAAAAAAAAAA']) expect(parseBridgeSlug(bad)).toBeNull();
  });
});

describe('route /r/<mã>', () => {
  const app = new Hono().route('/', reviewBridgeRoutes);
  const get = (slug: string, ua: string) => app.request(`/r/${slug}?c=abc`, { headers: { 'user-agent': ua, 'x-forwarded-for': '1.2.3.4' }, redirect: 'manual' });
  beforeEach(() => {
    vi.mocked(storeLink).mockResolvedValue({ link: REVIEW, source: 'google' });
    vi.mocked(one).mockResolvedValue({ name: 'Gymplaza <Xã Đàn>', address: '398 Xã Đàn <b>' });
    vi.mocked(getSetting).mockImplementation(async () => false as never);
  });
  it('trình duyệt thường: chuyển thẳng tới Google', async () => {
    for (const ua of [UA.desktop, UA.safariIos, UA.chromeAndroid]) {
      const r = await get(bridgeSlug(25), ua);
      expect(r.status).toBe(302);
      expect(r.headers.get('location')).toBe(REVIEW);
    }
  });
  it('trình duyệt nhúng: trang HTML, CSP chặt, tên cửa hàng được escape, không script', async () => {
    const r = await get(bridgeSlug(25), UA.messengerIos);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('Bạn thấy Gymplaza &lt;Xã Đàn&gt; thế nào?');
    expect(html).toContain('398 Xã Đàn &lt;b&gt;');
    expect(html).not.toContain('style="');
    expect(html).not.toContain('<img');
    expect(html).toContain('<a class="btn" href="https://www.google.com/maps/search/');
    expect(html).toContain('Mở Google Maps để đánh giá');
    expect(html).toContain('Viết trên web (cần đăng nhập Google)');
    expect(html).toContain('Kéo xuống mục Đánh giá');
    expect(html).not.toContain('x-safari-https');
    expect(html).not.toContain('<script');
    expect(r.headers.get('cache-control')).toBe('no-store');
    const csp = r.headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('script-src');
    const nonce = /style-src 'nonce-([^']+)'/.exec(csp)![1]!;
    expect(html).toContain(`<style nonce="${nonce}">`);
  });
  it('có thương hiệu: logo lấy ở /r/logo, tên được escape, màu nút theo cài đặt, CSP chỉ cho ảnh cùng máy chủ', async () => {
    vi.mocked(getSetting).mockImplementation(async (key: string) => (key === 'google_review_bridge_brand' ? { name: 'Shop <A>', accent: '#b40000', logo: 'local:avatars/0-x.png', logo_v: 7 } : false) as never);
    const r = await get(bridgeSlug(25), UA.zaloIos);
    const html = await r.text();
    expect(html).toContain('<img src="/r/logo?v=7" alt="Shop &lt;A&gt;"');
    expect(html).toContain('background:#B40000;color:#FFFFFF');
    expect(html).toContain('Trang chính thức của Shop &lt;A&gt;');
    expect(r.headers.get('content-security-policy')).toContain("img-src 'self'");
  });
  it('xem thử trên máy tính: ?xem=1 hiện trang thay vì chuyển đi', async () => {
    const r = await app.request(`/r/${bridgeSlug(25)}?xem=1`, { headers: { 'user-agent': UA.desktop, 'x-forwarded-for': '1.2.3.5' }, redirect: 'manual' });
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('Viết đánh giá trên Google');
    expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });
  it('máy đọc link (Facebook, WhatsApp, Telegram) nhận trang có thẻ og: thay vì bị chuyển sang Google', async () => {
    for (const ua of ['facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)', 'WhatsApp/2.22.23.5 i', 'TelegramBot (like TwitterBot)']) expect(isLinkPreviewBot(ua)).toBe(true);
    for (const ua of [UA.desktop, UA.safariIos, UA.chromeAndroid, UA.messengerIos]) expect(isLinkPreviewBot(ua)).toBe(false);
    vi.mocked(getSetting).mockImplementation(async (key: string) => (key === 'google_review_bridge_brand' ? { name: 'Shop A', accent: '#B40000', share: 'local:avatars/0-s.png', share_v: 9 } : false) as never);
    const r = await app.request(`/r/${bridgeSlug(25)}`, { headers: { 'user-agent': 'facebookexternalhit/1.1', host: 'feedback.shop.test', 'x-forwarded-for': '1.2.3.7' }, redirect: 'manual' });
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('<meta property="og:title" content="Đánh giá Gymplaza &lt;Xã Đàn&gt; trên Google">');
    // ảnh chung của thương hiệu, phát ở địa chỉ theo mã cửa hàng và có đuôi .jpg
    expect(html).toMatch(/<meta property="og:image" itemprop="image" content="https:\/\/[^"]+\/r\/anh\/[^"]+\.jpg\?v=9">/);
    // cửa hàng có ảnh riêng thì dùng ảnh riêng
    vi.mocked(getSetting).mockImplementation(async (key: string) => (key === 'google_review_bridge_brand' ? { name: 'Shop A', accent: '#B40000', share: 'local:avatars/0-s.png', share_v: 9, share_pages: { '25': { file: 'local:avatars/25-x.jpg', v: 12 }, 'x': { file: 'local:a', v: 1 }, '26': { file: '/etc/passwd', v: 1 } } } : false) as never);
    const r2 = await app.request(`/r/${bridgeSlug(25)}`, { headers: { 'user-agent': 'facebookexternalhit/1.1', host: 'feedback.shop.test', 'x-forwarded-for': '1.2.3.9' }, redirect: 'manual' });
    expect(await r2.text()).toMatch(/\/r\/anh\/[^"]+\.jpg\?v=12"/);
    expect(html).toContain('<meta property="og:site_name" content="Shop A">');
  });
  it('chưa có ảnh xem trước thì không có thẻ og:image, vẫn có tiêu đề và mô tả', async () => {
    const html = await (await get(bridgeSlug(25), UA.messengerIos)).text();
    expect(html).toContain('og:title');
    expect(html).not.toContain('og:image');
    expect((await app.request(`/r/anh/${bridgeSlug(25)}.jpg`, { headers: { 'x-forwarded-for': '1.2.3.8' } })).status).toBe(404);
    expect((await app.request('/r/anh/khong-phai-ma.jpg', { headers: { 'x-forwarded-for': '1.2.3.8' } })).status).toBe(404);
  });
  it('logo: chưa đặt thì 404', async () => {
    expect((await app.request('/r/logo', { headers: { 'x-forwarded-for': '1.2.3.6' } })).status).toBe(404);
  });
  it('Android nhúng: nút dùng intent', async () => {
    const html = await (await get(bridgeSlug(25), UA.messengerAndroid)).text();
    expect(html).toContain('href="intent://search.google.com/');
    expect(html).toContain('Mở bằng trình duyệt');
  });
  it('mã sai, cửa hàng chưa có link hay link ngoài Google: 404, không chuyển đi đâu', async () => {
    expect((await get('25.AAAAAAAAAAAA', UA.desktop)).status).toBe(404);
    vi.mocked(storeLink).mockResolvedValue({ link: null, source: null });
    expect((await get(bridgeSlug(25), UA.desktop)).status).toBe(404);
    vi.mocked(storeLink).mockResolvedValue({ link: 'https://evil.example/x', source: 'override' });
    expect((await get(bridgeSlug(25), UA.desktop)).status).toBe(404);
  });
});

describe('thương hiệu trên trang trung gian', () => {
  it('màu chỉ nhận #RRGGBB; chữ trắng trên màu đậm, đen trên màu nhạt', () => {
    expect(cleanAccent('#b40000')).toBe('#B40000');
    for (const bad of ['red', '#fff', '#12345g', 'url(x)', '#B40000;}', 5]) expect(cleanAccent(bad)).toBeNull();
    expect(textOnAccent('#B40000')).toBe('#FFFFFF');
    expect(textOnAccent('#FFE08A')).toBe('#141414');
  });
  it('cài đặt hỏng thì về mặc định, logo chỉ nhận tệp đã lưu', () => {
    expect(parseBrand(false)).toEqual({ name: '', accent: '#1A73E8', logo: null, logo_v: 0, share: null, share_v: 0, share_pages: {} });
    expect(parseBrand({ name: ' A ', accent: 'x', logo: 'https://evil/x.png', logo_v: 'a', share: '/etc/passwd' })).toEqual({ name: 'A', accent: '#1A73E8', logo: null, logo_v: 0, share: null, share_v: 0, share_pages: {} });
  });
});
