// Đọc webhook WhatsApp Business (object whatsapp_business_account) thành tin chuẩn của hộp thư, trạng thái gửi và tên khách.
// Gian xác định theo phone_number_id (pages.external_id); khách là wa_id, hội thoại m:<wa_id> như Messenger.
// Chế độ dùng song song (coexistence): smb_message_echoes là tin nhân viên gõ trên app điện thoại,
// history và smb_app_state_sync là dữ liệu cũ đồng bộ về, chỉ lưu, không kích bot.
import { adMessageMeta, cleanAd } from '../../inbox/ad-ref.js';
import type { AdRef, Attachment, InboundMessage } from '../../inbox/types.js';

export const WHATSAPP_OBJECT = 'whatsapp_business_account';

export interface WhatsappStatus {
  /** phone_number_id của gian */
  account: string;
  /** Mã tin đã lưu khi gửi (wamid) */
  messageId: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  errorCode?: number;
}

export interface WhatsappContactName {
  account: string;
  waId: string;
  name: string;
}

/** Sự kiện account_update của tài khoản WhatsApp (WABA): PARTNER_REMOVED là chủ số gỡ "Business Platform" trên app điện thoại hoặc hệ thống ngắt. */
export interface WhatsappAccountUpdate {
  wabaId: string;
  /** Tên sự kiện (PARTNER_REMOVED, PARTNER_ADDED, ...), viết hoa */
  event: string;
  /** Chỉ có với PARTNER_REMOVED: lý do Meta báo (ACCOUNT_DISCONNECTED, PRIMARY_INACTIVITY, ...) */
  reason?: string;
  /** USER hoặc SYSTEM, chỉ có với PARTNER_REMOVED */
  initiatedBy?: string;
}

