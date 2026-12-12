// Quyết định ẩn bình luận (hàm thuần), đọc nguồn đường dẫn m.me từ webhook Meta, và câu báo kết quả ẩn/hiện hàng loạt.
import { describe, expect, it } from 'vitest';
import { metaToInbound, parseMetaWebhook } from '../src/channels/meta/parse.js';
import { hideDecision, shouldHide } from '../src/inbox/comment-hide.js';
import { bulkVisibilityText } from '../web/src/pk/posts/posts-lib.js';
import { MME_REF_RE, mmeLink } from '../web/src/pk/settings/mme-link.js';

describe('ẩn bình luận: chọn chế độ', () => {
  it('bài cấu hình riêng thắng Cài đặt chung; bài chưa cấu hình theo Cài đặt chung; giá trị lạ coi như tắt', () => {
    expect(hideDecision('with_phone', 'all')).toEqual({ mode: 'all', reason: 'post' });
    expect(hideDecision('all', 'phone')).toEqual({ mode: 'with_phone', reason: 'post' });
    expect(hideDecision('without_phone', 'none')).toEqual({ mode: 'without_phone', reason: 'auto' });
    expect(hideDecision('all', null)).toEqual({ mode: 'all', reason: 'auto' });
    expect(hideDecision(undefined, undefined)).toEqual({ mode: 'off', reason: 'auto' });
    expect(hideDecision('linh-tinh', 'none').mode).toBe('off');
  });

  it('nhận số điện thoại viết liền, có cách, có +84', () => {
    expect(shouldHide('with_phone', 'gọi em 0912.345.678 nha')).toBe(true);
    expect(shouldHide('with_phone', 'zalo +84 912 345 678')).toBe(true);
    expect(shouldHide('with_phone', 'mã đơn 123456')).toBe(false);
    expect(shouldHide('without_phone', 'mã đơn 123456')).toBe(true);
    expect(shouldHide('without_phone', '0912345678')).toBe(false);
    expect(shouldHide('all', '')).toBe(true);
    expect(shouldHide('off', '0912345678')).toBe(false);
  });
});

describe('đường dẫn m.me có nguồn truy cập', () => {
  const body = (messaging: Record<string, unknown>) => ({ object: 'page', entry: [{ id: 'PAGE', time: 1_796_480_000_000, messaging: [{ sender: { id: 'PSID' }, recipient: { id: 'PAGE' }, timestamp: 1_796_480_000_000, ...messaging }] }] });

  it('tin kèm referral có ref (không phải quảng cáo): ghi link_ref ở meta của tin', () => {
    const [e] = parseMetaWebhook(body({ message: { mid: 'm1', text: 'hi', referral: { ref: 'tiktok-bio', source: 'SHORTLINK', type: 'OPEN_THREAD' } } }), []);
    expect(e!.ad).toMatchObject({ type: 'link', id: 'tiktok-bio' });
    expect(metaToInbound(e!).meta).toEqual({ link_ref: 'tiktok-bio' });
  });

  it('khách đã có hội thoại rồi bấm đường dẫn: sự kiện chỉ ghi nguồn, không tạo tin', () => {
    const [e] = parseMetaWebhook(body({ referral: { ref: 'qr-quay', source: 'SHORTLINK', type: 'OPEN_THREAD' } }), []);
    expect(e).toMatchObject({ adOnly: true, ad: { type: 'link', id: 'qr-quay' } });
  });

  it('referral quảng cáo vẫn là quảng cáo', () => {
    const [e] = parseMetaWebhook(body({ message: { mid: 'm2', text: 'hi', referral: { ad_id: '123', source: 'ADS', ref: 'x' } } }), []);
    expect(e!.ad).toMatchObject({ id: '123' });
    expect(e!.ad!.type ?? 'ad').toBe('ad');
  });

  it('dựng đường dẫn và kiểm ký tự của nguồn', () => {
    expect(mmeLink('1234567890', 'qr-quay_xa-dan')).toBe('https://m.me/1234567890?ref=qr-quay_xa-dan');
    expect(MME_REF_RE.test('tiktok-bio')).toBe(true);
    expect(MME_REF_RE.test('có dấu')).toBe(false);
    expect(MME_REF_RE.test('')).toBe(false);
    expect(MME_REF_RE.test('a'.repeat(101))).toBe(false);
  });
});

describe('câu báo ẩn/hiện hàng loạt', () => {
  it('nêu số đã làm, số Meta từ chối và số còn lại', () => {
    expect(bulkVisibilityText('hide', { done: 12, failed: 0, remaining: 0 })).toBe('Đã ẩn 12 bình luận.');
    expect(bulkVisibilityText('show', { done: 3, failed: 1, remaining: 0 })).toBe('Đã hiện lại 3 bình luận, 1 bình luận Meta từ chối.');
    expect(bulkVisibilityText('hide', { done: 200, failed: 0, remaining: 40 })).toBe('Đã ẩn 200 bình luận, còn 40 bình luận, bấm lại để làm tiếp.');
    expect(bulkVisibilityText('hide', { done: 0, failed: 0, remaining: 0 })).toBe('Không còn bình luận nào cần ẩn');
    expect(bulkVisibilityText('show', { done: 0, failed: 0, remaining: 0 })).toBe('Không có bình luận nào botHub đang ẩn');
  });
});
