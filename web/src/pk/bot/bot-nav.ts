// Mục con của khu Bot: thứ tự, nhãn, quyền thấp nhất. Dùng cho cột mục bên trái và cho các lối cũ (/hoi-thoai, /kenh...).
import { atLeast } from '../../auth';
import type { Role, User } from '../../types';

export type BotKey = 'tong-quan' | 'hoi-thoai' | 'so-tay' | 'thu-bot' | 'kenh' | 'cai-dat';

export interface BotNavItem {
  key: BotKey;
  label: string;
  /** Vai thấp nhất thấy và vào được mục này (Chăm sóc khách chỉ đọc Sổ tay) */
  min: Role;
}

export const BOT_NAV: readonly BotNavItem[] = [
  // Tổng quan: số trong ngày, cột 24 giờ, từng gian (cùng quyền với /stats/today)
  { key: 'tong-quan', label: 'Tổng quan', min: 'lead' },
  { key: 'hoi-thoai', label: 'Hội thoại bot', min: 'lead' },
  { key: 'so-tay', label: 'Sổ tay', min: 'agent' },
  { key: 'thu-bot', label: 'Thử bot', min: 'lead' },
  // Connect (kết nối kênh, thêm gian, gắn bot): chỉ Quản trị
  { key: 'kenh', label: 'Connect', min: 'admin' },
  { key: 'cai-dat', label: 'Cài đặt bot', min: 'admin' },
];

/** Kênh và page nằm ở /connect (địa chỉ đã chọn); các mục khác dưới /bot/ để mục Bot trên thanh trên sáng. */
export const botPath = (key: BotKey): string => (key === 'kenh' ? '/connect' : `/bot/${key}`);

export const botNavFor = (user: Pick<User, 'role'>): BotNavItem[] => BOT_NAV.filter((n) => atLeast(user, n.min));

/** Mục trong cột trái khu Bot: Connect (/connect) đứng riêng trên thanh trên, không nằm trong cột này. */
export const botMenuFor = (user: Pick<User, 'role'>): BotNavItem[] => botNavFor(user).filter((n) => n.key !== 'kenh');

/** Trang Bot đầu tiên vai này vào được; null khi không có (không xảy ra với vai agent trở lên). */
export function botHome(user: Pick<User, 'role'>): string | null {
  const first = botMenuFor(user)[0];
  return first ? botPath(first.key) : null;
}

export const canOpenBot = (user: Pick<User, 'role'>, key: BotKey): boolean => botNavFor(user).some((n) => n.key === key);
