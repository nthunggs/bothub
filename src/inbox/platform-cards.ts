// Thẻ của sàn (Shopee, TikTok Shop) trong hội thoại: khách bấm gửi thẻ sản phẩm, thẻ đơn... thì tin không có chữ, chỉ có loại tin và mã
// (meta.message_type, product_id, order_id). Ở đây đổi thẻ thành một dòng chữ để bot và trợ lý soạn trả lời hiểu khách gửi gì.
// Chỉ dùng dữ liệu có thật: tên sản phẩm, trạng thái và dòng hàng của đơn lấy từ thẻ mà app sàn trả (bridge-card); không đoán thêm.
import type { ChatMessage } from '../shared/types.js';

/** Loại tin của sàn là thẻ không có chữ. Nhãn dán, video, ảnh không thuộc nhóm này. */
export const CARD_MESSAGE_KINDS = new Set(['item', 'variation_card', 'order', 'out_of_stock_reminder_card', 'return_refund_card', 'rating_card']);
const ID_RE = /^[0-9A-Za-z]{1,40}$/;
/** Số thẻ khác nhau tối đa được tra tên trong một lượt (thẻ cũ hơn chỉ ghi mã) */
export const MAX_CARD_LOOKUPS = 5;
const MAX_LINES = 5;

export interface CardRef {
  kind: string;
  product_id?: string;
  order_id?: string;
}

/** Điều đọc được từ thẻ của sàn */
export interface ResolvedCard {
  /** Tên sản phẩm */
  title?: string;
  /** Trạng thái đơn (chữ của sàn) */
  status?: string | null;
  /** Dòng hàng của đơn: "tên ×số lượng" */
  lines?: string[];
}
export type CardLookup = (kind: 'item' | 'order', id: string) => Promise<ResolvedCard | null>;

const hasText = (s: string | null | undefined): boolean => /[\p{L}\p{N}]/u.test(s ?? '');
const idOf = (v: unknown): string | undefined => (typeof v === 'string' && ID_RE.test(v) ? v : typeof v === 'number' ? String(v) : undefined);

/** Thẻ của một tin theo meta; null khi không phải thẻ. Tin đã có chữ thì không tính là thẻ. */
export function cardRefOf(meta: Record<string, unknown> | null | undefined, text: string | null | undefined): CardRef | null {
  const kind = typeof meta?.message_type === 'string' ? meta.message_type : null;
  if (!kind || !CARD_MESSAGE_KINDS.has(kind) || hasText(text)) return null;
  return { kind, product_id: idOf(meta?.product_id), order_id: idOf(meta?.order_id) };
}

export interface CardLine {
  text: string;
  /** Biết được thẻ này là gì (với thẻ sản phẩm: đọc được tên). Chưa biết thì bot không tự trả lời lượt này. */
  resolved: boolean;
}

const lookupSafe = async (lookup: CardLookup, kind: 'item' | 'order', id: string): Promise<ResolvedCard | null> => {
  try {
    return await lookup(kind, id);
  } catch {
    return null;
  }
};

/** Một dòng chữ mô tả thẻ. `fromShop`: thẻ do cửa hàng gửi. `lookup` null = không tra (thẻ cũ quá giới hạn). */
export async function describeCard(ref: CardRef, lookup: CardLookup | null, fromShop = false): Promise<CardLine | null> {
  const who = fromShop ? 'Shop gửi' : 'Khách gửi';
  switch (ref.kind) {
    case 'item':
    case 'variation_card': {
      const card = ref.product_id && lookup ? await lookupSafe(lookup, 'item', ref.product_id) : null;
      const variation = ref.kind === 'variation_card';
      if (card?.title) {
        return { resolved: true, text: variation ? `${who} thẻ chọn phân loại của sản phẩm: ${card.title} (sàn không báo phân loại nào được chọn)` : `${who} thẻ sản phẩm: ${card.title}` };
      }
      const code = ref.product_id ? ` (mã ${ref.product_id})` : '';
      return { resolved: false, text: `${who} thẻ ${variation ? 'chọn phân loại của sản phẩm' : 'sản phẩm'}${code}, chưa đọc được tên sản phẩm` };
    }
    case 'order': {
      if (!ref.order_id) return { resolved: true, text: `${who} thẻ đơn hàng (không kèm mã đơn)` };
      const card = lookup ? await lookupSafe(lookup, 'order', ref.order_id) : null;
      const detail = [card?.status ? `trạng thái: ${card.status}` : null, card?.lines?.length ? `gồm: ${card.lines.slice(0, MAX_LINES).join('; ')}` : null].filter(Boolean).join(', ');
      return { resolved: true, text: `${who} thẻ đơn hàng ${ref.order_id}${detail ? ` (${detail})` : ''}` };
    }
    // Ba thẻ dưới đây sàn không kèm mã sản phẩm hay đơn: chỉ nói đúng loại thẻ
    case 'out_of_stock_reminder_card':
      return fromShop ? null : { resolved: true, text: 'Khách gửi thẻ nhắc hết hàng của sàn (không kèm tên sản phẩm)' };
    case 'return_refund_card':
      return fromShop ? null : { resolved: true, text: 'Khách gửi thẻ yêu cầu trả hàng, hoàn tiền của sàn (không kèm mã đơn)' };
    case 'rating_card':
      return fromShop ? null : { resolved: true, text: 'Khách gửi thẻ đánh giá của sàn (không kèm nội dung)' };
    default:
      return null;
  }
}

