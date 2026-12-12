// Danh mục sản phẩm cho công cụ của bot. Facebook, Instagram, WhatsApp, Zalo OA: Sapo (giá, tồn, mã biến thể, tạo đơn được).
// Shopee, TikTok Seller: danh mục sàn qua cầu nối (chỉ tìm và gửi thẻ, không tạo đơn hộ được vì API sàn không cho).
import type { BridgeSource } from '../types.js';
import type { SapoClient, SapoVariant } from '../../lib/sapo/client.js';
import type { ProductFacts } from '../../lib/sapo/product-facts.js';
import { ORIGIN_LABEL, originMatcher, type ProductOrigin } from '../../lib/product-origins.js';
import { catalogOverview, similarProducts } from './catalog-overview.js';
import type { CatalogSource } from './store.js';

/** Bot nói với khách chỉ dùng sản phẩm đang hiện trên web (danh mục còn giữ hàng chỉ bán ở cửa hàng cho nhân viên) */
const onWeb = (items: SapoVariant[]): SapoVariant[] => items.filter((v) => v.published !== false);

/** Tên các phân loại (vị, cỡ) đang bán trên web của một sản phẩm; chỉ trả khi có từ 2 phân loại trở lên. */
export function productVariants(catalog: SapoVariant[], productId: string | null): string[] {
  if (!productId) return [];
  const names = [...new Set(onWeb(catalog).filter((v) => v.product_id === productId).map((v) => (v.variant ?? '').trim()).filter(Boolean))];
  return names.length >= 2 ? names : [];
}

export interface CatalogItem {
  id: string;
  product_id: string | null;
  title: string;
  sku: string | null;
  /** Giá thấp nhất (VND); null = nguồn không trả giá */
  price_vnd: number | null;
  /** Giá cao nhất khi sản phẩm sàn có nhiều mức giá */
  price_max_vnd: number | null;
  stock: number | null;
  description?: string | null;
  /** Thành phần, hướng dẫn sử dụng tách từ mô tả đầy đủ (chỉ Sapo, chỉ ở detail) */
  facts?: ProductFacts;
  /** Tên các phân loại (vị, cỡ) đang bán của cùng sản phẩm, khi có từ 2 trở lên (chỉ Sapo, chỉ ở detail): mô tả dùng chung cho mọi phân loại */
  variants?: string[];
  /** Nguồn gốc theo danh sách Quản trị tải lên (xách tay / tem phụ); không có trong danh sách thì không có */
  origin?: string | null;
}

export interface Catalog {
  source: CatalogSource;
  /** Dựng giỏ và đơn nháp được (chỉ Sapo) */
  canOrder: boolean;
  /** Gửi thẻ sản phẩm của gian được (chỉ sàn) */
  canSendCard: boolean;
  search(q: string, limit: number): Promise<CatalogItem[]>;
  /** null = không thấy, hoặc nguồn không có lệnh xem chi tiết */
  detail(id: string): Promise<CatalogItem | null>;
  /** Xem danh mục theo nhóm (chỉ Sapo); prices nhận mọi giá đưa cho AI */
  overview?(nhom: string | null, prices: (...n: number[]) => void): Promise<unknown>;
  /** Tên sản phẩm gần đúng khi tìm ra 0 (chỉ Sapo) */
  similar?(q: string): Promise<string[]>;
}

/**
 * Danh mục Sapo. `origins` đọc danh sách nguồn gốc của bot (một lần mỗi lượt, lười: chỉ khi công cụ cần), gắn `origin` cho từng sản phẩm.
 */
export function sapoCatalog(client: SapoClient, origins?: () => Promise<ProductOrigin[]>): Catalog {
  let matcher: Promise<(item: { sku: string | null; title: string }) => ProductOrigin | null> | null = null;
  const originOf = async (v: { sku: string | null; title: string }): Promise<string | null> => {
    if (!origins) return null;
    matcher ??= origins().then(originMatcher, () => () => null);
    const o = (await matcher)(v);
    return o ? ORIGIN_LABEL[o.kind] + (o.note ? ` (${o.note})` : '') : null;
  };
  const item = async (v: SapoVariant, description?: string | null): Promise<CatalogItem> => ({
    id: v.variant_id, product_id: v.product_id, title: v.title, sku: v.sku, price_vnd: v.price_vnd, price_max_vnd: null, stock: v.stock,
    ...(description !== undefined ? { description } : {}), ...(v.facts ? { facts: v.facts } : {}), origin: await originOf(v),
  });
  return {
    source: 'sapo',
    canOrder: true,
    canSendCard: false,
    async search(q, limit) {
      return Promise.all((await client.searchVariants(q, limit)).map((v) => item(v)));
    },
    async detail(id) {
      const v = await client.getVariant(id);
      // Sản phẩm không đăng web: bot không giới thiệu với khách
      if (!v || v.published === false) return null;
      const variants = productVariants(await client.listCatalog().catch(() => []), v.product_id);
      return { ...(await item(v, v.description ?? null)), ...(variants.length ? { variants } : {}) };
    },
    async overview(nhom, prices) {
      return catalogOverview(onWeb(await client.listCatalog()), nhom, prices);
    },
    async similar(q) {
      return similarProducts(onWeb(await client.listCatalog()), q);
    },
  };
}

/** Một trang sản phẩm của cầu nối (đã lọc chặt ở bridge-products). */
export interface BridgeProduct {
  id: string;
  title: string;
  price_min: number | null;
  price_max: number | null;
  currency: string;
  stock: number | null;
  skus?: string[];
}
export type BridgeProductsFn = (k: { source: BridgeSource; account: string; q: string; cursor: null }) => Promise<
  { ok: true; supported: true; page: { products: BridgeProduct[] } } | { ok: true; supported: false } | { ok: false; error: string }
>;

export function bridgeCatalog(source: BridgeSource, account: string, products: BridgeProductsFn): Catalog {
  return {
    source: 'bridge',
    canOrder: false,
    canSendCard: true,
    async search(q, limit) {
      const r = await products({ source, account, q, cursor: null });
      if (!r.ok) throw new Error('chưa lấy được danh sách sản phẩm của gian, thử lại sau');
      if (!r.supported) throw new Error('app nguồn của gian chưa có danh sách sản phẩm');
      return r.page.products.slice(0, limit).map((p) => ({
        // SKU đầu tiên của sản phẩm sàn: đủ để dò sang sản phẩm cùng SKU ở Sapo (mọi phân loại chung một mô tả)
        id: p.id, product_id: p.id, title: p.title, sku: p.skus?.[0] ?? null,
        // Chỉ nhận giá VND; tiền khác thì không nêu giá
        price_vnd: p.currency === 'VND' ? p.price_min : null, price_max_vnd: p.currency === 'VND' ? p.price_max : null, stock: p.stock,
      }));
    },
    // Cầu nối không có lệnh chi tiết theo mã: công cụ dùng bản đã thấy lúc tìm
    detail: async () => null,
  };
}
