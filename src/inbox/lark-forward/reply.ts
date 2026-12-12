// Lark → WhatsApp: tin chat riêng người nhận đã cài gửi cho bot Lark của botHub → dịch sang ngôn ngữ của khách → gửi WhatsApp → báo lại trong Lark.
// Chọn khách: reply một tin chuyển tiếp thì gửi cho đúng khách đó; không reply thì gửi cho khách nhắn gần nhất (và nói rõ gửi cho ai).
// Không gửi khi không chắc đúng người, ngoài khung 24 giờ, hoặc chưa dịch được. Không ghi nội dung tin hay số điện thoại ra log.
import { one, query } from '../../db/index.js';
import { integ } from '../../lib/integration-config.js';
import { sendLarkDirectMessage } from '../../lib/lark-alert.js';
import { logger } from '../../worker/log.js';
import { inboxRepo } from '../repo.js';
import { REPLY_MAX, sendErrorNote, sendToChannel } from '../send.js';
import { whatsappWindowOpen } from '../reply-window.js';
import type { LarkChatMessage } from './events.js';
import type { ForwardLang, TranslateQuality } from './settings.js';
import { parseLarkForward } from './settings.js';
import { chooseOutbound, translateOutbound, type OutboundTranslation, type TranslateOpts } from '../../lib/translate/translate.js';

/** Gian WhatsApp đã bật chuyển tin với đúng người nhận này */
export interface EnabledPage {
  id: number;
  name: string;
  defaultLang: ForwardLang;
  translateQuality?: TranslateQuality;
  tone?: string;
}

export interface TargetConv {
  id: number;
  page_id: number;
  external_id: string;
  customer_name: string | null;
  last_customer_at: string | Date | null;
  /** phone_number_id của gian */
  account: string;
  channel_kind: string;
  platform: string;
}

export type DeliverResult = { ok: true } | { ok: false; note: string };

export interface ReplyDeps {
  now: () => Date;
  enabledPages: (openId: string) => Promise<EnabledPage[]>;
  /** Giữ chỗ các mã (sự kiện, tin Lark); false = có mã đã xử lý rồi */
  claim: (keys: string[]) => Promise<boolean>;
  linkedConversation: (larkMessageIds: string[]) => Promise<number | null>;
  latestConversation: (pageIds: number[]) => Promise<TargetConv | null>;
  conversationById: (id: number) => Promise<TargetConv | null>;
  /** Tin chữ gần nhất của khách (cũ → mới) để đoán ngôn ngữ */
  customerTexts: (conversationId: number) => Promise<string[]>;
  translate: (text: string, customerTexts: string[], lang: ForwardLang, opts?: TranslateOpts) => Promise<OutboundTranslation>;
  deliver: (conv: TargetConv, text: string, idempotencyKey: string) => Promise<DeliverResult>;
  tell: (openId: string, text: string) => Promise<void>;
}

export type ReplyOutcome = 'ignored' | 'duplicate' | 'sent' | 'refused';

const who = (c: TargetConv): string => c.customer_name?.trim() || `khách +${c.external_id.replace(/^m:/, '')}`;

