// Phần thuần của Bảng điều khiển: tìm, đếm theo nền tảng, sắp thẻ. Không phụ thuộc React để kiểm bằng vitest.
import type { DashboardPage } from './types';

/** Bỏ dấu, về chữ thường, để "gym" khớp "Gym VN" và "dai ly" khớp "Đại Lý". */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();
}

/** Tìm theo tên, mã gian trên sàn, ký hiệu gian (codeOf trả ký hiệu hiển thị). Ô trống = giữ hết. */
export function matchPage(p: DashboardPage, q: string, codeOf: (p: DashboardPage) => string): boolean {
  const k = fold(q);
  if (!k) return true;
  return [p.name, p.pancake_page_id, p.code ?? '', codeOf(p)].some((v) => fold(v).includes(k));
}

export interface PlatformTab {
  key: string;
  count: number;
}

/** Thứ tự cố định của tab nền tảng (Bảng điều khiển và hộp gộp trang); nền tảng lạ có gian thì nối sau. */
export const PLATFORM_ORDER = ['facebook', 'instagram', 'whatsapp', 'shopee', 'tiktok_shop', 'tiktok', 'zalo_oa', 'zalo_personal'] as const;

/** Nhãn tab riêng khi nhãn chung của nền tảng dễ nhầm (hiện chưa cần: TikTok Social và TikTok Seller đã tách tên). */
const TAB_LABEL: Record<string, string> = {};

export function tabLabelOverride(platform: string): string | null {
  return TAB_LABEL[platform] ?? null;
}

/** Tab nền tảng: "all" đứng đầu, rồi bộ nền tảng cố định (số đếm 0 vẫn có tab), rồi nền tảng lạ đang có gian. */
export function platformTabs(pages: DashboardPage[]): PlatformTab[] {
  const counts = new Map<string, number>();
  for (const p of pages) counts.set(p.platform, (counts.get(p.platform) ?? 0) + 1);
  const fixed: string[] = [...PLATFORM_ORDER];
  const extra = [...counts.keys()].filter((k) => !fixed.includes(k)).sort();
  return [{ key: 'all', count: pages.length }, ...[...fixed, ...extra].map((key) => ({ key, count: counts.get(key) ?? 0 }))];
}

/** Lọc gian theo tab ('all' = hết). */
export function pagesOfTab(pages: DashboardPage[], tab: string): DashboardPage[] {
  return tab === 'all' ? pages : pages.filter((p) => p.platform === tab);
}

/** Bật/tắt một gian trong danh sách đã chọn (không đổi mảng gốc). */
export function toggleId(selected: number[], id: number): number[] {
  return selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
}

/** Chọn tất cả gian trong `ids` (tab hiện tại); nếu đã chọn đủ thì bỏ chọn đúng nhóm đó. Gian ngoài `ids` giữ nguyên. */
export function toggleAllIn(selected: number[], ids: number[]): number[] {
  if (ids.length > 0 && ids.every((id) => selected.includes(id))) return selected.filter((id) => !ids.includes(id));
  return [...new Set([...selected, ...ids])];
}

/** Gian ghim lên đầu, còn lại giữ thứ tự máy chủ đã sắp (nền tảng, tên). */
export function pinnedFirst(pages: DashboardPage[]): DashboardPage[] {
  return [...pages].sort((a, b) => Number(b.pinned) - Number(a.pinned));
}

export const MERGE_MIN = 2;

export function mergePath(ids: number[]): string {
  return `/p/multi?ids=${ids.join(',')}`;
}
