// Trang trung gian mở màn hình đánh giá Google: khách bấm link trong Messenger, Zalo, Instagram... (trình duyệt nhúng, không có phiên Google)
// thì được đưa sang app Google Maps hoặc trình duyệt hệ thống, nơi họ thường đã đăng nhập. Hàm thuần ở đây; route ở src/server/review-bridge.ts.
// Mọi lược đồ (intent://, x-safari-https://, link Google Maps) chỉ là cố gắng tối đa: tuỳ app chứa và đời máy, có nơi chặn.
// Vì vậy nút nào cũng có đường lui là chính link đánh giá https của Google, không bao giờ ngõ cụt.
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { env } from '../config.js';
import { getSetting } from '../db/index.js';

export const BRIDGE_SETTING_KEY = 'google_review_bridge';

/** Bật thì mẫu xin đánh giá chèn link trang trung gian thay cho link Google trực tiếp. Mặc định tắt. */
export async function bridgeEnabled(): Promise<boolean> {
  return (await getSetting<unknown>(BRIDGE_SETTING_KEY, false)) === true;
}

// ---- Mã trong link: id cửa hàng (base36) + chữ ký HMAC, không đoán được và không cần cột mới ----
let key: Buffer | null = null;
const bridgeKey = (): Buffer => (key ??= Buffer.from(hkdfSync('sha256', env().SESSION_SECRET, 'bot-cs', 'google-review-bridge/v1', 32)));
const tagOf = (pageId: number): string => createHmac('sha256', bridgeKey()).update(`bridge|${pageId}`).digest().subarray(0, 9).toString('base64url');

export const bridgeSlug = (pageId: number): string => `${pageId.toString(36)}.${tagOf(pageId)}`;

/** Mã hợp lệ thì trả id cửa hàng, sai chữ ký hay sai dạng thì null. */
export function parseBridgeSlug(slug: string): number | null {
  const m = /^([0-9a-z]{1,8})\.([A-Za-z0-9_-]{12})$/.exec(slug);
  if (!m) return null;
  const id = parseInt(m[1]!, 36);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const want = Buffer.from(tagOf(id));
  const got = Buffer.from(m[2]!);
  return want.length === got.length && timingSafeEqual(want, got) ? id : null;
}

export const BRIDGE_ORIGIN_KEY = 'google_review_bridge_origin';

/** Tên miền riêng cho link gửi khách (vd https://review.tencongty.vn), phải trỏ về máy chủ này. Chỉ nhận https, không kèm đường dẫn. Sai dạng thì null. */
export function cleanBridgeOrigin(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'https:' && !u.username && !u.password && (u.pathname === '/' || u.pathname === '') && !u.search && !u.hash ? u.origin : null;
  } catch {
    return null;
  }
}

/** Gốc của link trang trung gian: tên miền riêng nếu đã đặt trong Cài đặt, không thì địa chỉ của botHub. */
export async function bridgeOrigin(): Promise<string> {
  return cleanBridgeOrigin(await getSetting<unknown>(BRIDGE_ORIGIN_KEY, null)) ?? env().APP_ORIGIN.replace(/\/$/, '');
}

/** Nhận diện thương hiệu trên trang trung gian: tên, màu nút, logo (tệp trong uploads). Mỗi công ty tự đặt trong Cài đặt. */
export const BRIDGE_BRAND_KEY = 'google_review_bridge_brand';
export interface BridgeBrand {
  name: string;
  accent: string;
  /** Tệp logo đã lưu (dạng local:...), null khi chưa có */
  logo: string | null;
  /** Mốc đổi logo, gắn vào địa chỉ ảnh để trình duyệt lấy lại */
  logo_v: number;
  /** Ảnh hiện trong khung xem trước khi link được gửi qua Messenger, Zalo... (tệp đã lưu dạng local:...), null khi chưa có */
  share: string | null;
  share_v: number;
  /** Ảnh xem trước riêng của từng cửa hàng (khoá = id trang Google trong botHub); cửa hàng không có thì dùng ảnh chung ở trên */
  share_pages: Record<string, { file: string; v: number }>;
}
export const BRAND_DEFAULTS: BridgeBrand = { name: '', accent: '#1A73E8', logo: null, logo_v: 0, share: null, share_v: 0, share_pages: {} };

/** Chỉ nhận màu dạng #RRGGBB (giá trị này đi vào CSS của trang công khai) */
export function cleanAccent(v: unknown): string | null {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim()) ? v.trim().toUpperCase() : null;
}

