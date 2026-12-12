// WhatsApp → Lark: tin mới của khách ở gian đã bật "Chuyển tin về Lark và tự dịch" thành tin riêng Lark cho người nhận đã chọn:
// tên, số, tin gốc, bản dịch tiếng Việt. Nhớ mã tin Lark ↔ hội thoại để người nhận reply thì biết gửi cho khách nào (reply.ts).
// Không ghi nội dung tin, số điện thoại hay token ra log.
import { query } from '../../db/index.js';
import { integ } from '../../lib/integration-config.js';
import { sendLarkDirectCard } from '../../lib/lark-alert.js';
import { logger } from '../../worker/log.js';
import type { InboundMessage } from '../types.js';
import { buildForwardCard } from './card.js';
import { loadLarkForward, type LarkForwardValue } from './settings.js';
import { translateInbound, type InboundTranslation, type TranslateOpts } from '../../lib/translate/translate.js';

/** Tin có được chuyển về Lark không: chỉ tin khách vừa nhắn tới ở gian WhatsApp; không phải tin lịch sử, tin nhân viên (gõ trên điện thoại), tin bot, bình luận. */
export function shouldForward(m: Pick<InboundMessage, 'sender' | 'source' | 'history' | 'meta'>, platform: string): boolean {
  return (platform === 'whatsapp' || platform === 'whatsapp_qr') && m.sender === 'customer' && m.source === 'inbox' && m.history !== true && m.meta?.backfill !== true;
}

/** Nhãn loại tệp trong tin Lark */
const ATTACHMENT_LABEL: Record<string, string> = { image: '[ảnh]', file: '[file]', audio: '[tin thoại]', video: '[video]' };
/** Dòng chữ do botHub tự thêm khi tin không có chữ của khách (không phải lời khách, không dịch) */
const PLACEHOLDER_RE = /^\[(?:Tin nhắn thoại|Video|Tệp(?:: .*)?)\]$/;

export interface ForwardParts {
  /** Chữ của khách cần hiện và dịch (chú thích, hoặc cả tin chữ); rỗng khi chỉ có tệp */
  caption: string;
  /** Nhãn "[ảnh]", "[file: tên]"... ; rỗng khi tin chỉ có chữ */
  label: string;
}

export function forwardParts(m: Pick<InboundMessage, 'text' | 'attachments'>): ForwardParts {
  const a = m.attachments[0];
  const text = m.text.trim();
  const caption = text && !PLACEHOLDER_RE.test(text) ? text : '';
  if (!a) return { caption, label: '' };
  const base = ATTACHMENT_LABEL[a.type] ?? '[tệp]';
  const name = a.type === 'file' && a.name ? `${base.slice(0, -1)}: ${a.name.slice(0, 80)}]` : base;
  return { caption, label: name };
}

export interface ForwardDeps {
  loadSettings: (pageId: number) => Promise<LarkForwardValue>;
  translate: (text: string, opts?: TranslateOpts) => Promise<InboundTranslation>;
  /** Gửi thẻ Lark riêng cho người nhận; trả mã tin Lark, '' khi Lark không trả mã, null khi lỗi */
  send: (openId: string, card: Record<string, unknown>) => Promise<string | null>;
  saveLink: (larkMessageId: string, conversationId: number) => Promise<void>;
  /** Ghi bản dịch tiếng Việt vào tin khách để khung chat hiện lại, khỏi gọi AI lần hai */
  saveTranslation: (messageRowId: number, vietnamese: string) => Promise<void>;
}

export const defaultForwardDeps: ForwardDeps = {
  loadSettings: loadLarkForward,
  translate: (text, opts) => translateInbound(text, undefined, opts),
  send: (openId, card) => {
    const e = integ();
    return sendLarkDirectCard({ appId: e.LARK_APP_ID, appSecret: e.LARK_APP_SECRET, openId }, card);
  },
  saveLink: async (larkMessageId, conversationId) => {
    await query('INSERT INTO lark_forward_links (lark_message_id, conversation_id) VALUES ($1,$2) ON CONFLICT (lark_message_id) DO NOTHING', [larkMessageId, conversationId]);
  },
  saveTranslation: async (messageRowId, vietnamese) => {
    await query("UPDATE messages SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('vi_translation', $2::text) WHERE id=$1", [messageRowId, vietnamese]);
  },
};

export interface ForwardTarget {
  page: { id: number; name: string; platform: string };
  conv: { id: number; customer_name: string | null };
  m: InboundMessage;
  /** Dòng tin vừa lưu trong botHub (để ghi bản dịch vào tin) */
  messageRowId?: number | null;
}

/** Chuyển một tin khách về Lark. Trả true khi đã gửi. Không bao giờ ném lỗi (đường nền, không được làm hỏng việc xử lý tin). */
export async function forwardCustomerMessage(t: ForwardTarget, deps: ForwardDeps = defaultForwardDeps): Promise<boolean> {
  try {
    if (!shouldForward(t.m, t.page.platform)) return false;
    const cfg = await deps.loadSettings(t.page.id);
    if (!cfg.enabled || !cfg.recipient_open_id) return false;
    const parts = forwardParts(t.m);
    let translation: InboundTranslation | null = null;
    let translateFailed = false;
    if (parts.caption) {
      try {
        translation = await deps.translate(parts.caption, { quality: cfg.translate_quality, tone: cfg.tone });
        // Lỗi ghi bản dịch không ảnh hưởng việc chuyển tin
        if (translation.vietnamese && t.messageRowId) await deps.saveTranslation(t.messageRowId, translation.vietnamese).catch(() => undefined);
      } catch (e) {
        translateFailed = true;
        logger.warn({ err: (e as Error).name, page: t.page.id }, 'Chuyển tin về Lark: chưa dịch được');
      }
    }
    const card = buildForwardCard({ pageName: t.page.name, customerName: t.conv.customer_name ?? t.m.customerName ?? null, waId: t.m.customerId, parts, translation, translateFailed });
    const id = await deps.send(cfg.recipient_open_id, card);
    if (id === null) {
      logger.warn({ page: t.page.id }, 'Chuyển tin về Lark: Lark không nhận tin');
      return false;
    }
    if (id) await deps.saveLink(id, t.conv.id);
    return true;
  } catch (e) {
    logger.warn({ err: (e as Error).name, page: t.page.id }, 'Chuyển tin về Lark lỗi');
    return false;
  }
}
