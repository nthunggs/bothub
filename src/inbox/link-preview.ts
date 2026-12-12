// Bản xem trước của link trong tin (tiêu đề, mô tả, ảnh đại diện): máy chủ đọc phần đầu trang đích một lần rồi nhớ trong bộ nhớ.
// Không lưu gì xuống đĩa. Ảnh đại diện đi ngang qua máy chủ khi nhân viên xem (trang đích có thể ở bất kỳ tên miền nào nên
// không đưa được vào danh sách ảnh trình duyệt lấy thẳng).
// Chặn gọi vào mạng nội bộ: chỉ https cổng 443, tên miền có dấu chấm (không nhận IP, không nhận tên một nhãn của Docker),
// mọi địa chỉ phân giải ra phải là địa chỉ công khai, từng bước chuyển hướng kiểm lại như bước đầu.
import { lookup } from 'node:dns/promises';
import net from 'node:net';

export interface LinkPreview {
  url: string;
  title: string;
  description: string;
  site: string;
  /** Ảnh đại diện của trang (https); null nếu trang không khai */
  image: string | null;
}

const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const TIMEOUT_MS = 7_000;
// Link rút gọn của Google Maps đi qua 5 bước chuyển hướng (có cả trang đồng ý cookie) khi gọi từ châu Âu
const MAX_REDIRECTS = 8;
// YouTube đặt thẻ tiêu đề sau gần 900 KB mã, nên đọc tới 2 MB
const MAX_HTML_BYTES = 2 * 1024 * 1024;
export const PREVIEW_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
const IMAGE_TYPE = /^image\/(jpeg|jpg|png|gif|webp|avif)$/i;
const OK_TTL_MS = 6 * 3_600_000;
const MISS_TTL_MS = 30 * 60_000;
const CACHE_MAX = 500;

/** Link công khai đọc được: https, cổng mặc định, không kèm tài khoản, tên miền thường. */
export function publicHttpsUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
  const host = u.hostname.toLowerCase();
  return !net.isIP(host) && !host.startsWith('[') && HOST_RE.test(host) && !host.endsWith('.local') && !host.endsWith('.internal') ? u : null;
}

/** Địa chỉ không đi ra Internet: nội bộ, loopback, link-local, CGNAT, đa hướng, dải dành riêng. */
export function isPrivateAddress(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]!);
    return s === '::' || s === '::1' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe8') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb') || s.startsWith('ff') || s.startsWith('::ffff:');
  }
  return true;
}

export interface PreviewDeps {
  fetchFn?: typeof fetch;
  /** Phân giải tên miền ra các địa chỉ IP (test thay bằng bản giả) */
  resolve?: (host: string) => Promise<string[]>;
  now?: () => number;
}

const defaultResolve = async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((a) => a.address);

/** Gọi một địa chỉ công khai, tự theo chuyển hướng và kiểm lại từng bước; trả phản hồi cuối hoặc null. */
async function safeGet(start: URL, accept: string, deps: PreviewDeps, signal: AbortSignal): Promise<{ res: Response; url: URL } | null> {
  let url: URL | null = start;
  for (let hop = 0; url && hop <= MAX_REDIRECTS; hop++) {
    let addrs: string[];
    try {
      addrs = await (deps.resolve ?? defaultResolve)(url.hostname);
    } catch {
      return null;
    }
    if (!addrs.length || addrs.some(isPrivateAddress)) return null;
    let res: Response;
    try {
      res = await (deps.fetchFn ?? fetch)(url, {
        redirect: 'manual', signal,
        headers: { Accept: accept, 'Accept-Language': 'vi,en;q=0.8', 'User-Agent': 'Mozilla/5.0 (compatible; botHub-link-preview/1.0)' },
      });
    } catch {
      return null;
    }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      await res.body?.cancel().catch(() => undefined);
      url = next ? publicHttpsUrl(new URL(next, url).toString()) : null;
      continue;
    }
    return res.ok ? { res, url } : null;
  }
  return null;
}

/** Đọc tối đa `max` byte của thân phản hồi; vượt thì trả phần đã đọc (HTML) hoặc null (khi `strict`). */
async function readCapped(res: Response, max: number, strict: boolean): Promise<Buffer | null> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      if (strict) return null;
      chunks.push(Buffer.from(value.subarray(0, value.byteLength - (size - max))));
      break;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 31 && code < 0x10ffff ? String.fromCodePoint(code) : ' ';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
