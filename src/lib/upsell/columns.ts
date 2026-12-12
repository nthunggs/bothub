// Tên bảng và tên cột của Lark Base "Gợi ý bán thêm và CTKM". botHub nhận dạng theo TÊN (không theo thứ tự cột), nên đổi tên ở Base thì phải đổi ở đây.
export const PAIR_TABLE = 'Gợi ý bán thêm';
export const PAIR_COLS = {
  trigger: 'Sản phẩm trong đơn (mã Sapo)',
  suggest: 'Sản phẩm gợi ý (mã Sapo)',
  kind: 'Loại',
  pitch: 'Câu mời nói với khách',
  priority: 'Ưu tiên',
  enabled: 'Đang bật',
} as const;

export const PROMO_TABLE = 'CTKM';
export const PROMO_COLS = {
  name: 'Tên chương trình',
  pitch: 'Câu nói với khách',
  products: 'Sản phẩm áp dụng (mã Sapo)',
  offer: 'Ưu đãi',
  from: 'Từ ngày',
  to: 'Đến ngày',
  channels: 'Kênh',
  stores: 'Cửa hàng áp dụng',
  enabled: 'Đang bật',
} as const;

export const KIND_BY_LABEL: Record<string, 'upsell' | 'cross_sell'> = { upsell: 'upsell', 'cross-sell': 'cross_sell' };
/**
 * Kênh ghi ở cột "Kênh" → mã lưu trong DB. Cột để trống = mọi gian của bot (lưu mảng rỗng).
 * Thẻ gợi ý của nhân viên và ghi nhận doanh số chỉ chạy ở Facebook, Instagram, Zalo; Shopee, TikTok chỉ dành cho bot báo giá theo CTKM.
 */
export const CHANNEL_LABELS = ['Facebook', 'Instagram', 'Zalo', 'Shopee', 'TikTok', 'TikTok Shop'] as const;
export type PromoChannel = 'facebook' | 'instagram' | 'zalo' | 'shopee' | 'tiktok' | 'tiktok_shop';
/** So khớp nhãn không phân biệt hoa thường, dấu cách hay gạch dưới */
export const CHANNEL_BY_KEY: Record<string, PromoChannel> = { facebook: 'facebook', instagram: 'instagram', zalo: 'zalo', shopee: 'shopee', tiktok: 'tiktok', tiktokshop: 'tiktok_shop' };
export const channelKey = (label: string): string => label.normalize('NFC').toLowerCase().replace(/[\s_-]+/g, '');

/** Nền tảng của gian → kênh của thẻ gợi ý nhân viên (chỉ bốn nền tảng này có thẻ) */
export const PLATFORM_CHANNEL: Record<string, 'facebook' | 'instagram' | 'zalo'> = { facebook: 'facebook', instagram: 'instagram', zalo_oa: 'zalo', zalo_personal: 'zalo' };
/** Chỉ bốn nền tảng này có gợi ý bán thêm cho nhân viên (Shopee, TikTok, WhatsApp… không) */
export const UPSELL_PLATFORMS: ReadonlySet<string> = new Set(Object.keys(PLATFORM_CHANNEL));
/** Nền tảng của gian → các nhãn Kênh khớp khi bot báo giá theo CTKM; nền tảng không có trong bảng thì không báo giá theo CTKM. Nhãn "TikTok" khớp cả gian TikTok Shop. */
export const PROMO_PLATFORM_CHANNELS: Record<string, readonly PromoChannel[]> = {
  facebook: ['facebook'], instagram: ['instagram'], zalo_oa: ['zalo'], zalo_personal: ['zalo'], shopee: ['shopee'], tiktok_shop: ['tiktok_shop', 'tiktok'], tiktok: ['tiktok'],
};

export const PITCH_MAX = 500;
export const OFFER_MAX = 300;
export const NAME_MAX = 200;
export const DEFAULT_PRIORITY = 99;