/** Chữ trên nền màu nút: trắng với màu đậm, đen với màu nhạt */
export function textOnAccent(accent: string): '#FFFFFF' | '#141414' {
  const n = parseInt(accent.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.62 ? '#141414' : '#FFFFFF';
}

export function parseBrand(raw: unknown): BridgeBrand {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    name: typeof o.name === 'string' ? o.name.trim().slice(0, 60) : '',
    accent: cleanAccent(o.accent) ?? BRAND_DEFAULTS.accent,
    logo: typeof o.logo === 'string' && o.logo.startsWith('local:') ? o.logo : null,
    logo_v: typeof o.logo_v === 'number' && Number.isFinite(o.logo_v) ? o.logo_v : 0,
    share: typeof o.share === 'string' && o.share.startsWith('local:') ? o.share : null,
    share_v: typeof o.share_v === 'number' && Number.isFinite(o.share_v) ? o.share_v : 0,
    share_pages: Object.fromEntries(
      Object.entries(o.share_pages && typeof o.share_pages === 'object' ? (o.share_pages as Record<string, unknown>) : {})
        .filter(([k, v]) => /^\d+$/.test(k) && !!v && typeof (v as { file?: unknown }).file === 'string' && (v as { file: string }).file.startsWith('local:'))
        .map(([k, v]) => [k, { file: (v as { file: string }).file, v: Number((v as { v?: unknown }).v) || 0 }]),
    ),
  };
}

/** Ảnh xem trước dùng cho một cửa hàng: ảnh riêng nếu có, không thì ảnh chung; null khi chưa có ảnh nào. */
export function shareImageFor(brand: BridgeBrand, pageId: number): { file: string; v: number } | null {
  return brand.share_pages[String(pageId)] ?? (brand.share ? { file: brand.share, v: brand.share_v } : null);
}

export async function bridgeBrand(): Promise<BridgeBrand> {
  return parseBrand(await getSetting<unknown>(BRIDGE_BRAND_KEY, null));
}

export const bridgeUrl = (pageId: number, origin: string = env().APP_ORIGIN.replace(/\/$/, '')): string => `${origin}/r/${bridgeSlug(pageId)}`;

// ---- Chỉ chuyển tới địa chỉ Google ----
const GOOGLE_HOSTS = [/(^|\.)google\.com$/, /(^|\.)google\.com\.vn$/, /^g\.page$/, /^g\.co$/, /^maps\.app\.goo\.gl$/];

/** Link https tới tên miền Google, không kèm tài khoản/cổng lạ. Không thì null. */
export function safeGoogleUrl(v: string | null | undefined): URL | null {
  if (!v) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    return GOOGLE_HOSTS.some((r) => r.test(u.hostname)) ? u : null;
  } catch {
    return null;
  }
}

// ---- Nhận ra thiết bị ----
export type Device = { os: 'ios' | 'android' | 'other'; inApp: boolean };

const IN_APP = /FBAN|FBAV|FB_IAB|FBIOS|Messenger|Instagram|Zalo|Line\/|MicroMessenger|Snapchat|TikTok|musical_ly|BytedanceWebview|Twitter|LinkedInApp|Pinterest|GSA\/|Viber|KAKAOTALK/i;

/**
 * Máy đọc link để dựng khung xem trước (Facebook, Messenger, Zalo, WhatsApp, Telegram...). Các máy này không phải khách:
 * phải trả trang có thẻ og: thay vì chuyển sang Google, nếu không tin nhắn chỉ hiện link trần hoặc khung của Google.
 */
const LINK_PREVIEW_BOT = /facebookexternalhit|Facebot|WhatsApp\/|TelegramBot|Twitterbot|Slackbot|LinkedInBot|Discordbot|SkypeUriPreview|ZaloBot|zalo\.me|\bbot\b|crawler|spider|link ?preview/i;
export const isLinkPreviewBot = (ua: string | null | undefined): boolean => LINK_PREVIEW_BOT.test(ua ?? '');

export function detectDevice(ua: string | null | undefined): Device {
  const s = ua ?? '';
  const ios = /iPhone|iPad|iPod/.test(s);
  const android = /Android/i.test(s);
  const os = ios ? 'ios' : android ? 'android' : 'other';
  if (os === 'other') return { os, inApp: false };
  // iOS: Safari và Chrome (CriOS) có "Safari/" trong UA, WebView nhúng thì không. Android: WebView có "; wv)".
  const bareWebview = os === 'ios' ? !/Safari\//.test(s) : /; wv\)/.test(s);
  return { os, inApp: IN_APP.test(s) || bareWebview };
}

