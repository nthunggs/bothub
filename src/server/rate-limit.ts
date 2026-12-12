// Giới hạn tần suất trong bộ nhớ (một tiến trình, đủ cho vài người dùng). Cửa sổ trượt theo mốc thời gian.
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Trả true nếu còn lượt (và ghi nhận một lượt), false nếu đã vượt. */
  take(key: string, now = Date.now()): boolean {
    const from = now - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > from);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 5000) this.sweep(from);
    return true;
  }

  private sweep(from: number): void {
    for (const [k, v] of this.hits) if (!v.some((t) => t > from)) this.hits.delete(k);
  }

  reset(): void {
    this.hits.clear();
  }
}
