// Ảnh khách gửi: bot tải về từ CDN của nền tảng rồi chuyển cho nhân viên, nên trình duyệt không gọi thẳng CDN.
// Chỉ tải từ máy chủ ảnh có trong danh sách cho phép (chống dùng bot để gọi địa chỉ bất kỳ).
import net from 'node:net';

/** Đuôi tên miền CDN của nền tảng; chỉ nhận tên miền con (a.fbcdn.net), không nhận chính tên miền đó hay tên chứa đuôi như chuỗi. */
export const MEDIA_HOST_SUFFIXES = [
  'fbcdn.net', 'cdninstagram.com', 'fbsbx.com', 'instagram.com', // Facebook, Instagram (Messenger, lookaside)
  'susercontent.com', 'shopee.vn', 'shopee.sg', 'shopee.com', // Shopee (ảnh chat qua img.sp.mms.shopee.sg)
  'tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'ibyteimg.com', 'byteimg.com', 'byteoversea.com', // TikTok, TikTok Shop
  'zdn.vn', 'zadn.vn', 'zaloapp.com', 'zalo.me', // Zalo (ảnh chat qua photo-stal-*.zdn.vn; ảnh hồ sơ OA qua *.zadn.vn)
  'tiktokv.com', // TikTok (ảnh hồ sơ người bán)
  'whatsapp.net', // WhatsApp Business (tệp khách gửi, tải bằng token)
  'googleusercontent.com', // Google Business Profile (ảnh đại diện người viết đánh giá)
];

export const MEDIA_TIMEOUT_MS = 10_000;
export const MEDIA_MAX_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;
/** Chỉ ảnh thường; SVG bị loại vì có thể chứa mã chạy. */
const IMAGE_TYPE = /^image\/(jpeg|jpg|png|gif|webp|avif|bmp)$/i;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** Địa chỉ ảnh hợp lệ (https, đúng cổng, không tài khoản, tên miền con của CDN cho phép) thì trả URL đã chuẩn hoá; không thì null. */
export function allowedMediaUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
  const host = u.hostname.toLowerCase();
  if (net.isIP(host) || host.startsWith('[') || !HOST_RE.test(host)) return null;
  return MEDIA_HOST_SUFFIXES.some((s) => host.endsWith(`.${s}`)) ? u : null;
}

export type MediaResult =
  | { ok: true; body: Buffer; contentType: string }
  | { ok: false; reason: 'not_allowed' | 'upstream' | 'too_large' | 'not_image' };

/**
 * Tải ảnh. `firstHopHeaders` (vd. Authorization) chỉ gửi ở lần gọi đầu, không theo chuyển hướng. Chuyển hướng chỉ theo khi địa chỉ mới cũng https và nằm trong danh sách cho phép (kiểm lại từng bước, tối đa 3 lần); quá 10 giây, quá 10 MB hoặc không phải ảnh thì bỏ.
 */
export async function fetchMedia(raw: unknown, fetchFn: typeof fetch = fetch, firstHopHeaders: Record<string, string> = {}): Promise<MediaResult> {
  let url = allowedMediaUrl(raw);
  if (!url) return { ok: false, reason: 'not_allowed' };
  const signal = AbortSignal.timeout(MEDIA_TIMEOUT_MS);
  try {
    for (let hop = 0; ; hop++) {
      const res = await fetchFn(url, { redirect: 'manual', signal, headers: { Accept: 'image/*', ...(hop === 0 ? firstHopHeaders : {}) } });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => undefined);
        const next = res.headers.get('location');
        if (!next || hop >= MAX_REDIRECTS) return { ok: false, reason: 'upstream' };
        const target = allowedMediaUrl(new URL(next, url).toString());
        if (!target) return { ok: false, reason: 'not_allowed' };
        url = target;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, reason: 'upstream' };
      }
      const contentType = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      if (!IMAGE_TYPE.test(contentType)) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, reason: 'not_image' };
      }
      const declared = Number(res.headers.get('content-length') ?? '0');
      if (declared > MEDIA_MAX_BYTES) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, reason: 'too_large' };
      }
      if (!res.body) return { ok: false, reason: 'upstream' };
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MEDIA_MAX_BYTES) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, reason: 'too_large' };
        }
        chunks.push(value);
      }
      return { ok: true, body: Buffer.concat(chunks), contentType };
    }
  } catch {
    return { ok: false, reason: 'upstream' };
  }
}
