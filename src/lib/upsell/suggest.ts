// Chọn gợi ý bán thêm và CTKM cho một đơn đã duyệt. Hàm thuần: dữ liệu (dòng đã đồng bộ, giá, tồn, kênh, cửa hàng, giờ) do bên gọi đưa vào,
// nên không có lượt gọi Sapo hay DB nào ở đây.
import { PLATFORM_CHANNEL, UPSELL_PLATFORMS, type PromoChannel } from './columns.js';
import { normStore } from './validate.js';

export const MAX_SUGGESTIONS = 2;
const VN_OFFSET_MS = 7 * 3_600_000;

/** Ngày hôm nay theo giờ Việt Nam, 'YYYY-MM-DD' */
export const vnToday = (nowMs: number): string => new Date(nowMs + VN_OFFSET_MS).toISOString().slice(0, 10);

export interface PairRow {
  trigger_variant_id: string;
  suggest_variant_id: string;
  kind: 'upsell' | 'cross_sell';
  pitch: string;
  priority: number;
  enabled: boolean;
}

export interface PromoRow {
  id: number;
  name: string;
  pitch: string;
  offer: string;
  variant_ids: string[];
  /** 'YYYY-MM-DD' */
  date_from: string;
  date_to: string;
  /** Trống = mọi gian của bot */
  channels: PromoChannel[];
  stores: string[];
  enabled: boolean;
}

export interface ProductInfo {
  title: string;
  price_vnd: number;
  /** true khi Sapo không theo dõi tồn của sản phẩm (luôn bán được) */
  untracked: boolean;
  /** Ảnh sản phẩm từ danh mục; không có thì null */
  image_url?: string | null;
}

export interface SuggestInput {
  platform: string;
  /** Mã biến thể đang có trong đơn (và đơn đang soạn của hội thoại): không gợi ý lại */
  orderVariantIds: ReadonlySet<string>;
  /** Mã biến thể làm điều kiện: các dòng hàng của đơn đã duyệt */
  triggerIds: readonly string[];
  pairs: readonly PairRow[];
  promos: readonly PromoRow[];
  /** Sản phẩm theo mã biến thể; thiếu = Sapo không có hoặc đã ngừng bán */
  products: ReadonlyMap<string, ProductInfo>;
  /** Tồn có thể bán ở kho của đơn theo mã biến thể; null = chưa biết (không gợi ý sản phẩm có theo dõi tồn) */
  stock: ReadonlyMap<string, number> | null;
  /** Tên cửa hàng Sapo và tên gian của hội thoại */
  storeNames: readonly string[];
  nowMs: number;
}

export interface Suggestion {
  variant_id: string;
  title: string;
  image_url: string | null;
  price_vnd: number;
  kind: 'upsell' | 'cross_sell';
  pitch: string;
}

export interface PromoPick {
  id: number;
  name: string;
  pitch: string;
  offer: string;
  date_to: string;
}

export interface SuggestResult {
  items: Suggestion[];
  promo: PromoPick | null;
}

const EMPTY: SuggestResult = { items: [], promo: null };

export function pickSuggestions(i: SuggestInput): SuggestResult {
  if (!UPSELL_PLATFORMS.has(i.platform)) return EMPTY;
  const triggers = new Set(i.triggerIds);

  // Cùng sản phẩm gợi ý từ nhiều dòng thì lấy dòng ưu tiên cao nhất
  const ranked = i.pairs
    .filter((p) => p.enabled && triggers.has(p.trigger_variant_id))
    .sort((a, b) => a.priority - b.priority || (a.kind === b.kind ? 0 : a.kind === 'upsell' ? -1 : 1) || a.suggest_variant_id.localeCompare(b.suggest_variant_id));
  const items: Suggestion[] = [];
  for (const p of ranked) {
    if (items.length >= MAX_SUGGESTIONS) break;
    const id = p.suggest_variant_id;
    if (i.orderVariantIds.has(id) || items.some((x) => x.variant_id === id)) continue;
    const info = i.products.get(id);
    if (!info) continue;
    if (!info.untracked && (i.stock === null || (i.stock.get(id) ?? 0) <= 0)) continue;
    items.push({ variant_id: id, title: info.title, image_url: info.image_url ?? null, price_vnd: info.price_vnd, kind: p.kind, pitch: p.pitch });
  }

  const channel = PLATFORM_CHANNEL[i.platform];
  const today = vnToday(i.nowMs);
  const names = new Set(i.storeNames.map(normStore));
  const relevant = new Set<string>([...i.triggerIds, ...items.map((x) => x.variant_id)]);
  const promo = i.promos
    .filter((p) => p.enabled && p.date_from <= today && today <= p.date_to && !!channel && (p.channels.length === 0 || p.channels.includes(channel))
      && (p.stores.length === 0 || p.stores.some((s) => names.has(s)))
      && (p.variant_ids.length === 0 || p.variant_ids.some((v) => relevant.has(v))))
    // Sắp hết hạn trước, rồi chương trình tạo trước
    .sort((a, b) => a.date_to.localeCompare(b.date_to) || a.id - b.id)[0];

  return { items, promo: promo ? { id: promo.id, name: promo.name, pitch: promo.pitch, offer: promo.offer, date_to: promo.date_to } : null };
}
