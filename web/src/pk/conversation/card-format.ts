// Phần thuần của thẻ sản phẩm, đơn hàng: định dạng tiền, khoảng giá, và chọn thẻ nào cần hiện cho một tin.
import type { PkMsg } from './types';

const VND = new Intl.NumberFormat('vi-VN');

/** 1450000 -> "1.450.000 ₫". Tiền khác VND hiện kèm mã tiền. */
export function fmtMoney(n: number | null | undefined, currency = 'VND'): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '';
  return currency === 'VND' ? `${VND.format(Math.round(n))} ₫` : `${VND.format(n)} ${currency}`;
}

/** Một giá hoặc khoảng giá "1.450.000 ₫ - 1.650.000 ₫"; không có giá thì rỗng. */
export function priceText(min: number | null | undefined, max: number | null | undefined, currency = 'VND'): string {
  const a = min ?? max ?? null;
  const b = max ?? min ?? null;
  if (a === null || b === null) return '';
  return a === b ? fmtMoney(a, currency) : `${fmtMoney(a, currency)} - ${fmtMoney(b, currency)}`;
}

/** Số dòng hàng ngoài 3 dòng đầu: "+2 sản phẩm"; không dư thì rỗng. */
export function moreItemsText(total: number, shown = 3): string {
  return total > shown ? `+${total - shown} sản phẩm` : '';
}

// PRODUCT_CARD: thẻ TikTok Shop (cả thẻ nhân viên gửi từ botHub dội về)
const PRODUCT_KINDS = new Set(['item', 'variation_card', 'product', 'PRODUCT_CARD']);
export interface CardTarget { kind: 'item' | 'order'; id: string; /** Tin còn có chữ: thẻ hiện nhỏ phía trên chữ */ compact: boolean }

/** Tin nào cần thẻ: thẻ sản phẩm (item, variation_card, product, PRODUCT_CARD), đơn hàng (order), hoặc tin thường có mang mã sản phẩm, đơn. */
/**
 * Tin chữ mà sàn gắn kèm mã sản phẩm/đơn (khách gõ khi đang xem sản phẩm) không cần hiện lại thẻ nhỏ
 * nếu tin ngay trước của cùng phía, trong 30 phút, đã hiện thẻ của đúng sản phẩm/đơn đó (03/12: thẻ hiện 2 lần).
 */
export function repeatsPreviousCard(
  m: Pick<PkMsg, 'kind' | 'product_id' | 'order_id' | 'text' | 'sender' | 'at'>,
  prev: Pick<PkMsg, 'kind' | 'product_id' | 'order_id' | 'text' | 'sender' | 'at'> | undefined,
): boolean {
  if (!prev || !m.text?.trim()) return false;
  const a = cardTarget(m);
  const b = cardTarget(prev);
  if (!a || !b || a.kind !== b.kind || a.id !== b.id) return false;
  if ((m.sender === 'customer') !== (prev.sender === 'customer')) return false;
  return Math.abs(new Date(m.at).getTime() - new Date(prev.at).getTime()) <= 30 * 60_000;
}

export function cardTarget(m: Pick<PkMsg, 'kind' | 'product_id' | 'order_id' | 'text'>): CardTarget | null {
  const compact = Boolean(m.text?.trim());
  if (m.kind === 'order' && m.order_id) return { kind: 'order', id: m.order_id, compact };
  if (m.product_id && (!m.kind || PRODUCT_KINDS.has(m.kind) || !m.order_id)) return { kind: 'item', id: m.product_id, compact };
  if (m.order_id) return { kind: 'order', id: m.order_id, compact };
  return null;
}
