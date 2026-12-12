// Bảng quyền 12 ô của trang Phân quyền (chỉ đọc). Nguồn: bảng vai và quyền đã duyệt; vai và phạm vi gian lấy từ hub.
import type { Role } from '../access.js';

/** yes ✓ có · part ◐ một phần · no — không · soon tính năng ngoài phạm vi, ô để mờ */
export type Grant = 'yes' | 'part' | 'no' | 'soon';

export interface PermissionColumn {
  key: string;
  group: 'Bài viết' | 'Sao lưu' | 'Cài đặt' | 'Thống kê' | 'Media & File';
  label: string;
  /** Ghi chú cho ô "một phần" */
  partNote?: string;
}

export const PERMISSION_COLUMNS: PermissionColumn[] = [
  { key: 'post_phone', group: 'Bài viết', label: 'Tải xuống số điện thoại' },
  { key: 'post_comment', group: 'Bài viết', label: 'Tải xuống bình luận' },
  { key: 'backup_messages', group: 'Sao lưu', label: 'Tin nhắn từ hội thoại' },
  { key: 'backup_calls', group: 'Sao lưu', label: 'Cuộc gọi và ghi âm' },
  { key: 'backup_customers', group: 'Sao lưu', label: 'Thông tin khách hàng' },
  { key: 'set_general', group: 'Cài đặt', label: 'Cài đặt chung', partNote: 'Chỉ đổi được tuỳ chọn cá nhân: thông báo, âm báo, đẩy tin chưa đọc lên đầu, chuyển nhanh tin chưa đọc, hiển thị. Giờ làm việc, bình luận, nhắn riêng, đánh giá Google, chữ ký, công cụ: chỉ Quản trị.' },
  { key: 'set_tag', group: 'Cài đặt', label: 'Cài đặt thẻ', partNote: 'Chỉ đổi được cách hiện và lọc thẻ. Thêm, sửa thẻ: chỉ Quản trị.' },
  { key: 'set_reply', group: 'Cài đặt', label: 'Hỗ trợ trả lời', partNote: 'Chỉ đổi được cách gợi ý và gửi mẫu trả lời nhanh. Thêm, sửa mẫu và chủ đề: chỉ Quản trị.' },
  { key: 'set_rotation', group: 'Cài đặt', label: 'Chế độ xoay vòng', partNote: 'Chỉ đổi trạng thái nhận việc của mình (Trưởng nhóm CS đổi được của người khác trong gian). Chế độ, danh sách người nhận, tỉ lệ, ca: chỉ Quản trị.' },
  { key: 'set_ai', group: 'Cài đặt', label: 'Trợ lý AI', partNote: 'Sửa và bật tắt câu mẫu của bot, thử bot, hạ chế độ bot. Không nâng lên Tự động, không sửa nguồn giá, khoá AI, ngân sách.' },
  { key: 'stat_view', group: 'Thống kê', label: 'Xem thống kê' },
  { key: 'media', group: 'Media & File', label: 'Đồng bộ, thay đổi tệp dùng chung' },
];

export interface PermissionRow {
  /** Vai ở hub; 'none' = chưa có vai (Mất quyền) */
  role: Role | 'none';
  label: string;
  locked: boolean;
  grants: Record<string, Grant>;
}

const Y: Grant = 'yes', P: Grant = 'part', N: Grant = 'no', S: Grant = 'soon';

const grants = (v: Grant[]): Record<string, Grant> => Object.fromEntries(PERMISSION_COLUMNS.map((c, i) => [c.key, v[i]!]));

//                                  tải SĐT, tải BL, sl tin, sl gọi, sl khách, chung, thẻ, trả lời, xoay vòng, AI, thống kê, media
// Thống kê chỉ Quản lý trở lên; cài đặt hệ thống, gửi tin hàng loạt, Connect chỉ Quản trị (duyệt 08/12/2026).
export const PERMISSION_ROWS: PermissionRow[] = [
  { role: 'admin', label: 'Quản trị', locked: false, grants: grants([Y, Y, Y, S, Y, Y, Y, Y, Y, Y, Y, Y]) },
  { role: 'manager', label: 'Quản lý', locked: true, grants: grants([N, Y, N, S, N, P, P, P, P, P, Y, N]) },
  { role: 'lead', label: 'Trưởng nhóm CS', locked: true, grants: grants([N, Y, N, S, N, P, P, P, P, P, N, N]) },
  { role: 'agent', label: 'Chăm sóc khách', locked: true, grants: grants([N, N, N, S, N, N, N, N, P, N, N, N]) },
  { role: 'none', label: 'Mất quyền', locked: false, grants: grants([N, N, N, N, N, N, N, N, N, N, N, N]) },
];

/** Chia vai hiệu lực của một người thành hàng của bảng ('reviewer' cũ đã được access.ts quy về 'lead'). */
export const rowKeyOf = (role: Role | null): PermissionRow['role'] => role ?? 'none';
