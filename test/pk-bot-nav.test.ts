import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BOT_NAV, botHome, botMenuFor, botNavFor, botPath, canOpenBot } from '../web/src/pk/bot/bot-nav';
import { platformStyle } from '../web/src/pages/inbox/platform';

const as = (role: string) => ({ role }) as never;

describe('mục con khu Bot', () => {
  it('đúng thứ tự, nhãn và đường dẫn', () => {
    expect(BOT_NAV.map((n) => [n.label, botPath(n.key)])).toEqual([
      ['Tổng quan', '/bot/tong-quan'],
      ['Hội thoại bot', '/bot/hoi-thoai'],
      ['Sổ tay', '/bot/so-tay'],
      ['Thử bot', '/bot/thu-bot'],
      ['Connect', '/connect'],
      ['Cài đặt bot', '/bot/cai-dat'],
    ]);
  });

  it('quyền: agent chỉ Sổ tay, lead thêm tổng quan/hội thoại/thử, admin thêm Connect và cài đặt', () => {
    expect(botNavFor(as('agent')).map((n) => n.key)).toEqual(['so-tay']);
    expect(botNavFor(as('lead')).map((n) => n.key)).toEqual(['tong-quan', 'hoi-thoai', 'so-tay', 'thu-bot']);
    expect(botNavFor(as('manager')).map((n) => n.key)).toEqual(['tong-quan', 'hoi-thoai', 'so-tay', 'thu-bot']);
    expect(botNavFor(as('admin')).map((n) => n.key)).toHaveLength(6);
    expect(canOpenBot(as('lead'), 'cai-dat')).toBe(false);
  });

  it('Connect đứng trên thanh trên, không nằm trong cột trái khu Bot', () => {
    expect(botMenuFor(as('admin')).map((n) => n.key)).toEqual(['tong-quan', 'hoi-thoai', 'so-tay', 'thu-bot', 'cai-dat']);
    // Connect chỉ Quản trị
    expect(canOpenBot(as('admin'), 'kenh')).toBe(true);
    expect(canOpenBot(as('manager'), 'kenh')).toBe(false);
    expect(canOpenBot(as('lead'), 'kenh')).toBe(false);
  });

  it('trang đầu tiên vào được', () => {
    expect(botHome(as('agent'))).toBe('/bot/so-tay');
    expect(botHome(as('lead'))).toBe('/bot/tong-quan');
  });

  it('route cũ chuyển hướng và hộp thư cũ về Bảng điều khiển', () => {
    const src = readFileSync('web/src/app.tsx', 'utf8');
    for (const [from, to] of [['hop-thu', '/dashboard'], ['hoi-thoai', '/bot/hoi-thoai'], ['so-tay', '/bot/so-tay'], ['thu-bot', '/bot/thu-bot'], ['cai-dat', '/bot/cai-dat'], ['kenh', '/connect']]) {
      expect(src).toContain(`<Route path="${from}" element={<Navigate to="${to}" replace />} />`);
    }
  });

  it('Threads có logo riêng', () => {
    expect(platformStyle('threads').logo).toBe('threads');
  });
});
