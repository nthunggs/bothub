// Rào chữ bên thứ ba (tin khách, tên khách, tên và mô tả sản phẩm) trước khi đưa cho AI: làm sạch, cắt độ dài, bọc trong
// khung có nhãn cố định. Lấy cách làm của commerce-agents (docs/safety.md, mục Fencing), viết lại cho botHub.
// Làm sạch gồm: bỏ ký tự điều khiển và ký tự ẩn (zero-width, đảo chiều), bỏ nhãn vai giả ([Khách], [Nhân viên], [Page]...),
// bỏ thẻ kiểu hội thoại/công cụ (<system>, </tool_result>...), bỏ bản sao dấu khung. Xuống dòng trong một tin gộp thành khoảng trắng
// để khách không dựng được dòng giả của người khác trong bản chép hội thoại.

export const FENCE_LABELS = ['HOI_THOAI_KHACH', 'DU_LIEU_CUA_HANG'] as const;
export type FenceLabel = (typeof FENCE_LABELS)[number];

/** Dấu mở/đóng khung; chữ bên trong không bao giờ chứa được các dấu này. */
const OPEN = '<<<';
const CLOSE = '>>>';

// Ký tự điều khiển (trừ xuống dòng, tab), ký tự ẩn và đảo chiều văn bản
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const INVISIBLE_RE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿­]/g;
// Nhãn vai dùng trong bản chép hội thoại và các biến thể gõ tay (có hoặc không dấu, hoa thường)
const ROLE_RE = /\[\s*(?:kh[aá]ch(?:\s*h[aà]ng)?|page|nh[aâ]n\s*vi[eê]n|bot|h[eệ]\s*th[oố]ng|system|assistant|user|tool)\s*\]/giu;
// Thẻ kiểu hội thoại, công cụ của model
const TAG_RE = /<\/?\s*(?:system|assistant|user|human|tool(?:_result|_use)?|function(?:_calls|_results)?|invoke|parameter|instructions?|antml[^>]*)\b[^>]*>/gi;
// Dấu khung (cả bản gõ bằng ký tự giống) và tên nhãn khung
const FENCE_RE = /<{3,}|>{3,}|[«»‹›]{2,}/g;
const LABEL_RE = new RegExp(`\\b(?:${FENCE_LABELS.join('|')})\\b`, 'g');

/** Làm sạch một đoạn chữ bên thứ ba và cắt còn tối đa `max` ký tự (tính cả dấu "…"). */
export function sanitizeThirdParty(raw: string | null | undefined, max: number): string {
  if (!raw) return '';
  const s = raw
    .normalize('NFC')
    .replace(CONTROL_RE, ' ')
    .replace(INVISIBLE_RE, '')
    .replace(TAG_RE, ' ')
    .replace(ROLE_RE, ' ')
    .replace(FENCE_RE, ' ')
    .replace(LABEL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Kể cả dấu "…" vẫn không quá max ký tự (khớp ràng buộc độ dài trong DB)
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

/** Bọc nội dung (đã làm sạch từng phần) trong khung có nhãn cố định. */
export function fence(label: FenceLabel, body: string): string {
  return `${OPEN}${label}\n${body}\n${label}${CLOSE}`;
}
