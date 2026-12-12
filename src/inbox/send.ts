// Gửi tin ra kênh theo loại gian: Shopee, TikTok, Zalo qua cầu nối app riêng; Facebook, Instagram, WhatsApp thẳng qua Meta;
// đánh giá Google: đăng câu trả lời công khai qua Google Business Profile; Threads: đăng câu trả lời dưới câu của khách.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { bridgeReply, type ReplyResult } from '../channels/bridge/client.js';
import { credentialFor, metaReply, type MetaFile } from '../channels/meta/send.js';
import { whatsappReply } from '../channels/whatsapp/send.js';
import { googleReviewReply } from '../channels/google/reply.js';
import { threadsReply } from '../channels/threads/actions.js';
import { THREADS_TEXT_MAX } from '../channels/threads/api.js';
import { env } from '../config.js';
import { one } from '../db/index.js';
import { signedFileUrl, storedFullPath, type OutgoingFile } from './attachments.js';
import { HUMAN_AGENT_OUTSIDE_NOTE } from './human-agent.js';
import { WHATSAPP_OUTSIDE_WINDOW_NOTE, whatsappWindowOpen } from './reply-window.js';
import type { BridgeSource } from './types.js';

export interface SendRequest {
  channel: string;
  platform: string;
  account: string;
  conversationExternalId: string;
  replyToMessageId: string | null;
  text: string;
  idempotencyKey: string;
  sentBy: 'bot' | 'staff';
  /** Ảnh, tệp nhân viên gửi kèm (đã lưu trên máy chủ) */
  attachments?: OutgoingFile[];
  /** Messenger/Instagram: loại tin của Send API (mặc định RESPONSE; gửi hàng loạt dùng UPDATE). Kênh khác bỏ qua. */
  messagingType?: 'RESPONSE' | 'UPDATE';
  /** Messenger/Instagram: nhân viên tự gõ trả lời ngoài 24 giờ, gửi kèm thẻ Human Agent (src/inbox/human-agent.ts); kênh khác bỏ qua */
  humanAgent?: boolean;
  /** Thẻ sản phẩm (chỉ gian Shopee, TikTok Seller qua cầu nối); kênh khác từ chối, không gửi chữ thay */
  productId?: string;
  /** Messenger, Instagram: tin mẫu (payload của template, vd thẻ hoá đơn, thẻ sản phẩm) gửi thay tin chữ; kênh khác từ chối */
  metaTemplate?: Record<string, unknown>;
  /** Nhãn dán trong kho của nền tảng (Messenger: mã của Meta; Zalo OA: mã của Zalo; Shopee: "<mã bộ>:<mã nhãn dán>") gửi thay tin chữ; kênh khác từ chối */
  stickerId?: string;
}

/** Nguồn cầu nối gửi được thẻ sản phẩm (phụ lục hợp đồng 03/12/2026 (6)). */
export const PRODUCT_CARD_SOURCES: BridgeSource[] = ['shopee', 'tiktok_shop'];
export const PRODUCT_ID_RE = /^[0-9]{1,30}$/;

export function bridgeSourceOf(channel: string, platform: string): BridgeSource | null {
  if (channel === 'shopee') return 'shopee';
  if (channel === 'tiktok') return platform === 'tiktok' ? 'tiktok_comment' : 'tiktok_shop';
  if (channel === 'zalo') return platform === 'zalo_personal' ? 'zalo_personal' : 'zalo_oa';
  if (channel === 'whatsapp_qr') return 'whatsapp_qr';
  return null;
}

/** TikTok chỉ nhận bình luận tối đa 150 ký tự (tính theo ký tự người đọc thấy, không theo đơn vị UTF-16). */
export const TIKTOK_COMMENT_MAX = 150;
export const REPLY_MAX = 2000;
/** Giới hạn ký tự một tin trả lời của nhân viên theo kênh của hội thoại. */
export function replyTextLimit(channel: string, platform: string): number {
  if (channel === 'threads') return THREADS_TEXT_MAX;
  return bridgeSourceOf(channel, platform) === 'tiktok_comment' ? TIKTOK_COMMENT_MAX : REPLY_MAX;
}

export async function sendToChannel(r: SendRequest): Promise<ReplyResult> {
  try {
    return await routeSend(r);
  } catch {
    // Lỗi lạ giữa chừng: không biết đã gửi chưa → không gửi lại, đánh dấu để nhân viên kiểm (dòng gửi không bị kẹt 'sending')
    return { ok: false, error: 'outcome_unknown', retryable: false, unknownOutcome: true };
  }
}

