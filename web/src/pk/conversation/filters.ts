// Trạng thái các bộ lọc của dải lọc và ô lọc thẻ, và cách đổi thành tham số của /api/pk/conversation/list. Hàm thuần.

export type CommentFilter = 'all' | 'no_dm' | 'order_marked' | 'livestream' | 'not_livestream';
export type UnansweredFilter = 'newest' | 'longest' | 'read' | 'near_due';
export type DoneFilter = 'open' | 'done' | 'all';
export type Mode = 'and' | 'or';

export interface Filters {
  q: string;
  unread: boolean;
  /** Nút 3 (bình luận) hoặc nút 4 (tin nhắn) */
  kind: 'comment' | 'message' | null;
  comment: CommentFilter | null;
  rated: boolean;
  phone: 'has' | 'none' | null;
  star: boolean;
  unanswered: UnansweredFilter | null;
  timeField: 'created' | 'updated';
  from: string | null;
  to: string | null;
  source: 'post' | 'ads' | 'website' | null;
  sourceIds: string[];
  sourceMode: Mode;
  staff: number[];
  staffMode: Mode;
  staffNone: boolean;
  staffMe: boolean;
  staffBot: boolean;
  done: DoneFilter;
  tagIn: number[];
  tagOut: number[];
  tagMode: Mode;
  noTag: boolean;
  sysIn: ('draft' | 'check')[];
  sysOut: ('draft' | 'check')[];
}

export const EMPTY_FILTERS: Filters = {
  q: '', unread: false, kind: null, comment: null, rated: false, phone: null, star: false, unanswered: null,
  timeField: 'updated', from: null, to: null, source: null, sourceIds: [], sourceMode: 'or',
  staff: [], staffMode: 'or', staffNone: false, staffMe: false, staffBot: false, done: 'open',
  tagIn: [], tagOut: [], tagMode: 'or', noTag: false, sysIn: [], sysOut: [],
};

/** Số bộ lọc đang bật (không tính ô tìm), cho dấu chấm báo trên nút "Tất cả". */
export function activeCount(f: Filters): number {
  return [
    f.unread, f.kind !== null, f.rated, f.phone !== null, f.star, f.unanswered !== null, f.from !== null || f.to !== null,
    f.source !== null, f.staff.length > 0 || f.staffNone || f.staffMe || f.staffBot, f.done !== 'open',
    f.tagIn.length + f.tagOut.length + f.sysIn.length + f.sysOut.length > 0 || f.noTag,
  ].filter(Boolean).length;
}

/**
 * Chuỗi tham số gửi máy chủ. Đang tìm kiếm thì bỏ hết bộ lọc khác và tìm trong cả hội thoại đã xong
 * (Pancake không cho dùng tìm kiếm cùng lúc với bộ lọc).
 */
export function toQuery(f: Filters, pageIds: number[], opts: { unreadFirst: boolean }): URLSearchParams {
  const sp = new URLSearchParams();
  if (pageIds.length) sp.set('page_ids', pageIds.join(','));
  if (!opts.unreadFirst) sp.set('unread_first', '0');
  const q = f.q.trim();
  if (q) {
    sp.set('q', q);
    sp.set('done', 'all');
    return sp;
  }
  if (f.unread) sp.set('unread', '1');
  if (f.kind) sp.set('kind', f.kind);
  if (f.comment && f.kind === 'comment') sp.set('comment', f.comment);
  if (f.rated) sp.set('rated', '1');
  if (f.phone) sp.set('phone', f.phone);
  if (f.star) sp.set('star', '1');
  if (f.unanswered) sp.set('unanswered', f.unanswered);
  if (f.from || f.to) {
    sp.set('time_field', f.timeField);
    if (f.from) sp.set('from', f.from);
    if (f.to) sp.set('to', f.to);
  }
  if (f.source) {
    sp.set('source', f.source);
    if (f.sourceIds.length) sp.set('source_ids', f.sourceIds.join(','));
    sp.set('source_mode', f.sourceMode);
  }
  if (f.staff.length) sp.set('staff', f.staff.join(','));
  if (f.staff.length > 1) sp.set('staff_mode', f.staffMode);
  if (f.staffNone) sp.set('staff_none', '1');
  if (f.staffMe) sp.set('staff_me', '1');
  if (f.staffBot) sp.set('staff_bot', '1');
  if (f.done !== 'open') sp.set('done', f.done);
  if (f.tagIn.length) sp.set('tag_in', f.tagIn.join(','));
  if (f.tagOut.length) sp.set('tag_out', f.tagOut.join(','));
  if (f.sysIn.length) sp.set('sys_in', f.sysIn.join(','));
  if (f.sysOut.length) sp.set('sys_out', f.sysOut.join(','));
  if (f.tagIn.length + f.sysIn.length > 1) sp.set('tag_mode', f.tagMode);
  if (f.noTag) sp.set('no_tag', '1');
  return sp;
}
