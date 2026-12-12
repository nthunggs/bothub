// Đọc payload webhook Meta (object page | instagram) thành danh sách sự kiện gọn, rồi đổi sang tin chuẩn của hộp thư.
// Chỉ lấy tin nhắn, postback và bình luận mới; bỏ đã xem, đã nhận, thu hồi, sửa, xoá.
import { adMessageMeta, cleanAd } from '../../inbox/ad-ref.js';
import { cardsFromWebhookAttachments, type SharedCard } from '../../inbox/shared-cards.js';
import type { AdRef, Attachment, InboundMessage } from '../../inbox/types.js';

export type MetaPlatform = 'facebook' | 'instagram';

export interface MetaEvent {
  platform: MetaPlatform;
  /** Id page Facebook hoặc id tài khoản Instagram doanh nghiệp (entry.id) */
  accountId: string;
  kind: 'message' | 'comment';
  /** mid của tin nhắn, hoặc id bình luận */
  messageId: string;
  text: string;
  /** Người nhắn/bình luận phía khách (PSID, IGSID, id người comment) */
  customerId: string;
  customerName?: string;
  /** Tin do page gửi (echo) hoặc bình luận của chính page */
  fromPage: boolean;
  /** Echo do chính botHub gửi (app_id trùng META_APP_ID hoặc META_APP2_ID) */
  fromOwnApp: boolean;
  /** app_id của echo, nếu có (Pancake, Business Suite...) */
  appId: string | null;
  /** Giờ sự kiện, ISO */
  at: string;
  /** Bài viết/media chứa bình luận */
  postId?: string;
  /** Bình luận gốc của luồng (bình luận cấp 1); bình luận trả lời thuộc luồng của bình luận cha */
  threadId?: string;
  attachments?: Attachment[];
  /** Nội dung thẻ của attachment template (thẻ sản phẩm từ catalog, thẻ generic); thiếu khi webhook không kèm payload */
  cards?: SharedCard[];
  /** mid của tin cũ mà tin này trả lời (khách bấm "Trả lời" vào một tin trong Messenger, Instagram) */
  quoteMessageId?: string;
  /** Quảng cáo khách vừa bấm (referral của tin, postback hoặc sự kiện messaging_referrals) */
  ad?: AdRef;
  /** Sự kiện referral không kèm tin: chỉ ghi nguồn */
  adOnly?: boolean;
  dedupeKey: string;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Giờ Meta: số mili giây (messaging), số giây hoặc chuỗi ISO (changes). */
function toIso(v: unknown, fallbackSec: unknown): string {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  if (Number.isFinite(n)) return new Date(n > 1e12 ? n : n * 1000).toISOString();
  if (typeof v === 'string') {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const f = typeof fallbackSec === 'number' ? fallbackSec : NaN;
  return Number.isFinite(f) ? new Date(f > 1e12 ? f : f * 1000).toISOString() : new Date().toISOString();
}

/**
 * Referral của Messenger/Instagram (Click-to-Messenger, Click-to-Direct): source ADS kèm ad_id và ads_context_data.
 * Link m.me thường (SHORTLINK) hay mã QR không phải quảng cáo nên bỏ qua.
 */
export function parseReferral(platform: MetaPlatform, r: unknown, at: string): AdRef | null {
  const ref = obj(r);
  if (!ref) return null;
  const ctx = obj(ref.ads_context_data);
  const adId = str(ref.ad_id);
  if (!adId && str(ref.source)?.toUpperCase() !== 'ADS') {
    // Đường dẫn m.me có nguồn truy cập (?ref=...): ghi nguồn, không phải quảng cáo
    const linkRef = str(ref.ref);
    return linkRef ? cleanAd({ type: 'link', id: linkRef, platform, at }) : null;
  }
  const id = adId ?? str(ctx?.post_id) ?? str(ref.ref);
  if (!id) return null;
  return cleanAd({
    id, platform, at, ...(str(ctx?.ad_title) ? { title: str(ctx?.ad_title)! } : {}),
    ...(str(ctx?.photo_url) ? { photo: str(ctx?.photo_url)! } : {}), ...(str(ctx?.video_url) && !str(ctx?.photo_url) ? { url: str(ctx?.video_url)! } : {}),
    ...(adId && str(ctx?.post_id) ? { post: str(ctx?.post_id)! } : {}),
  });
}

function parseMessaging(platform: MetaPlatform, accountId: string, m: Json, ownAppIds: readonly string[], entryTime: unknown): MetaEvent | null {
  const sender = str(obj(m.sender)?.id);
  const recipient = str(obj(m.recipient)?.id);
  const msg = obj(m.message);
  const postback = obj(m.postback);
  if (!sender || !recipient) return null;
  const at = toIso(m.timestamp, entryTime);
  if (msg) {
    const mid = str(msg.mid);
    if (!mid || msg.is_deleted || msg.is_unsupported) return null;
    const isEcho = msg.is_echo === true || sender === accountId;
    const appId = str(msg.app_id);
    const ad = parseReferral(platform, msg.referral ?? m.referral, at);
    const quoteMessageId = str(obj(msg.reply_to)?.mid);
    const attachments = arr(msg.attachments).slice(0, 10).flatMap((a) => {
      const x = obj(a);
      const url = str(obj(x?.payload)?.url);
      return x && str(x.type) ? [{ type: str(x.type)!, ...(url?.startsWith('https://') ? { url } : {}) }] : [];
    });
    const cards = cardsFromWebhookAttachments(msg.attachments);
    return {
      platform, accountId, kind: 'message', messageId: mid, text: str(msg.text) ?? '',
      customerId: isEcho ? recipient : sender, fromPage: isEcho, fromOwnApp: Boolean(isEcho && appId && ownAppIds.includes(appId)),
      appId, at, ...(attachments.length ? { attachments } : {}), ...(cards.length ? { cards } : {}), ...(quoteMessageId ? { quoteMessageId } : {}), ...(!isEcho && ad ? { ad } : {}), dedupeKey: `meta:${platform}:${mid}`,
    };
  }
  if (postback && sender !== accountId) {
    // Khách bấm nút: coi như khách nhắn tiêu đề nút
    const mid = str(postback.mid) ?? `pb-${sender}-${String(m.timestamp ?? '')}`;
    const ad = parseReferral(platform, postback.referral ?? m.referral, at);
    return {
      platform, accountId, kind: 'message', messageId: mid, text: str(postback.title) ?? '', customerId: sender, fromPage: false,
      fromOwnApp: false, appId: null, at, ...(ad ? { ad } : {}), dedupeKey: `meta:${platform}:${mid}`,
    };
  }
  // Sự kiện messaging_referrals (khách đã có hội thoại rồi bấm quảng cáo): chỉ ghi nguồn, không có tin
  const ad = sender !== accountId ? parseReferral(platform, m.referral, at) : null;
  if (ad) {
    return {
      platform, accountId, kind: 'message', messageId: `ref-${sender}-${ad.id}-${at}`, text: '', customerId: sender, fromPage: false,
      fromOwnApp: false, appId: null, at, ad, adOnly: true, dedupeKey: `meta:${platform}:ref:${sender}:${ad.id}:${at}`,
    };
  }
  return null;
}

function parseChange(platform: MetaPlatform, accountId: string, ch: Json, entryTime: unknown): MetaEvent | null {
  const field = str(ch.field);
  const v = obj(ch.value);
  if (!v) return null;
  if (platform === 'facebook' && field === 'feed') {
    if (v.item !== 'comment' || v.verb !== 'add') return null;
    const id = str(v.comment_id);
    const from = obj(v.from);
    const fromId = str(from?.id);
    if (!id || !fromId) return null;
    // Bình luận trên bài quảng cáo (bài đẩy): feed chỉ báo qua ad_id hoặc post.promotion_status; chưa gọi thêm Graph để tra chi tiết quảng cáo
    const promo = str(obj(v.post)?.promotion_status);
    const adId = str(v.ad_id) ?? (promo && !['inactive', 'ineligible'].includes(promo) ? str(v.post_id) : null);
    const ad = adId ? cleanAd({ id: adId, platform, at: toIso(v.created_time, entryTime) }) : null;
    // Bình luận cấp 1: parent_id là bài viết; bình luận trả lời: parent_id là bình luận cha
    // Id bình luận Facebook dạng "<id bài>_<id bình luận>": cha là bình luận khi cùng tiền tố với chính nó và khác id bài viết
    const parent = str(v.parent_id);
    const prefix = (x: string) => x.split('_')[0];
    const isReply = Boolean(parent && parent !== str(v.post_id) && parent.includes('_') && prefix(parent) === prefix(id));
    const threadId = isReply ? parent! : id;
    return {
      platform, accountId, kind: 'comment', messageId: id, text: str(v.message) ?? '', customerId: fromId, threadId,
      ...(str(from?.name) ? { customerName: str(from?.name)! } : {}), fromPage: fromId === accountId, fromOwnApp: false, appId: null,
      at: toIso(v.created_time, entryTime), ...(str(v.post_id) ? { postId: str(v.post_id)! } : {}), ...(ad && fromId !== accountId ? { ad } : {}), dedupeKey: `meta:facebook:c:${id}`,
    };
  }
  if (platform === 'instagram' && (field === 'comments' || field === 'live_comments')) {
    const id = str(v.id);
    const from = obj(v.from);
    const fromId = str(from?.id);
    if (!id || !fromId) return null;
    return {
      platform, accountId, kind: 'comment', messageId: id, text: str(v.text) ?? '', customerId: fromId, threadId: str(v.parent_id) ?? id,
      ...(str(from?.username) ? { customerName: str(from?.username)! } : {}), fromPage: fromId === accountId, fromOwnApp: false, appId: null,
      at: toIso(v.timestamp ?? v.created_time, entryTime), ...(str(obj(v.media)?.id) ? { postId: str(obj(v.media)?.id)! } : {}),
      dedupeKey: `meta:instagram:c:${id}`,
    };
  }
  return null;
}

/** Đọc toàn bộ payload; dạng lạ trả mảng rỗng, không ném lỗi. `ownAppId`: app_id của botHub (một hoặc cả hai app Meta). */
export function parseMetaWebhook(body: unknown, ownAppId: string | readonly string[]): MetaEvent[] {
  const ownAppIds = (typeof ownAppId === 'string' ? [ownAppId] : ownAppId).filter((s) => s.length > 0);
  const root = obj(body);
  const object = str(root?.object);
  if (!root || (object !== 'page' && object !== 'instagram')) return [];
  const platform: MetaPlatform = object === 'page' ? 'facebook' : 'instagram';
  const out: MetaEvent[] = [];
  for (const e of arr(root.entry)) {
    const entry = obj(e);
    const accountId = str(entry?.id);
    if (!entry || !accountId) continue;
    for (const m of [...arr(entry.messaging), ...arr(entry.standby)]) {
      const ev = obj(m) ? parseMessaging(platform, accountId, obj(m)!, ownAppIds, entry.time) : null;
      if (ev) out.push(ev);
    }
    for (const c of arr(entry.changes)) {
      const ev = obj(c) ? parseChange(platform, accountId, obj(c)!, entry.time) : null;
      if (ev) out.push(ev);
    }
  }
  return out;
}

/** Hội thoại: tin nhắn theo người khách (m:<PSID/IGSID>), bình luận theo luồng bình luận cấp 1 (c:<id>). */
export const metaConversationId = (e: MetaEvent): string => (e.kind === 'message' ? `m:${e.customerId}` : `c:${e.threadId ?? e.messageId}`);

/**
 * Đổi sự kiện Meta thành tin của hộp thư (kênh 'meta', tài khoản = id page/Instagram).
 * Tin page gửi: do chính app bot gửi là 'bot' (hộp thư ghép với dòng đã ghi khi gửi), app khác (Business Suite, điện thoại) là nhân viên.
 */
export function metaToInbound(e: MetaEvent): InboundMessage {
  return {
    channel: 'meta', account: e.accountId, platform: e.platform, source: e.kind === 'message' ? 'inbox' : 'comment',
    conversationId: metaConversationId(e), messageId: e.messageId, sender: e.fromPage ? (e.fromOwnApp ? 'bot' : 'staff') : 'customer',
    text: e.text.slice(0, 4000), attachments: e.attachments ?? [], customerId: e.fromPage ? null : e.customerId,
    customerName: e.fromPage ? null : (e.customerName ?? null), at: e.at, dedupeKey: e.dedupeKey,
    // app_id của tin trang gửi (Pancake, Business Suite, tin tự động của Meta…): giữ lại để biết tin đi từ công cụ nào
    meta: { ...(e.postId ? { post_id: e.postId } : {}), ...(e.fromPage && e.appId ? { app_id: e.appId } : {}), ...(e.quoteMessageId ? { quote_msg_id: e.quoteMessageId } : {}), ...(e.cards?.length ? { shared_cards: e.cards } : {}), ...(e.ad ? adMessageMeta(e.ad) : {}) },
    ...(e.ad ? { ad: e.ad } : {}), ...(e.adOnly ? { adOnly: true } : {}),
  };
}
