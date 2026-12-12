// Địa chỉ ảnh, tệp Messenger do Meta cấp có hạn (ảnh khoảng 30 ngày). Ảnh tải hỏng, hoặc nhân viên mở tệp thì hỏi lại Meta theo mã tin để lấy địa chỉ mới, ghi lại vào tin rồi dùng tiếp.
// Áp cho ảnh khách gửi, ảnh và tệp nhân viên đã chuyển sang địa chỉ của nền tảng. Không ghi địa chỉ hay token ra log.
//
// Vị trí `n` của một tệp đính kèm trong tin Meta: thứ tự trong số các tệp đính kèm CÙNG LOẠI của tin đó, đếm từ 0, theo đúng thứ tự Graph trả.
// Loại "ảnh" là tệp có mime image/*; loại "tệp" là mọi tệp còn lại (pdf, docx, video, âm thanh...). Vd. tin [ảnh, pdf, ảnh]: ảnh có n = 0 và 1, pdf có n = 0.
import { credentialFor } from '../channels/meta/send.js';
import { fetchMessageAttachments, type MessageAttachmentsResult } from '../channels/meta/graph-conversation.js';
import { query } from '../db/index.js';
import { allowedMediaUrl } from './media.js';

interface Att {
  type?: string;
  url?: string;
  /** Mã tin Meta chứa tệp và vị trí `n` (xem đầu file) của tệp trong tin đó (đã chuyển sang địa chỉ nền tảng) */
  mid?: string;
  n?: number;
}

/** Cùng một tệp hỏng liên tục (Meta cũng không còn) thì không hỏi Meta lại trong khoảng này */
export const REFRESH_COOLDOWN_MS = 60_000;
const recent = new Map<string, number>();

const isFbcdn = (raw: unknown): boolean => {
  const u = allowedMediaUrl(raw);
  return !!u && u.hostname.toLowerCase().endsWith('.fbcdn.net');
};

export interface RefreshInput {
  messageId: number;
  index: number;
  attachments: Att[];
  /** Mã tin của chính dòng này trên Meta (tin khách; tin nhân viên thì dùng mid trong phần tử) */
  externalId: string | null;
  /** Mã page Facebook (pages.external_id) để lấy token */
  account: string;
}

export interface RefreshDeps {
  graphAttachments?: (account: string, messageId: string) => Promise<MessageAttachmentsResult>;
  now?: () => number;
}

/** Hỏi Meta tệp thứ n cùng loại của tin `mid`, ghi địa chỉ mới vào phần tử `index` của tin `messageId`. Null khi vừa hỏi gần đây, Meta lỗi hay không trả địa chỉ hợp lệ. */
async function askAndStore(kind: 'image' | 'file', inp: RefreshInput, att: Att, mid: string, n: number, deps: RefreshDeps): Promise<string | null> {
  const now = (deps.now ?? Date.now)();
  const key = `${inp.messageId}:${inp.index}`;
  if (now - (recent.get(key) ?? 0) < REFRESH_COOLDOWN_MS) return null;
  if (recent.size > 2000) recent.clear();
  recent.set(key, now);
  const res = await (deps.graphAttachments ?? ((account, id) => fetchMessageAttachments(account, id, { credentialFor })))(inp.account, mid);
  if (!res.ok) return null;
  const fresh = allowedMediaUrl(res.items.filter((i) => i.kind === kind)[n]?.url)?.toString() ?? null;
  if (!fresh) return null;
  // Chỉ ghi khi địa chỉ trong tin vẫn là địa chỉ cũ: hai người cùng mở không ghi đè nhau
  await query(
    `UPDATE messages SET attachments = jsonb_set(attachments, ARRAY[$2::text, 'url'], to_jsonb($3::text)) WHERE id=$1 AND (attachments -> ($2::int)) ->> 'url' = $4`,
    [inp.messageId, inp.index, fresh, att.url],
  );
  return fresh;
}

/** Trả địa chỉ ảnh mới (đã ghi vào tin) hoặc null khi không áp dụng được, Meta không trả lại ảnh, hay vừa hỏi hỏng gần đây. */
export async function refreshMetaImageUrl(inp: RefreshInput, deps: RefreshDeps = {}): Promise<string | null> {
  const att = inp.attachments[inp.index];
  if (!att || att.type !== 'image' || !isFbcdn(att.url)) return null;
  const mid = typeof att.mid === 'string' && Number.isInteger(att.n) ? att.mid : inp.externalId;
  const n = mid === att.mid ? att.n! : inp.attachments.slice(0, inp.index).filter((a) => a?.type === 'image').length;
  if (!mid || n < 0) return null;
  return askAndStore('image', inp, att, mid, n, deps);
}

/** Tệp (không phải ảnh) nhân viên gửi đã chuyển sang địa chỉ nền tảng: bắt buộc có mã tin và vị trí n. Trả địa chỉ mới (đã ghi vào tin) hoặc null. */
export async function refreshMetaFileUrl(inp: RefreshInput, deps: RefreshDeps = {}): Promise<string | null> {
  const att = inp.attachments[inp.index];
  if (!att || att.type !== 'file' || typeof att.mid !== 'string' || !Number.isInteger(att.n) || att.n! < 0) return null;
  return askAndStore('file', inp, att, att.mid, att.n!, deps);
}

/**
 * Địa chỉ để chuyển hướng khi mở tệp: địa chỉ mới hỏi từ Meta; Meta lỗi hay đang chờ thì dùng địa chỉ đã lưu nếu còn được phép. Null = không có địa chỉ dùng được.
 * Máy chủ không tải hay giữ nội dung tệp.
 */
export async function resolveFileRedirect(inp: RefreshInput, deps: RefreshDeps = {}): Promise<string | null> {
  const fresh = await refreshMetaFileUrl(inp, deps).catch(() => null);
  return fresh ?? allowedMediaUrl(inp.attachments[inp.index]?.url)?.toString() ?? null;
}
