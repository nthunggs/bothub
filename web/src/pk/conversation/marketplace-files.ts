// Gian sàn (Shopee, TikTok Shop) chỉ gửi được ảnh qua chat, không gửi được tệp. Shopee từ chối ảnh webp lúc tải lên
// (param_error, thử với Shopee thật 09/12/2026) nên ảnh không phải jpg, png được trình duyệt đổi sang jpg trước khi đưa vào ô soạn,
// nhân viên không phải tự đổi. TikTok Shop nhận jpg, png, webp, gif (tài liệu Partner Center).
import { MAX_IMAGE_MB } from './attachments';
import { imageToJpeg } from './zalo-oa-files';

export type MarketplacePlatform = 'shopee' | 'tiktok_shop';
export const isMarketplaceChat = (platform: string): platform is MarketplacePlatform => platform === 'shopee' || platform === 'tiktok_shop';

/** Loại ảnh sàn nhận thẳng, không cần đổi */
const NATIVE: Record<MarketplacePlatform, string[]> = {
  shopee: ['image/jpeg', 'image/png'],
  tiktok_shop: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
};
const NAME: Record<MarketplacePlatform, string> = { shopee: 'Shopee', tiktok_shop: 'TikTok Shop' };
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif'];
const extOf = (name: string): string => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');

/** Việc cần làm với một tệp ở gian sàn: giữ nguyên, đổi sang jpg, hoặc từ chối kèm lý do. Hàm thuần để kiểm thử. */
export function marketplaceFilePlan(platform: MarketplacePlatform, file: { name: string; type: string }): { action: 'keep' | 'convert' } | { action: 'reject'; error: string } {
  const image = file.type.startsWith('image/') || IMAGE_EXT.includes(extOf(file.name));
  if (!image) return { action: 'reject', error: `"${file.name}": ${NAME[platform]} chỉ gửi được ảnh qua chat, không gửi được tệp` };
  // Trình duyệt không báo loại (tệp kéo thả từ vài nguồn): theo đuôi tên; jpg, png thì giữ, còn lại đổi
  const type = file.type || (['jpg', 'jpeg'].includes(extOf(file.name)) ? 'image/jpeg' : extOf(file.name) === 'png' ? 'image/png' : '');
  return { action: NATIVE[platform].includes(type) ? 'keep' : 'convert' };
}

export type MarketplacePrepared = { ok: true; file: File; converted: boolean } | { ok: false; error: string };

/** Chuẩn bị một ảnh cho hội thoại gian sàn: ảnh sàn không nhận thì đổi sang jpg, tệp không phải ảnh thì báo ngay. */
export async function prepareForMarketplace(platform: MarketplacePlatform, file: File): Promise<MarketplacePrepared> {
  const plan = marketplaceFilePlan(platform, file);
  if (plan.action === 'reject') return { ok: false, error: plan.error };
  if (plan.action === 'keep') return { ok: true, file, converted: false };
  const jpg = await imageToJpeg(file, (MAX_IMAGE_MB - 0.5) * 1024 * 1024, 4096);
  return jpg ? { ok: true, file: jpg, converted: true } : { ok: false, error: `"${file.name}": không đổi được ảnh này sang jpg cho ${NAME[platform]}, thử ảnh jpg hoặc png` };
}
