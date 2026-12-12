// Gộp kết quả tìm sản phẩm theo sản phẩm cha (phần tính, không vẽ): dùng chung cho hộp "Gửi sản phẩm" và ô tìm của màn tạo đơn.
// Máy chủ trả biến thể liền nhau theo sản phẩm (product_id), kèm product_title và hit (biến thể khớp riêng từ khoá).
// Sản phẩm một biến thể hiện phẳng. Tự mở khi kết quả chỉ 1–2 sản phẩm, hoặc khi từ khoá khớp riêng một biến thể (SKU, mã vạch, tên biến thể).

export interface GroupableProduct {
  id: string; title: string; sku: string | null; variant: string | null; price_vnd: number; image_url: string | null; stock_at_location: number | null;
  /** Máy chủ cũ không trả: coi mỗi biến thể là một sản phẩm */
  product_id?: string; product_title?: string; hit?: boolean;
}

export interface ProductGroup<T extends GroupableProduct> {
  key: string;
  title: string;
  image_url: string | null;
  variants: T[];
  minPrice: number;
  maxPrice: number;
  /** Tổng tồn có thể bán ở kho đang xem (chỉ cộng số dương); null khi không biến thể nào có số tồn */
  stock: number | null;
  hasHit: boolean;
}

export function groupProducts<T extends GroupableProduct>(list: T[]): ProductGroup<T>[] {
  const byKey = new Map<string, ProductGroup<T>>();
  for (const p of list) {
    const key = p.product_id ?? p.id;
    let g = byKey.get(key);
    if (!g) {
      g = { key, title: p.product_title ?? p.title, image_url: p.image_url, variants: [], minPrice: p.price_vnd, maxPrice: p.price_vnd, stock: null, hasHit: false };
      byKey.set(key, g);
    }
    g.variants.push(p);
    g.image_url ??= p.image_url;
    g.minPrice = Math.min(g.minPrice, p.price_vnd);
    g.maxPrice = Math.max(g.maxPrice, p.price_vnd);
    if (p.stock_at_location !== null) g.stock = (g.stock ?? 0) + Math.max(0, p.stock_at_location);
    if (p.hit) g.hasHit = true;
  }
  return [...byKey.values()];
}

/** Nhóm mở sẵn: kết quả chỉ 1–2 sản phẩm thì mở hết; còn lại mở nhóm có biến thể khớp riêng từ khoá */
export function autoOpenKeys<T extends GroupableProduct>(groups: ProductGroup<T>[]): Set<string> {
  const multi = groups.filter((g) => g.variants.length > 1);
  return new Set((groups.length <= 2 ? multi : multi.filter((g) => g.hasHit)).map((g) => g.key));
}

/** Một dòng hiển thị sau khi trải nhóm: dòng sản phẩm cha (nhiều biến thể) hoặc dòng biến thể (child = nằm trong nhóm đang mở) */
export type GroupRow<T extends GroupableProduct> = { kind: 'group'; group: ProductGroup<T> } | { kind: 'variant'; product: T; child: boolean };

export function flattenGroups<T extends GroupableProduct>(groups: ProductGroup<T>[], open: Set<string>): GroupRow<T>[] {
  const rows: GroupRow<T>[] = [];
  for (const g of groups) {
    if (g.variants.length === 1) { rows.push({ kind: 'variant', product: g.variants[0]!, child: false }); continue; }
    rows.push({ kind: 'group', group: g });
    if (open.has(g.key)) for (const p of g.variants) rows.push({ kind: 'variant', product: p, child: true });
  }
  return rows;
}
