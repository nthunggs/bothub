// Chữ ký cầu nối với tts-agent, shopee-agent (hợp đồng 30/11 + bổ sung 01/12):
// X-Bot-Timestamp (Unix giây), X-Bot-Signature = hex HMAC-SHA256(khoá, "{timestamp}.{thân thô}"). Lệch quá 300 giây hoặc sai thì từ chối.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const MAX_SKEW_SECONDS = 300;

export const signBridge = (secret: string, timestamp: string, raw: string): string => createHmac('sha256', secret).update(`${timestamp}.${raw}`, 'utf8').digest('hex');

export function verifyBridge(secret: string, timestamp: string | undefined, signature: string | undefined, raw: string, nowMs = Date.now()): boolean {
  if (!secret || !timestamp || !signature || !/^\d{9,11}$/.test(timestamp)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  const a = Buffer.from(signBridge(secret, timestamp, raw));
  const b = Buffer.from(signature.trim().toLowerCase());
  return a.length === b.length && timingSafeEqual(a, b);
}

export function bridgeHeaders(secret: string, raw: string, nowMs = Date.now()): Record<string, string> {
  const ts = String(Math.floor(nowMs / 1000));
  return { 'X-Bot-Timestamp': ts, 'X-Bot-Signature': signBridge(secret, ts, raw) };
}