/** Số lần bị chặn gần nhất không cần trả lời lại; chỉ báo lý do khi người đó thật sự là người nhận đã cài. */
export async function handleLarkMessage(m: LarkChatMessage, d: ReplyDeps): Promise<ReplyOutcome> {
  // Chỉ chat riêng; tin nhóm và tin của người khác bỏ qua, không trả lời gì
  if (m.chatType !== 'p2p') return 'ignored';
  const pages = await d.enabledPages(m.openId);
  if (!pages.length) return 'ignored';
  // Lark gửi lại sự kiện khi chưa nhận được phản hồi kịp: chỉ xử lý một lần theo mã sự kiện và mã tin
  const keys = [`m:${m.messageId}`, ...(m.eventId ? [`e:${m.eventId}`] : [])];
  if (!(await d.claim(keys))) return 'duplicate';

  const refuse = async (note: string): Promise<ReplyOutcome> => {
    await d.tell(m.openId, note);
    return 'refused';
  };
  if (m.messageType !== 'text') return refuse('Chưa gửi: hiện chỉ gửi được tin chữ sang WhatsApp, chưa gửi được ảnh, file.');
  if (!m.text) return refuse('Chưa gửi: tin đang trống.');
  if ([...m.text].length > REPLY_MAX / 2) return refuse(`Chưa gửi: tin dài quá (tối đa ${REPLY_MAX / 2} ký tự), chia nhỏ rồi gửi lại.`);

  const pageIds = pages.map((p) => p.id);
  const isReply = Boolean(m.parentId || m.rootId);
  let conv: TargetConv | null;
  if (isReply) {
    // Reply một tin không phải tin chuyển tiếp (hoặc đã quá 30 ngày): không đoán, tránh gửi nhầm người
    const id = await d.linkedConversation([m.parentId, m.rootId].filter(Boolean));
    conv = id === null ? null : await d.conversationById(id);
    if (!conv) return refuse('Chưa gửi: không tìm ra khách của tin bạn đang trả lời (không phải tin chuyển từ WhatsApp, hoặc đã quá 30 ngày). Reply đúng tin của khách, hoặc nhắn không reply để gửi cho khách nhắn gần nhất.');
  } else {
    conv = await d.latestConversation(pageIds);
    if (!conv) return refuse('Chưa gửi: chưa có khách nào nhắn tới.');
  }
  const page = pages.find((p) => p.id === Number(conv!.page_id));
  if (!page) return refuse(`Chưa gửi cho ${who(conv)}: gian WhatsApp của khách này đã tắt chuyển tin về Lark.`);
  // Cloud API chỉ cho nhắn tự do trong 24 giờ; số quét mã (thiết bị liên kết) không có giới hạn này
  if (conv.channel_kind !== 'whatsapp_qr' && !whatsappWindowOpen(conv.last_customer_at, d.now())) {
    return refuse(`Chưa gửi cho ${who(conv)}: đã quá 24 giờ kể từ tin cuối của khách, WhatsApp không cho nhắn tự do nữa. Chờ khách nhắn lại rồi gửi.`);
  }

  let out: OutboundTranslation;
  try {
    out = await d.translate(m.text, await d.customerTexts(conv.id), page.defaultLang, { quality: page.translateQuality, tone: page.tone });
  } catch (e) {
    logger.warn({ err: (e as Error).name, page: page.id }, 'Lark → WhatsApp: chưa dịch được');
    return refuse(`Chưa gửi cho ${who(conv)}: chưa dịch được lúc này, thử lại sau ít phút.`);
  }
  // Chỉ dịch khi khách viết tiếng Anh; khách viết tiếng Việt hay tiếng khác thì gửi đúng câu người nhận gõ
  const { translated, text } = chooseOutbound(m.text, out);
  if ([...text].length > REPLY_MAX) return refuse(`Chưa gửi cho ${who(conv)}: ${translated ? 'bản dịch' : 'tin'} dài quá giới hạn của WhatsApp, rút ngắn tin rồi gửi lại.`);

  const sent = await d.deliver(conv, text, `lark:${m.messageId}`);
  if (!sent.ok) return refuse(`Chưa gửi cho ${who(conv)}: ${sent.note}`);
  await d.tell(m.openId, `Đã gửi cho ${who(conv)}: ${text}`);
  return 'sent';
}

// ---- Đường thật: Postgres, đường gửi WhatsApp có sẵn, tin riêng Lark ----

const CONV_SQL = `SELECT c.id, c.page_id, c.external_id, c.customer_name, c.last_customer_at, p.external_id AS account, p.channel_kind, p.platform
  FROM conversations c JOIN pages p ON p.id = c.page_id`;

const toConv = (r: (Omit<TargetConv, 'id' | 'page_id'> & { id: string | number; page_id: string | number }) | null): TargetConv | null =>
  r ? { ...r, id: Number(r.id), page_id: Number(r.page_id) } : null;

