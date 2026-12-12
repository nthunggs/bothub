// Ghi và đọc lịch sử thay đổi cài đặt (bảng audit_log). Mỗi dòng: entity = pk_setting:<nhóm>, entity_id = id gian.
import { one, query } from '../../db/index.js';
import { audit } from '../audit.js';
import { describeValue, isSettingKey, SETTINGS } from './registry.js';

export type HistoryTab = 'general' | 'tag' | 'reply' | 'rotation' | 'tools';
export const HISTORY_TABS: { key: HistoryTab; label: string }[] = [
  { key: 'general', label: 'Cài đặt chung' },
  { key: 'tag', label: 'Thẻ hội thoại' },
  { key: 'reply', label: 'Hỗ trợ trả lời' },
  { key: 'rotation', label: 'Chế độ xoay vòng' },
  { key: 'tools', label: 'Công cụ' },
];

/** Nhóm ghi nhật ký → tab lịch sử. Giao diện gộp vào Cài đặt chung. */
export type AuditGroup = HistoryTab | 'display';
const TAB_OF: Record<AuditGroup, HistoryTab> = { general: 'general', display: 'general', tag: 'tag', reply: 'reply', rotation: 'rotation', tools: 'tools' };
export const ENTITY_PREFIX = 'pk_setting:';
const entityOf = (g: AuditGroup): string => `${ENTITY_PREFIX}${g}`;

/** Hành động nhật ký mà dòng lịch sử có thể khôi phục: đổi giá trị tuỳ chọn, và chính lần khôi phục. */
export const SETTING_UPDATE = 'PK_SETTING_UPDATE';
export const SETTING_RESTORE = 'PK_SETTING_RESTORE';
/** Khoá phụ ghi trong `after` của dòng khôi phục: mã dòng lịch sử gốc. Không phải tuỳ chọn. */
export const RESTORED_FROM = 'restored_from';

/** Các khoá giá trị cũ của một dòng nhật ký, hoặc [] nếu loại dòng này không khôi phục được (thẻ, mẫu, xoay vòng…). */
export function restoreKeysOf(action: string, before: Record<string, unknown> | null): string[] {
  if ((action !== SETTING_UPDATE && action !== SETTING_RESTORE) || !before || typeof before.event === 'string') return [];
  return Object.keys(before).filter((k) => k !== RESTORED_FROM);
}
/** Có ít nhất một khoá còn trong registry thì mới đáng hiện nút khôi phục. */
const isRestorable = (action: string, before: Record<string, unknown> | null): boolean => restoreKeysOf(action, before).some(isSettingKey);

export function recordSetting(userId: number, group: AuditGroup, pageId: number, action: string, before: Record<string, unknown> | undefined, after: Record<string, unknown>): Promise<void> {
  return audit(userId, action, entityOf(group), pageId, before, after);
}

const EVENTS: Record<string, string> = {
  label_create: 'Đã thêm thẻ',
  label_update: 'Đã cập nhật thẻ',
  label_archive: 'Đã ngưng sử dụng thẻ',
  label_restore: 'Đã dùng lại thẻ',
  label_order: 'Đã sắp xếp lại thẻ',
  topic_create: 'Đã thêm chủ đề câu trả lời nhanh',
  topic_update: 'Đã cập nhật chủ đề câu trả lời nhanh',
  topic_delete: 'Đã xoá chủ đề câu trả lời nhanh',
  topic_order: 'Đã sắp xếp lại chủ đề câu trả lời nhanh',
  reply_create: 'Đã thêm mẫu trả lời nhanh',
  reply_update: 'Đã cập nhật mẫu trả lời nhanh',
  reply_delete: 'Đã xoá mẫu trả lời nhanh',
  staff_info: 'Đã cập nhật thông tin nhân viên',
  ip_allowlist: 'Đã cập nhật giới hạn IP truy cập',
  status: 'Đã đổi trạng thái nhận hội thoại',
  mark_all_read: 'Đã đánh dấu đã đọc toàn bộ',
  bulk_label: 'Đã gắn thẻ hàng loạt',
  comment_visibility: 'Đã ẩn, hiện bình luận hàng loạt',
};

