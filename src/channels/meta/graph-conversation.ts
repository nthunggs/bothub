// Đọc tin của một hội thoại Messenger/Instagram từ Graph (edge /conversations của page) về dạng gọn.
// Dùng chung cho "Tải tin cũ hơn" và việc đọc lại tin tự động của Meta.
import { env } from '../../config.js';
import type { Attachment } from '../../inbox/types.js';
import type { MetaCredential } from './send.js';

export const GRAPH_MSG_FIELDS = 'message,from,created_time,attachments{mime_type,name,file_url,image_data},sticker';

export interface GraphMsg { id: string; at: string; fromId: string | null; text: string; attachments: Attachment[] }

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** Giờ Graph dạng 2026-12-01T10:00:00+0000 về ISO; không đọc được thì null. */
export function graphTime(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const t = Date.parse(s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Tệp đính kèm của Graph về cùng dạng webhook lưu: { type, url? } (ảnh, video, âm thanh, tệp; sticker là ảnh). */
export function mapAttachments(m: Record<string, unknown>): Attachment[] {
  const out: Attachment[] = [];
  const list = Array.isArray(rec(m.attachments)?.data) ? (rec(m.attachments)!.data as unknown[]) : [];
  for (const a of list.slice(0, 10)) {
    const x = rec(a);
    if (!x) continue;
    const mime = str(x.mime_type) ?? '';
    const type = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'file';
    const url = str(rec(x.image_data)?.url) ?? str(x.file_url);
    out.push({ type, ...(url?.startsWith('https://') ? { url } : {}), ...(type === 'file' && str(x.name) ? { name: str(x.name)!.slice(0, 120) } : {}) });
  }
  const sticker = str(m.sticker);
  if (sticker?.startsWith('https://')) out.push({ type: 'image', url: sticker });
  return out;
}

/** Danh sách tin của Graph (messages.data); bỏ tin không có chữ lẫn tệp. */
export function parseGraphMessages(data: unknown): GraphMsg[] {
  const out: GraphMsg[] = [];
  for (const raw of Array.isArray(data) ? data : []) {
    const m = rec(raw);
    const id = str(m?.id);
    const at = graphTime(m?.created_time);
    if (!m || !id || !at) continue;
    const text = (str(m.message) ?? '').slice(0, 4000);
    const attachments = mapAttachments(m);
    if (!text && !attachments.length) continue;
    out.push({ id, at, fromId: str(rec(m.from)?.id), text, attachments });
  }
  return out;
}

/** Một tệp đính kèm của tin Messenger theo thứ tự trong tin: ảnh hay không phải ảnh (tệp, video, âm thanh), địa chỉ nền tảng và tên (chỉ tệp). */
export interface MessageAttachment { kind: 'image' | 'file'; url: string | null; name: string | null }

export type MessageAttachmentsResult =
  | { ok: true; at: string | null; items: MessageAttachment[] }
  | { ok: false; reason: 'no_credential' | 'not_found' | 'graph_error' };

/**
 * Tệp đính kèm của một tin Messenger theo mã tin (GET /{mã tin}), đúng thứ tự trong tin. Ảnh lấy địa chỉ ở image_data.url, loại khác ở file_url;
 * không có địa chỉ thì url là null. Địa chỉ Graph trả có hạn (ảnh khoảng 30 ngày kể từ lúc hỏi); hỏi lại thì được địa chỉ mới. Không ghi địa chỉ, tên tệp hay token ra log.
 */
export async function fetchMessageAttachments(
  account: string, messageId: string, deps: { credentialFor: (account: string) => Promise<MetaCredential | null>; fetchFn?: typeof fetch },
): Promise<MessageAttachmentsResult> {
  const cred = await deps.credentialFor(account).catch(() => null);
  if (!cred) return { ok: false, reason: 'no_credential' };
  const url = new URL(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(messageId)}`);
  url.search = new URLSearchParams({ fields: 'created_time,attachments{mime_type,name,file_url,image_data}' }).toString();
  let res: Response;
  try {
    res = await (deps.fetchFn ?? fetch)(url, { headers: { Authorization: `Bearer ${cred.token}` }, signal: AbortSignal.timeout(10_000), redirect: 'error' });
  } catch {
    return { ok: false, reason: 'graph_error' };
  }
  const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !j || rec(j.error)) {
    const code = rec(j?.error)?.code;
    return { ok: false, reason: res.status === 404 || code === 100 || code === 803 ? 'not_found' : 'graph_error' };
  }
  const items = mapAttachments(j).map((a): MessageAttachment => ({ kind: a.type === 'image' ? 'image' : 'file', url: a.url ?? null, name: a.name ?? null }));
  return { ok: true, at: graphTime(j.created_time), items };
}