export const defaultReplyDeps: ReplyDeps = {
  now: () => new Date(),
  enabledPages: async (openId) => {
    const rows = await query<{ id: string | number; name: string; value: unknown }>(
      `SELECT p.id, p.name, s.value FROM pages p JOIN page_settings s ON s.page_id = p.id AND s.key = 'lark_forward'
       WHERE ((p.channel_kind = 'meta' AND p.platform = 'whatsapp') OR (p.channel_kind = 'whatsapp_qr' AND p.platform = 'whatsapp_qr')) AND s.value->>'enabled' = 'true' AND s.value->>'recipient_open_id' = $1`,
      [openId],
    );
    return rows.flatMap((r) => {
      const v = parseLarkForward(r.value);
      return v.enabled && v.recipient_open_id === openId ? [{ id: Number(r.id), name: r.name, defaultLang: v.default_lang, translateQuality: v.translate_quality, tone: v.tone }] : [];
    });
  },
  claim: async (keys) => {
    const rows = await query('INSERT INTO lark_event_seen (dedupe_key) SELECT unnest($1::text[]) ON CONFLICT (dedupe_key) DO NOTHING RETURNING 1', [keys]);
    return rows.length === keys.length;
  },
  linkedConversation: async (ids) => {
    const rows = await query<{ lark_message_id: string; conversation_id: string | number }>('SELECT lark_message_id, conversation_id FROM lark_forward_links WHERE lark_message_id = ANY($1::text[])', [ids]);
    // Ưu tiên tin được reply trực tiếp (đứng đầu mảng)
    for (const id of ids) {
      const hit = rows.find((r) => r.lark_message_id === id);
      if (hit) return Number(hit.conversation_id);
    }
    return null;
  },
  latestConversation: async (pageIds) =>
    toConv(await one(`${CONV_SQL} WHERE c.page_id = ANY($1::bigint[]) AND c.source = 'inbox' AND c.external_id LIKE 'm:%' AND c.last_customer_at IS NOT NULL ORDER BY c.last_customer_at DESC, c.id DESC LIMIT 1`, [pageIds])),
  conversationById: async (id) => toConv(await one(`${CONV_SQL} WHERE c.id = $1`, [id])),
  customerTexts: async (id) => {
    const rows = await query<{ text: string }>("SELECT text FROM messages WHERE conversation_id=$1 AND sender='customer' AND text <> '' AND text !~ '^\\[.*\\]$' ORDER BY at DESC, id DESC LIMIT 3", [id]);
    return rows.map((r) => r.text.slice(0, 500)).reverse();
  },
  translate: (text, customerTexts, lang, opts) => translateOutbound(text, customerTexts, lang, undefined, opts),
  deliver: async (conv, text, key) => {
    // Cùng đường gửi của nhân viên: ghi tin trước (khoá chống trùng), gửi, đánh dấu kết quả. Không gán hội thoại cho ai.
    const msgId = await inboxRepo.insertOutgoing(conv.id, 'staff', text, key, null);
    if (msgId === null) return { ok: false, note: 'tin này đã gửi rồi.' };
    const r = await sendToChannel({
      channel: conv.channel_kind, platform: conv.platform, account: conv.account, conversationExternalId: conv.external_id,
      replyToMessageId: null, text, idempotencyKey: key, sentBy: 'staff',
    });
    if (r.ok) {
      await inboxRepo.markOutgoing(msgId, 'sent', r.messageId, null, r.extraIds ?? []);
      // Nhân viên đã trả lời ngoài hộp thư: bot nhường, không tính là đang chờ nhân viên
      await inboxRepo.setStatus(conv.id, 'staff', { noWait: true });
      return { ok: true };
    }
    await inboxRepo.markOutgoing(msgId, r.unknownOutcome ? 'unknown' : 'failed', null, r.error);
    if (r.unknownOutcome) await inboxRepo.flagCheck(conv.id, sendErrorNote(r.error));
    return { ok: false, note: `${sendErrorNote(r.error)}.` };
  },
  tell: async (openId, text) => {
    const e = integ();
    const id = await sendLarkDirectMessage({ appId: e.LARK_APP_ID, appSecret: e.LARK_APP_SECRET, openId }, text);
    if (id === null) logger.warn('Lark → WhatsApp: không báo lại được trong Lark');
  },
};
