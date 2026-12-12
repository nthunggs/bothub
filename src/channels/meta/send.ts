// Gửi trả lời thẳng qua Meta Graph API: tin nhắn Messenger/Instagram (Send API) và trả lời bình luận Facebook/Instagram.
// Token page lấy từ channel_credentials (mã hoá). Không ghi token, URL có token hay nội dung tin ra log.
// Meta không có khoá idempotency: chỉ thử lại khi CHẮC chưa gửi (lỗi trước khi kết nối, Meta báo giới hạn tốc độ).
// Còn lại (đứt kết nối giữa chừng, quá thời gian chờ, Meta lỗi 5xx, đọc phản hồi hỏng) → outcome_unknown: không gửi lại, nhân viên kiểm.
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { env } from '../../config.js';
import { one } from '../../db/index.js';
import { decrypt } from '../../lib/crypto.js';
import { humanAgentError } from '../../inbox/human-agent.js';
import { allowedMediaUrl } from '../../inbox/media.js';
import type { ReplyResult } from '../bridge/client.js';

const TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 60_000;
/** Hạn chung cho cả lần gửi có tệp (chữ và mọi tệp): quá hạn thì dừng, báo gửi một phần nếu đã có phần tới khách. */
export const TOTAL_UPLOAD_MS = 90_000;

export interface MetaCredential {
  token: string;
  /** Page Facebook dùng để gửi (với Instagram là page gắn với tài khoản) */
  facebookPageId: string;
  /** Cài đặt gian "image_group_send": 'group' = gửi nhóm ảnh; thiếu hoặc giá trị khác = gửi từng ảnh (mặc định của danh mục cài đặt) */
  imageGroupSend?: string | null;
}

export interface MetaReplyRequest {
  platform: string;
  account: string;
  /** m:<PSID/IGSID> hoặc c:<id bình luận cấp 1> */
  conversationExternalId: string;
  text: string;
  /** Ảnh, tệp gửi kèm (chỉ Messenger của Facebook), sau tin chữ. Mỗi tệp một lời gọi Send API; từ 2 ảnh liền nhau trở lên và gian bật "gửi nhóm ảnh" thì gộp một tin. */
  files?: MetaFile[];
  /** Loại tin của Send API: RESPONSE (trả lời khách, mặc định) hoặc UPDATE (tin chủ động trong 24 giờ, như gửi hàng loạt) */
  messagingType?: 'RESPONSE' | 'UPDATE';
  /** Nhân viên trả lời ngoài 24 giờ: gửi MESSAGE_TAG + HUMAN_AGENT (chỉ tin nhắn Messenger/Instagram; thay messagingType) */
  humanAgent?: boolean;
  /** Tin mẫu (thẻ hoá đơn, thẻ sản phẩm): `payload` của attachment template, gửi thay tin chữ; hoá đơn chỉ Facebook, generic cả Instagram */
  template?: Record<string, unknown>;
  /** Nhãn dán của Messenger (mã trong kho nhãn dán của Meta): gửi thay tin chữ, chỉ Messenger của Facebook */
  stickerId?: string;
}

export interface MetaFile {
  kind: 'image' | 'file';
  name: string;
  mime: string;
  size: number;
  /** Mở luồng đọc tệp (mỗi lần gọi một luồng mới): tệp không bao giờ nằm trọn trong bộ nhớ khi gửi */
  stream: () => Readable;
}

