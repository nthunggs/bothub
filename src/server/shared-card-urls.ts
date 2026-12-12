// Thẻ Messenger/Instagram không kèm đường dẫn mà có retailer_id: nối tới trang sản phẩm của cửa hàng khi mã đó khớp một biến thể trong danh mục Sapo của gian
// (cùng cách botHub làm khi gửi thẻ sản phẩm: https://<tên miền cửa hàng>/<alias>). Không khớp thì không có đường dẫn, giao diện không hiện nút.
// Tên miền lấy từ cấu hình Sapo của gian, không ghi cứng. Sapo trục trặc thì giữ nguyên thẻ (đường dẫn là phần phụ).
import { sapoClientFor } from '../inbox/order-bot/index.js';
import { storedSharedCards, type SharedCard } from '../inbox/shared-cards.js';
import { productUrl } from './api/send-products.js';
import { pageOf } from './api/draft-orders.js';

type WithCards = { shared_cards?: unknown };

/** Trả danh sách tin với `shared_cards` đã lọc lại và điền `url` cho thẻ có retailer_id khớp biến thể Sapo (chỉ hỏi Sapo khi có thẻ cần điền) */
export async function withSharedCardUrls<T extends WithCards>(convId: number, msgs: T[], fetchFn?: typeof fetch): Promise<T[]> {
  if (!msgs.some((m) => m.shared_cards)) return msgs;
  const cleaned = msgs.map((m): [T, SharedCard[]] => [m, m.shared_cards ? storedSharedCards(m.shared_cards) : []]);
  const need = cleaned.some(([, cards]) => cards.some((c) => !c.url && c.retailer_id));
  let urlOf = new Map<string, string>();
  if (need) {
    try {
      const page = await pageOf(convId);
      const sapo = sapoClientFor({ price_source: page.price_source ?? 'none', price_config_enc: page.price_config_enc }, fetchFn ?? fetch);
      if (sapo) {
        const [domain, catalog] = await Promise.all([sapo.storeDomain(), sapo.listCatalog()]);
        urlOf = new Map();
        for (const v of catalog) {
          const url = productUrl(domain, v);
          if (!url) continue;
          // Mã bên bán của Meta là mã biến thể bên Sapo, hoặc SKU khi cửa hàng đặt catalog theo SKU
          if (!urlOf.has(v.variant_id)) urlOf.set(v.variant_id, url);
          if (v.sku && !urlOf.has(v.sku)) urlOf.set(v.sku, url);
        }
      }
    } catch {
      urlOf = new Map();
    }
  }
  return cleaned.map(([m, cards]) => {
    if (!m.shared_cards) return m;
    const out = cards.map((c) => {
      const url = c.url ?? (c.retailer_id ? urlOf.get(c.retailer_id) : undefined);
      return url ? { ...c, url } : c;
    });
    return { ...m, shared_cards: out.length ? out : null };
  });
}
