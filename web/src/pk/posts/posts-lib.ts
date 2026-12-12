// Phần thuần của màn Bài viết: dựng chuỗi truy vấn, chữ hiển thị. Không phụ thuộc React.
import type { PostFilters } from './types';

export const PAGE_SIZE = 50;

export function listQuery(pageIds: number[], f: PostFilters, offset: number): string {
  const p = new URLSearchParams({ page_ids: pageIds.join(','), sort: f.sort, type: f.type, limit: String(PAGE_SIZE), offset: String(offset) });
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.flag === 'hide') p.set('hide', 'hidden');
  if (f.flag === 'nohide') p.set('hide', 'visible');
  if (f.flag === 'ignore') p.set('ignore', 'ignored');
  if (f.flag === 'noignore') p.set('ignore', 'visible');
  if (f.topics.length) p.set('topics', f.topics.join('|'));
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  if (f.autoInbox) p.set('auto_inbox', 'on');
  return `/pk/posts?${p.toString()}`;
}

export const UNSUPPORTED = 'Chưa hỗ trợ';

export const SORT_OPTIONS = [
  { value: 'latest', label: 'Mới nhất' },
  { value: 'most_comments', label: 'Nhiều bình luận' },
  { value: 'least_comments', label: 'Ít bình luận' },
  { value: 'most_phones', label: 'Nhiều số điện thoại' },
  { value: 'least_phones', label: 'Ít số điện thoại' },
] as const;

export const FLAG_OPTIONS = [
  { value: 'hide', label: 'Ẩn bình luận' },
  { value: 'nohide', label: 'Không ẩn bình luận' },
  { value: 'ignore', label: 'Bỏ qua bình luận' },
  { value: 'noignore', label: 'Không bỏ qua bình luận' },
] as const;

export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Giờ đăng kiểu Pancake: "30 tháng 11 năm 2026 · 22:26". */
export function fmtPostTime(iso: string): string {
  const d = new Date(iso);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getDate()} tháng ${d.getMonth() + 1} năm ${d.getFullYear()} · ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export interface BulkVisibilityResult {
  done: number;
  failed: number;
  remaining: number;
}

/** Câu báo kết quả ẩn/hiện hàng loạt bình luận của một bài. */
export function bulkVisibilityText(action: 'hide' | 'show', r: BulkVisibilityResult): string {
  const verb = action === 'hide' ? 'ẩn' : 'hiện lại';
  if (!r.done && !r.failed) return action === 'hide' ? 'Không còn bình luận nào cần ẩn' : 'Không có bình luận nào botHub đang ẩn';
  const parts = [`Đã ${verb} ${r.done} bình luận`];
  if (r.failed) parts.push(`${r.failed} bình luận Meta từ chối`);
  if (r.remaining) parts.push(`còn ${r.remaining} bình luận, bấm lại để làm tiếp`);
  return `${parts.join(', ')}.`;
}
