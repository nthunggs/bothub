// Đổi tin WhatsApp (Baileys) thành sự kiện cầu nối cho botHub. Hàm thuần: không đụng mạng, đĩa hay log.
// - Chỉ tin 1-1. Nhóm, danh sách phát, trạng thái, kênh tin (newsletter) bỏ qua.
// - Tin của chính mình (gõ trên điện thoại hoặc thiết bị khác) = nhân viên; tin của người khác = khách.
// - Mã hội thoại: "m:<số điện thoại>" khi biết số; chỉ biết mã ẩn danh (LID) thì "m:<lid>@lid". Gửi đi bằng cùng mã đó.
import { extractMessageContent, isJidBroadcast, isJidGroup, isJidNewsletter, isJidStatusBroadcast } from 'baileys';
import type { WAMessage } from 'baileys';

export interface InboundEvent {
  source: 'whatsapp_qr';
  account: string;
  conversation_id: string;
  message_id: string;
  sender: 'customer' | 'shop_staff';
  text: string;
  /** Ảnh hoặc tệp khách gửi: nội dung không nằm ở botHub, cầu nối tải theo media_id lúc có người bấm */
  attachments: ({ type: 'image'; media_id: string } | { type: 'file' | 'video' | 'audio'; media_id: string; name: string; mime: string; size: number })[];
  created_at: number;
  meta: { customer_id: string | null; customer_name: string | null; backfill?: true };
  /** Địa chỉ ảnh đại diện của khách (link CDN WhatsApp có hạn), chỉ có khi vừa hỏi WhatsApp */
  customerAvatar?: string;
}

/** Tin cần nhớ tham chiếu ảnh hoặc tệp trước khi báo cho botHub */
export interface MappedMessage {
  event: InboundEvent;
  wantsImage: boolean;
  /** Có ảnh, tài liệu, video hoặc tin thoại để nhớ tham chiếu */
  wantsMedia: boolean;
}

const MAX_TEXT = 4000;
/** Tin đẩy tới theo thời gian thực (notify) còn nhận được tới mức này (bù lúc dịch vụ vừa khởi động lại); cũ hơn là lịch sử, bỏ */
export const MAX_AGE_NOTIFY_SEC = 3 * 24 * 3600;
/** Tin "append" (thường là tin mình gõ trên điện thoại được đồng bộ về, hoặc lịch sử): chỉ nhận tin của mình và rất mới */
export const MAX_AGE_APPEND_SEC = 10 * 60;

export const isPnJid = (jid: string | undefined): boolean => Boolean(jid && /^\d{5,20}(?::\d+)?@s\.whatsapp\.net$/.test(jid));
export const isLidJid = (jid: string | undefined): boolean => Boolean(jid && /^\d{5,25}(?::\d+)?@lid$/.test(jid));
const userPart = (jid: string): string => jid.split('@')[0]!.split(':')[0]!;

/** Mã hội thoại botHub từ JID của khách; null = không phải tin 1-1 hợp lệ. */
export function conversationIdOf(jid: string | undefined, pnJid: string | null): string | null {
  if (!jid) return null;
  if (isPnJid(jid)) return `m:${userPart(jid)}`;
  if (isLidJid(jid)) return pnJid && isPnJid(pnJid) ? `m:${userPart(pnJid)}` : `m:${userPart(jid)}@lid`;
  return null;
}

const CONV_RE = /^m:(\d{5,20}|\d{5,25}@lid)$/;
/** JID để gửi tin từ mã hội thoại; null = mã không hợp lệ. */
export function jidOfConversation(conversationId: string): string | null {
  if (!CONV_RE.test(conversationId)) return null;
  const rest = conversationId.slice(2);
  return rest.endsWith('@lid') ? rest : `${rest}@s.whatsapp.net`;
}

export const num = (v: unknown): number => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return Number(v);
  // protobuf Long
  if (v && typeof v === 'object' && 'toNumber' in v && typeof (v as { toNumber: unknown }).toNumber === 'function') return (v as { toNumber: () => number }).toNumber();
  return Number.NaN;
};

interface MediaInfo {
  type: 'image' | 'file' | 'video' | 'audio';
  name: string;
  mime: string;
  size: number;
}