export const ROTATION_LABELS: Record<string, string> = {
  mode: 'Chế độ phân công',
  view_own_only: 'Nhân viên chỉ xem được hội thoại được chia cho mình',
  view_include_unassigned: 'Xem hội thoại được chia cho mình và chưa được chia cho ai',
  view_outside_all: 'Người không nằm trong danh sách xem được tất cả',
  auto_assign_first_replier: 'Tự động phân công cho nhân viên trả lời tin nhắn đầu tiên',
  group_transfer: 'Chuyển hội thoại cho nhóm khác',
  fixed_group_index: 'Phân công cố định cho 01 nhóm',
  split_mode: 'Cách thức chia hội thoại',
  shuffle: 'Xáo trộn danh sách nhân viên',
  primary_count: 'Số lượng tài khoản chính mỗi hội thoại',
  extra_assign: 'Phân công thêm nếu hội thoại chưa được đọc',
  max_waiting: 'Số lượng hội thoại chờ đọc tối đa mỗi tài khoản',
  assign_time: 'Thời gian phân công hội thoại',
  auto_shift: 'Chia ca tự động',
  staff: 'Danh sách tài khoản',
  groups: 'Nhóm nhân viên',
  shifts: 'Ca làm việc',
};

export interface HistoryChange {
  label: string;
  before: string | null;
  after: string | null;
}

const show = (v: unknown): string => (v === null || v === undefined ? 'Trống' : typeof v === 'boolean' ? (v ? 'Bật' : 'Tắt') : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Dòng thay đổi để hiển thị, dựng từ before/after đã ghi. */
export function changesOf(before: Record<string, unknown> | null, after: Record<string, unknown> | null): HistoryChange[] {
  const a = after ?? {};
  const b = before ?? {};
  if (typeof a.event === 'string') {
    const detail = typeof a.detail === 'string' ? a.detail : typeof a.name === 'string' ? a.name : null;
    return [{ label: EVENTS[a.event] ?? a.event, before: typeof b.detail === 'string' ? b.detail : null, after: detail }];
  }
  return Object.keys(a).filter((k) => k !== RESTORED_FROM).map((k) => {
    const label = isSettingKey(k) ? SETTINGS[k].label : (ROTATION_LABELS[k] ?? k);
    const fmt = (v: unknown, has: boolean): string | null => (!has ? null : isSettingKey(k) ? describeValue(k, v) : show(v));
    return { label, before: fmt(b[k], Object.hasOwn(b, k)), after: fmt(a[k], true) };
  });
}

export interface HistoryEntry {
  id: number;
  user_name: string | null;
  at: string;
  code: string;
  changes: HistoryChange[];
  /** Có nút "Khôi phục giá trị trước" */
  restorable: boolean;
  /** Dòng này là lần khôi phục từ dòng lịch sử có mã này */
  restored_from: number | null;
}

export async function loadHistory(pageId: number, tab: HistoryTab, limit: number, beforeId: number | null): Promise<HistoryEntry[]> {
  const groups = (Object.keys(TAB_OF) as AuditGroup[]).filter((g) => TAB_OF[g] === tab).map(entityOf);
  const rows = await query<{ id: number; action: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null; created_at: string; user_name: string | null }>(
    `SELECT a.id, a.action, a.before, a.after, a.created_at, u.display_name AS user_name
     FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
     WHERE a.entity = ANY($1::text[]) AND a.entity_id = $2 AND ($3::bigint IS NULL OR a.id < $3)
     ORDER BY a.id DESC LIMIT $4`,
    [groups, String(pageId), beforeId, limit],
  );
  return rows.map((r) => {
    const from = Number(r.after?.[RESTORED_FROM]);
    return {
      id: Number(r.id),
      user_name: r.user_name,
      at: r.created_at,
      code: r.action,
      changes: changesOf(r.before, r.after),
      restorable: isRestorable(r.action, r.before),
      restored_from: Number.isInteger(from) && from > 0 ? from : null,
    };
  });
}

/** Một dòng lịch sử của đúng gian (id sai hay của gian khác: null), kèm giá trị trước thô. */
export async function loadHistoryEntry(pageId: number, id: number): Promise<{ id: number; action: string; before: Record<string, unknown> | null } | null> {
  const row = await one<{ id: number; action: string; before: Record<string, unknown> | null }>(
    "SELECT id, action, before FROM audit_log WHERE id=$1 AND entity_id=$2 AND entity LIKE 'pk_setting:%'",
    [id, String(pageId)],
  );
  return row ? { id: Number(row.id), action: row.action, before: row.before } : null;
}