export interface WhatsappParsed {
  messages: InboundMessage[];
  statuses: WhatsappStatus[];
  contacts: WhatsappContactName[];
  accountUpdates: WhatsappAccountUpdate[];
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const digits = (v: unknown): string | null => {
  const s = str(v)?.replace(/\D/g, '') ?? '';
  return s.length >= 5 && s.length <= 20 ? s : null;
};

/** Giờ WhatsApp là số giây (chuỗi); lạ thì dùng giờ nhận. */
function toIso(v: unknown): string {
  const n = Number(str(v));
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString();
}

const SKIPPED_TYPES = new Set(['reaction', 'system', 'request_welcome']);

/** Chữ hiển thị và tệp của một tin; null = loại tin không phải lời nhắn (thả cảm xúc, thông báo hệ thống). */
function describeMessage(m: Json): { text: string; attachments: Attachment[] } | null {
  const type = str(m.type);
  if (!type || SKIPPED_TYPES.has(type)) return null;
  const media = (k: string) => obj(m[k]);
  switch (type) {
    case 'text':
      return { text: str(media('text')?.body) ?? '', attachments: [] };
    case 'image':
    case 'sticker': {
      const x = media(type);
      const id = str(x?.id);
      // Nhãn dán là ảnh webp: hiện như ảnh
      return { text: type === 'image' ? (str(x?.caption) ?? '') : '', attachments: [{ type: 'image', ...(id ? { mediaId: id } : {}) }] };
    }
    case 'document': {
      const x = media('document');
      const id = str(x?.id);
      const name = str(x?.filename);
      return { text: str(x?.caption) ?? `[Tệp${name ? `: ${name}` : ''}]`, attachments: [{ type: 'file', ...(id ? { mediaId: id } : {}), ...(name ? { name } : {}) }] };
    }
    case 'audio': {
      const id = str(media('audio')?.id);
      return { text: '[Tin nhắn thoại]', attachments: [{ type: 'audio', ...(id ? { mediaId: id } : {}) }] };
    }
    case 'video': {
      const x = media('video');
      const id = str(x?.id);
      return { text: str(x?.caption) ?? '[Video]', attachments: [{ type: 'video', ...(id ? { mediaId: id } : {}) }] };
    }
    case 'location': {
      const x = media('location');
      const where = [str(x?.name), str(x?.address)].filter(Boolean).join(', ');
      const lat = str(x?.latitude);
      const lng = str(x?.longitude);
      return { text: `[Vị trí]${where ? ` ${where}` : ''}${lat && lng ? ` (${lat}, ${lng})` : ''}`, attachments: [] };
    }
    case 'contacts': {
      const names = arr(m.contacts).map((c) => str(obj(obj(c)?.name)?.formatted_name)).filter(Boolean);
      return { text: `[Danh thiếp${names.length ? `: ${names.join(', ')}` : ''}]`, attachments: [] };
    }
    case 'button':
      return { text: str(media('button')?.text) ?? '[Khách bấm nút]', attachments: [] };
    case 'interactive': {
      const x = media('interactive');
      const reply = obj(x?.button_reply) ?? obj(x?.list_reply);
      return { text: str(reply?.title) ?? '[Khách chọn mục trả lời nhanh]', attachments: [] };
    }
    case 'order':
      return { text: '[Khách gửi đơn hàng từ danh mục WhatsApp]', attachments: [] };
    default:
      // unsupported và loại mới: nói rõ để nhân viên mở app điện thoại xem
      return { text: '[Tin WhatsApp loại chưa hỗ trợ, xem trên app điện thoại]', attachments: [] };
  }
}

/**
 * Referral của tin đầu từ quảng cáo Click-to-WhatsApp: source_type "ad" (quảng cáo) hoặc "post" (bài viết), source_id, headline, ảnh/video.
 * ctwa_clid là mã theo dõi chuyển đổi của Meta, không lưu.
 */
export function parseWhatsappReferral(r: unknown, at: string): AdRef | null {
  const ref = obj(r);
  const id = str(ref?.source_id);
  const kind = str(ref?.source_type);
  if (!ref || !id || (kind !== 'ad' && kind !== 'post')) return null;
  const photo = str(ref.image_url) ?? str(ref.thumbnail_url);
  return cleanAd({
    type: kind, id, platform: 'whatsapp', at, ...(str(ref.headline) ?? str(ref.body) ? { title: (str(ref.headline) ?? str(ref.body))! } : {}),
    ...(photo ? { photo } : {}), ...(str(ref.source_url) ? { url: str(ref.source_url)! } : {}),
  });
}

function toInbound(account: string, waId: string, name: string | null, m: Json, sender: 'customer' | 'staff', history: boolean): InboundMessage | null {
  const id = str(m.id);
  const d = describeMessage(m);
  if (!id || !d) return null;
  const at = toIso(m.timestamp);
  // Tin lịch sử đồng bộ về không được ghi đè nguồn mới hơn
  const ad = sender === 'customer' && !history ? parseWhatsappReferral(m.referral, at) : null;
  return {
    channel: 'meta', account, platform: 'whatsapp', source: 'inbox', conversationId: `m:${waId}`, messageId: id, sender,
    text: d.text.slice(0, 4000), attachments: d.attachments, customerId: sender === 'customer' ? waId : null,
    customerName: sender === 'customer' ? name : null, at, meta: ad ? adMessageMeta(ad) : {}, dedupeKey: `wa:${id}`, ...(history ? { history: true } : {}), ...(ad ? { ad } : {}),
  };
}

function parseValue(field: string | null, v: Json, entryId: string | null, out: WhatsappParsed): void {
  if (field === 'account_update') {
    const event = str(v.event)?.toUpperCase().slice(0, 60);
    const wabaId = digits(obj(v.waba_info)?.waba_id) ?? digits(entryId);
    if (!event || !wabaId) return;
    const info = obj(v.disconnection_info);
    const reason = str(info?.reason)?.slice(0, 60);
    const initiatedBy = str(info?.initiated_by)?.slice(0, 20);
    out.accountUpdates.push({ wabaId, event, ...(reason ? { reason } : {}), ...(initiatedBy ? { initiatedBy } : {}) });
    return;
  }

  const account = str(obj(v.metadata)?.phone_number_id);
  if (!account) return;

  if (field === 'messages') {
    const names = new Map<string, string>();
    for (const c of arr(v.contacts)) {
      const o = obj(c);
      const wa = digits(o?.wa_id);
      const name = str(obj(o?.profile)?.name);
      if (wa && name) names.set(wa, name.slice(0, 120));
    }
    for (const x of arr(v.messages)) {
      const m = obj(x);
      const wa = digits(m?.from);
      const msg = m && wa ? toInbound(account, wa, names.get(wa) ?? null, m, 'customer', false) : null;
      if (msg) out.messages.push(msg);
    }
    for (const x of arr(v.statuses)) {
      const s = obj(x);
      const id = str(s?.id);
      const status = str(s?.status);
      if (!s || !id || (status !== 'sent' && status !== 'delivered' && status !== 'read' && status !== 'failed')) continue;
      const raw = str(obj(arr(s.errors)[0])?.code);
      out.statuses.push({ account, messageId: id, status, ...(raw !== null && Number.isFinite(Number(raw)) ? { errorCode: Number(raw) } : {}) });
    }
    return;
  }

  if (field === 'smb_message_echoes') {
    for (const x of arr(v.message_echoes)) {
      const m = obj(x);
      const wa = digits(m?.to);
      const msg = m && wa ? toInbound(account, wa, null, m, 'staff', false) : null;
      if (msg) out.messages.push(msg);
    }
    return;
  }

  if (field === 'history') {
    for (const chunk of arr(v.history)) {
      for (const t of arr(obj(chunk)?.threads)) {
        const thread = obj(t);
        const wa = digits(thread?.id);
        if (!thread || !wa) continue;
        for (const x of arr(thread.messages)) {
          const m = obj(x);
          if (!m) continue;
          // Tin do chính số doanh nghiệp gửi (từ app điện thoại hoặc API) có from khác khách của luồng
          const msg = toInbound(account, wa, null, m, digits(m.from) === wa ? 'customer' : 'staff', true);
          if (msg) out.messages.push(msg);
        }
      }
    }
    return;
  }

  if (field === 'smb_app_state_sync') {
    for (const x of arr(v.state_sync)) {
      const s = obj(x);
      if (!s || str(s.type) !== 'contact' || str(s.action) === 'remove') continue;
      const c = obj(s.contact);
      const wa = digits(c?.phone_number);
      const name = str(c?.full_name) ?? str(c?.first_name);
      if (wa && name) out.contacts.push({ account, waId: wa, name: name.slice(0, 120) });
    }
  }
}

export function isWhatsappPayload(body: unknown): boolean {
  return str(obj(body)?.object) === WHATSAPP_OBJECT;
}

/** Đọc toàn bộ payload; dạng lạ trả rỗng, không ném lỗi. */
export function parseWhatsappWebhook(body: unknown): WhatsappParsed {
  const out: WhatsappParsed = { messages: [], statuses: [], contacts: [], accountUpdates: [] };
  if (!isWhatsappPayload(body)) return out;
  for (const e of arr(obj(body)?.entry)) {
    const entryId = str(obj(e)?.id);
    for (const c of arr(obj(e)?.changes)) {
      const ch = obj(c);
      const v = obj(ch?.value);
      if (v) parseValue(str(ch?.field), v, entryId, out);
    }
  }
  return out;
}
