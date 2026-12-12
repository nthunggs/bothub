import { describe, expect, it } from 'vitest';
import { applySignature } from '../src/server/pk-settings/registry.js';
import { pageGroupOf, quickRepliesForPlatform } from '../web/src/pages/inbox/quick-reply-utils.js';

describe('chữ ký gian', () => {
  const sig = { enabled: true, newline: true, text: 'Sample Plus' };
  it('thêm chữ ký xuống dòng khi bật', () => expect(applySignature('Chào anh', sig)).toBe('Chào anh\nSample Plus'));
  it('cùng dòng khi tắt xuống dòng', () => expect(applySignature('Chào anh', { ...sig, newline: false })).toBe('Chào anh Sample Plus'));
  it('giữ nguyên khi tắt, trống hoặc giá trị hỏng', () => {
    expect(applySignature('Chào', { ...sig, enabled: false })).toBe('Chào');
    expect(applySignature('Chào', { ...sig, text: '' })).toBe('Chào');
    expect(applySignature('Chào', undefined)).toBe('Chào');
    expect(applySignature('Chào', { foo: 1 })).toBe('Chào');
  });
  it('không thêm hai lần và không vượt giới hạn độ dài', () => {
    expect(applySignature('Chào\nSample Plus', sig)).toBe('Chào\nSample Plus');
    const long = 'a'.repeat(1995);
    expect(applySignature(long, sig)).toBe(long);
  });
});

describe('mẫu theo nhóm gian', () => {
  const items = [
    { id: 1, shortcut: 'chao', body: 'x', page_groups: [] },
    { id: 2, shortcut: 'lienhe', body: 'x', page_groups: ['facebook', 'zalo_oa'] },
    { id: 3, shortcut: 'cu', body: 'x' },
  ];
  it('gộp các nền tảng TikTok về một nhóm', () => {
    expect(pageGroupOf('tiktok_shop')).toBe('tiktok');
    expect(pageGroupOf('shopee')).toBe('shopee');
  });
  it('ẩn mẫu không dành cho gian đang mở', () => {
    expect(quickRepliesForPlatform(items, 'shopee').map((q) => q.id)).toEqual([1, 3]);
    expect(quickRepliesForPlatform(items, 'facebook').map((q) => q.id)).toEqual([1, 2, 3]);
  });
});
