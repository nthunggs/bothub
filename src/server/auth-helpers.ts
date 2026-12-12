// Băm và kiểm mật khẩu bằng scrypt bất đồng bộ để không chặn vòng lặp sự kiện khi đăng nhập.
// Định dạng và tham số giống lib/crypto.ts (scrypt$salt$hash, N=16384, r=8, p=1, 64 byte).
import { createHash, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { Context } from 'hono';

function scryptAsync(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function verifyPasswordAsync(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [algo, saltB, hashB] = stored.split('$');
  if (algo !== 'scrypt' || !saltB || !hashB) return false;
  const expected = Buffer.from(hashB, 'base64');
  const actual = await scryptAsync(password, Buffer.from(saltB, 'base64'), expected.length, { N: 16384, r: 8, p: 1 });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** sessions.id lưu sha256 của mã trong cookie, lộ DB cũng không dùng lại được phiên. */
export function sessionKey(rawId: string): string {
  return createHash('sha256').update(rawId).digest('hex');
}

/**
 * Địa chỉ người gọi: ưu tiên mục cuối của X-Forwarded-For (do proxy tin cậy nối thêm, phần đầu do client tự khai),
 * rơi về địa chỉ socket.
 */
export function clientIp(c: Context): string {
  const fwd = c.req.header('x-forwarded-for')?.split(',').pop()?.trim();
  if (fwd) return fwd;
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  return incoming?.socket?.remoteAddress ?? 'unknown';
}

/** Địa chỉ nội bộ (loopback, 10.x, 172.16-31.x) được xem chi tiết /healthz. */
export function isInternalIp(ip: string): boolean {
  const v4 = ip.replace(/^::ffff:/, '');
  if (v4 === '127.0.0.1' || v4 === '::1') return true;
  if (/^10\./.test(v4)) return true;
  const m = /^172\.(\d{1,3})\./.exec(v4);
  return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31;
}
