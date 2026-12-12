// Trang trung gian /r/<mã>: đưa khách từ trình duyệt nhúng (Messenger, Zalo, Instagram...) sang app Google Maps hoặc trình duyệt hệ thống
// để viết đánh giá. Công khai, không đăng nhập. Chỉ chuyển tới link Google lấy từ DB của mình (storeLink), không nhận địa chỉ từ người gọi.
// Không script, không tài nguyên ngoài, không lưu IP hay đếm gì; tham số ?c= để dành cho việc đếm lượt bấm sau này và hiện bị bỏ qua.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Hono, type Context } from 'hono';
import { one } from '../db/index.js';
import { storedFullPath } from '../inbox/attachments.js';
import { bridgeBrand, buildLinks, detectDevice, isLinkPreviewBot, parseBridgeSlug, shareImageFor, safeGoogleUrl, textOnAccent, type BridgeBrand } from '../inbox/google-review-bridge.js';
import { storeLink } from '../inbox/google-review-ask.js';
import { clientIp } from './auth-helpers.js';
import { RateLimiter } from './rate-limit.js';

export const reviewBridgeRoutes = new Hono();
const limiter = new RateLimiter(120, 60_000);

const esc = (s: string): string => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

const notFound = (c: Context) => {
  c.header('Cache-Control', 'no-store');
  return c.text('Không tìm thấy trang này', 404);
};

const LOGO_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
// Biểu tượng chữ G của Google, giữ nguyên hình và màu gốc
const G_ICON =
  '<svg aria-hidden="true" viewBox="0 0 48 48" width="22" height="22"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
const STAR = '<svg aria-hidden="true" viewBox="0 0 24 24" width="30" height="30"><path fill="#F5B400" d="M12 2.6l2.9 6.1 6.6.9-4.8 4.6 1.2 6.6L12 17.6l-5.9 3.2 1.2-6.6L2.5 9.6l6.6-.9z"/></svg>';
const PIN =
  '<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#C9C5BE" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-6.1 7-11.5A7 7 0 0 0 5 9.5C5 14.9 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';
const SHIELD =
  '<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#2E7D4F" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5.5c0 4.3-2.9 8-7 9.5-4.1-1.5-7-5.2-7-9.5V6z"/><path d="M9 12l2.2 2.2L15.2 10"/></svg>';

export interface BridgePageOpts {
  store: string;
  address?: string | null;
  os: 'ios' | 'android' | 'other';
  primary: string;
  secondary: string;
  fallback: string;
  /** Nút chính vào thẳng khung viết đánh giá; false = chỉ tới trang cửa hàng, cần hướng dẫn kéo xuống */
  direct?: boolean;
  nonce: string;
  brand: Pick<BridgeBrand, 'name' | 'accent'> & { logoUrl: string | null };
  host: string;
  /** Địa chỉ đầy đủ của trang và của ảnh xem trước, cho thẻ og: (khung xem trước khi link được gửi qua tin nhắn) */
  pageUrl?: string;
  shareImageUrl?: string | null;
}

