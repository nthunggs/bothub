// Mã hoá phiên (AES-256-GCM) và chữ ký cầu nối (HMAC-SHA256), cùng khoá gốc ENCRYPTION_KEY với botHub.
// Hai khoá con dẫn xuất riêng cho từng việc, nên lộ khoá ký không làm lộ khoá mã hoá phiên.
// Chữ ký: X-Bot-Timestamp (Unix giây) + X-Bot-Signature = hex HMAC(khoá ký, "{timestamp}.{chuỗi được ký}"); lệch quá 300 giây thì từ chối.
// Chuỗi được ký: thân thô với yêu cầu POST, đường dẫn kèm query với yêu cầu GET (giống zalo-agent).
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const MAX_SKEW_SECONDS = 300;

const derive = (master: string, label: string): Buffer => createHmac('sha256', master).update(label, 'utf8').digest();

/** Khoá ký cầu nối. botHub dẫn xuất đúng công thức này (src/channels/bridge/signature.ts), nên không cần nhập thêm khoá nào. */
export const bridgeSecret = (master: string): string => derive(master, 'bot-cs/whatsapp-qr/bridge-hmac/v1').toString('hex');
const sessionKey = (master: string): Buffer => derive(master, 'bot-cs/whatsapp-qr/session-aes/v1');

export function encrypt(master: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sessionKey(master), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['w1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}

export function decrypt(master: string, blob: string): string {
  const [v, ivB, tagB, encB] = blob.trim().split('.');
  if (v !== 'w1' || !ivB || !tagB || !encB) throw new Error('Dữ liệu phiên không đúng định dạng');
  const d = createDecipheriv('aes-256-gcm', sessionKey(master), Buffer.from(ivB, 'base64'));
  d.setAuthTag(Buffer.from(tagB, 'base64'));
  return Buffer.concat([d.update(Buffer.from(encB, 'base64')), d.final()]).toString('utf8');
}

export const sign = (secret: string, timestamp: string, payload: string): string => createHmac('sha256', secret).update(`${timestamp}.${payload}`, 'utf8').digest('hex');

export function verify(secret: string, timestamp: string | undefined, signature: string | undefined, payload: string, nowMs = Date.now()): boolean {
  if (!secret || !timestamp || !signature || !/^\d{9,11}$/.test(timestamp)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  const a = Buffer.from(sign(secret, timestamp, payload));
  const b = Buffer.from(signature.trim().toLowerCase());
  return a.length === b.length && timingSafeEqual(a, b);
}

export function signedHeaders(secret: string, payload: string, nowMs = Date.now()): Record<string, string> {
  const ts = String(Math.floor(nowMs / 1000));
  return { 'X-Bot-Timestamp': ts, 'X-Bot-Signature': sign(secret, ts, payload) };
}