const MIME_EXTS: Record<string, string> = {
  'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr',
};
const safeMime = (m: string | null | undefined): string => {
  const v = (m ?? '').split(';')[0]!.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9.+-]{0,60}\/[a-z0-9][a-z0-9.+-]{0,80}$/.test(v) ? v : 'application/octet-stream';
};
// eslint-disable-next-line no-control-regex
const cleanName = (raw: string | null | undefined): string => ((raw ?? '').split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff"<>|:*?\\/]/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 120);

/** Chữ hiển thị và tệp đi kèm (ảnh, tài liệu, video, tin thoại); null = không phải lời nhắn (thả cảm xúc, thông báo hệ thống, thu hồi). */
export function describeContent(message: WAMessage['message']): { text: string; image: boolean; media: MediaInfo | null } | null {
  const c = extractMessageContent(message);
  if (!c) return null;
  if (c.conversation) return { text: c.conversation, image: false, media: null };
  if (c.extendedTextMessage) return { text: c.extendedTextMessage.text ?? '', image: false, media: null };
  if (c.imageMessage) return { text: c.imageMessage.caption ?? '', image: true, media: { type: 'image', name: '', mime: 'image/jpeg', size: 0 } };
  if (c.videoMessage) {
    const v = c.videoMessage;
    const mime = safeMime(v.mimetype ?? 'video/mp4');
    return { text: v.caption ? `[Video] ${v.caption}` : '[Video]', image: false, media: { type: 'video', name: `Video.${MIME_EXTS[mime] ?? 'mp4'}`, mime, size: asSize(v.fileLength) } };
  }
  if (c.audioMessage) {
    const a = c.audioMessage;
    const mime = safeMime(a.mimetype ?? 'audio/ogg');
    return { text: '[Tin nhắn thoại]', image: false, media: { type: 'audio', name: `Tin nhắn thoại.${MIME_EXTS[mime] ?? 'ogg'}`, mime, size: asSize(a.fileLength) } };
  }
  if (c.documentMessage) {
    const d = c.documentMessage;
    const name = cleanName(d.fileName);
    return { text: d.caption ?? `[Tệp${name ? `: ${name}` : ''}]`, image: false, media: { type: 'file', name: name || 'Tệp', mime: safeMime(d.mimetype), size: asSize(d.fileLength) } };
  }
  if (c.stickerMessage) return { text: '[Nhãn dán]', image: false, media: null };
  if (c.locationMessage) return { text: '[Vị trí]', image: false, media: null };
  if (c.contactMessage || c.contactsArrayMessage) return { text: '[Danh thiếp]', image: false, media: null };
  return null;
}

const asSize = (v: unknown): number => {
  const n = num(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

export interface MapOptions {
  account: string;
  /** upsert.type của Baileys */
  /** 'history': tin lịch sử kéo theo yêu cầu (không giới hạn tuổi, cả hai chiều), gắn meta.backfill */
  upsertType: 'notify' | 'append' | 'history';
  nowSec: number;
  /** Số điện thoại (JID) của một mã ẩn danh, nếu đã biết */
  pnOf: (lid: string) => Promise<string | null>;
}

/** null = bỏ qua tin này (nhóm, cảm xúc, quá cũ, thiếu mã…). */
export async function mapMessage(msg: WAMessage, o: MapOptions): Promise<MappedMessage | null> {
  const key = msg.key;
  const jid = key.remoteJid ?? undefined;
  const id = key.id;
  if (!jid || !id || !msg.message) return null;
  if (isJidGroup(jid) || isJidBroadcast(jid) || isJidStatusBroadcast(jid) || isJidNewsletter(jid)) return null;
  const fromMe = key.fromMe === true;
  const ts = num(msg.messageTimestamp);
  const created = Number.isFinite(ts) && ts > 0 ? ts : o.nowSec;
  const age = o.nowSec - created;
  if (o.upsertType === 'append' ? !fromMe || age > MAX_AGE_APPEND_SEC : o.upsertType === 'notify' && age > MAX_AGE_NOTIFY_SEC) return null;

  const body = describeContent(msg.message);
  if (!body) return null;
  if (!body.text && !body.image) return null;

  let pnJid: string | null = null;
  if (isLidJid(jid)) {
    pnJid = isPnJid(key.remoteJidAlt ?? undefined) ? key.remoteJidAlt! : await o.pnOf(jid).catch(() => null);
  }
  const conversationId = conversationIdOf(jid, pnJid);
  if (!conversationId) return null;
  const customerId = conversationId.startsWith('m:') && !conversationId.endsWith('@lid') ? conversationId.slice(2) : null;
  const name = !fromMe && typeof msg.pushName === 'string' && msg.pushName.trim() ? msg.pushName.trim().slice(0, 120) : null;

  return {
    wantsImage: body.image,
    wantsMedia: body.media !== null,
    event: {
      source: 'whatsapp_qr',
      account: o.account,
      conversation_id: conversationId,
      message_id: id,
      sender: fromMe ? 'shop_staff' : 'customer',
      text: body.text.slice(0, MAX_TEXT),
      attachments: !body.media ? [] : body.media.type === 'image' ? [{ type: 'image', media_id: id }] : [{ type: body.media.type, media_id: id, name: body.media.name, mime: body.media.mime, size: body.media.size }],
      created_at: created,
      meta: { customer_id: customerId, customer_name: name, ...(o.upsertType === 'history' ? { backfill: true as const } : {}) },
    },
  };
}
