// Màu thẻ: Pancake cho chọn màu tự do, API cũ chỉ biết 6 tông (0–5). Mỗi thẻ lưu cả màu hex lẫn tông gần nhất.
import { z } from 'zod';

export const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Màu phải dạng #rrggbb').transform((s) => s.toLowerCase());

/** Tông gần nhất của giao diện cũ: 0 xanh lá, 1 vàng, 2 xanh dương, 3 đỏ, 4 tím, 5 xám. */
export function toneOfColor(hex: string): number {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return 5;
  const [r, g, b] = [m[1]!, m[2]!, m[3]!].map((h) => parseInt(h, 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (max === 0 || d / max < 0.18) return 5;
  let h: number;
  if (d === 0) h = 0;
  else if (max === r) h = 60 * (((g - b) / d + 6) % 6);
  else if (max === g) h = 60 * ((b - r) / d + 2);
  else h = 60 * ((r - g) / d + 4);
  if (h >= 340 || h < 20) return 3;
  if (h < 75) return 1;
  if (h < 170) return 0;
  if (h < 262) return 2;
  return 4;
}

/** Màu hiển thị khi thẻ chưa có hex (thẻ tạo từ API cũ): theo tông. */
export const TONE_COLORS = ['#52c41a', '#faad14', '#1677ff', '#f5222d', '#722ed1', '#8c8c8c'] as const;
export const colorOfLabel = (color: string | null, tone: number): string => color ?? TONE_COLORS[tone] ?? TONE_COLORS[5];
