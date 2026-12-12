// Nhờ dịch vụ cầu nối (Shopee, TikTok, Zalo) gửi trả lời (POST /internal/bot/reply). Không log nội dung tin hay khoá.
// Mã trả về (báo cáo cầu nối mục 7): 401 sai chữ ký, 400 sai định dạng, 503 cầu nối tắt; còn lại 200 kèm {ok, …} — luôn đọc thân.
import { createHmac } from 'node:crypto';
import { env } from '../../config.js';
import { integ } from '../../lib/integration-config.js';
import { allowedMediaUrl } from '../../inbox/media.js';
import type { BridgeSource } from '../../inbox/types.js';
import { bridgeHeaders } from './signature.js';

export type ReplyResult =
  /** extraIds: mã tin của các lời gọi sau (Messenger gửi mỗi tệp một lời gọi), để nhận ra tin dội về của từng phần */
  | { ok: true; messageId: string; extraIds?: string[]; attachmentUrls?: (string | null)[]; attachmentMediaIds?: (string | null)[] }
  | { ok: false; error: string; retryable: boolean; unknownOutcome: boolean };

export interface ReplyRequest {
  source: BridgeSource;
  account: string;
  conversationId: string;
  replyToMessageId: string | null;
  text: string;
  idempotencyKey: string;
  sentBy: 'bot' | 'staff';
  /** Ảnh, tệp kèm (phụ lục hợp đồng 02/12/2026): app tải từ `url` ký ngắn hạn. Không có thì không gửi trường này. */
  attachments?: BridgeAttachment[];
  /** Thẻ sản phẩm của chính gian (phụ lục hợp đồng 03/12/2026 (6), chỉ shopee, tiktok_shop): có mã thì app gửi thẻ, `text` để rỗng */
  productId?: string;
  /** Nhãn dán trong kho của nền tảng (zalo_oa, shopee): app gửi nhãn dán, `text` để rỗng */
  stickerId?: string;
}

export interface BridgeAttachment {
  type: 'image' | 'file';
  name: string;
  mime: string;
  size: number;
  sha256: string;
  url: string;
}

/**
 * Cầu nối WhatsApp quét mã chạy trong cùng compose, nên không cần nhập địa chỉ hay khoá: địa chỉ mặc định là dịch vụ bot-cs-wa,
 * khoá ký dẫn xuất từ ENCRYPTION_KEY bằng đúng công thức của dịch vụ đó (wa-bridge/src/security.ts). Đổi địa chỉ bằng WHATSAPP_QR_URL.
 */
export const whatsappQrTarget = (): { base: string; secret: string } => ({
  base: process.env.WHATSAPP_QR_URL || 'http://bot-cs-wa:3420',
  secret: createHmac('sha256', env().ENCRYPTION_KEY).update('bot-cs/whatsapp-qr/bridge-hmac/v1', 'utf8').digest('hex'),
});

export function bridgeTarget(source: BridgeSource): { base: string; secret: string } {
  if (source === 'whatsapp_qr') return whatsappQrTarget();
  const e = integ();
  if (source === 'shopee') return { base: e.BRIDGE_SHOPEE_URL, secret: e.BRIDGE_SHOPEE_SECRET };
  if (source === 'zalo_oa' || source === 'zalo_personal') return { base: e.BRIDGE_ZALO_URL, secret: e.BRIDGE_ZALO_SECRET };
  return { base: e.BRIDGE_TIKTOK_URL, secret: e.BRIDGE_TIKTOK_SECRET };
}

export async function bridgeReply(r: ReplyRequest, fetchFn: typeof fetch = fetch): Promise<ReplyResult> {
  const { base, secret } = bridgeTarget(r.source);
  if (!base || !secret) return { ok: false, error: 'bridge_not_configured', retryable: false, unknownOutcome: false };
  const raw = JSON.stringify({
    source: r.source, account: r.account, conversation_id: r.conversationId, reply_to_message_id: r.replyToMessageId,
    text: r.text, idempotency_key: r.idempotencyKey, sent_by: r.sentBy,
    ...(r.attachments?.length ? { attachments: r.attachments } : {}),
    ...(r.productId ? { product_id: r.productId } : {}),
    ...(r.stickerId ? { sticker_id: r.stickerId } : {}),
  });
  let res: Response;
  try {
    res = await fetchFn(new URL('/internal/bot/reply', base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bridgeHeaders(secret, raw) },
      body: raw,
      signal: AbortSignal.timeout(20_000),
      redirect: 'error',
    });
  } catch {
    // Không biết app nguồn đã nhận lệnh chưa; gửi lại cùng khoá idempotency là an toàn (app trả kết quả cũ)
    return { ok: false, error: 'network', retryable: true, unknownOutcome: false };
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.status === 401) return { ok: false, error: 'unauthorized', retryable: false, unknownOutcome: false };
  if (res.status === 503) return { ok: false, error: 'bridge_disabled', retryable: false, unknownOutcome: false };
  if (!body || res.status >= 400) return { ok: false, error: `http_${res.status}`, retryable: res.status >= 500, unknownOutcome: false };
  if (body.ok === true && typeof body.message_id === 'string') {
    // Gửi kèm nhiều ảnh, tệp: app nguồn gửi mỗi thứ một tin và trả mã các tin sau ở extra_ids, để tin dội về không thành bong bóng trùng
    const extra = Array.isArray(body.extra_ids) ? body.extra_ids.filter((x): x is string => typeof x === 'string' && x !== '').slice(0, 20) : [];
    const urls = attachmentUrlsOf(body.attachment_urls, r.attachments?.length ?? 0);
    const mediaIds = r.source === 'whatsapp_qr' ? attachmentMediaIdsOf(body.attachment_media_ids, r.attachments?.length ?? 0) : null;
    return { ok: true, messageId: body.message_id, ...(extra.length ? { extraIds: extra } : {}), ...(urls ? { attachmentUrls: urls } : {}), ...(mediaIds ? { attachmentMediaIds: mediaIds } : {}) };
  }
  const error = typeof body.error === 'string' ? body.error : 'unknown_error';
  return { ok: false, error, retryable: body.retryable === true, unknownOutcome: error === 'outcome_unknown' };
}

/**
 * Địa chỉ ảnh trên máy chủ nền tảng của từng tệp đã gửi (`attachment_urls`, cùng thứ tự với `attachments` của lệnh). Chỉ nhận khi đúng số phần tử và
 * có ít nhất một địa chỉ hợp lệ; địa chỉ ngoài danh sách CDN cho phép coi như chưa có (null). App sàn bản cũ không trả trường này thì không có gì.
 */
export function attachmentUrlsOf(raw: unknown, expected: number): (string | null)[] | null {
  if (!Array.isArray(raw) || expected === 0 || raw.length !== expected) return null;
  const urls = raw.map((v) => allowedMediaUrl(v)?.toString() ?? null);
  return urls.some((u) => u !== null) ? urls : null;
}

const MEDIA_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

/** WhatsApp quét mã: mã để xem lại từng ảnh đã gửi (`attachment_media_ids`, cùng thứ tự với `attachments` của lệnh). Sai số phần tử hoặc không có mã nào hợp lệ thì coi như không có. */
export function attachmentMediaIdsOf(raw: unknown, expected: number): (string | null)[] | null {
  if (!Array.isArray(raw) || expected === 0 || raw.length !== expected) return null;
  const ids = raw.map((v) => (typeof v === 'string' && MEDIA_ID_RE.test(v) ? v : null));
  return ids.some((v) => v !== null) ? ids : null;
}
