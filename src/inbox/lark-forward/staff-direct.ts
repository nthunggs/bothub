// Anh (người nhận đã cài) nhắn khách thẳng từ khung soạn botHub ở gian WhatsApp đã bật "Chuyển tin về Lark và tự dịch":
// câu tiếng Việt được dịch sang tiếng Anh khi khách viết tiếng Anh, còn lại gửi nguyên văn (cùng quy tắc với trả lời từ Lark).
// Nhân viên khác ở gian đó, hay chính người đó ở gian không bật: không dịch. Dịch hỏng thì ném lỗi để không gửi gì.
import { one } from '../../db/index.js';
import { defaultReplyDeps } from './reply.js';
import { loadLarkForward, type ForwardLang, type LarkForwardValue } from './settings.js';
import { chooseOutbound, translateOutbound, type OutboundTranslation, type TranslateOpts } from '../../lib/translate/translate.js';

export interface StaffDirectInput {
  pageId: number;
  platform: string;
  conversationId: number;
  userId: number;
  text: string;
}

export type StaffDirectResult =
  /** Không thuộc diện dịch: gửi đúng chữ đã gõ */
  | { applies: false }
  /** Thuộc diện dịch. `translated` = false: khách không viết tiếng Anh, gửi nguyên văn (không có câu gốc riêng) */
  | { applies: true; translated: boolean; text: string; original: string };

export interface StaffDirectDeps {
  loadSettings: (pageId: number) => Promise<LarkForwardValue>;
  /** open_id Lark của tài khoản botHub (null = chưa liên kết Lark) */
  userOpenId: (userId: number) => Promise<string | null>;
  customerTexts: (conversationId: number) => Promise<string[]>;
  translate: (text: string, customerTexts: string[], lang: ForwardLang, opts?: TranslateOpts) => Promise<OutboundTranslation>;
}

export const defaultStaffDirectDeps: StaffDirectDeps = {
  loadSettings: loadLarkForward,
  userOpenId: async (userId) => (await one<{ o: string | null }>('SELECT lark_open_id AS o FROM users WHERE id=$1', [userId]))?.o ?? null,
  customerTexts: defaultReplyDeps.customerTexts,
  translate: (text, customerTexts, lang, opts) => translateOutbound(text, customerTexts, lang, undefined, opts),
};

/** Ném lỗi khi cần dịch mà AI hỏng; bên gọi báo nhân viên và giữ nguyên chữ đã gõ. */
export async function translateStaffDirect(i: StaffDirectInput, deps: StaffDirectDeps = defaultStaffDirectDeps): Promise<StaffDirectResult> {
  if (i.platform !== 'whatsapp' && i.platform !== 'whatsapp_qr') return { applies: false };
  const cfg = await deps.loadSettings(i.pageId);
  if (!cfg.enabled || !cfg.recipient_open_id) return { applies: false };
  const open = await deps.userOpenId(i.userId);
  if (!open || open !== cfg.recipient_open_id) return { applies: false };
  const out = await deps.translate(i.text, await deps.customerTexts(i.conversationId), cfg.default_lang, { quality: cfg.translate_quality, tone: cfg.tone });
  const { translated, text } = chooseOutbound(i.text, out);
  return { applies: true, translated, text, original: i.text };
}
