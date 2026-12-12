import { describe, expect, it } from 'vitest';
import { checkPlatformRules, type PlatformInput } from '../src/worker/platform-rules.js';

const now = new Date('2026-11-23T10:00:00Z');
const ago = (h: number) => new Date(now.getTime() - h * 3_600_000);
const input = (over: Partial<PlatformInput>): PlatformInput => ({
  platform: 'facebook', source: 'inbox', lastCustomerAt: ago(1), now, botMessagesInConv: 0, privateReplyAlreadySent: false, ...over,
});

describe('cửa sổ inbox', () => {
  it('Facebook trong 24 giờ: cho tự gửi, ghi số giờ còn lại', () => {
    const r = checkPlatformRules(input({ lastCustomerAt: ago(21) }));
    expect(r.allowed).toBe(true);
    expect(r.note).toContain('còn 3 giờ');
  });
  it('Facebook/Instagram quá 24 giờ: không tự gửi, vẫn nháp được', () => {
    for (const platform of ['facebook', 'instagram'] as const) {
      const r = checkPlatformRules(input({ platform, lastCustomerAt: ago(25) }));
      expect(r).toMatchObject({ allowed: false, hardBlock: false, note: 'ngoài cửa sổ 24 giờ' });
    }
  });
  it('TikTok: 48 giờ và tối đa 10 tin bot', () => {
    expect(checkPlatformRules(input({ platform: 'tiktok', lastCustomerAt: ago(40) })).allowed).toBe(true);
    expect(checkPlatformRules(input({ platform: 'tiktok', lastCustomerAt: ago(49) })).allowed).toBe(false);
    expect(checkPlatformRules(input({ platform: 'tiktok', botMessagesInConv: 10 })).allowed).toBe(false);
  });
  it('Zalo OA quá 48 giờ ghi chú tốn phí', () => {
    const r = checkPlatformRules(input({ platform: 'zalo_oa', lastCustomerAt: ago(50) }));
    expect(r.allowed).toBe(false);
    expect(r.note).toBe('ngoài 48 giờ tốn phí');
  });
  it('Threads không có inbox', () => {
    expect(checkPlatformRules(input({ platform: 'threads' })).hardBlock).toBe(true);
    expect(checkPlatformRules(input({ platform: 'threads', source: 'comment' })).allowed).toBe(true);
  });
});

describe('nhắn riêng theo comment', () => {
  const pr = (over: Partial<PlatformInput>) => checkPlatformRules(input({ source: 'private_reply', ...over }));
  it('cho 1 lần trong 7 ngày', () => {
    expect(pr({ lastCustomerAt: ago(24 * 3) }).allowed).toBe(true);
  });
  it('lần thứ 2 cho cùng comment bị chặn hẳn', () => {
    expect(pr({ privateReplyAlreadySent: true })).toMatchObject({ allowed: false, hardBlock: true });
  });
  it('quá 7 ngày không tự gửi', () => {
    expect(pr({ lastCustomerAt: ago(24 * 8) }).allowed).toBe(false);
  });
  it('TikTok và nền tảng khác không có nhắn riêng', () => {
    expect(pr({ platform: 'tiktok' })).toMatchObject({ allowed: false, hardBlock: true });
    expect(pr({ platform: 'zalo_oa' }).hardBlock).toBe(true);
  });
});
