import { describe, expect, it } from 'vitest';
import { decrypt, encrypt, hashPassword, last4, verifyPassword } from '../src/lib/crypto.js';

describe('crypto', () => {
  it('mã hoá rồi giải mã ra đúng bản gốc, mỗi lần một bản mã khác', () => {
    const plain = 'token-bí-mật-ūnicode-123';
    const a = encrypt(plain);
    expect(a).not.toContain(plain);
    expect(decrypt(a)).toBe(plain);
    expect(encrypt(plain)).not.toBe(a);
  });
  it('bản mã bị sửa thì giải mã lỗi', () => {
    const parts = encrypt('abc').split('.');
    parts[3] = Buffer.from('xxxxxxxx').toString('base64');
    expect(() => decrypt(parts.join('.'))).toThrow();
  });
  it('băm mật khẩu và kiểm lại', () => {
    const h = hashPassword('mat-khau-dai-123');
    expect(verifyPassword('mat-khau-dai-123', h)).toBe(true);
    expect(verifyPassword('sai', h)).toBe(false);
  });
  it('last4 chỉ lấy 4 ký tự cuối', () => {
    expect(last4('abcdefgh')).toBe('efgh');
  });
});