/** Dặn AI cách đọc các dòng thẻ trong hội thoại của bot (rỗng khi hội thoại không có thẻ). */
export const CARD_NOTE = `\n\nDòng bắt đầu bằng "Khách gửi thẻ" hoặc "Shop gửi thẻ" (có thể nằm trong ngoặc vuông) là thẻ của sàn hoặc của Messenger/Instagram (sản phẩm, đơn hàng…), không phải chữ khách gõ; chỉ có đúng thông tin ghi trên dòng đó, không đoán thêm. Khách hỏi "cái này", "sản phẩm này", "loại này" mà không nêu tên thì là sản phẩm trong thẻ gần nhất; tên sản phẩm trong thẻ dùng để tra công cụ như tên khách nói. Tin cuối của khách chỉ là thẻ sản phẩm, chưa hỏi gì: trả lời một hai câu ngắn, nói đã thấy sản phẩm khách gửi và hỏi khách cần biết gì (tra công cụ nếu cần báo còn hàng). Thẻ đơn hàng, trả hàng hoàn tiền, đánh giá, nhắc hết hàng: làm theo sổ tay, sổ tay không nói rõ thì chuyển nhân viên. Giá và đường link theo sổ tay và luật của kênh.`;

/** Cùng ý với CARD_NOTE nhưng cho trợ lý soạn trả lời (người đọc là nhân viên, không phải khách) */
export const ASSIST_CARD_NOTE = `\n\nDòng bắt đầu bằng "Khách gửi thẻ" hoặc "Shop gửi thẻ" (có thể nằm trong ngoặc vuông) là thẻ của sàn hoặc của Messenger/Instagram (sản phẩm, đơn hàng…), không phải chữ khách gõ; chỉ có đúng thông tin ghi trên dòng đó, không đoán thêm. Khách hỏi "cái này", "sản phẩm này" mà không nêu tên thì là sản phẩm trong thẻ gần nhất; dùng tên trong thẻ để tra công cụ. Khách chỉ gửi thẻ sản phẩm thì soạn câu chào ngắn và hỏi khách cần biết gì. Thẻ đơn, trả hàng, hoàn tiền, đánh giá: soạn theo sổ tay và ghi vào ghi_chu việc nhân viên cần kiểm.`;

/**
 * Đổi các tin thẻ trong hội thoại thành dòng chữ (tin có `card` do inboxRepo.context(…, { cards: true }) gắn). Tra tên cho tối đa
 * MAX_CARD_LOOKUPS thẻ mới nhất; thẻ cũ hơn chỉ ghi mã. Tin "bundle_message" của Shopee có chữ "[Sản phẩm <mã>]" thì thay mã bằng tên.
 * `rendered` = có ít nhất một dòng thẻ (để thêm lời dặn CARD_NOTE).
 */
export async function renderContextCards(context: ChatMessage[], lookup: CardLookup): Promise<{ context: ChatMessage[]; rendered: boolean }> {
  const withCard = context.filter((m) => m.card);
  if (!withCard.length) return { context, rendered: false };
  const key = (c: NonNullable<ChatMessage['card']>): string => `${c.kind}:${c.product_id ?? ''}:${c.order_id ?? ''}`;
  // Thẻ mới nhất trước: mỗi thẻ khác nhau tra một lần
  const allowed = new Set<string>();
  for (const m of [...withCard].reverse()) {
    if (allowed.size >= MAX_CARD_LOOKUPS) break;
    allowed.add(key(m.card!));
  }
  const cache = new Map<string, Promise<CardLine | null>>();
  const lineOf = (m: ChatMessage): Promise<CardLine | null> => {
    const k = `${key(m.card!)}:${m.from === 'customer' ? 'c' : 's'}`;
    let p = cache.get(k);
    if (!p) {
      p = describeCard(m.card!, allowed.has(key(m.card!)) ? lookup : null, m.from !== 'customer');
      cache.set(k, p);
    }
    return p;
  };
  let rendered = false;
  const out = await Promise.all(context.map(async (m): Promise<ChatMessage> => {
    if (!m.card) return m;
    const { card, ...rest } = m;
    if (card.kind === 'bundle_message') {
      const id = card.product_id;
      const title = id && allowed.has(key(card)) ? (await lookupSafe(lookup, 'item', id))?.title : undefined;
      return id && title ? { ...rest, text: m.text.split(`[Sản phẩm ${id}]`).join(`[Sản phẩm: ${title}]`) } : rest;
    }
    const line = await lineOf(m);
    if (!line) return rest;
    rendered = true;
    return { ...rest, text: line.text };
  }));
  return { context: out, rendered };
}
