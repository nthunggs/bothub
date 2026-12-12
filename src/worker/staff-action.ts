// Nhận biết nhân viên làm gì với bản nháp của bot: gửi nguyên văn, sửa, hay bỏ.
import { diceSimilarity } from '../lib/text.js';

export type StaffAction = 'verbatim' | 'edited' | 'discarded';
export const EDITED_MIN_SIMILARITY = 0.5;

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

export function classifyStaffAction(draft: string, final: string): StaffAction {
  if (squash(draft) === squash(final)) return 'verbatim';
  return diceSimilarity(draft, final) >= EDITED_MIN_SIMILARITY ? 'edited' : 'discarded';
}
