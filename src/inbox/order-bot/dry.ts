// Chạy thử bot tạo đơn (màn "Thử bot"): đọc Sapo, cầu nối thật, nhưng nguồn gốc mã, giỏ, đơn nháp, số lần tra đơn sai chỉ nằm
// trong bộ nhớ của lần thử. Không ghi DB, không ghi Sapo, không gửi thẻ. Trạng thái giữa các câu thử đi qua trình duyệt dưới dạng
// chuỗi có chữ ký HMAC (gắn với người thử, bot, gian; hạn 30 phút): sai chữ ký, quá hạn hay sai mẫu thì bắt đầu lại từ trống.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { SapoError, type SapoClient } from '../../lib/sapo/client.js';
import { MAX_CART_LINES } from './gates.js';
import { lineTotal, PROVENANCE_CAP, type CartLine, type DraftCustomer, type OrderBotStore, type SeenItem } from './store.js';

/** Hạn của trạng thái thử (đi qua trình duyệt) */
export const DRY_STATE_TTL_MS = 30 * 60_000;
/** Độ dài tối đa của chuỗi trạng thái nhận từ trình duyệt */
export const DRY_STATE_MAX_CHARS = 120_000;

const seenSchema = z.object({
  source: z.enum(['sapo', 'bridge']), item_id: z.string().regex(/^[0-9A-Za-z]{1,40}$/), product_id: z.string().max(40).nullable(),
  title: z.string().max(400), sku: z.string().max(100).nullable(), price_vnd: z.number().int().min(0).nullable(), stock: z.number().int().nullable(),
});
const lineSchema = z.object({
  variant_id: z.string().regex(/^[0-9A-Za-z]{1,40}$/), product_id: z.string().max(40).nullable(), sku: z.string().max(100).nullable(),
  title: z.string().max(400), price_vnd: z.number().int().min(0), qty: z.number().int().min(1).max(99),
});
const stateSchema = z.object({
  v: z.literal(1),
  iat: z.number().int(),
  seen: z.array(seenSchema).max(PROVENANCE_CAP),
  cart: z.array(lineSchema).max(MAX_CART_LINES),
  draft: z.object({
    customer: z.object({ name: z.string().max(100), phone: z.string().regex(/^0\d{9}$/), address: z.string().max(300), note: z.string().max(300).nullable() }),
    lines: z.array(lineSchema).max(MAX_CART_LINES),
  }).nullable(),
  failures: z.array(z.number().int()).max(50),
});

export type DryState = z.infer<typeof stateSchema>;

export const emptyDryState = (now = Date.now()): DryState => ({ v: 1, iat: now, seen: [], cart: [], draft: null, failures: [] });

/** Kho trong bộ nhớ cho một lần thử (mã hội thoại, mã gian bỏ qua). Ghi thẳng vào `st`. */
export function dryStore(st: DryState, now: () => number = Date.now): OrderBotStore {
  return {
    async rememberSeen(_c, items: SeenItem[]) {
      for (const i of items) {
        st.seen = st.seen.filter((s) => !(s.source === i.source && s.item_id === i.item_id));
        st.seen.push({ ...i });
      }
      if (st.seen.length > PROVENANCE_CAP) st.seen = st.seen.slice(-PROVENANCE_CAP);
    },
    async getSeen(_c, source, itemId) {
      return st.seen.find((s) => s.source === source && s.item_id === itemId) ?? null;
    },
    async cart() {
      return st.cart.map((l) => ({ ...l }));
    },
    async setCartLine(_c, l: CartLine) {
      const at = st.cart.findIndex((x) => x.variant_id === l.variant_id);
      if (at >= 0) st.cart[at] = { ...l };
      else st.cart.push({ ...l });
    },
    async removeCartLine(_c, id) {
      const before = st.cart.length;
      st.cart = st.cart.filter((x) => x.variant_id !== id);
      return st.cart.length < before;
    },
    // Lần thử không có đơn đã duyệt (đường A của tra đơn không áp dụng)
    async approvedSapoOrderIds() {
      return [];
    },
    async lookupFailuresLastHour() {
      const t = now();
      return st.failures.filter((x) => t - x < 3_600_000).length;
    },
    async recordLookupFailure() {
      st.failures = [...st.failures.filter((x) => now() - x < 3_600_000), now()].slice(-50);
    },
    async saveDraftFromCart(_c, _p, customer: DraftCustomer) {
      if (!st.cart.length) return { ok: false, reason: 'empty_cart' };
      const created = st.draft === null;
      st.draft = { customer: { ...customer }, lines: st.cart.map((l) => ({ ...l })) };
      return { ok: true, id: 1, created, total_vnd: lineTotal(st.draft.lines), lines: st.draft.lines.map((l) => ({ ...l })) };
    },
  };
}

/** Client Sapo chỉ đọc cho lần thử: lệnh ghi (tạo khách, tạo đơn) luôn bị từ chối, không gọi mạng. */
export function readOnlySapo(c: SapoClient): SapoClient {
  const refuse = async (): Promise<never> => {
    throw new SapoError('forbidden', null, 'thử bot không ghi Sapo');
  };
  return { ...c, createCustomer: refuse, createOrder: refuse };
}

export interface DryKey {
  userId: number;
  botId: number;
  pageId: number | null;
}

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');
const sign = (body: string, k: DryKey, secret: string): string =>
  createHmac('sha256', secret).update(`try-order|${k.userId}|${k.botId}|${k.pageId ?? 0}|${body}`).digest('base64url');

/** Đóng gói trạng thái thử thành chuỗi có chữ ký (iat = lúc đóng gói). */
export function encodeDryState(st: DryState, k: DryKey, secret: string, now = Date.now()): string {
  const body = b64(JSON.stringify({ ...st, iat: now }));
  return `${body}.${sign(body, k, secret)}`;
}

/** Mở chuỗi trạng thái: sai chữ ký (kể cả khác người thử, bot, gian), quá hạn hay sai mẫu thì trả trạng thái trống. */
export function decodeDryState(blob: string | null | undefined, k: DryKey, secret: string, now = Date.now()): DryState {
  if (!blob || blob.length > DRY_STATE_MAX_CHARS) return emptyDryState(now);
  const [body, mac] = blob.split('.');
  if (!body || !mac) return emptyDryState(now);
  const want = Buffer.from(sign(body, k, secret));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return emptyDryState(now);
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return emptyDryState(now);
  }
  const p = stateSchema.safeParse(raw);
  if (!p.success || now - p.data.iat > DRY_STATE_TTL_MS || p.data.iat > now + 60_000) return emptyDryState(now);
  return p.data;
}