/** Thân multipart dựng thủ công và phát theo luồng: đầu, nội dung tệp, đuôi. Có Content-Length nên Meta không phải nhận kiểu chunked. */
export function multipartUpload(fields: Record<string, string>, f: MetaFile, fileField = 'filedata'): { body: ReadableStream; headers: Record<string, string> } {
  const boundary = `botcs${randomUUID().replace(/-/g, '')}`;
  const clean = (v: string): string => v.replace(/[\r\n"]/g, '_');
  let head = '';
  for (const [k, v] of Object.entries(fields)) head += `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
  head += `--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${clean(f.name)}"\r\nContent-Type: ${clean(f.mime)}\r\n\r\n`;
  const headBuf = Buffer.from(head);
  const tailBuf = Buffer.from(`\r\n--${boundary}--\r\n`);
  async function* parts(): AsyncGenerator<Buffer> {
    yield headBuf;
    for await (const chunk of f.stream()) yield chunk as Buffer;
    yield tailBuf;
  }
  return {
    body: Readable.toWeb(Readable.from(parts())) as ReadableStream,
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': String(headBuf.length + f.size + tailBuf.length) },
  };
}

export interface MetaSendDeps {
  credentialFor: (account: string) => Promise<MetaCredential | null>;
  fetchFn?: typeof fetch;
  /** Hạn chung cho cả lần gửi có tệp (mặc định 90 giây); chỉ test đổi */
  totalTimeoutMs?: number;
}

/**
 * Token của gian: lấy đúng dòng token thuộc app mà gian đang dùng (pages.meta_app_id, null = app cũ). Chưa có gian thì lấy token app cũ.
 * Mọi lời gọi bằng token này (gửi tin, nhắn riêng, hồ sơ khách, ảnh) tự đi qua app đã cấp token.
 */
export async function credentialFor(account: string): Promise<MetaCredential | null> {
  const r = await one<{ token_enc: string; fb: string | null; grp: string | null }>(
    `SELECT token_enc, info->>'facebook_page_id' AS fb,
            (SELECT ps.value #>> '{}' FROM page_settings ps JOIN pages p ON p.id = ps.page_id WHERE p.external_id=$1 AND ps.key='image_group_send' LIMIT 1) AS grp
     FROM channel_credentials
     WHERE kind='meta' AND account_id=$1 AND meta_app_id IS NOT DISTINCT FROM (SELECT p.meta_app_id FROM pages p WHERE p.external_id=$1)`,
    [account],
  );
  return r ? { token: decrypt(r.token_enc), facebookPageId: r.fb ?? account, imageGroupSend: r.grp } : null;
}

/** Meta cho tối đa 30 ảnh trong một tin (mảng message.attachments). */
export const MAX_IMAGES_PER_MESSAGE = 30;

/** Mã lỗi Graph → lỗi gọn cho hộp thư. Mã: https://developers.facebook.com/docs/graph-api/guides/error-handling */
export function classifyGraphError(status: number, code: number | undefined, subcode: number | undefined): { error: string; retryable: boolean; unknownOutcome: boolean } {
  const r = (error: string, retryable = false, unknownOutcome = false) => ({ error, retryable, unknownOutcome });
  if (code === 190 || code === 102) return r('meta_token_invalid');
  if (code === 10 && (subcode === 2018278 || subcode === 2534022)) return r('meta_outside_window');
  if (code === 551 || subcode === 2018108 || subcode === 2534014) return r('meta_user_unavailable');
  // Page bật Định tuyến cuộc trò chuyện và app khác đang giữ hội thoại: chắc chắn chưa gửi
  if (code === 100 && subcode === 2534037) return r('meta_not_thread_owner');
  // Meta báo giới hạn tốc độ: chắc chắn chưa gửi, thử lại được
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80006) return r('meta_rate_limit', true);
  // Lỗi tạm thời / 5xx: Meta có khi vẫn đã gửi → không gửi lại
  if (code === 1 || code === 2 || status >= 500) return r('meta_temporary', false, true);
  if (code === 10 || code === 200 || (code !== undefined && code >= 200 && code < 300)) return r('meta_permission');
  return r(`meta_${code ?? `http_${status}`}`);
}

/** Lỗi mạng xảy ra trước khi gửi được yêu cầu (không phân giải tên miền, bị từ chối kết nối, hết giờ chờ kết nối). */
const PRE_SEND_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT', 'EHOSTUNREACH', 'ENETUNREACH']);
export function isPreSendError(e: unknown): boolean {
  const cause = (e as { cause?: { code?: unknown } } | null)?.cause;
  return typeof cause?.code === 'string' && PRE_SEND_CODES.has(cause.code);
}

/** Instagram giới hạn 1000 ký tự mỗi tin; Messenger 2000. */
const MAX_TEXT: Record<string, number> = { instagram: 1000, facebook: 2000 };

export async function metaReply(r: MetaReplyRequest, deps: MetaSendDeps): Promise<ReplyResult> {
  const fail = (error: string, retryable = false, unknownOutcome = false): Extract<ReplyResult, { ok: false }> => ({ ok: false, error, retryable, unknownOutcome });
  const [kind, target] = [r.conversationExternalId.slice(0, 2), r.conversationExternalId.slice(2)];
  if (!target || (kind !== 'm:' && kind !== 'c:')) return fail('meta_bad_conversation');
  const files = r.files ?? [];
  // Gửi tệp qua tải lên trực tiếp của Send API: chỉ Messenger. Instagram và bình luận không nhận tệp theo cách này
  if (files.length && (kind !== 'm:' || r.platform !== 'facebook')) return fail('attachments_not_supported');
  // Tin mẫu: Messenger (Facebook) nhận mọi mẫu; Instagram chỉ mẫu generic (thẻ sản phẩm), hoá đơn (receipt) chỉ có ở Facebook
  if (r.template) {
    const generic = r.template.template_type === 'generic';
    if (kind !== 'm:' || files.length || !(r.platform === 'facebook' || (r.platform === 'instagram' && generic))) return fail('channel_not_supported');
  }
  // Nhãn dán: chỉ Messenger của Facebook (Instagram chỉ nhận hình tim), đi một mình, mã toàn chữ số
  if (r.stickerId !== undefined && (kind !== 'm:' || r.platform !== 'facebook' || files.length || r.template || !/^\d{5,20}$/.test(r.stickerId))) return fail('channel_not_supported');
  if (!r.template && r.text.length > (MAX_TEXT[r.platform] ?? 2000)) return fail('meta_too_long');
  let cred: MetaCredential | null;
  try {
    cred = await deps.credentialFor(r.account);
  } catch {
    // Lỗi DB hoặc giải mã token: chưa gửi gì, thử lại được
    return fail('meta_internal', true);
  }
  if (!cred) return fail('meta_not_connected');

  const base = `https://graph.facebook.com/${env().META_GRAPH_VERSION}`;
  const deadline = AbortSignal.timeout(deps.totalTimeoutMs ?? (files.length ? TOTAL_UPLOAD_MS : TIMEOUT_MS));
  /** Một lời gọi Graph: trả thân JSON đã đọc, hoặc lỗi đã phân loại */
  const call = async (url: string, req: { body: BodyInit | ReadableStream; headers?: Record<string, string> }, isUpload: boolean): Promise<{ ok: true; body: Record<string, unknown> } | Extract<ReplyResult, { ok: false }>> => {
    let res: Response;
    try {
      res = await (deps.fetchFn ?? fetch)(url, {
        method: 'POST',
        headers: { ...req.headers, Authorization: `Bearer ${cred.token}` },
        body: req.body as BodyInit,
        // Thân luồng cần duplex; không có trong kiểu RequestInit của DOM
        ...(isUpload ? { duplex: 'half' } : {}),
        signal: AbortSignal.any([deadline, AbortSignal.timeout(isUpload ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS)]),
        redirect: 'error',
      } as RequestInit);
    } catch (e) {
      // Chỉ thử lại khi chắc yêu cầu chưa đi; đứt giữa chừng hoặc quá thời gian chờ thì có thể Meta đã gửi
      return isPreSendError(e) ? (fail('network', true)) : (fail('outcome_unknown', false, true));
    }
    const parsed = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    // 200 mà không đọc được thân: Meta đã nhận, không rõ kết quả
    if (res.ok && !parsed) return fail('outcome_unknown', false, true);
    const err = parsed?.error as { code?: number; error_subcode?: number } | undefined;
    if (!res.ok || err || !parsed) {
      const c = classifyGraphError(res.status, err?.code, err?.error_subcode);
      return fail(c.error === 'meta_100' && isUpload ? 'meta_attachment_rejected' : r.humanAgent ? humanAgentError(c.error) : c.error, c.retryable, c.unknownOutcome);
    }
    return { ok: true, body: parsed };
  };
  const post = async (url: string, req: { body: BodyInit | ReadableStream; headers?: Record<string, string> }, isUpload: boolean): Promise<ReplyResult> => {
    const r2 = await call(url, req, isUpload);
    if (!r2.ok) return r2;
    // Không có id: để trống, tin dội về sẽ ghép theo nội dung với dòng đang gửi
    return { ok: true, messageId: typeof r2.body.message_id === 'string' ? r2.body.message_id : typeof r2.body.id === 'string' ? r2.body.id : '' };
  };
  const json = (body: unknown) => ({ body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });

  if (kind === 'c:') {
    // Trả lời vào bình luận cấp 1 của luồng (Instagram chỉ cho trả lời bình luận cấp 1)
    return post(`${base}/${encodeURIComponent(target)}/${r.platform === 'instagram' ? 'replies' : 'comments'}`, json({ message: r.text }), false);
  }
  // Instagram cũng gửi qua page Facebook gắn với tài khoản (đăng nhập bằng Facebook)
  const url = `${base}/${encodeURIComponent(cred.facebookPageId)}/messages`;
  const mt = r.humanAgent ? 'MESSAGE_TAG' : (r.messagingType ?? 'RESPONSE');
  const tag: Record<string, string> = r.humanAgent ? { tag: 'HUMAN_AGENT' } : {};
  const parts: (() => Promise<ReplyResult>)[] = [];
  // Mã nhãn dán là số nguyên lớn: ghép thẳng vào thân JSON (đã kiểm toàn chữ số) để không mất chữ số khi đổi sang kiểu số
  if (r.stickerId !== undefined) parts.push(() => post(url, { body: `{"recipient":{"id":${JSON.stringify(target)}},"messaging_type":"${mt}"${r.humanAgent ? ',"tag":"HUMAN_AGENT"' : ''},"message":{"sticker_id":${r.stickerId}}}`, headers: { 'Content-Type': 'application/json' } }, false));
  else if (r.template) parts.push(() => post(url, json({ recipient: { id: target }, messaging_type: mt, ...tag, message: { attachment: { type: 'template', payload: r.template } } }), false));
  else if (r.text || !files.length) parts.push(() => post(url, json({ recipient: { id: target }, messaging_type: mt, ...tag, message: { text: r.text } }), false));
  /**
   * Nhóm ảnh: tải từng ảnh lên lấy mã (Attachment Upload API), rồi một tin kèm mảng mã. Tải lên chưa tới khách nên lỗi ở đây
   * luôn được gửi lại từng ảnh. Lỗi ở lượt gửi nhóm chỉ gửi lại từng ảnh khi CHẮC tin nhóm chưa tới khách (Meta từ chối hẳn);
   * không rõ kết quả, giới hạn tốc độ hay app khác đang giữ hội thoại thì trả lỗi như thường, không gửi trùng.
   */
  const groupPart = (imgs: MetaFile[]) => {
    let ids: string[] | null = null;
    return async (): Promise<ReplyResult> => {
      if (!ids) {
        const got: string[] = [];
        for (const f of imgs) {
          const up = await call(`${base}/${encodeURIComponent(cred.facebookPageId)}/message_attachments`, multipartUpload({ message: JSON.stringify({ attachment: { type: 'image', payload: { is_reusable: true } } }) }, f), true);
          if (!up.ok || typeof up.body.attachment_id !== 'string' || !up.body.attachment_id) break;
          got.push(up.body.attachment_id);
        }
        if (got.length === imgs.length) ids = got;
      }
      if (ids) {
        const res = await post(url, json({ recipient: { id: target }, messaging_type: mt, ...tag, message: { attachments: ids.map((id) => ({ type: 'image', payload: { attachment_id: id } })) } }), false);
        if (res.ok || res.unknownOutcome || res.retryable || res.error === 'meta_not_thread_owner' || deadline.aborted) return res;
      }
      // Quay về gửi từng ảnh; đã có ảnh tới khách rồi mà ảnh sau lỗi thì báo gửi một phần
      const sentIds: string[] = [];
      for (const f of imgs) {
        const res = deadline.aborted ? fail('outcome_unknown', false, true) : await sendOne(f);
        if (!res.ok) return sentIds.length ? fail('partial_sent', false, true) : res;
        sentIds.push(res.messageId);
      }
      const extra = sentIds.slice(1).filter(Boolean);
      return { ok: true, messageId: sentIds[0] ?? '', ...(extra.length ? { extraIds: extra } : {}) };
    };
  };
  const sendOne = (f: MetaFile): Promise<ReplyResult> =>
    post(url, multipartUpload({ recipient: JSON.stringify({ id: target }), messaging_type: mt, ...tag, message: JSON.stringify({ attachment: { type: f.kind, payload: { is_reusable: false } } }) }, f), true);
  // Gửi nhóm ảnh: chỉ khi gian đã chọn "Gửi nhóm ảnh" và có từ 2 ảnh liền nhau; ảnh quá 30 chia thành nhiều tin
  const groupOn = cred.imageGroupSend === 'group';
  for (let i = 0; i < files.length; ) {
    let j = i;
    while (groupOn && files[j]?.kind === 'image' && j - i < MAX_IMAGES_PER_MESSAGE) j++;
    if (j - i >= 2) {
      parts.push(groupPart(files.slice(i, j)));
      i = j;
    } else {
      const f = files[i]!;
      parts.push(() => sendOne(f));
      i++;
    }
  }
  /**
   * App khác (vd. Sapo) đang giữ hội thoại thì Meta từ chối gửi. Xin giữ hội thoại về app này (page phải bật quyền
   * "Kiểm soát cuộc trò chuyện" cho app) rồi gửi lại đúng một lần; không lấy được thì trả lỗi như cũ.
   */
  const takeThreadControl = async (): Promise<boolean> => {
    try {
      const res = await (deps.fetchFn ?? fetch)(`${base}/${encodeURIComponent(cred.facebookPageId)}/take_thread_control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cred.token}` },
        body: JSON.stringify({ recipient: { id: target } }),
        signal: AbortSignal.any([deadline, AbortSignal.timeout(TIMEOUT_MS)]),
        redirect: 'error',
      });
      const j = (await res.json().catch(() => null)) as { success?: unknown } | null;
      return res.ok && j?.success === true;
    } catch {
      return false;
    }
  };
  let tookControl = false;
  const ids: string[] = [];
  for (const send of parts) {
    // Hết hạn chung giữa các phần: dừng, phần đã tới khách thì nhân viên kiểm
    let res = deadline.aborted ? fail('outcome_unknown', false, true) : await send();
    if (!res.ok && res.error === 'meta_not_thread_owner' && !tookControl) {
      tookControl = true;
      if (await takeThreadControl()) res = await send();
    }
    if (!res.ok) {
      // Đã gửi được một phần: không gửi lại cả tin (khách sẽ nhận trùng), nhân viên kiểm rồi gửi nốt phần thiếu
      return ids.length ? fail('partial_sent', false, true) : res;
    }
    ids.push(res.messageId, ...(res.extraIds ?? []));
  }
  const extra = ids.slice(1).filter(Boolean);
  return { ok: true, messageId: ids[0] ?? '', ...(extra.length ? { extraIds: extra } : {}) };
}

