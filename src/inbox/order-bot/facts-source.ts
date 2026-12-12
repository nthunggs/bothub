// Cài đặt "Thành phần và hướng dẫn sử dụng" (Bot › Cài đặt bot, lưu ở settings.product_facts) và cách chọn cửa hàng nguồn cho một lượt.
// Nguồn Data là ĐÚNG MỘT cửa hàng: một cửa hàng Sapo (mô tả sản phẩm), hoặc một cửa hàng Shopify (tra theo SKU, có thêm bảng nhãn theo phân loại và các mục tư vấn khác). Không trộn hai nguồn. Gian có danh mục Sapo đọc ngay ở chi_tiet_san_pham;
// gian sàn (Shopee, TikTok Shop) và gian chưa nối danh mục dò sang cửa hàng nguồn theo SKU, rồi theo tên.
import { z } from 'zod';
import type { SapoClient } from '../../lib/sapo/client.js';
import type { ShopFactsSource } from '../../lib/shopify-facts.js';
import type { BotRow } from '../../worker/repo.js';
import type { ToolboxCtx } from './tools.js';

const ProductFactsFields = z.object({
  /** Bot tự trả lời khách được dùng thành phần, hướng dẫn sử dụng (mặc định tắt). Trợ lý soạn cho nhân viên luôn dùng, vì nhân viên đọc rồi mới gửi. */
  bot_enabled: z.boolean(),
  /** Kết nối Sapo làm cửa hàng nguồn; null = Sapo của bot đang trả lời (bot không có Sapo thì không có nguồn) */
  sapo_connection_id: z.number().int().positive().nullable(),
  /** Kết nối Shopify (trang Kết nối → Shopify) làm cửa hàng nguồn, tra theo SKU; null = không dùng. Đã chọn thì sapo_connection_id phải là null */
  shopify_connection_id: z.number().int().positive().nullable(),
});
/** Mẫu khi lưu: chỉ được chọn một nguồn */
export const ProductFactsSettingsSchema = ProductFactsFields.refine((v) => !(v.sapo_connection_id && v.shopify_connection_id), 'Chỉ chọn một Nguồn Data: cửa hàng Sapo hoặc cửa hàng Shopify');
export type ProductFactsSettings = z.infer<typeof ProductFactsFields>;

export const PRODUCT_FACTS_DEFAULTS: ProductFactsSettings = { bot_enabled: false, sapo_connection_id: null, shopify_connection_id: null };

/** Đọc giá trị đã lưu, phần thiếu hay sai lấy mặc định. */
export function productFactsSettingsOf(raw: unknown): ProductFactsSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = { ...PRODUCT_FACTS_DEFAULTS };
  for (const k of Object.keys(PRODUCT_FACTS_DEFAULTS) as (keyof ProductFactsSettings)[]) {
    const r = ProductFactsFields.shape[k].safeParse(o[k]);
    if (r.success) (out as Record<string, unknown>)[k] = r.data;
  }
  // Giá trị lưu từ trước khi gom thành một ô có thể mang cả hai: cửa hàng Shopify là lựa chọn sau cùng nên giữ nó
  if (out.shopify_connection_id) out.sapo_connection_id = null;
  return out;
}

export type FactsSourceFn = (bot: BotRow | null, connectionId: number | null, shopifyConnectionId?: number | null) => Promise<NonNullable<ToolboxCtx['facts']>>;

/**
 * Cửa hàng nguồn của một lượt, đúng một nguồn:
 * - Đã chọn cửa hàng Shopify: chỉ tra ở đó theo SKU (`sapo` là null, không dò thêm ở Sapo, không dùng mô tả Sapo của gian).
 * - Không thì cửa hàng Sapo đã chọn; chưa chọn (hoặc kết nối đã bị xoá) thì Sapo của bot. Không có cửa hàng nào thì `sapo` là null:
 *   gian có danh mục Sapo vẫn đọc được ở chi_tiet_san_pham, gian sàn thì không có công cụ dò.
 * Nguồn không có thì tới sổ tay, rồi kiến thức chung (do luật của AI).
 */
export function factsSourceOf(
  sapoFor: (bot: BotRow) => SapoClient | null,
  connectionClient: (id: number) => Promise<SapoClient | null>,
  /** Cửa hàng Shopify đã chọn, tra theo SKU. Kết nối đã xoá hoặc đọc lỗi thì lượt này không có nguồn (không tự chuyển sang Sapo) */
  shopSource?: (id: number) => Promise<ShopFactsSource | null>,
): FactsSourceFn {
  return async (bot, connectionId, shopifyConnectionId) => {
    if (shopifyConnectionId) {
      const shop = shopSource ? await shopSource(shopifyConnectionId).catch(() => null) : null;
      return { sapo: null, ...(shop ? { shop } : {}) };
    }
    const chosen = connectionId ? await connectionClient(connectionId).catch(() => null) : null;
    return { sapo: chosen ?? (bot ? sapoFor(bot) : null) };
  };
}
