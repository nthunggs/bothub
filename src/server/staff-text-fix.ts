// Tự sửa câu chữ ở máy chủ, để mọi màn gửi tin của nhân viên đều giống nhau: công tắc theo gian (page_settings.text_fix),
// danh sách từ gõ tắt dùng chung cho mọi gian (settings.text_fix_words, Quản trị sửa).
import { getSetting, one } from '../db/index.js';
import { DEFAULT_FIX_WORDS, fixStaffText, fixWordsSchema, type FixWord } from '../inbox/text-fix.js';

export const FIX_WORDS_KEY = 'text_fix_words';

/** Danh sách đang dùng; `custom` = Quản trị đã lưu danh sách riêng (chưa lưu thì dùng danh sách ban đầu). */
export async function loadFixWords(): Promise<{ words: FixWord[]; custom: boolean }> {
  const parsed = fixWordsSchema.safeParse(await getSetting<unknown>(FIX_WORDS_KEY, null));
  return parsed.success ? { words: parsed.data, custom: true } : { words: DEFAULT_FIX_WORDS, custom: false };
}

/** Tin nhân viên gõ sau khi sửa, khi gian bật tự sửa. Gian tắt, hoặc bản sửa dài quá giới hạn của kênh, thì giữ nguyên chữ nhân viên gõ. */
export async function fixTypedForPage(pageId: number, typed: string, maxLen = 2000): Promise<string> {
  const on = await one<{ value: unknown }>("SELECT value FROM page_settings WHERE page_id=$1 AND key='text_fix'", [pageId]);
  if (on?.value !== true) return typed;
  const fixed = fixStaffText(typed, (await loadFixWords()).words);
  return fixed.length <= maxLen ? fixed : typed;
}
