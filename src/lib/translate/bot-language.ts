// Bot trả lời theo ngôn ngữ của khách (Cài đặt › Translator, mặc định TẮT). Khi tắt, mọi lời nhắc và lưới chặn giữ nguyên từng chữ.
// Khi bật: luật ngôn ngữ trong lời nhắc đổi, lưới chặn kiểm câu trả lời tiếng Anh bằng bộ cụm cấm tiếng Anh; ngôn ngữ khác tiếng Việt và tiếng Anh
// được dịch ngược sang tiếng Việt rồi kiểm cụm cấm trên bản dịch (back-translate.ts).
import { classifyText } from './lang-filter.js';

/** Luật ngôn ngữ khi công tắc bật (thay cho "bằng tiếng Việt" ở câu mở đầu của lời nhắc) */
export const CUSTOMER_LANGUAGE_RULE =
  'Ngôn ngữ trả lời: trả lời bằng đúng ngôn ngữ khách đang viết trong tin gần nhất; khách viết tiếng Việt (có dấu hay không dấu) thì trả lời tiếng Việt; không chắc thì tiếng Việt. Tên sản phẩm, mã, giá, số liệu giữ nguyên như nguồn; không dịch tên riêng; đơn vị tiền vẫn là đồng (VND).';

/** Câu mở đầu của hai lời nhắc gốc: phần "bằng tiếng Việt" bị bỏ khi bật công tắc */
const BOT_OPENING_VI = 'trả lời tin nhắn và bình luận của khách bằng tiếng Việt.';
const ORDER_OPENING_VI = 'giúp khách lên đơn, bằng tiếng Việt.';

/** Lời nhắc của bot tư vấn khi bật: bỏ "bằng tiếng Việt" ở câu mở đầu, thêm luật ngôn ngữ ở cuối. `lastRule` = số thứ tự luật cuối hiện có. */
export function withCustomerLanguage(rules: string, lastRule: number): string {
  return `${rules.replace(BOT_OPENING_VI, 'trả lời tin nhắn và bình luận của khách.').replace(ORDER_OPENING_VI, 'giúp khách lên đơn.')}\n${lastRule + 1}. ${CUSTOMER_LANGUAGE_RULE}`;
}

// ---- Nhận ngôn ngữ của câu trả lời ----

const EN_WORDS = new Set((
  'the is are was you your we our to for and of in it this that with can have has please thank thanks hello hi price prices available stock order yes would will if on at be as from or not do does my me i any more about which what how here there ' +
  'sure sorry welcome item items product products size flavor shipping delivery payment free pay cash staff team help need want like let know also just now today tomorrow'
).split(/\s+/));

const NON_LATIN_LETTER_RE = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}]/gu;

export type ReplyLang = 'vi' | 'en' | 'other';

/** Ngôn ngữ của câu bot soạn: tiếng Việt, tiếng Anh (kiểm được cụm cấm), hoặc ngôn ngữ khác (không kiểm được) */
export function replyLangOf(text: string): ReplyLang {
  // Chữ không phải Latin (Hán, Hàn, Nhật, Thái, Nga, Ả Rập) đọc thẳng từ câu: bộ lọc tin khách bỏ cả cụm có số dính liền
  // ("价格是165万越南盾" không có dấu cách) nên một câu như vậy bị coi là "bỏ qua" rồi lọt qua kiểm cụm cấm
  if ((text.match(NON_LATIN_LETTER_RE) ?? []).length >= 2 && (text.match(NON_LATIN_LETTER_RE) ?? []).length >= (text.match(/\p{Script=Latin}/gu) ?? []).length * 0.3) return 'other';
  const v = classifyText(text);
  if (v.kind === 'vi' || v.kind === 'skip') return 'vi';
  if (v.script !== 'latin') return 'other';
  const words = text.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 2);
  const hits = words.filter((w) => EN_WORDS.has(w)).length;
  return hits >= 2 && hits / Math.max(1, words.length) >= 0.2 ? 'en' : 'other';
}

/** Cụm cấm cứng bản tiếng Anh, tương đương HARD_BANNED (chữa, điều trị, thuốc, giá đại lý…). Chỉ dùng khi bật công tắc và câu trả lời là tiếng Anh. */
export const HARD_BANNED_EN = [
  'cure', 'cures', 'cured', 'treat disease', 'treats disease', 'treatment for', 'heal disease', 'medicine', 'medication', 'drug', 'drugs', 'prescription',
  'diabetes', 'cancer', 'blood pressure', 'disease', 'prevent disease', 'crash diet', 'lose weight fast',
  'dealer price', 'agent price', 'distributor price', 'wholesale price', 'wholesale', 'reseller price', 'dealer discount',
];

/** Câu khuyến cáo bắt buộc bản tiếng Anh (tương đương câu "không phải là thuốc..."): bỏ ra trước khi dò cụm cấm */
export const REQUIRED_DISCLAIMER_EN_RE = /(?:this\s+)?(?:product|supplement|food)\s+is\s+not\s+a\s+(?:medicine|drug)(?:\s+and\s+(?:does\s+not|cannot|can\s+not)\s+(?:replace|substitute)\s+(?:for\s+)?(?:medicine|medication|drugs?|medical\s+treatment))?\.?/giu;

/** Lời tự giới thiệu đầu hội thoại cho khách nước ngoài (bản tiếng Anh ngắn tương đương lời tiếng Việt) */
export const disclosureEn = (pageName: string): string => `I'm the automated assistant of ${pageName}. To talk to a staff member, just message "talk to staff".`;

/** Khách đang viết tiếng nước ngoài: tin chữ gần nhất đoán được trên máy (bỏ tin quá ngắn, số, emoji) không phải tiếng Việt */
export function customerWritesForeign(customerTexts: string[]): boolean {
  for (const t of [...customerTexts].reverse()) {
    const k = classifyText(t).kind;
    if (k !== 'skip') return k === 'foreign';
  }
  return false;
}