/**
 * Nguồn cầu nối đã nhận ảnh, tệp (phụ lục hợp đồng cầu nối 02/12/2026): liệt kê trong BRIDGE_ATTACHMENTS, cách nhau dấu phẩy
 * (vd. `shopee,zalo_oa`). Để trống = chưa nguồn nào nhận, hộp thư báo lỗi rõ thay vì gửi hỏng. Bật từng nguồn khi app sàn đã làm xong phần nhận.
 */
function bridgeAcceptsFiles(source: BridgeSource): boolean {
  // Cầu nối WhatsApp quét mã luôn nhận ảnh, tệp (nằm cùng compose, không cần bật riêng)
  if (source === 'whatsapp_qr') return true;
  return (process.env.BRIDGE_ATTACHMENTS ?? '').split(',').map((v) => v.trim()).includes(source);
}

export const ATTACHMENTS_REFUSED = 'Kênh này chưa nhận ảnh, tệp';

/**
 * Kênh của hội thoại có gửi được ảnh, tệp không; null = được. Kiểm trước khi nhận tay hội thoại hay ghi tin,
 * để nhân viên biết ngay mà không để lại dòng gửi hỏng.
 */
export function attachmentsRefusal(channel: string, platform: string, conversationExternalId: string): string | null {
  if (env().DEMO_MODE) return null;
  if (channel === 'meta') return (platform === 'facebook' || platform === 'whatsapp') && conversationExternalId.startsWith('m:') ? null : ATTACHMENTS_REFUSED;
  const source = bridgeSourceOf(channel, platform);
  return source && bridgeAcceptsFiles(source) ? null : ATTACHMENTS_REFUSED;
}

async function routeSend(r: SendRequest): Promise<ReplyResult> {
  // Bản demo: không gửi ra nền tảng nào, coi như đã gửi
  if (env().DEMO_MODE) return { ok: true, messageId: `demo-${r.idempotencyKey}` };
  const files = r.attachments ?? [];
  if (r.productId !== undefined) {
    const src = bridgeSourceOf(r.channel, r.platform);
    if (!src || !PRODUCT_CARD_SOURCES.includes(src) || !PRODUCT_ID_RE.test(r.productId) || files.length) return { ok: false, error: 'channel_not_supported', retryable: false, unknownOutcome: false };
  }
  if (r.metaTemplate && r.channel !== 'meta') return { ok: false, error: 'channel_not_supported', retryable: false, unknownOutcome: false };
  if (r.stickerId !== undefined && !(r.channel === 'meta' && r.platform === 'facebook') && !['zalo_oa', 'shopee'].includes(bridgeSourceOf(r.channel, r.platform) ?? '')) {
    return { ok: false, error: 'sticker_not_supported', retryable: false, unknownOutcome: false };
  }
  if (files.length && attachmentsRefusal(r.channel, r.platform, r.conversationExternalId)) return { ok: false, error: 'attachments_not_supported', retryable: false, unknownOutcome: false };
  if (r.channel === 'google') {
    if (r.productId !== undefined || r.stickerId !== undefined) return { ok: false, error: 'channel_not_supported', retryable: false, unknownOutcome: false };
    return googleReviewReply({ account: r.account, reviewId: r.conversationExternalId, text: r.text });
  }
  if (r.channel === 'threads') {
    if (r.productId !== undefined || r.stickerId !== undefined) return { ok: false, error: 'channel_not_supported', retryable: false, unknownOutcome: false };
    return threadsReply({ account: r.account, conversationExternalId: r.conversationExternalId, replyToMessageId: r.replyToMessageId, text: r.text });
  }
  if (r.channel === 'meta') {
    let loaded: MetaFile[];
    try {
      // Chỉ kiểm tệp còn đó; nội dung đọc theo luồng khi gửi, không nạp vào bộ nhớ
      loaded = await Promise.all(files.map(async (f) => {
        const full = storedFullPath(f.path);
        await stat(full);
        return { kind: f.kind, name: f.name, mime: f.mime, size: f.size, stream: () => createReadStream(full) };
      }));
    } catch {
      // Chưa gửi gì: tệp đã lưu không đọc được
      return { ok: false, error: 'attachment_missing', retryable: false, unknownOutcome: false };
    }
    if (r.platform === 'whatsapp') {
      // WhatsApp chỉ cho nhắn tự do trong 24 giờ từ tin khách cuối: kiểm trước khi gọi, khỏi chờ Meta từ chối
      let last: string | null;
      try {
        last = (await one<{ last: string | null }>(
          `SELECT c.last_customer_at AS last FROM conversations c JOIN pages p ON p.id = c.page_id
           WHERE p.channel_kind='meta' AND p.platform='whatsapp' AND p.external_id=$1 AND c.external_id=$2`,
          [r.account, r.conversationExternalId],
        ))?.last ?? null;
      } catch {
        return { ok: false, error: 'meta_internal', retryable: true, unknownOutcome: false };
      }
      if (!whatsappWindowOpen(last)) return { ok: false, error: 'whatsapp_outside_window', retryable: false, unknownOutcome: false };
      return whatsappReply({ account: r.account, conversationExternalId: r.conversationExternalId, text: r.text, files: loaded }, { credentialFor });
    }
    return metaReply({ platform: r.platform, account: r.account, conversationExternalId: r.conversationExternalId, text: r.text, files: loaded, messagingType: r.messagingType, ...(r.humanAgent ? { humanAgent: true } : {}), ...(r.metaTemplate ? { template: r.metaTemplate } : {}), ...(r.stickerId !== undefined ? { stickerId: r.stickerId } : {}) }, { credentialFor });
  }
  const source = bridgeSourceOf(r.channel, r.platform);
  if (!source) return { ok: false, error: 'channel_not_supported', retryable: false, unknownOutcome: false };
  return bridgeReply({
    source, account: r.account, conversationId: r.conversationExternalId, replyToMessageId: r.replyToMessageId, text: r.text, idempotencyKey: r.idempotencyKey, sentBy: r.sentBy,
    attachments: files.map((f) => ({ type: f.kind, name: f.name, mime: f.mime, size: f.size, sha256: f.sha256, url: signedFileUrl(f.id) })),
    ...(r.productId ? { productId: r.productId } : {}),
    ...(r.stickerId !== undefined ? { stickerId: r.stickerId } : {}),
  });
}

