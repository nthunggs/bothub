// Đọc sự kiện cầu nối (tts-agent, shopee-agent, zalo-agent) thành tin chuẩn. Dạng lạ thì bỏ, không ném lỗi.
import { allowedMediaUrl } from '../../inbox/media.js';
import type { BridgeSource, InboundMessage } from '../../inbox/types.js';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);

/** Bí danh tài khoản: tts-agent gửi "shop:<bí danh>" / "comment:<bí danh>"; zalo-agent gửi bí danh trần (oa_gymplaza, zalo_spl).
 * Bot lưu nguyên chuỗi làm external_id của gian. */
export const BRIDGE_CHANNEL: Record<BridgeSource, { channel: string; platform: InboundMessage['platform']; source: InboundMessage['source'] }> = {
  shopee: { channel: 'shopee', platform: 'shopee', source: 'inbox' },
  tiktok_shop: { channel: 'tiktok', platform: 'tiktok_shop', source: 'inbox' },
  tiktok_comment: { channel: 'tiktok', platform: 'tiktok', source: 'comment' },
  zalo_oa: { channel: 'zalo', platform: 'zalo_oa', source: 'inbox' },
  zalo_personal: { channel: 'zalo', platform: 'zalo_personal', source: 'inbox' },
  whatsapp_qr: { channel: 'whatsapp_qr', platform: 'whatsapp_qr', source: 'inbox' },
};

const QR_FILE_TYPES = new Set(['file', 'video', 'audio']);
const MEDIA_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const SENDER: Record<string, InboundMessage['sender']> = { customer: 'customer', shop_staff: 'staff', bot: 'bot' };

export function parseBridgeEvents(source: BridgeSource, body: unknown): InboundMessage[] {
  const events = obj(body)?.events;
  if (!Array.isArray(events)) return [];
  const cfg = BRIDGE_CHANNEL[source];
  const out: InboundMessage[] = [];
  for (const e of events.slice(0, 200)) {
    const o = obj(e);
    if (!o || o.source !== source) continue;
    const account = str(o.account);
    const conversationId = str(o.conversation_id);
    const messageId = str(o.message_id);
    const sender = SENDER[String(o.sender)];
    if (!account || !conversationId || !messageId || !sender) continue;
    const created = typeof o.created_at === 'number' ? o.created_at : Number(o.created_at);
    const meta = obj(o.meta) ?? {};
    // Ảnh tuỳ chọn: chỉ nhận https của CDN nền tảng trong danh sách cho phép; sai thì bỏ, không làm hỏng tin
    const customerAvatar = allowedMediaUrl(o.customerAvatar)?.toString();
    const accountLogo = allowedMediaUrl(o.accountLogo)?.toString();
    out.push({
      channel: cfg.channel, account, platform: cfg.platform, source: cfg.source, conversationId, messageId, sender,
      text: typeof o.text === 'string' ? o.text.slice(0, 4000) : '',
      attachments: (Array.isArray(o.attachments) ? o.attachments : []).slice(0, 10).flatMap((a) => {
        const x = obj(a);
        if (!x || typeof x.type !== 'string') return [];
        // WhatsApp quét mã: ảnh nằm ở kho tạm của cầu nối, tải theo mã (không có địa chỉ công khai)
        const mediaId = source === 'whatsapp_qr' && typeof x.media_id === 'string' && MEDIA_ID_RE.test(x.media_id) ? x.media_id : null;
        // Tệp khách gửi (tài liệu, video, tin thoại): chỉ nhận loại đã biết, tên và loại tệp chỉ để hiện (tải về luôn là tệp đính kèm)
        const isFile = !!mediaId && QR_FILE_TYPES.has(x.type);
        const name = isFile && typeof x.name === 'string' ? x.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120) : '';
        const mime = isFile && typeof x.mime === 'string' && /^[a-z0-9][a-z0-9.+-]{0,60}\/[a-z0-9][a-z0-9.+-]{0,80}$/.test(x.mime) ? x.mime : undefined;
        const size = isFile && typeof x.size === 'number' && Number.isFinite(x.size) && x.size > 0 ? Math.floor(x.size) : undefined;
        return [{ type: x.type, ...(typeof x.url === 'string' && x.url.startsWith('https://') ? { url: x.url } : {}), ...(mediaId ? { mediaId } : {}), ...(name ? { name } : {}), ...(mime ? { mime } : {}), ...(size ? { size } : {}) }];
      }),
      customerId: str(meta.buyer_id) ?? str(meta.customer_id) ?? null,
      customerName: str(meta.buyer_name) ?? str(meta.customer_name) ?? null,
      at: new Date(Number.isFinite(created) && created > 0 ? (created > 1e12 ? created : created * 1000) : Date.now()).toISOString(),
      ...(customerAvatar ? { customerAvatar } : {}),
      ...(accountLogo ? { accountLogo } : {}),
      meta,
      dedupeKey: `bridge:${source}:${account}:${messageId}`,
    });
  }
  return out;
}
