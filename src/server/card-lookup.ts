// Nối "đọc thẻ của sàn" (inbox/platform-cards) với app sàn qua bridge-card: tra tên sản phẩm, trạng thái và dòng hàng của đơn.
// Dùng chung cho bot (worker), trợ lý soạn trả lời và Thử bot. Chỉ đọc; thẻ đã đệm trong DB (sản phẩm 6 giờ, đơn 10 phút).
import { bridgeSourceOf } from '../inbox/send.js';
import type { CardLookup } from '../inbox/platform-cards.js';
import { CARD_SOURCES, getCard, type CardDeps } from './bridge-card.js';

/** Hàm tra thẻ cho gian sàn có thẻ (Shopee, TikTok Shop); null khi kênh khác hoặc thiếu tài khoản. */
export function cardLookupFor(channel: string, platform: string, account: string | null | undefined, deps: CardDeps = {}): CardLookup | null {
  const source = bridgeSourceOf(channel, platform);
  if (!source || !CARD_SOURCES.includes(source) || !account) return null;
  return async (kind, id) => {
    const r = await getCard({ source, account, kind, id }, deps);
    if (!r.ok) return null;
    const c = r.card;
    return c.kind === 'item'
      ? { title: c.title }
      : { status: c.status_label, lines: c.items.map((it) => `${it.name} ×${it.qty}`) };
  };
}
