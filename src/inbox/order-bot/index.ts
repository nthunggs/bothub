// Nối bot tư vấn và tạo đơn vào hộp thư: chọn danh mục theo kênh của gian, dựng client Sapo từ cấu hình nguồn giá của bot.
import { decrypt } from '../../lib/crypto.js';
import { createSapoClient, type SapoClient, type SapoConfig } from '../../lib/sapo/client.js';
import type { Source } from '../../shared/types.js';
import type { BotRow, PageRow } from '../../worker/repo.js';
import { storeOfConfig } from '../../server/sapo-links.js';
import { promoFinderOf, type PromoRowsLoader } from '../promo-pricing.js';
import { bridgeSourceOf, PRODUCT_CARD_SOURCES } from '../send.js';
import { bridgeCatalog, sapoCatalog, type BridgeProductsFn, type Catalog } from './catalog.js';
import type { ProductOrigin } from '../../lib/product-origins.js';
import type { FactsSourceFn } from './facts-source.js';
import type { OrderBotStore } from './store.js';
import type { ToolboxCtx } from './tools.js';

export interface OrderBotEnv {
  store: OrderBotStore;
  /** Client Sapo của bot (null = bot chưa có cấu hình Sapo) */
  sapoFor: (bot: BotRow) => SapoClient | null;
  bridgeProducts: BridgeProductsFn;
  /** Danh sách nguồn gốc sản phẩm (xách tay / tem phụ) của bot; không có thì bot không nói nguồn gốc */
  origins?: (botId: number) => Promise<ProductOrigin[]>;
  /** Cửa hàng nguồn của thành phần, hướng dẫn sử dụng (theo Cài đặt bot); không có thì tính năng tắt */
  factsSource?: FactsSourceFn;
  /** CTKM đã đồng bộ từ Lark Base (đọc DB, có đệm); không có thì bot không báo giá theo CTKM */
  promos?: PromoRowsLoader;
}

/** Client Sapo từ cấu hình nguồn giá (giải mã lúc gọi, không giữ bản rõ). fetchFn để test thay bản giả. */
export function sapoClientFor(bot: Pick<BotRow, 'price_source' | 'price_config_enc'>, fetchFn: typeof fetch = fetch): SapoClient | null {
  if (bot.price_source !== 'sapo' || !bot.price_config_enc) return null;
  const enc = bot.price_config_enc;
  return createSapoClient(() => JSON.parse(decrypt(enc)) as SapoConfig, fetchFn);
}

/**
 * Ngữ cảnh công cụ của một hội thoại theo kênh của gian. Bình luận (công khai, nhắn riêng theo bình luận): chỉ tra cứu,
 * không giỏ, không đơn nháp, không thẻ sản phẩm, không tra đơn (thông tin đặt hàng không trao đổi ở bình luận).
 */
export function orderToolsContext(
  env: OrderBotEnv, page: Pick<PageRow, 'id' | 'channel_kind' | 'platform' | 'bot'> & { name?: string }, convId: number, account: string, source: Source = 'inbox',
  /** Nguồn thành phần, hướng dẫn sử dụng của lượt này (xem factsSourceFor); null = không đưa hai mục đó cho AI */
  facts: ToolboxCtx['facts'] = null,
): Omit<ToolboxCtx, 'kb'> {
  const bridge = bridgeSourceOf(page.channel_kind ?? '', page.platform);
  let catalog: Catalog | null = null;
  let sapo: SapoClient | null = null;
  if (bridge && PRODUCT_CARD_SOURCES.includes(bridge)) {
    // Shopee, TikTok Seller: danh mục sàn, gửi thẻ; không tạo đơn hộ
    catalog = bridgeCatalog(bridge, account, env.bridgeProducts);
  } else if (bridge === null || bridge === 'zalo_oa') {
    // Facebook, Instagram, WhatsApp (Meta), Zalo OA: Sapo
    sapo = page.bot ? env.sapoFor(page.bot) : null;
    const bot = page.bot;
    catalog = sapo ? sapoCatalog(sapo, env.origins && bot ? () => env.origins!(Number(bot.id)) : undefined) : null;
  }
  if (source !== 'inbox') {
    if (catalog) catalog = { ...catalog, canOrder: false, canSendCard: false };
    sapo = null; // không tra đơn ở bình luận: mã đơn, số điện thoại không trao đổi công khai
  }
  // CTKM chỉ gắn vào sản phẩm Sapo (mã biến thể), và chỉ ở gian thuộc nền tảng có trong cột Kênh của Base
  const promos = catalog?.source === 'sapo' ? promoFinderOf(env.promos, page.bot, page.platform, [page.name, storeOfConfig(page.bot?.price_config_enc)]) : null;
  return { convId, pageId: page.id, catalog, sapo, store: env.store, facts, promos };
}
