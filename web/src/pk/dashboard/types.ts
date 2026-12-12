// Kiểu dữ liệu của Bảng điều khiển (khớp src/server/api/pk/dashboard.ts).
export interface DashboardPage {
  id: number;
  name: string;
  platform: string;
  code: string | null;
  pancake_page_id: string;
  pinned: boolean;
  hidden: boolean;
  color: string | null;
  /** Địa chỉ nội bộ của logo gian; null khi chưa có */
  avatar_url: string | null;
}

export interface PageGroup {
  id: number;
  name: string;
  page_ids: number[];
}

export interface DashboardResponse {
  pages: DashboardPage[];
  groups: PageGroup[];
  can_connect: boolean;
}
