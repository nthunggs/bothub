// Cổng an toàn của bot tư vấn và tạo đơn, chạy trong mã (không phụ thuộc AI nghe lời). Lấy cách làm của commerce-agents
// (docs/safety.md, shopping_agent/gates.py): giỏ chỉ nhận mã công cụ đã trả trong hội thoại, giới hạn số lượng mỗi dòng và số dòng,
// giới hạn số vòng gọi công cụ, kết quả bị chặn trả về như kết quả thường (trang_thai 'bi_chan' + tên cổng) để AI tự sửa.
import { extractPrices } from '../../worker/guardrails.js';

/** Số vòng gọi công cụ tối đa; hết thì AI phải trả lời không dùng công cụ */
export const MAX_TOOL_ROUNDS = 6;
/** Tổng số lần gọi công cụ trong một lượt (chặn AI gọi dồn trong một vòng) */
export const MAX_TOOL_CALLS = 15;
/** Số lượng tối đa của một dòng giỏ */
export const MAX_QTY_PER_LINE = 10;
/** Số dòng tối đa của giỏ */
export const MAX_CART_LINES = 10;
/** Số kết quả tìm tối đa trả cho AI */
export const MAX_SEARCH_RESULTS = 8;

export const PROVENANCE_GATE = 'nguon_goc_ma';
export const QTY_GATE = 'gioi_han_so_luong';
export const CHANNEL_GATE = 'kenh_khong_ho_tro';
export const CALLS_GATE = 'qua_so_lan_goi';

export interface Held {
  trang_thai: 'bi_chan';
  cong: string;
  ly_do: string;
}

export const held = (cong: string, ly_do: string): Held => ({ trang_thai: 'bi_chan', cong, ly_do });

/** Mã sản phẩm chưa có nguồn gốc trong hội thoại: chỉ mã tim_san_pham đã trả mới dùng được (mã khách gõ hay AI tự đặt đều không tính). */
export function provenanceHeld(id: string): Held {
  return held(
    PROVENANCE_GATE,
    `Mã ${id} chưa có trong kết quả tim_san_pham của hội thoại này. Tìm lại bằng tim_san_pham theo tên sản phẩm rồi dùng mã (ma) trong kết quả. Không tự đặt mã, không dùng mã khách gõ.`,
  );
}

/** Số lượng AI xin: ép về số nguyên từ 1; trả null nếu không phải số. */
export function requestedQty(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  if (!Number.isFinite(n)) return null;
  return Math.max(1, Math.floor(n));
}

/** Số lượng được ghi sau khi áp giới hạn mỗi dòng. */
export function capQty(requested: number, max = MAX_QTY_PER_LINE): { qty: number; capped: boolean } {
  const qty = Math.min(Math.max(1, Math.floor(requested)), max);
  return { qty, capped: qty < requested };
}

/** Mã sản phẩm hợp lệ (số biến thể Sapo hoặc mã sàn): chữ, số, tối đa 40 ký tự. */
export const ITEM_ID_RE = /^[0-9A-Za-z]{1,40}$/;

/** Số lượng tối đa dùng khi nhận một con số là "giá × số lượng" hay tổng tiền */
const MAX_PRICE_MULTIPLE = 10;

/**
 * Các con số tiền được phép nói từ giá công cụ trả: chính giá đó, giá × 2..10 (khách mua nhiều hộp),
 * và tổng của hai con số như vậy (tổng tiền hai món). Bot tự cộng nhân đúng thì không gắn "Cần kiểm".
 */
export function derivedPrices(toolPrices: number[]): Set<number> {
  const base = [...new Set(toolPrices.filter((p) => Number.isFinite(p) && p > 0))].slice(0, 40);
  const singles = new Set<number>();
  for (const p of base) for (let k = 1; k <= MAX_PRICE_MULTIPLE; k++) singles.add(p * k);
  const out = new Set(singles);
  const list = [...singles];
  for (let i = 0; i < list.length; i++) for (let j = i; j < list.length; j++) out.add(list[i]! + list[j]!);
  return out;
}

/**
 * Kiểm giá trong câu nháp sau khi AI trả lời: mọi mức giá nêu trong câu (và trong gia_nhac_toi) phải là giá công cụ đã trả
 * trong lượt này, bội số hoặc tổng của chúng (derivedPrices), hoặc con số khách đã nói (ngân sách) và con số trong sổ tay (mức miễn phí ship).
 * Trả danh sách lý do (rỗng = khớp). Bot tạo đơn không chặn nháp vì giá mà gắn "Cần kiểm" để nhân viên xem.
 */
export function priceMismatches(replyText: string, claimed: number[], toolPrices: number[], statedPrices: number[] = []): string[] {
  const ok = derivedPrices(toolPrices);
  for (const p of statedPrices) ok.add(p);
  const reasons: string[] = [];
  for (const p of new Set([...extractPrices(replyText), ...claimed])) {
    if (!ok.has(p)) reasons.push(`giá ${p.toLocaleString('vi-VN')}đ không khớp giá công cụ trả trong lượt này`);
  }
  return reasons;
}

/**
 * Khách hỏi giá, nêu ngân sách hoặc nói chuyện tiền (dùng để đo luật "chỉ báo giá khi khách hỏi").
 * Tránh bắt nhầm chữ thường gặp ở khách tập gym: "giảm cân", "giảm mỡ", "đánh giá", "giá trị", "thắc mắc", "bn ơi" (bạn), "5 km".
 */
const ASKS_PRICE = new RegExp([
  '(^|[^\\p{L}])(?<!đánh\\s)giá(?!\\s+trị)([^\\p{L}]|$)',
  '(^|[^\\p{L}])gia\\s+(sao|bao|nhieu|bn|the nao|ntn)',
  'bao\\s*nhi[eê]u', 'nhiêu tiền|nhieu tien|mấy tiền',
  '(^|[^\\p{L}])(bn|bnh)(?!\\s+ơi)([^\\p{L}]|$)',
  '(^|[^\\p{L}])(nhiu|nhiêu|tiền|rẻ|đắt|sale)([^\\p{L}]|$)',
  '(^|[^\\p{L}])(?<!thắc\\s)mắc([^\\p{L}]|$)',
  'ngân sách|giảm giá|có giảm|khuyến mãi|ưu đãi',
  // Hỏi giao hàng: bot được nêu mức miễn phí ship, phí ship theo sổ tay
  '(^|[^\\p{L}])(ship|freeship|phí)([^\\p{L}]|$)',
  '\\d\\s*(k|tr|triệu|nghìn|ngàn|đ)([^\\p{L}]|$)',
].join('|'), 'iu');

/** Số tin gần nhất của khách được xét khi tìm câu hỏi giá */
export const PRICE_ASK_LOOKBACK = 3;

/**
 * Câu trả lời có nêu giá trong khi khách không hỏi giá ở các tin gần đây và lượt này bot không đụng giỏ hay đơn.
 * Chỉ để đo (bộ chạy thử, báo cáo luyện bot); không chặn và không giữ nháp câu trả lời.
 */
export function pricedWithoutAsk(replyText: string, customerTexts: string[], touchedCartOrOrder: boolean): boolean {
  if (touchedCartOrOrder || extractPrices(replyText).length === 0) return false;
  return !customerTexts.slice(-PRICE_ASK_LOOKBACK).some((t) => ASKS_PRICE.test(t.normalize('NFC')));
}
