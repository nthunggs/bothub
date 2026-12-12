// Kiểu và hằng dùng chung của bộ dịch (Translator và luồng WhatsApp về Lark).

/** Ngôn ngữ gửi mặc định cho khách: mã → tên tiếng Việt (hiện ở giao diện) và tên tiếng Anh (đưa cho AI dịch) */
export const FORWARD_LANGS = {
  en: { label: 'Tiếng Anh', english: 'English' },
  zh: { label: 'Tiếng Trung', english: 'Chinese' },
  ja: { label: 'Tiếng Nhật', english: 'Japanese' },
  ko: { label: 'Tiếng Hàn', english: 'Korean' },
  th: { label: 'Tiếng Thái', english: 'Thai' },
  id: { label: 'Tiếng Indonesia', english: 'Indonesian' },
  ms: { label: 'Tiếng Mã Lai', english: 'Malay' },
  fr: { label: 'Tiếng Pháp', english: 'French' },
  de: { label: 'Tiếng Đức', english: 'German' },
  es: { label: 'Tiếng Tây Ban Nha', english: 'Spanish' },
  ru: { label: 'Tiếng Nga', english: 'Russian' },
  ar: { label: 'Tiếng Ả Rập', english: 'Arabic' },
} as const;
export type ForwardLang = keyof typeof FORWARD_LANGS;
export const FORWARD_LANG_CODES = Object.keys(FORWARD_LANGS) as [ForwardLang, ...ForwardLang[]];

/** Chất lượng dịch: nhanh = mô hình nền (rẻ), cao = mô hình dịch chất lượng cao (settings.translate_model) */
export const TRANSLATE_QUALITIES = ['fast', 'high'] as const;
export type TranslateQuality = (typeof TRANSLATE_QUALITIES)[number];
export const TONE_MAX = 200;

/** Văn phong là chữ cấu hình đưa vào lời nhắc: bỏ ký tự điều khiển, xuống dòng, dấu rào của lời nhắc; gộp khoảng trắng */
export function cleanTone(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/<<<|>>>/g, ' ').replace(/\s+/g, ' ').trim();
}

