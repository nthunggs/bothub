import { describe, expect, it } from 'vitest';
import { bridgeSecret, decrypt, encrypt, sign, signedHeaders, verify } from '../src/security.js';

const MASTER = 'a-master-key-with-enough-length-0123456789';

describe('mã hoá phiên', () => {
  it('mã hoá rồi giải mã ra đúng nội dung, bản mã không chứa bản rõ', () => {
    const blob = encrypt(MASTER, 'creds-bí-mật-84901234567');
    expect(blob).not.toContain('84901234567');
    expect(decrypt(MASTER, blob)).toBe('creds-bí-mật-84901234567');
  });
  it('sai khoá hoặc bị sửa thì không giải mã được', () => {
    const blob = encrypt(MASTER, 'x');
    expect(() => decrypt('another-master-key-0123456789abcdef', blob)).toThrow();
    const parts = blob.split('.');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => decrypt(MASTER, parts.join('.'))).toThrow();
  });
  it('mỗi lần mã hoá ra bản khác nhau', () => {
    expect(encrypt(MASTER, 'x')).not.toBe(encrypt(MASTER, 'x'));
  });
});

describe('chữ ký cầu nối', () => {
  const secret = bridgeSecret(MASTER);
  it('khoá ký dẫn xuất ổn định và khác khoá gốc', () => {
    expect(bridgeSecret(MASTER)).toBe(secret);
    expect(secret).not.toContain(MASTER);
    expect(secret).toHaveLength(64);
  });
  it('ký rồi kiểm đúng, sai thân hoặc quá giờ thì từ chối', () => {
    const h = signedHeaders(secret, '{"a":1}', 1_800_000_000_000);
    expect(verify(secret, h['X-Bot-Timestamp'], h['X-Bot-Signature'], '{"a":1}', 1_800_000_000_000)).toBe(true);
    expect(verify(secret, h['X-Bot-Timestamp'], h['X-Bot-Signature'], '{"a":2}', 1_800_000_000_000)).toBe(false);
    expect(verify(secret, h['X-Bot-Timestamp'], h['X-Bot-Signature'], '{"a":1}', 1_800_000_000_000 + 400_000)).toBe(false);
    expect(verify(secret, undefined, h['X-Bot-Signature'], '{"a":1}')).toBe(false);
    expect(sign(secret, '1800000000', 'x')).toHaveLength(64);
  });
});
