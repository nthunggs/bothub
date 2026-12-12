// Luật của mẫu trả lời nhanh: khi nào dấu / mở bảng chọn, lọc mẫu, điền biến, chèn vào ô soạn. Hàm thuần, không đụng DOM.

export interface QuickReply {
  id: number;
  shortcut: string;
  body: string;
  /** Nhóm gian được dùng mẫu (shopee, tiktok, facebook, instagram, zalo_oa, zalo_personal); rỗng = mọi gian */
  page_groups?: string[];
  /** Ảnh, tệp gắn sẵn (Cài đặt > Hỗ trợ trả lời): chọn mẫu thì vào danh sách gửi kèm của tin */
  files?: { id: string; kind: 'image' | 'file'; name: string; mime: string; size: number }[];
  /** Sản phẩm gắn sẵn (tối đa 3), gửi thành thẻ sau tin chữ khi nhân viên gửi mẫu */
  products?: { variant_id: string; title: string }[];
}

/** Nhóm gian của một nền tảng, khớp với lựa chọn "dùng cho nhóm gian" ở Cài đặt. */
export function pageGroupOf(platform: string): string {
  return platform.startsWith('tiktok') ? 'tiktok' : platform;
}

/** Chỉ giữ mẫu dùng được cho gian của hội thoại đang mở. */
export function quickRepliesForPlatform(items: QuickReply[], platform: string): QuickReply[] {
  const g = pageGroupOf(platform);
  return items.filter((q) => !q.page_groups?.length || q.page_groups.includes(g));
}

export interface SlashToken {
  /** Vị trí dấu / trong chuỗi */
  start: number;
  /** Chữ gõ sau dấu / tính tới con trỏ (đã về chữ thường) */
  query: string;
}

/**
 * Con trỏ có đang đứng trong một lệnh "/tên" không. Dấu / chỉ tính khi ở đầu ô hoặc ngay sau khoảng trắng,
 * để đường dẫn (a/b) hay phân số (1/2) không mở bảng chọn. Sau dấu / nhận chữ, số, gạch; chữ có dấu (bộ gõ Telex tự bỏ dấu
 * khi đang gõ, ví dụ /gias thành /giá) được bỏ dấu rồi mới so với tên gõ tắt.
 */
export function slashToken(text: string, caret: number): SlashToken | null {
  const head = text.slice(0, caret);
  const start = head.lastIndexOf('/');
  if (start < 0) return null;
  if (start > 0 && !/\s/.test(head[start - 1]!)) return null;
  const query = head.slice(start + 1);
  if (!/^[\p{L}\p{M}\p{N}_-]{0,24}$/u.test(query)) return null;
  return { start, query: strip(query) };
}

/** Bỏ dấu tiếng Việt và về chữ thường (khai báo dạng function để slashToken ở trên dùng được). */
function strip(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();
}

/** Lọc mẫu theo chữ đã gõ: tên gõ tắt bắt đầu bằng chữ đó lên trước, rồi tới tên chứa, rồi nội dung chứa (không phân biệt dấu; chỉ tìm trong nội dung khi đã gõ từ 2 ký tự). */
export function filterQuickReplies(items: QuickReply[], query: string): QuickReply[] {
  const q = strip(query);
  if (!q) return items;
  const rank = (r: QuickReply): number => (r.shortcut.startsWith(q) ? 0 : r.shortcut.includes(q) ? 1 : q.length >= 2 && strip(r.body).includes(q) ? 2 : 3);
  return items
    .map((r) => ({ r, k: rank(r) }))
    .filter((x) => x.k < 3)
    .sort((a, b) => a.k - b.k || a.r.shortcut.localeCompare(b.r.shortcut))
    .map((x) => x.r);
}

export interface TemplateVars {
  /** Tên khách; chưa rõ tên thì điền "bạn" */
  ten: string | null;
  gian: string;
  toi: string;
}

export const TEMPLATE_VARS: { key: keyof TemplateVars; label: string }[] = [
  { key: 'ten', label: 'tên khách' },
  { key: 'gian', label: 'tên gian' },
  { key: 'toi', label: 'tên nhân viên' },
];

/** Điền {ten}, {gian}, {toi}. Biến lạ giữ nguyên để người soạn thấy và sửa. */
export function fillTemplate(body: string, vars: TemplateVars): string {
  const values: Record<string, string> = { ten: vars.ten?.trim() || 'bạn', gian: vars.gian, toi: vars.toi };
  return body.replace(/\{(ten|gian|toi)\}/g, (_, k: string) => values[k] ?? '');
}

/** Thay đoạn "/tên" (từ dấu / tới con trỏ) bằng nội dung mẫu. Trả chuỗi mới và vị trí con trỏ sau đoạn vừa chèn. */
export function insertAtToken(text: string, token: SlashToken, caret: number, filled: string): { text: string; caret: number } {
  const next = text.slice(0, token.start) + filled + text.slice(caret);
  return { text: next, caret: token.start + filled.length };
}
