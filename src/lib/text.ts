// Tiện ích chữ tiếng Việt dùng chung: chuẩn hoá, tách từ, độ giống Dice.

/** Chữ thường, bỏ dấu (NFD), đ -> d. Dùng để so khớp, không dùng để hiển thị. */
export function normalizeVi(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase();
}

/** Tách thành các từ chữ/số đã chuẩn hoá. */
export function tokenize(s: string): string[] {
  return normalizeVi(s)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Hệ số Dice trên tập từ, 0..1. Hai chuỗi rỗng coi như 0. */
export function diceSimilarity(a: string, b: string): number {
  const ta = new Set(tokenize(a));
  const tb = new Set(tokenize(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return (2 * inter) / (ta.size + tb.size);
}
