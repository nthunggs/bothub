// Kiểm chữ ký webhook Meta: header X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(App Secret, thân thô).
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyMetaSignature(raw: Buffer, header: string | undefined | null, appSecret: string): boolean {
  if (!appSecret || !header || !header.startsWith('sha256=')) return false;
  const given = Buffer.from(header.slice(7), 'hex');
  const expected = createHmac('sha256', appSecret).update(raw).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Hai app Meta cùng gửi về một địa chỉ: chữ ký khớp secret của app nào cũng nhận, không khớp app nào thì từ chối. */
export function verifyMetaSignatureAny(raw: Buffer, header: string | undefined | null, appSecrets: readonly string[]): boolean {
  return appSecrets.some((s) => verifyMetaSignature(raw, header, s));
}

const KNOWN_WEBHOOK_OBJECTS = ['page', 'instagram', 'whatsapp_business_account', 'user', 'permissions'];
const REJECT_LOG_GAP_MS = 30_000;
const lastRejectLog = new Map<string, number>();

/**
 * Thân webhook CHƯA qua kiểm chữ ký: chỉ lấy loại đối tượng (trong danh sách biết trước) để ghi nhật ký lúc từ chối.
 * Không dùng kết quả này cho việc gì khác.
 */
export function unverifiedWebhookObject(raw: Buffer): string {
  try {
    const o = (JSON.parse(raw.toString('utf8')) as { object?: unknown } | null)?.object;
    return typeof o === 'string' && KNOWN_WEBHOOK_OBJECTS.includes(o) ? o : 'khac';
  } catch {
    return 'khong-doc-duoc';
  }
}

/** Mỗi loại đối tượng ghi tối đa một dòng trong 30 giây, để người lạ gọi dồn dập không làm đầy nhật ký. */
export function shouldLogRejectedWebhook(object: string, now = Date.now()): boolean {
  const last = lastRejectLog.get(object) ?? 0;
  if (now - last < REJECT_LOG_GAP_MS) return false;
  lastRejectLog.set(object, now);
  return true;
}

/** So verify token khi Meta gọi GET đăng ký webhook (so thời gian hằng). */
export function verifyTokenMatches(given: string | undefined, expected: string): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
