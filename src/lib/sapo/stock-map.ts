// Bản đồ tồn "có thể bán" theo kho (biến thể → số) giữ trong bộ nhớ máy chủ, để màn tìm sản phẩm không gọi Sapo mỗi lần gõ.
// - Một lần tải đọc hết các trang của kho đó (khoảng 18 trang, vài giây); tải đồng thời cho cùng kho chỉ chạy một lần.
// - Tươi 3 phút; quá hạn thì trả ngay bản cũ và làm mới ở nền. Tải lỗi thì giữ bản cũ, chưa có bản nào thì thử lại ở lần hỏi sau.
// - Kho không ai hỏi 30 phút thì bỏ bản đồ.
export const STOCK_FRESH_MS = 3 * 60_000;
export const STOCK_IDLE_MS = 30 * 60_000;

interface Entry {
  map: Map<string, number> | null;
  loadedAt: number;
  usedAt: number;
  loading: Promise<void> | null;
}

export interface StockView {
  /** null khi lần tải đầu của kho này chưa xong */
  map: Map<string, number> | null;
  /** Đang tải (lần đầu hoặc làm mới ở nền): bên gọi có thể chờ rồi hỏi lại */
  loading: Promise<void> | null;
}

export function createStockMapCache(now: () => number = Date.now) {
  const entries = new Map<string, Entry>();

  const start = (key: string, e: Entry, load: () => Promise<Map<string, number>>): void => {
    if (e.loading) return;
    e.loading = load()
      .then((m) => {
        e.map = m;
        e.loadedAt = now();
      })
      .catch(() => {
        // Giữ bản cũ; chưa có bản nào thì bỏ mục để lần hỏi sau tải lại
        if (!e.map && entries.get(key) === e) entries.delete(key);
      })
      .finally(() => {
        e.loading = null;
      });
  };

  return {
    /** Bản đồ tồn của kho (khoá = cửa hàng + kho). Chưa có thì bắt đầu tải; quá hạn thì làm mới ở nền. */
    get(key: string, load: () => Promise<Map<string, number>>): StockView {
      const t = now();
      for (const [k, e] of entries) if (t - e.usedAt > STOCK_IDLE_MS && !e.loading) entries.delete(k);
      let e = entries.get(key);
      if (!e) {
        e = { map: null, loadedAt: 0, usedAt: t, loading: null };
        entries.set(key, e);
      }
      e.usedAt = t;
      if (!e.map || t - e.loadedAt >= STOCK_FRESH_MS) start(key, e, load);
      return { map: e.map, loading: e.loading };
    },
    clear: (): void => entries.clear(),
  };
}

export const stockMaps = createStockMapCache();
