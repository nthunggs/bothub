// Hàm nhỏ dùng chung trong màn hội thoại: màu thẻ, ảnh chữ cái, giờ, thẻ hệ thống, biến của mẫu trả lời.
import type { ConvRow, PkLabel } from './types';

const TONES = ['#1677ff', '#52a41a', '#fa8c16', '#eb2f96', '#722ed1', '#13a8a8'];
export const labelColor = (l: Pick<PkLabel, 'tone' | 'color'>): string => l.color ?? TONES[l.tone % TONES.length]!;

const AVATARS = ['#5b8def', '#e07a5f', '#3d9970', '#9b6bcc', '#d98324', '#2f8f9d', '#c0587e'];
export function avatarOf(name: string | null): { letter: string; bg: string } {
  const n = (name ?? '').trim();
  let h = 0;
  for (const ch of n) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return { letter: n ? [...n][0]!.toUpperCase() : '?', bg: AVATARS[h % AVATARS.length]! };
}

const TZ = 'Asia/Ho_Chi_Minh';
const hm = new Intl.DateTimeFormat('vi-VN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dm = new Intl.DateTimeFormat('vi-VN', { timeZone: TZ, day: '2-digit', month: '2-digit' });
const dmy = new Intl.DateTimeFormat('vi-VN', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ });

export const fmtHm = (iso: string | null): string => (iso ? hm.format(new Date(iso)) : '');
/** dd/mm theo giờ Việt Nam */
export const fmtDayMonth = (iso: string): string => dm.format(new Date(iso));
export const fmtDateTime = (iso: string): string => `${hm.format(new Date(iso))} ${dmy.format(new Date(iso))}`;

/** Giờ trên dòng hội thoại như Pancake: hôm nay "22:28", hôm qua "12:54 hôm qua", trước đó "20.11" (năm khác thêm năm). */
export function fmtListTime(iso: string | null, now = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (dayKey.format(d) === dayKey.format(now)) return hm.format(d);
  if (dayKey.format(d) === dayKey.format(new Date(now.getTime() - 86_400_000))) return `${hm.format(d)} hôm qua`;
  const dmText = dm.format(d).replace(/\D+/g, '.');
  return dayKey.format(d).slice(0, 4) === dayKey.format(now).slice(0, 4) ? dmText : `${dmText}.${dayKey.format(d).slice(0, 4)}`;
}

/** Nhãn mốc ngày giữa vùng tin: Hôm nay, Hôm qua, hoặc ngày đầy đủ. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (dayKey.format(d) === dayKey.format(now)) return 'Hôm nay';
  if (dayKey.format(d) === dayKey.format(new Date(now.getTime() - 86_400_000))) return 'Hôm qua';
  return dmy.format(d);
}
export const dayOf = (iso: string): string => dayKey.format(new Date(iso));

/** Thẻ hệ thống tính từ trạng thái hội thoại, không nằm trong bảng labels. */
export function systemTags(c: Pick<ConvRow, 'status' | 'needs_check'>): { key: 'draft' | 'check'; name: string; color: string }[] {
  const out: { key: 'draft' | 'check'; name: string; color: string }[] = [];
  if (c.status === 'draft') out.push({ key: 'draft', name: 'Nháp bot', color: '#1677ff' });
  if (c.needs_check) out.push({ key: 'check', name: 'Cần kiểm', color: '#f5222d' });
  return out;
}

export const STATUS_TEXT: Record<string, string> = { bot: 'Bot đang trả lời', draft: 'Chờ duyệt nháp', staff: 'Nhân viên xử lý', closed: 'Đã xử lý xong' };

/** Điền biến kiểu Pancake trong mẫu trả lời: #{FULL_NAME}, #{STAFF_NAME}, #{PAGE_NAME}. */
export function fillPancakeVars(body: string, v: { customer: string | null; staff: string; page: string }): string {
  const map: Record<string, string> = { FULL_NAME: v.customer?.trim() || 'bạn', STAFF_NAME: v.staff, PAGE_NAME: v.page };
  return body.replace(/#\{(FULL_NAME|STAFF_NAME|PAGE_NAME)\}/g, (_, k: string) => map[k] ?? '');
}

/** Chép vào bộ nhớ tạm; trả false khi trình duyệt không cho. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Đổi số 0912345678 thành "0912 345 678" để dễ đọc. */
export const prettyPhone = (p: string): string => (p.length === 10 ? `${p.slice(0, 4)} ${p.slice(4, 7)} ${p.slice(7)}` : p);

/**
 * Ghi dữ liệu mới của một hội thoại vào dòng của nó trong danh sách. Không có dòng đó, hoặc không có gì đổi, thì trả lại đúng mảng cũ
 * (để giao diện không vẽ lại mỗi lần hội thoại đang mở được hỏi lại).
 */
export function patchRows(rows: ConvRow[], row: ConvRow): ConvRow[] {
  const old = rows.find((r) => r.id === row.id);
  if (!old) return rows;
  const next = { ...old, ...row };
  return JSON.stringify(next) === JSON.stringify(old) ? rows : rows.map((r) => (r === old ? next : r));
}
