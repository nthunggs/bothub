// Ảnh gửi ở gian sàn (Shopee, TikTok Shop): giữ nguyên, đổi sang jpg hay từ chối. Phần thuần, không cần trình duyệt.
import { describe, expect, it } from 'vitest';
import { isMarketplaceChat, marketplaceFilePlan } from '../web/src/pk/conversation/marketplace-files';

describe('ảnh gửi ở gian sàn', () => {
  it('chỉ Shopee và TikTok Shop đi nhánh gian sàn', () => {
    expect(isMarketplaceChat('shopee')).toBe(true);
    expect(isMarketplaceChat('tiktok_shop')).toBe(true);
    for (const p of ['tiktok', 'facebook', 'zalo_oa', 'instagram']) expect(isMarketplaceChat(p)).toBe(false);
  });
  it('Shopee: jpg, png giữ nguyên; webp, gif và loại ảnh khác đổi sang jpg', () => {
    expect(marketplaceFilePlan('shopee', { name: 'a.jpg', type: 'image/jpeg' })).toEqual({ action: 'keep' });
    expect(marketplaceFilePlan('shopee', { name: 'a.png', type: 'image/png' })).toEqual({ action: 'keep' });
    expect(marketplaceFilePlan('shopee', { name: '0475_v7_Left.webp', type: 'image/webp' })).toEqual({ action: 'convert' });
    expect(marketplaceFilePlan('shopee', { name: 'a.gif', type: 'image/gif' })).toEqual({ action: 'convert' });
    expect(marketplaceFilePlan('shopee', { name: 'a.heic', type: 'image/heic' })).toEqual({ action: 'convert' });
  });
  it('trình duyệt không báo loại thì theo đuôi tên', () => {
    expect(marketplaceFilePlan('shopee', { name: 'ANH.JPEG', type: '' })).toEqual({ action: 'keep' });
    expect(marketplaceFilePlan('shopee', { name: 'anh.png', type: '' })).toEqual({ action: 'keep' });
    expect(marketplaceFilePlan('shopee', { name: 'anh.webp', type: '' })).toEqual({ action: 'convert' });
  });
  it('TikTok Shop nhận thẳng jpg, png, webp, gif', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/gif']) expect(marketplaceFilePlan('tiktok_shop', { name: 'a', type })).toEqual({ action: 'keep' });
    expect(marketplaceFilePlan('tiktok_shop', { name: 'a.bmp', type: 'image/bmp' })).toEqual({ action: 'convert' });
  });
  it('tệp không phải ảnh bị từ chối ngay, nêu tên sàn', () => {
    const pdf = marketplaceFilePlan('shopee', { name: 'bang-gia.pdf', type: 'application/pdf' });
    expect(pdf).toEqual({ action: 'reject', error: '"bang-gia.pdf": Shopee chỉ gửi được ảnh qua chat, không gửi được tệp' });
    const xlsx = marketplaceFilePlan('tiktok_shop', { name: 'ton.xlsx', type: '' });
    expect(xlsx.action).toBe('reject');
    expect((xlsx as { error: string }).error).toContain('TikTok Shop');
  });
});
