import { describe, expect, it } from 'vitest';
import { routerOrigin } from '../web/src/pk/bot/settings-ai';

describe('địa chỉ trang 9router', () => {
  it('lấy gốc trang kể cả khi lưu kèm /v1', () => {
    expect(routerOrigin('https://ai.example.com/v1')).toBe('https://ai.example.com');
    expect(routerOrigin(' http://localhost:20128 ')).toBe('http://localhost:20128');
  });

  it('trống hoặc sai dạng thì null', () => {
    expect(routerOrigin(undefined)).toBeNull();
    expect(routerOrigin('  ')).toBeNull();
    expect(routerOrigin('ai.example.com')).toBeNull();
  });
});