// Khách tra hồ sơ lỗi (khách chặn, thiếu quyền): không hỏi lại Meta trong 6 giờ, tránh làm chậm worker
const NAME_MISS_TTL_MS = 6 * 3_600_000;
const nameMisses = new Map<string, number>();

export interface MetaProfile {
  name: string | null;
  /** Địa chỉ ảnh đại diện (CDN Meta, có hạn); null khi khách không có ảnh hay app không được xem */
  avatarUrl: string | null;
}

/** Hồ sơ khách (Messenger: name, profile_pic; Instagram: name hoặc username, profile_pic). Lỗi hoặc rỗng thì null, không chặn xử lý tin. */
export async function metaProfile(platform: string, account: string, customerId: string, deps: MetaSendDeps): Promise<MetaProfile | null> {
  const key = `${account}:${customerId}`;
  const missAt = nameMisses.get(key);
  if (missAt && Date.now() - missAt < NAME_MISS_TTL_MS) return null;
  const profile = await lookupProfile(platform, account, customerId, deps);
  if (profile) nameMisses.delete(key);
  else {
    if (nameMisses.size > 5000) nameMisses.clear();
    nameMisses.set(key, Date.now());
  }
  return profile;
}

/** Tên hiển thị của khách. */
export async function metaProfileName(platform: string, account: string, customerId: string, deps: MetaSendDeps): Promise<string | null> {
  return (await metaProfile(platform, account, customerId, deps))?.name ?? null;
}