// ---- Dựng link ----
export interface BridgeLinks {
  /** Nút chính */
  primary: string;
  /** Nút phụ "Mở bằng trình duyệt" */
  secondary: string;
  /** Đường lui: chính link đánh giá Google */
  fallback: string;
  /** Nút chính vào thẳng khung viết đánh giá (không phải trang cửa hàng) */
  direct?: boolean;
}

/** Mã địa điểm Google (placeid) lấy từ link đánh giá, nếu có. */
export const placeIdOf = (review: URL): string | null => {
  const p = review.searchParams.get('placeid') ?? review.searchParams.get('place_id');
  return p && /^[\w-]{10,200}$/.test(p) ? p : null;
};

/** intent:// mở link https bằng gói app chỉ định (Android); không có app thì đi tới đường lui. */
export function androidIntent(target: URL, pkg: string, fallback: URL = target): string {
  const rest = `${target.host}${target.pathname}${target.search}`;
  return `intent://${rest}#Intent;scheme=https;package=${pkg};S.browser_fallback_url=${encodeURIComponent(fallback.toString())};end`;
}

/**
 * Mã địa điểm dạng "ChIJ..." là base64 của hai số 64 bit; ghép lại thành mã Maps dùng trong link ("0x...:0x...").
 * Mã địa điểm dạng khác (địa chỉ, toạ độ) thì trả null.
 */
export function featureIdOf(placeId: string | null): string | null {
  if (!placeId || !/^ChIJ[A-Za-z0-9_-]{23}$/.test(placeId)) return null;
  const b = Buffer.from(placeId.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (b.length !== 20 || b[0] !== 0x0a || b[1] !== 0x12 || b[2] !== 0x09 || b[11] !== 0x11) return null;
  return `0x${b.readBigUInt64LE(3).toString(16)}:0x${b.readBigUInt64LE(12).toString(16)}`;
}

/**
 * Link Google Maps mở thẳng khung viết đánh giá của địa điểm (phần "!12e1"): đây là dạng link mà link xin đánh giá
 * của Google chuyển tới trên điện thoại. Máy có app Maps thì mở trong app, khách đã đăng nhập sẵn. Null khi không dựng được.
 */
export function mapsReviewUrl(placeId: string | null): string | null {
  const fid = featureIdOf(placeId);
  return fid ? `https://www.google.com/maps/place//data=!4m3!3m2!1s${fid}!12e1?source=g.page.m._&laa=merchant-review-solicitation` : null;
}

/** Link tìm địa điểm của Google Maps: máy có app Maps thì thường mở thẳng app (universal link), không thì mở web. */
export function mapsPlaceUrl(name: string, placeId: string | null): string {
  const u = new URL('https://www.google.com/maps/search/');
  u.searchParams.set('api', '1');
  u.searchParams.set('query', name);
  if (placeId) u.searchParams.set('query_place_id', placeId);
  return u.toString();
}

/** x-safari-https://: Safari hệ thống, chỉ chạy trên một số đời iOS và một số app chứa. */
export const xSafari = (review: URL): string => `x-safari-https://${review.host}${review.pathname}${review.search}`;

export function buildLinks(device: Device, review: URL, storeName: string): BridgeLinks {
  const fallback = review.toString();
  if (device.os === 'android') {
    // Nút chính gọi app Google Maps bằng link mở thẳng khung viết đánh giá (cùng dạng link đã chạy đúng trên iPhone ngày 09/12/2026);
    // app Maps nhận link google.com/maps, còn link search.google.com thì không chắc. Không dựng được thì dùng link đánh giá gốc.
    // Máy không có app Maps: Android tự mở browser_fallback_url (form trên web). Nút phụ gọi Chrome tới form trên web.
    const inMaps = mapsReviewUrl(placeIdOf(review));
    return {
      primary: androidIntent(inMaps ? new URL(inMaps) : review, 'com.google.android.apps.maps', review),
      secondary: androidIntent(review, 'com.android.chrome'),
      fallback,
    };
  }
  if (device.os === 'ios') {
    // Trình duyệt nhúng của Facebook, Messenger trên iPhone không mở được link x-safari-https (thử trên iOS 27 ngày 09/12/2026:
    // bấm không có gì xảy ra). Link https của Google Maps thì mở được app. Nút chính dùng link mở thẳng khung viết đánh giá trong app
    // (khách đã đăng nhập sẵn); không dựng được link đó thì mở trang cửa hàng. Nút phụ mở form trên web (Google có thể đòi đăng nhập).
    const placeId = placeIdOf(review);
    return { primary: mapsReviewUrl(placeId) ?? mapsPlaceUrl(storeName, placeId), secondary: fallback, fallback, direct: mapsReviewUrl(placeId) !== null };
  }
  return { primary: fallback, secondary: fallback, fallback };
}