export function renderBridgePage(opts: BridgePageOpts): string {
  const tip =
    opts.os === 'ios'
      ? 'Không mở được? Bấm dấu <b>⋯</b> (hoặc biểu tượng la bàn) ở góc trên hoặc dưới màn hình, rồi chọn <b>Mở bằng trình duyệt</b>.'
      : 'Không mở được? Bấm dấu <b>⋮</b> hoặc <b>⋯</b> ở góc trên bên phải, rồi chọn <b>Mở bằng trình duyệt</b>.';
  const store = esc(opts.store);
  const brand = esc(opts.brand.name);
  const accent = opts.brand.accent;
  const logo = opts.brand.logoUrl
    ? `<span class="logo"><img src="${esc(opts.brand.logoUrl)}" alt="${brand}" height="30"></span>`
    : brand
      ? `<span class="brandname">${brand}</span>`
      : '';
  const address = opts.address?.trim() ? `<p class="addr">${PIN}<span>${esc(opts.address.trim())}</span></p>` : '';
  const steps = (opts.os === 'ios' && !opts.direct ? ['Bấm nút bên trên', 'Kéo xuống mục Đánh giá', 'Chọn sao, viết vài dòng'] : ['Bấm nút bên trên', 'Chọn số sao', 'Viết vài dòng cảm nhận']).map((t, i) => `<li><span class="num">${i + 1}</span><span>${t}</span></li>`).join('');
  // iPhone: nút chính mở app Google Maps. Vào thẳng khung viết đánh giá khi dựng được link; không thì tới trang cửa hàng
  // và hướng dẫn khách kéo xuống mục Đánh giá. Nút phụ là form trên web.
  const ios = opts.os === 'ios';
  const toPlace = ios && !opts.direct;
  const first = toPlace ? 'Mở Google Maps để đánh giá' : 'Viết đánh giá trên Google';
  const second = ios ? 'Viết trên web (cần đăng nhập Google)' : 'Mở bằng trình duyệt';
  // iPhone đã có nút phụ mở form trên web nên không lặp lại dòng này
  const plain = ios ? '' : `<p class="plain"><a href="${esc(opts.fallback)}">Hoặc tiếp tục ngay trong trang này</a></p>\n`;
  // Thẻ og: để Messenger, Zalo... dựng khung xem trước có tiêu đề, mô tả và ảnh khi nhân viên gửi link
  const ogTitle = `Đánh giá ${store} trên Google`;
  const ogDesc = `Chia sẻ cảm nhận của bạn về ${store}. Chỉ mất khoảng 1 phút.`;
  const og = [
    `<meta name="description" content="${ogDesc}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${ogTitle}">`,
    `<meta property="og:description" content="${ogDesc}">`,
    brand ? `<meta property="og:site_name" content="${brand}">` : '',
    opts.pageUrl ? `<meta property="og:url" content="${esc(opts.pageUrl)}">` : '',
    opts.shareImageUrl
      ? `<meta property="og:image" itemprop="image" content="${esc(opts.shareImageUrl)}">\n<meta property="og:image:secure_url" content="${esc(opts.shareImageUrl)}">\n<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">\n<meta property="og:image:alt" content="${ogTitle}">\n<link rel="image_src" href="${esc(opts.shareImageUrl)}">\n<meta name="twitter:card" content="summary_large_image">\n<meta name="twitter:image" content="${esc(opts.shareImageUrl)}">`
      : '<meta name="twitter:card" content="summary">',
  ].filter(Boolean).join('\n') + '\n';
  const owner = brand || 'Cửa hàng';
  const foot = brand ? `Trang chính thức của ${brand} · ${esc(opts.host)}` : esc(opts.host);
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<title>Đánh giá ${store} trên Google</title>
${og}<style nonce="${opts.nonce}">
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:#F5F5F4;color:#1B1B1B;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
.top{background:#141414;padding:18px 24px 78px;text-align:center}
.logo{display:inline-flex;background:#fff;border-radius:12px;padding:10px 18px}
.logo img{display:block;height:30px;width:auto;max-width:220px}
.brandname{display:inline-block;color:#fff;font-size:18px;font-weight:700;letter-spacing:.2px}
h1{margin:16px auto 0;max-width:392px;font-size:28px;line-height:1.2;font-weight:700;color:#fff;letter-spacing:-.3px}
.addr{margin:8px 0 0;display:flex;gap:5px;justify-content:center;align-items:center;font-size:14px;color:#C9C5BE}
main{flex:1;width:100%;max-width:440px;margin:-62px auto 0;padding:0 20px;display:flex;flex-direction:column;gap:14px}
.card{background:#fff;border-radius:20px;padding:22px 22px 20px;box-shadow:0 8px 24px rgba(20,20,20,.1);display:flex;flex-direction:column;gap:16px;text-align:center}
.stars{display:flex;gap:6px;justify-content:center}
.lead{margin:0;color:#3A3732}
.btns{display:flex;flex-direction:column;gap:10px}
.btn{display:flex;gap:12px;align-items:center;justify-content:center;min-height:56px;padding:8px 14px;border-radius:14px;background:${accent};color:${textOnAccent(accent)};font-size:17px;font-weight:600;text-decoration:none}
.g{flex:none;width:34px;height:34px;border-radius:17px;background:#fff;display:flex;align-items:center;justify-content:center}
.btn2{display:flex;align-items:center;justify-content:center;min-height:48px;border-radius:14px;border:1px solid #D6D3CE;color:#1B1B1B;font-size:15px;font-weight:500;text-decoration:none}
.how{border-top:1px solid #EEEDEA;padding-top:16px;font-size:13px;color:#6A655C}
.how ol{list-style:none;margin:12px 0 0;padding:0;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.how li{display:flex;flex-direction:column;gap:6px;align-items:center;line-height:1.35;color:#3A3732}
.num{width:26px;height:26px;border-radius:13px;background:#141414;color:#fff;font-weight:600;display:flex;align-items:center;justify-content:center}
.trust{display:flex;gap:10px;align-items:flex-start;margin:0;padding:0 6px;font-size:13px;color:#57534B}
.trust svg{flex:none;margin-top:1px}
.tip{margin:0;padding:12px 14px;border-radius:12px;background:#EAE9E6;font-size:13px;color:#3A3732}
.plain{margin:0;text-align:center;font-size:13px}
.plain a{color:#57534B}
footer{padding:14px 20px 18px;text-align:center;font-size:12px;color:#6A655C}
</style>
</head>
<body>
<div class="top">
${logo}
<h1>Bạn thấy ${store} thế nào?</h1>
${address}
</div>
<main>
<section class="card">
<div class="stars" aria-hidden="true">${STAR.repeat(5)}</div>
<p class="lead">Cảm ơn bạn đã mua hàng. Một đánh giá của bạn trên Google giúp chúng tôi phục vụ tốt hơn và giúp người mua sau chọn đúng nơi.</p>
<div class="btns">
<a class="btn" href="${esc(opts.primary)}"><span class="g">${G_ICON}</span>${first}</a>
<a class="btn2" href="${esc(opts.secondary)}">${second}</a>
</div>
<div class="how">Chỉ mất khoảng 1 phút<ol>${steps}</ol></div>
</section>
<p class="trust">${SHIELD}<span>Đánh giá được đăng công khai trên Google Maps bằng tài khoản Google của bạn. ${owner} không sửa và không chọn lọc nội dung.</span></p>
<p class="tip">${tip}</p>
${plain}</main>
<footer>${foot}</footer>
</body>
</html>
`;
}

// Logo và ảnh xem trước của thương hiệu: công khai (khách và máy đọc link chưa đăng nhập), chỉ trả đúng tệp đã lưu trong Cài đặt
async function serveBrandFile(c: Context, stored: string | null): Promise<Response> {
  if (!stored) return notFound(c);
  const rel = stored.slice('local:'.length);
  let body: Buffer;
  try {
    body = await readFile(storedFullPath(rel));
  } catch {
    return notFound(c);
  }
  return new Response(new Uint8Array(body), {
    headers: {
      'Content-Type': LOGO_MIME[rel.slice(rel.lastIndexOf('.') + 1)] ?? 'application/octet-stream',
      'Content-Length': String(body.length),
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}
reviewBridgeRoutes.get('/r/logo', async (c) => serveBrandFile(c, (await bridgeBrand()).logo));
// Ảnh xem trước của một cửa hàng: /r/anh/<mã>.jpg (đuôi tệp để máy đọc link nhận ra là ảnh; ảnh riêng nếu có, không thì ảnh chung)
reviewBridgeRoutes.get('/r/anh/:file', async (c) => {
  const pageId = parseBridgeSlug(c.req.param('file').replace(/\.(jpg|jpeg|png|webp)$/i, ''));
  if (pageId === null) return notFound(c);
  return serveBrandFile(c, shareImageFor(await bridgeBrand(), pageId)?.file ?? null);
});

reviewBridgeRoutes.get('/r/:slug', async (c) => {
  if (!limiter.take(clientIp(c))) {
    c.header('Retry-After', '60');
    return c.text('Bạn thử lại sau ít phút nhé', 429);
  }
  const pageId = parseBridgeSlug(c.req.param('slug'));
  if (pageId === null) return notFound(c);
  const review = safeGoogleUrl((await storeLink(pageId)).link);
  const page = review
    ? await one<{ name: string; address: string | null }>(
        `SELECT p.name, cc.info->>'address' AS address
         FROM pages p LEFT JOIN channel_credentials cc ON cc.kind='google' AND cc.account_id = p.external_id AND cc.meta_app_id IS NULL
         WHERE p.id=$1 AND p.channel_kind='google'`,
        [pageId],
      )
    : null;
  if (!review || !page) return notFound(c);

  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Vary', 'User-Agent');
  const device = detectDevice(c.req.header('user-agent'));
  // Trình duyệt thường (Safari, Chrome, máy tính): đi thẳng tới Google, không thêm lần bấm nào
  // ?xem=1: quản trị xem thử trang trên máy tính (trang vốn công khai, không lộ thêm gì)
  // Máy đọc link để dựng khung xem trước cũng nhận trang (có thẻ og:), không bị chuyển sang Google
  const previewBot = isLinkPreviewBot(c.req.header('user-agent'));
  if (!device.inApp && !previewBot && c.req.query('xem') !== '1') return c.redirect(review.toString(), 302);

  const links = buildLinks(device, review, page.name);
  const brand = await bridgeBrand();
  const share = shareImageFor(brand, pageId);
  const nonce = randomBytes(16).toString('base64');
  c.header('Content-Security-Policy', `default-src 'none'; style-src 'nonce-${nonce}'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
  return c.html(
    renderBridgePage({
      store: page.name,
      address: page.address,
      os: device.os,
      ...links,
      nonce,
      brand: { name: brand.name, accent: brand.accent, logoUrl: brand.logo ? `/r/logo?v=${brand.logo_v}` : null },
      host: new URL(c.req.url).host,
      pageUrl: `https://${new URL(c.req.url).host}/r/${c.req.param('slug')}`,
      shareImageUrl: share ? `https://${new URL(c.req.url).host}/r/anh/${c.req.param('slug')}.jpg?v=${share.v}` : null,
    }),
  );
});