/** Lý do ngắn cho nhân viên khi app nguồn từ chối gửi. */
export function sendErrorNote(error: string): string {
  const map: Record<string, string> = {
    platform_policy: 'sàn chặn nội dung (số điện thoại, link ngoài sàn…)',
    text_too_long: 'tin dài quá giới hạn của kênh (bình luận TikTok tối đa 150 ký tự), rút gọn rồi gửi lại',
    account_not_enabled: 'gian này chưa bật cầu nối ở app sàn',
    bridge_not_configured: 'chưa cấu hình cầu nối với app sàn',
    bridge_disabled: 'cầu nối ở app sàn đang tắt',
    unauthorized: 'khoá cầu nối không khớp',
    channel_not_supported: 'kênh này chưa gửi được từ hộp thư',
    attachments_not_supported: 'kênh này chưa nhận ảnh, tệp',
    attachment_missing: 'máy chủ không đọc được tệp đã lưu, chọn lại tệp rồi gửi',
    attachment_too_large: 'ảnh hoặc tệp quá cỡ kênh này cho phép (Zalo OA: ảnh 1 MB, tệp 5 MB)',
    attachment_type_unsupported: 'kênh này không nhận loại ảnh, tệp này (Shopee, TikTok Shop: chỉ ảnh; Zalo OA: ảnh jpg, png; tệp PDF, DOC, DOCX, CSV)',
    attachment_rejected: 'sàn không nhận ảnh này (Shopee chỉ nhận ảnh jpg, png), đổi sang jpg hoặc png rồi gửi lại',
    attachment_invalid: 'app sàn không tải được đúng tệp từ botHub, gửi lại',
    partial_sent: 'mới gửi được một phần (chữ hoặc vài tệp), kiểm trên Facebook rồi gửi nốt phần còn thiếu',
    meta_attachment_rejected: 'Meta không nhận tệp này (định dạng hoặc dung lượng), thử tệp khác',
    outcome_unknown: 'không rõ khách đã nhận chưa, kiểm trên sàn',
    whatsapp_outside_window: WHATSAPP_OUTSIDE_WINDOW_NOTE,
    meta_outside_window: 'quá 24 giờ từ tin cuối của khách, Meta không cho nhắn tiếp; gọi hoặc chờ khách nhắn lại',
    meta_outside_human_window: HUMAN_AGENT_OUTSIDE_NOTE,
    meta_human_agent_denied: 'Meta chưa cho app gửi bằng thẻ Human Agent (app chưa được duyệt quyền này), tin quá 24 giờ chưa gửi được; gọi hoặc chờ khách nhắn lại',
    meta_user_unavailable: 'khách đã chặn page hoặc không nhận tin',
    meta_token_invalid: 'quyền của page trên Meta đã hết hạn, Quản trị bấm "Nối Facebook/Instagram" lại',
    meta_permission: 'app Meta chưa có quyền gửi tin này (chờ Meta duyệt quyền)',
    meta_not_connected: 'page chưa nối với app Meta',
    meta_rate_limit: 'Meta đang giới hạn số lần gửi, thử lại sau ít phút',
    meta_temporary: 'Meta báo lỗi tạm thời, không rõ khách đã nhận chưa; kiểm trên Facebook/Instagram',
    meta_too_long: 'tin quá dài cho kênh này (Instagram tối đa 1000 ký tự), chia nhỏ rồi gửi',
    meta_internal: 'máy chủ bot lỗi khi đọc quyền page, thử lại sau',
    staff_only: 'nick Zalo cá nhân chỉ gửi tin do nhân viên bấm, bot không gửi được',
    whatsapp_not_connected: 'số WhatsApp quét mã đang mất kết nối (đang tự nối lại) hoặc cần quét mã lại ở Kết nối › WhatsApp, thử lại sau ít phút',
    daily_limit_reached: 'nick đã gửi đủ hạn mức trong ngày (Zalo cá nhân 200 tin, WhatsApp quét mã 400 tin), gửi tiếp từ ngày mai hoặc nhắn trên điện thoại',
    rate_limited: 'gửi nhanh quá, đợi vài giây rồi bấm gửi lại',
    product_card_not_supported: 'app nguồn chưa hỗ trợ gửi thẻ, dùng Chèn link',
    sticker_not_supported: 'hội thoại này chưa gửi được nhãn dán (khách chưa quan tâm OA hoặc kênh chưa hỗ trợ)',
    google_empty: 'câu trả lời đang trống',
    google_not_connected: 'gian Google chưa có quyền, Quản trị bấm "Nối Google Business" lại',
    google_auth: 'quyền Google đã hết hạn, Quản trị bấm "Nối Google Business" lại',
    google_permission: 'tài khoản Google đã nối không có quyền trả lời đánh giá của địa điểm này',
    // Google trả 404 cả khi đánh giá vừa đăng chưa cho trả lời (đo 09/12/2026: đánh giá 1 giờ tuổi bị 404, vài giờ sau đọc lại vẫn còn), không chỉ khi khách xoá
    google_not_found: 'Google chưa nhận câu trả lời cho đánh giá này: đánh giá vừa đăng có thể chưa trả lời được ngay, hoặc khách đã xoá. Gửi lại sau ít phút',
    google_rate_limit: 'Google đang giới hạn số lần gọi, thử lại sau ít phút',
    google_invalid: 'Google không nhận câu trả lời này (quá dài hoặc nội dung bị chặn)',
    google_unreachable: 'chưa gọi được Google, câu trả lời chưa đăng; thử gửi lại sau ít phút',
    google_not_configured: 'máy chủ chưa cấu hình đăng nhập Google, Quản trị cài OAuth client trước',
    threads_not_connected: 'gian Threads chưa có quyền, Quản trị bấm "Nối tài khoản Threads" lại',
    threads_auth: 'quyền Threads đã hết hạn, Quản trị bấm "Nối tài khoản Threads" lại',
    threads_permission: 'app Threads chưa có quyền trả lời (tài khoản chưa là người thử của app, hoặc Meta chưa duyệt quyền)',
    threads_rate_limit: 'Threads đang giới hạn số lần gọi, thử lại sau ít phút',
    threads_not_found: 'Threads không còn câu này (khách đã xoá)',
    threads_invalid: 'Threads không nhận câu trả lời này',
    threads_too_long: 'Threads cho tối đa 500 ký tự mỗi câu trả lời, rút gọn rồi gửi lại',
    threads_unreachable: 'chưa gọi được Threads, câu trả lời chưa đăng; thử gửi lại sau ít phút',
    threads_temporary: 'Threads báo lỗi tạm thời, không rõ đã đăng chưa; kiểm trên Threads trước khi gửi lại',
    google_temporary: 'Google báo lỗi tạm thời, không rõ đã đăng chưa; kiểm trên Google (gửi lại chỉ thay câu trả lời, không đăng thêm câu)',
  };
  // Mã http_<số> là app sàn trả lỗi cho chính lệnh gửi (chưa có gì tới khách): nói rõ thay vì hiện mã trần
  if (/^http_4\d\d$/.test(error)) return 'app sàn không nhận lệnh gửi này, chưa có gì tới khách; thử lại, vẫn lỗi thì báo quản trị';
  if (/^http_5\d\d$/.test(error)) return 'app sàn đang lỗi, không rõ khách đã nhận chưa; kiểm trên sàn trước khi gửi lại';
  return map[error] ?? `gửi lỗi: ${error}`;
}
