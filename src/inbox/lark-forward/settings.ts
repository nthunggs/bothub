// Cài đặt theo gian WhatsApp "Chuyển tin về Lark và tự dịch" (page_settings.lark_forward). Mặc định tắt.
import { z } from 'zod';
import { one } from '../../db/index.js';
import { cleanTone, FORWARD_LANG_CODES, TONE_MAX, TRANSLATE_QUALITIES } from '../../lib/translate/types.js';

export { cleanTone, FORWARD_LANGS, FORWARD_LANG_CODES, TONE_MAX, TRANSLATE_QUALITIES } from '../../lib/translate/types.js';
export type { ForwardLang, TranslateQuality } from '../../lib/translate/types.js';

/** open_id của app Lark: ou_ rồi chữ số, chữ cái, gạch (trống = chưa chọn người nhận) */
export const OPEN_ID_RE = /^ou_[A-Za-z0-9_-]{4,60}$/;

export const larkForwardSchema = z
  .object({
    enabled: z.boolean(),
    recipient_open_id: z.string().trim().refine((s) => s === '' || OPEN_ID_RE.test(s), 'open_id Lark không hợp lệ (dạng ou_…)'),
    default_lang: z.enum(FORWARD_LANG_CODES),
    // Giá trị lưu từ trước chưa có hai trường này: đọc ra mặc định (nhanh, văn phong trung tính)
    translate_quality: z.enum(TRANSLATE_QUALITIES).default('fast'),
    tone: z.string().max(TONE_MAX, `Văn phong tối đa ${TONE_MAX} ký tự`).default('').transform(cleanTone),
  })
  .refine((v) => !v.enabled || v.recipient_open_id !== '', { message: 'Nhập người nhận Lark (open_id) trước khi bật chuyển tin', path: ['recipient_open_id'] });
export type LarkForwardValue = z.infer<typeof larkForwardSchema>;

export const DEFAULT_LARK_FORWARD: LarkForwardValue = { enabled: false, recipient_open_id: '', default_lang: 'en', translate_quality: 'fast', tone: '' };

/** Đọc giá trị đã lưu; hỏng hoặc thiếu thì coi như tắt (không chuyển gì ra ngoài) */
export function parseLarkForward(raw: unknown): LarkForwardValue {
  const r = larkForwardSchema.safeParse(raw);
  return r.success ? r.data : DEFAULT_LARK_FORWARD;
}

export async function loadLarkForward(pageId: number): Promise<LarkForwardValue> {
  const r = await one<{ value: unknown }>("SELECT value FROM page_settings WHERE page_id=$1 AND key='lark_forward'", [pageId]);
  return parseLarkForward(r?.value);
}
