// Mã hoá secret trong DB (AES-256-GCM) và băm mật khẩu (scrypt, có sẵn trong Node).
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual, createHmac } from 'node:crypto';
import { env } from '../config.js';

function key(): Buffer {
  const raw = env().ENCRYPTION_KEY;
  const buf = Buffer.from(raw, 'base64');
  if (buf.length === 32) return buf;
  // Chấp nhận chuỗi bất kỳ: dẫn xuất ra 32 byte
  return scryptSync(raw, 'bot-cs-enc', 32);
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join('.');
}

export function decrypt(blob: string): string {
  const [v, ivB, tagB, encB] = blob.split('.');
  if (v !== 'v1' || !ivB || !tagB || !encB) throw new Error('Dữ liệu mã hoá không hợp lệ');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(ivB, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(encB, 'base64')), decipher.final()]).toString('utf8');
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const [algo, saltB, hashB] = stored.split('$');
  if (algo !== 'scrypt' || !saltB || !hashB) return false;
  const expected = Buffer.from(hashB, 'base64');
  const actual = scryptSync(password, Buffer.from(saltB, 'base64'), expected.length, { N: 16384, r: 8, p: 1 });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function hmac(data: string): string {
  return createHmac('sha256', env().SESSION_SECRET).update(data).digest('base64url');
}

/** 4 ký tự cuối để hiện "đã lưu ••••abcd" mà không lộ khoá. */
export function last4(secret: string): string {
  return secret.slice(-4);
}
