// Ảnh khách gửi qua WhatsApp: tin chỉ lưu media id. Khi nhân viên xem, hỏi Graph địa chỉ tạm của tệp bằng token gian
// rồi tải về cũng bằng token. Địa chỉ có token không bao giờ được lưu hay trả cho trình duyệt.
import { env } from '../../config.js';
import { fetchMedia, MEDIA_TIMEOUT_MS, type MediaResult } from '../../inbox/media.js';
import type { MetaSendDeps } from '../meta/send.js';

export async function fetchWhatsappMedia(account: string, mediaId: string, deps: MetaSendDeps): Promise<MediaResult> {
  if (!/^\d{1,30}$/.test(mediaId)) return { ok: false, reason: 'not_allowed' };
  const cred = await deps.credentialFor(account).catch(() => null);
  if (!cred) return { ok: false, reason: 'upstream' };
  const fetchFn = deps.fetchFn ?? fetch;
  const auth = { Authorization: `Bearer ${cred.token}` };
  let url: unknown;
  try {
    const res = await fetchFn(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${mediaId}`, { headers: auth, signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS), redirect: 'error' });
    if (!res.ok) return { ok: false, reason: 'upstream' };
    url = ((await res.json()) as Record<string, unknown>).url;
  } catch {
    return { ok: false, reason: 'upstream' };
  }
  // Địa chỉ phải thuộc CDN trong danh sách cho phép (kiểm trong fetchMedia); token chỉ đi ở lần gọi đầu
  return fetchMedia(url, fetchFn, auth);
}