const clean = (s: string | undefined, max: number): string => decode(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Giá trị thẻ <meta property|name="key" content="…"> (thuộc tính viết theo thứ tự nào cũng nhận). */
function metaContent(html: string, key: string): string | undefined {
  const tag = new RegExp(`<meta\\b[^>]*\\b(?:property|name)\\s*=\\s*["']${key}["'][^>]*>`, 'i').exec(html)?.[0];
  return tag ? /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)?.slice(1).find((x) => x !== undefined) : undefined;
}

/** Rút tiêu đề, mô tả, ảnh đại diện từ HTML của trang. Không có tiêu đề thì coi như không có bản xem trước. */
export function parsePreview(html: string, pageUrl: URL): LinkPreview | null {
  const title = clean(metaContent(html, 'og:title') ?? metaContent(html, 'twitter:title') ?? /<title[^>]*>([^<]{1,500})<\/title>/i.exec(html)?.[1], 200);
  if (!title) return null;
  const rawImage = clean(metaContent(html, 'og:image:secure_url') ?? metaContent(html, 'og:image') ?? metaContent(html, 'twitter:image'), 2000);
  let image: string | null = null;
  if (rawImage) {
    try {
      image = publicHttpsUrl(new URL(rawImage, pageUrl).toString())?.toString() ?? null;
    } catch {
      image = null;
    }
  }
  return {
    url: pageUrl.toString(), title,
    description: clean(metaContent(html, 'og:description') ?? metaContent(html, 'description'), 300),
    site: clean(metaContent(html, 'og:site_name'), 80) || pageUrl.hostname.replace(/^www\./, ''),
    image,
  };
}

const cache = new Map<string, { at: number; value: LinkPreview | null }>();
export const clearLinkPreviewCache = (): void => cache.clear();

/** Bản xem trước của một link (đệm 6 giờ; link không đọc được nhớ 30 phút để không gọi lại liên tục). */
export async function linkPreview(raw: string, deps: PreviewDeps = {}): Promise<LinkPreview | null> {
  const start = publicHttpsUrl(raw);
  if (!start) return null;
  const now = deps.now ?? Date.now;
  const key = start.toString();
  const hit = cache.get(key);
  if (hit && now() - hit.at < (hit.value ? OK_TTL_MS : MISS_TTL_MS)) return hit.value;
  let value: LinkPreview | null = null;
  const got = await safeGet(start, 'text/html,application/xhtml+xml', deps, AbortSignal.timeout(TIMEOUT_MS));
  if (got) {
    if (/^(text\/html|application\/xhtml\+xml)/i.test(got.res.headers.get('content-type') ?? '')) {
      const body = await readCapped(got.res, MAX_HTML_BYTES, false).catch(() => null);
      if (body) value = parsePreview(body.toString('utf8'), got.url);
    } else await got.res.body?.cancel().catch(() => undefined);
  }
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, { at: now(), value });
  return value;
}

/** Xoá bản nhớ của link rồi đọc lại trang đích (nhân viên báo trang đã đổi tiêu đề hoặc ảnh). Trả null nếu không đọc được. */
export async function refreshLinkPreview(raw: string, deps: PreviewDeps = {}): Promise<LinkPreview | null> {
  const start = publicHttpsUrl(raw);
  if (!start) return null;
  cache.delete(start.toString());
  return linkPreview(raw, deps);
}

/** Ảnh đại diện của bản xem trước, tải ngang qua máy chủ (không lưu). Chỉ ảnh thường, tối đa 3 MB. */
export async function linkPreviewImage(raw: string, deps: PreviewDeps = {}): Promise<{ body: Buffer; contentType: string } | null> {
  const preview = await linkPreview(raw, deps);
  const image = preview?.image ? publicHttpsUrl(preview.image) : null;
  if (!image) return null;
  const got = await safeGet(image, 'image/*', deps, AbortSignal.timeout(TIMEOUT_MS));
  if (!got) return null;
  const type = (got.res.headers.get('content-type') ?? '').split(';')[0]!.trim();
  if (!IMAGE_TYPE.test(type)) {
    await got.res.body?.cancel().catch(() => undefined);
    return null;
  }
  const body = await readCapped(got.res, PREVIEW_IMAGE_MAX_BYTES, true).catch(() => null);
  return body ? { body, contentType: type } : null;
}
