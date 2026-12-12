// Gửi trả lời qua WhatsApp Cloud API: POST /{phone_number_id}/messages (chữ), /{phone_number_id}/media rồi gửi theo media id (ảnh, tệp).
// Token doanh nghiệp lấy từ channel_credentials (mã hoá), không ghi token hay nội dung tin ra log.
// Cloud API không có khoá idempotency: chỉ thử lại khi CHẮC chưa gửi (lỗi trước khi kết nối, Meta báo giới hạn tốc độ);
// đứt giữa chừng, quá giờ chờ, lỗi 5xx → outcome_unknown, nhân viên kiểm.
import { env } from '../../config.js';
import type { ReplyResult } from '../bridge/client.js';
import { classifyGraphError, isPreSendError, multipartUpload, TOTAL_UPLOAD_MS, type MetaFile, type MetaSendDeps, type MetaCredential } from '../meta/send.js';

const TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 60_000;
/** Tin chữ WhatsApp tối đa 4096 ký tự. */
export const WHATSAPP_MAX_TEXT = 4096;
/** Ảnh gửi dạng ảnh: jpeg/png tới 5 MB; còn lại (webp, gif, ảnh lớn) gửi dạng tệp. */
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export interface WhatsappReplyRequest {
  /** phone_number_id của gian */
  account: string;
  /** m:<wa_id> */
  conversationExternalId: string;
  text: string;
  files?: MetaFile[];
}

/** Mã lỗi WhatsApp Cloud API → lỗi gọn. Mã: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes */
export function classifyWhatsappError(status: number, code: number | undefined, subcode: number | undefined): { error: string; retryable: boolean; unknownOutcome: boolean } {
  const r = (error: string, retryable = false, unknownOutcome = false) => ({ error, retryable, unknownOutcome });
  switch (code) {
    case 131047: // ngoài cửa sổ 24 giờ, cần tin mẫu
      return r('whatsapp_outside_window');
    case 131026: // không gửi được tới số này
    case 131030: // số nhận không nằm trong danh sách cho phép (tài khoản thử)
    case 131021:
      return r('meta_user_unavailable');
    case 130429: // vượt tốc độ
    case 131056: // quá nhiều tin tới một khách trong thời gian ngắn
    case 131048: // bị coi là thư rác
    case 80007:
      return r('meta_rate_limit', true);
    case 131000: // lỗi chung của Meta: có thể đã gửi
    case 131016: // dịch vụ tạm lỗi
      return r('meta_temporary', false, true);
    case 131005:
    case 131031: // tài khoản bị khoá
      return r('meta_permission');
    default:
      return classifyGraphError(status, code, subcode);
  }
}

export async function whatsappReply(r: WhatsappReplyRequest, deps: MetaSendDeps): Promise<ReplyResult> {
  const fail = (error: string, retryable = false, unknownOutcome = false): ReplyResult => ({ ok: false, error, retryable, unknownOutcome });
  const to = r.conversationExternalId.startsWith('m:') ? r.conversationExternalId.slice(2) : '';
  if (!/^\d{5,20}$/.test(to)) return fail('meta_bad_conversation');
  if (!/^\d{5,25}$/.test(r.account)) return fail('meta_not_connected');
  if (r.text.length > WHATSAPP_MAX_TEXT) return fail('meta_too_long');
  let cred: MetaCredential | null;
  try {
    cred = await deps.credentialFor(r.account);
  } catch {
    // Lỗi DB hoặc giải mã token: chưa gửi gì, thử lại được
    return fail('meta_internal', true);
  }
  if (!cred) return fail('meta_not_connected');

  const files = r.files ?? [];
  const base = `https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(r.account)}`;
  const deadline = AbortSignal.timeout(deps.totalTimeoutMs ?? (files.length ? TOTAL_UPLOAD_MS : TIMEOUT_MS));
  const post = async (url: string, req: { body: BodyInit | ReadableStream; headers: Record<string, string> }, isUpload: boolean): Promise<ReplyResult> => {
    let res: Response;
    try {
      res = await (deps.fetchFn ?? fetch)(url, {
        method: 'POST',
        headers: { ...req.headers, Authorization: `Bearer ${cred.token}` },
        body: req.body as BodyInit,
        ...(isUpload ? { duplex: 'half' } : {}),
        signal: AbortSignal.any([deadline, AbortSignal.timeout(isUpload ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS)]),
        redirect: 'error',
      } as RequestInit);
    } catch (e) {
      return isPreSendError(e) ? fail('network', true) : fail('outcome_unknown', false, true);
    }
    const parsed = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && !parsed) return fail('outcome_unknown', false, true);
    const err = parsed?.error as { code?: number; error_subcode?: number } | undefined;
    if (!res.ok || err || !parsed) {
      const c = classifyWhatsappError(res.status, err?.code, err?.error_subcode);
      return fail(c.error === 'meta_100' && isUpload ? 'meta_attachment_rejected' : c.error, c.retryable, c.unknownOutcome);
    }
    // Gửi tin: { messages: [{ id }] }; tải tệp lên: { id }
    const sent = (Array.isArray(parsed.messages) ? (parsed.messages[0] as { id?: unknown } | undefined) : undefined)?.id;
    return { ok: true, messageId: typeof sent === 'string' ? sent : typeof parsed.id === 'string' ? parsed.id : '' };
  };
  const json = (body: unknown) => ({ body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  const envelope = { messaging_product: 'whatsapp', recipient_type: 'individual', to };

  const parts: (() => Promise<ReplyResult>)[] = [];
  if (r.text || !files.length) {
    parts.push(() => post(`${base}/messages`, json({ ...envelope, type: 'text', text: { preview_url: false, body: r.text } }), false));
  }
  for (const f of files) {
    parts.push(async () => {
      const up = await post(`${base}/media`, multipartUpload({ messaging_product: 'whatsapp', type: f.mime }, f, 'file'), true);
      if (!up.ok) return up;
      if (!up.messageId) return fail('meta_attachment_rejected');
      const asImage = f.kind === 'image' && /^image\/(jpeg|png)$/i.test(f.mime) && f.size <= IMAGE_MAX_BYTES;
      const body = asImage
        ? { ...envelope, type: 'image', image: { id: up.messageId } }
        : { ...envelope, type: 'document', document: { id: up.messageId, filename: f.name } };
      return post(`${base}/messages`, json(body), false);
    });
  }
  const ids: string[] = [];
  for (const send of parts) {
    const res = deadline.aborted ? fail('outcome_unknown', false, true) : await send();
    if (!res.ok) {
      // Một phần đã tới khách: không gửi lại cả tin (khách nhận trùng), nhân viên kiểm rồi gửi nốt phần thiếu
      return ids.length ? fail('partial_sent', false, true) : res;
    }
    ids.push(res.messageId);
  }
  const extra = ids.slice(1).filter(Boolean);
  return { ok: true, messageId: ids[0] ?? '', ...(extra.length ? { extraIds: extra } : {}) };
}
