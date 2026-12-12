// CTKM cho bot báo giá: nguồn là bảng CTKM trong nguồn Up AOV riêng của từng bot (Lark Base hoặc Google Sheets), đã đồng bộ vào upsell_promos (cột bot_id = bot sở hữu).
// Hàm thuần chọn CTKM theo bot, kênh, cửa hàng, hạn (giờ Việt Nam), biến thể; phần đọc DB chỉ đọc bảng đã đồng bộ (đệm ngắn), không gọi Lark hay Sapo.
import { query } from '../db/index.js';
import { PROMO_PLATFORM_CHANNELS } from '../lib/upsell/columns.js';
import { vnToday, type PromoRow } from '../lib/upsell/suggest.js';
import { normStore } from '../lib/upsell/validate.js';
import { extractPrices } from '../worker/guardrails.js';
import { logger } from '../worker/log.js';
import { sanitizeThirdParty } from './order-bot/fence.js';

/** Dặn AI khi kết quả tra giá có ctkm */
export const PROMO_NOTE = 'Sản phẩm có ctkm: báo giá theo CTKM TRƯỚC (giá khuyến mãi hoặc ưu đãi trong uu_dai, kèm giá thường gia_vnd và hạn het_han nếu có). Chỉ nói đúng nội dung CTKM, không tự nghĩ thêm ưu đãi, quà hay mức giảm.';

export interface PromoBotRow extends PromoRow {
  /** Bot sở hữu CTKM (nguồn Up AOV của bot đó) */
  bot_id: number;
}

export interface PromoScope {
  botId: number;
  platform: string;
  /** Tên cửa hàng Sapo và tên gian (cùng cách đối chiếu với gợi ý Up AOV) */
  storeNames: readonly string[];
}

/** CTKM dùng được để báo giá một biến thể: đang bật, của đúng bot, trong hạn, đúng kênh (cột Kênh trống = mọi gian của bot) và cửa hàng, biến thể nằm trong "Sản phẩm áp dụng" */
export function promosFor(rows: readonly PromoBotRow[], scope: PromoScope, variantId: string, nowMs: number): PromoBotRow[] {
  const channels = PROMO_PLATFORM_CHANNELS[scope.platform];
  if (!channels) return [];
  const today = vnToday(nowMs);
  const names = new Set(scope.storeNames.map(normStore));
  return rows
    .filter((p) => p.enabled && p.bot_id === scope.botId && p.date_from <= today && today <= p.date_to && (p.channels.length === 0 || p.channels.some((c) => channels.includes(c)))
      && (p.stores.length === 0 || p.stores.some((s) => names.has(s))) && p.variant_ids.includes(variantId))
    .sort((a, b) => a.date_to.localeCompare(b.date_to) || a.id - b.id);
}

export interface PromoView {
  ten: string;
  uu_dai: string;
  cau_noi: string;
  het_han: string;
  /** Có khi ưu đãi ghi "giảm N%": giá thường trừ N%, làm tròn đến đồng */
  gia_sau_giam_vnd?: number;
}

export interface PromoHit {
  id: number;
  name: string;
  view: PromoView;
  /** Mọi số tiền được phép nói theo CTKM này (số ghi trong Ưu đãi, Câu nói với khách, giá sau giảm %) */
  amounts: number[];
}

const PERCENT_RE = /giảm\s*(?:đến|tới|còn)?\s*(\d{1,2}(?:[.,]\d+)?)\s*%/giu;

/** Các mức giảm phần trăm (0 đến 100, không tính hai đầu) ghi trong chữ */
export function percentsIn(text: string): number[] {
  return [...text.matchAll(PERCENT_RE)].map((m) => Number(m[1]!.replace(',', '.'))).filter((n) => Number.isFinite(n) && n > 0 && n < 100);
}

const dmy = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export function promoHit(p: PromoBotRow, regularPrice: number | null): PromoHit {
  const offer = sanitizeThirdParty(p.offer, 300);
  const pitch = sanitizeThirdParty(p.pitch, 500);
  const percents = regularPrice !== null && regularPrice > 0 ? percentsIn(`${offer} ${pitch}`) : [];
  const discounted = percents.map((n) => Math.round((regularPrice! * (100 - n)) / 100));
  const amounts = [...new Set([...extractPrices(`${offer} ${pitch}`), ...discounted])];
  return {
    id: p.id,
    name: p.name,
    amounts,
    view: { ten: sanitizeThirdParty(p.name, 200), uu_dai: offer, cau_noi: pitch, het_han: dmy(p.date_to), ...(discounted.length ? { gia_sau_giam_vnd: discounted[0]! } : {}) },
  };
}

export interface PromoFinder {
  /** CTKM đang áp dụng cho biến thể (giá thường để tính ưu đãi %); lỗi đọc DB thì trả rỗng, bot báo giá thường */
  find(variantId: string, regularPrice: number | null): Promise<PromoHit[]>;
}

export type PromoRowsLoader = () => Promise<PromoBotRow[]>;

const CACHE_MS = 60_000;
let cache: { at: number; rows: PromoBotRow[] } | null = null;

/** CTKM đang bật và còn hạn, đọc từ bảng đã đồng bộ; đệm 60 giây trong bộ nhớ của tiến trình */
export const loadPromoRows: PromoRowsLoader = async () => {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_MS) return cache.rows;
  const rows = await query<PromoBotRow>(
    `SELECT id::int AS id, name, pitch, offer, variant_ids, date_from::text AS date_from, date_to::text AS date_to, channels, stores, bot_id::int AS bot_id, enabled
     FROM upsell_promos WHERE bot_id IS NOT NULL AND enabled AND date_to >= $1::date`,
    [vnToday(now)],
  );
  cache = { at: now, rows };
  return rows;
};

export const clearPromoCache = (): void => {
  cache = null;
};

export function createPromoFinder(load: PromoRowsLoader, scope: PromoScope, now: () => number = Date.now): PromoFinder {
  let rows: Promise<PromoBotRow[]> | null = null;
  return {
    async find(variantId, regularPrice) {
      try {
        rows ??= load();
        return promosFor(await rows, scope, variantId, now()).map((p) => promoHit(p, regularPrice));
      } catch (e) {
        rows = null;
        logger.warn({ err: (e as Error).name }, 'đọc CTKM cho bot lỗi, báo giá thường');
        return [];
      }
    },
  };
}

/** Bộ tìm CTKM của một gian: null khi gian chưa có bot hoặc nền tảng không báo giá theo CTKM */
export function promoFinderOf(load: PromoRowsLoader | undefined, bot: { id: number } | null | undefined, platform: string, storeNames: (string | null | undefined)[], now?: () => number): PromoFinder | null {
  if (!load || !bot || !PROMO_PLATFORM_CHANNELS[platform]) return null;
  return createPromoFinder(load, { botId: Number(bot.id), platform, storeNames: storeNames.filter((s): s is string => !!s) }, now);
}