async function lookupProfile(platform: string, account: string, customerId: string, deps: MetaSendDeps): Promise<MetaProfile | null> {
  const cred = await deps.credentialFor(account).catch(() => null);
  if (!cred) return null;
  const fields = platform === 'instagram' ? 'name,username,profile_pic' : 'name,profile_pic';
  try {
    const res = await (deps.fetchFn ?? fetch)(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(customerId)}?fields=${fields}`, {
      headers: { Authorization: `Bearer ${cred.token}` },
      signal: AbortSignal.timeout(8_000),
      redirect: 'error',
    });
    if (res.ok) {
      const j = (await res.json()) as Record<string, unknown>;
      const name = typeof j.name === 'string' && j.name ? j.name : typeof j.username === 'string' && j.username ? j.username : null;
      const avatarUrl = allowedMediaUrl(j.profile_pic)?.toString() ?? null;
      if (name || avatarUrl) return { name: name ? name.slice(0, 120) : null, avatarUrl };
    }
  } catch {
    // thử cách dự phòng bên dưới
  }
  // Messenger: app chưa được Meta duyệt "Business Asset User Profile Access" thì hồ sơ khách báo lỗi 100/33.
  // Tên vẫn đọc được qua danh sách hội thoại của page (participants); ảnh thì không có đường nào khác (đo 03/12/2026).
  if (platform !== 'facebook') return null;
  const name = await participantName(account, customerId, cred.token, deps).catch(() => null);
  return name ? { name, avatarUrl: null } : null;
}

/** Tên khách trong hội thoại Messenger của page, lấy từ participants (cần pages_messaging, không cần quyền hồ sơ). */
async function participantName(pageId: string, psid: string, token: string, deps: MetaSendDeps): Promise<string | null> {
  const url = new URL(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(pageId)}/conversations`);
  url.search = new URLSearchParams({ platform: 'messenger', user_id: psid, fields: 'participants' }).toString();
  const res = await (deps.fetchFn ?? fetch)(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000), redirect: 'error' });
  if (!res.ok) return null;
  const j = (await res.json()) as { data?: { participants?: { data?: { id?: string; name?: string }[] } }[] };
  for (const c of j.data ?? []) {
    const hit = (c.participants?.data ?? []).find((x) => x.id === psid && typeof x.name === 'string' && x.name);
    if (hit?.name) return hit.name.slice(0, 120);
  }
  return null;
}
