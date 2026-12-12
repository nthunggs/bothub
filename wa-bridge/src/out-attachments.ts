// Ảnh, tệp botHub nhờ gửi kèm: botHub đưa địa chỉ tải ký ngắn hạn, cầu nối tải về rồi gửi lên WhatsApp.
// Chỉ tải từ máy chủ của botHub (FILE_ORIGINS), có trần dung lượng, thời gian chờ và so SHA-256. Không log địa chỉ (có chữ ký) hay tên tệp.
import { createHash } from 'node:crypto';

export interface OutAttachment { type: 'image' | 'file'; name: string; mime: string; size: number; sha256: string; url: string }

export const OUT_ATTACHMENTS_MAX = 5;
export const DOWNLOAD_MAX_BYTES = 16 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 30_000;
const SHA_RE = /^[0-9a-f]{64}$/;
/** WhatsApp hiện ảnh jpeg, png, webp; ảnh loại khác gửi như tệp */
export const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export function allowedFileUrl(raw: unknown, origins: readonly string[]): string | null {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  return origins.includes(u.origin) ? u.toString() : null;
}

/** Không có trường: mảng rỗng. Sai dạng: null (từ chối cả lệnh, không gửi gì). */
export function parseOutAttachments(raw: unknown, origins: readonly string[]): OutAttachment[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > OUT_ATTACHMENTS_MAX) return null;
  const out: OutAttachment[] = [];
  for (const item of raw) {
    const a = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    const url = allowedFileUrl(a?.url, origins);
    const ok = a && (a.type === 'image' || a.type === 'file') && typeof a.name === 'string' && a.name.length > 0 && a.name.length <= 200
      && typeof a.mime === 'string' && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(a.mime) && Number.isInteger(a.size) && (a.size as number) > 0 && (a.size as number) <= DOWNLOAD_MAX_BYTES
      && typeof a.sha256 === 'string' && SHA_RE.test(a.sha256) && url;
    if (!ok) return null;
    out.push({ type: a.type as 'image' | 'file', name: a.name as string, mime: (a.mime as string).toLowerCase(), size: a.size as number, sha256: a.sha256 as string, url: url as string });
  }
  return out;
}

/** Đi qua mạng Docker nội bộ: giữ đường dẫn và chữ ký, đổi máy chủ sang địa chỉ nội bộ của botHub (chữ ký không tính tên máy chủ). */
export function viaBotUrl(url: string, botUrl: string): string {
  const u = new URL(url);
  const b = new URL(botUrl);
  u.protocol = b.protocol;
  u.host = b.host;
  return u.toString();
}

export type DownloadResult = { ok: true; bytes: Buffer } | { ok: false; error: 'attachment_invalid' | 'attachment_too_large' };

export async function downloadAttachment(a: OutAttachment, botUrl: string, fetchFn: typeof fetch = fetch): Promise<DownloadResult> {
  try {
    const res = await fetchFn(viaBotUrl(a.url, botUrl), { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS), redirect: 'error' });
    if (!res.ok) return { ok: false, error: 'attachment_invalid' };
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > DOWNLOAD_MAX_BYTES) return { ok: false, error: 'attachment_too_large' };
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > DOWNLOAD_MAX_BYTES) return { ok: false, error: 'attachment_too_large' };
    if (bytes.length !== a.size || createHash('sha256').update(bytes).digest('hex') !== a.sha256) return { ok: false, error: 'attachment_invalid' };
    return { ok: true, bytes };
  } catch {
    return { ok: false, error: 'attachment_invalid' };
  }
}
