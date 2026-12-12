// Đọc sự kiện Lark gửi về (Event Subscription, HTTP callback): giải mã khi có Encrypt Key, kiểm Verification Token, rút tin chat riêng ra.
// Không ghi nội dung tin ra log.
import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** So hai chuỗi bí mật không lộ độ dài khớp qua thời gian */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** Giải mã trường `encrypt` của Lark: AES-256-CBC, khoá = sha256(Encrypt Key), 16 byte đầu của dữ liệu base64 là IV. Ném lỗi khi sai khoá hay dữ liệu hỏng. */
export function decryptLarkPayload(encrypt: string, encryptKey: string): unknown {
  const buf = Buffer.from(encrypt, 'base64');
  if (buf.length < 32 || (buf.length - 16) % 16 !== 0) throw new Error('payload mã hoá sai độ dài');
  const decipher = createDecipheriv('aes-256-cbc', createHash('sha256').update(encryptKey).digest(), buf.subarray(0, 16));
  const plain = Buffer.concat([decipher.update(buf.subarray(16)), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

export type LarkCallback =
  | { kind: 'verification'; challenge: string; token: string }
  | { kind: 'event'; token: string; eventType: string; eventId: string; body: Json }
  | { kind: 'unknown' };

/** Phân loại thân callback đã giải mã (nếu cần): xác minh URL (url_verification) hoặc sự kiện v2 */
export function classifyCallback(body: unknown): LarkCallback {
  const o = obj(body);
  if (!o) return { kind: 'unknown' };
  if (o.type === 'url_verification') return { kind: 'verification', challenge: str(o.challenge), token: str(o.token) };
  const header = obj(o.header);
  if (header && str(header.event_type)) return { kind: 'event', token: str(header.token), eventType: str(header.event_type), eventId: str(header.event_id), body: o };
  return { kind: 'unknown' };
}

export interface LarkChatMessage {
  eventId: string;
  messageId: string;
  /** open_id người gửi */
  openId: string;
  chatType: string;
  messageType: string;
  /** Chữ của tin (rỗng khi không phải tin chữ) */
  text: string;
  parentId: string;
  rootId: string;
}

/** Rút tin ra từ sự kiện im.message.receive_v1; null khi thiếu mã tin hay người gửi, hoặc người gửi không phải người dùng (bot). */
export function parseMessageEvent(cb: Extract<LarkCallback, { kind: 'event' }>): LarkChatMessage | null {
  if (cb.eventType !== 'im.message.receive_v1') return null;
  const ev = obj(cb.body.event);
  const sender = obj(ev?.sender);
  const msg = obj(ev?.message);
  const openId = str(obj(sender?.sender_id)?.open_id);
  const messageId = str(msg?.message_id);
  if (!ev || !msg || !openId || !messageId || (str(sender?.sender_type) && str(sender?.sender_type) !== 'user')) return null;
  const messageType = str(msg.message_type);
  let text = '';
  if (messageType === 'text') {
    try {
      text = str(obj(JSON.parse(str(msg.content)))?.text).trim();
    } catch {
      text = '';
    }
  }
  return { eventId: cb.eventId, messageId, openId, chatType: str(msg.chat_type), messageType, text, parentId: str(msg.parent_id), rootId: str(msg.root_id) };
}
