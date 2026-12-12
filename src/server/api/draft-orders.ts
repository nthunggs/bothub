// Đơn nháp của bot tạo đơn ở cột phải màn hội thoại: xem, sửa (số lượng, tên, số điện thoại, địa chỉ), Duyệt tạo đơn Sapo, Huỷ.
// Gắn dưới /api/pk/conversation. Xem: ai thấy hội thoại thì xem được (ngoài phạm vi gian là 404). Sửa, Duyệt, Huỷ: cùng quyền gửi tin
// trong hội thoại đó (người đang giữ, hoặc chưa ai giữ). Đơn thật trên Sapo chỉ tạo ở đây, khi nhân viên bấm Duyệt; khách gõ "đồng ý" không tính.
// - Nhân viên đã sửa (PUT) thì bot không ghi đè đơn nháp nữa.
// - Duyệt phải gửi kèm `version` (băm dòng hàng + thông tin khách) đang thấy trên màn hình: bot hay người khác vừa đổi thì 409, tải lại.
// - Lúc duyệt máy chủ đọc lại giá, tồn trên Sapo: khác bản nháp thì trả 409 kèm bảng khác biệt, nhân viên xác nhận lại mới tạo.
// - Bấm đúp không tạo hai đơn: khoá approve_started_at bằng một câu UPDATE có điều kiện.
// - Kho Sapo của gian (pages.sapo_location_id, Quản trị chọn) là kho mặc định gợi ý; khách tìm theo số điện thoại, chưa có thì tạo.
// - Hội thoại còn đơn "không rõ kết quả" (hoặc huỷ khi đang tạo) chưa kiểm Sapo thì chặn duyệt đơn khác (tránh đơn trùng).
// - Sau khi tạo, so tổng Sapo tính với tổng nháp; khác thì ghi lại và cột phải báo kiểm.
// - Duyệt và mọi thay đổi kho, thêm dòng hàng cần người bấm có quyền tạo đơn (orderAccess): gắn tài khoản Sapo, quyền create_orders,
//   và kho của đơn nằm trong kho được phân. Không đủ thì 403 trước khi chạm Sapo. Quản trị cũng không được bỏ qua.
// - Kho của đơn (draft_orders.location_id) do nhân viên chọn; đơn bot dựng chưa có kho thì lúc Duyệt lấy kho gửi kèm, không thì kho mặc định
//   (kho của gian nếu được phép, không thì kho đầu tiên của người duyệt). Tồn kiểm theo kho đó.
// Nhật ký chỉ ghi mã và số, không ghi tên, số điện thoại, địa chỉ.
// Tạo đơn nháp do nhân viên tự lập, tìm sản phẩm theo kho, lịch sử mua: staff-orders.ts.
import { createHash } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { env } from '../../config.js';
import { one, query, withTx } from '../../db/index.js';
import { sapoClientFor } from '../../inbox/order-bot/index.js';
import { lineDiscountTotal, netLineTotal, type CartLine } from '../../inbox/order-bot/store.js';
import { sapoOrderUrl, storeOfConfig } from '../sapo-links.js';
import { fillAddress, fillPhones } from '../../inbox/customer-phone.js';
import { moneyVi } from '../../inbox/order-card.js';
import { bridgeSourceOf } from '../../inbox/send.js';
import { normalizeVnPhone, platformPageUrl, SapoError, sapoErrorText, type SapoClient } from '../../lib/sapo/client.js';
import { stockViewFor } from '../order-stock.js';
import { isMarketplace, MARKETPLACE_MSG } from './send-products.js';
import { claimOrderCard, deliverOrderCard, skipOrderCard } from '../order-card-send.js';
import { sendToChannel } from '../../inbox/send.js';
import { assertCanCreate, assertLocationAllowed, defaultLocation, orderAccess } from '../sapo-order-access.js';
import { audit } from '../audit.js';
import type { AppEnv } from '../auth-middleware.js';
import { HttpError, idParam, parseBody } from '../util.js';
import { guard, loadConv } from './inbox.js';

/** Khoá "đang tạo đơn" quá lâu (tiến trình chết giữa chừng): cho Huỷ, giao diện báo kiểm Sapo */
export const APPROVE_STALE_MINUTES = 5;

interface DraftRow {
  id: number;
  conversation_id: number;
  status: 'draft' | 'approved' | 'cancelled' | 'failed';
  customer_name: string | null;
  customer_phone: string | null;
  address: string | null;
  note: string | null;
  idempotency_key: string;
  approve_started_at: string | null;
  sapo_order_id: string | null;
  sapo_order_name: string | null;
  sapo_total_vnd: number | null;
  approved_by_name: string | null;
  approved_at: string | null;
  cancelled_at: string | null;
  last_error: string | null;
  staff_edited_at: string | null;
  location_id: string | null;
  source: 'bot' | 'staff';
  /** Giảm giá cả đơn và phí giao hàng (đồng), 0 khi không có */
  discount_vnd: number;
  shipping_fee_vnd: number;
  /** Gửi thẻ đơn hàng cho khách sau khi tạo đơn: sending | sent | failed | skipped (null = chưa có việc gửi) */
  card_status: 'sending' | 'sent' | 'failed' | 'skipped' | null;
  card_error: string | null;
  card_sent_at: string | null;
  sapo_checked_at: string | null;
  updated_at: string;
  approve_stale: boolean;
}

const DRAFT_COLS = `d.id, d.conversation_id, d.status, d.customer_name, d.customer_phone, d.address, d.note, d.idempotency_key, d.approve_started_at,
  d.sapo_order_id, d.sapo_order_name, d.sapo_total_vnd, au.display_name AS approved_by_name, d.approved_at, d.cancelled_at, d.last_error,
  d.staff_edited_at, d.location_id::text AS location_id, d.source, d.discount_vnd, d.shipping_fee_vnd, d.card_status, d.card_error, d.card_sent_at, d.sapo_checked_at, d.updated_at,
  (d.approve_started_at IS NOT NULL AND d.approve_started_at < now() - interval '${APPROVE_STALE_MINUTES} minutes') AS approve_stale`;

/** Đơn có thể đã thành đơn Sapo mà chưa rõ (không rõ kết quả, hoặc huỷ khi đang tạo) và nhân viên chưa kiểm Sapo */
const UNCHECKED_SQL = `d.sapo_checked_at IS NULL AND (d.status = 'failed' OR (d.status = 'cancelled' AND d.approve_started_at IS NOT NULL))`;

export async function lines(draftId: number): Promise<CartLine[]> {
  const rows = await query<Record<string, unknown>>('SELECT variant_id, product_id, sku, title, price_vnd, qty, discount_vnd, discount_reason FROM draft_order_lines WHERE draft_order_id=$1 ORDER BY title, variant_id', [draftId]);
  return rows.map((r) => ({
    variant_id: String(r.variant_id), product_id: (r.product_id as string | null) ?? null, sku: (r.sku as string | null) ?? null, title: String(r.title), price_vnd: Number(r.price_vnd), qty: Number(r.qty),
    discount_vnd: Number(r.discount_vnd ?? 0), discount_reason: (r.discount_reason as string | null) ?? null,
  }));
}

export const fixRow = (d: DraftRow): DraftRow => ({ ...d, discount_vnd: Number(d.discount_vnd), shipping_fee_vnd: Number(d.shipping_fee_vnd), id: Number(d.id), conversation_id: Number(d.conversation_id), sapo_total_vnd: d.sapo_total_vnd === null ? null : Number(d.sapo_total_vnd) });

export async function loadDraft(convId: number, draftId: number): Promise<DraftRow> {
  const d = await one<DraftRow>(`SELECT ${DRAFT_COLS} FROM draft_orders d LEFT JOIN users au ON au.id = d.approved_by WHERE d.id=$1 AND d.conversation_id=$2`, [draftId, convId]);
  if (!d) throw new HttpError(404, 'Không thấy đơn nháp');
  return fixRow(d);
}

/** Dấu phiên bản của đơn nháp: dòng hàng (mã, số lượng, giá), thông tin khách, kho, giảm giá và phí giao hàng. Đổi bất cứ phần nào thì dấu đổi. */
export function draftVersion(d: Pick<DraftRow, 'customer_name' | 'customer_phone' | 'address' | 'note' | 'location_id' | 'discount_vnd' | 'shipping_fee_vnd'>, ls: Pick<CartLine, 'variant_id' | 'qty' | 'price_vnd' | 'discount_vnd' | 'discount_reason'>[]): string {
  const body = JSON.stringify({
    c: [d.customer_name, d.customer_phone, d.address, d.note, d.location_id, d.discount_vnd, d.shipping_fee_vnd],
    l: ls.map((l) => `${l.variant_id}:${l.qty}:${l.price_vnd}${l.discount_vnd ? `:${l.discount_vnd}:${l.discount_reason ?? ''}` : ''}`).sort(),
  });
  return createHash('sha256').update(body).digest('hex').slice(0, 24);
}

/** Bản trả cho giao diện (không có khoá idempotency). */
export async function publicDraft(d: DraftRow) {
  const ls = await lines(d.id);
  const { idempotency_key: _key, ...rest } = d;
  // Tiền hàng tính theo giá đã giảm từng dòng; khách phải trả = tiền hàng − giảm giá cả đơn + phí giao hàng; Sapo tính khác thì cột phải báo kiểm
  const total = netLineTotal(ls);
  const payable = total - d.discount_vnd + d.shipping_fee_vnd;
  // Địa chỉ xem đơn trên Sapo (máy chủ dựng; null khi chưa có mã số đơn hoặc thiếu cấu hình)
  const enc = d.sapo_order_id ? (await one<{ e: string | null }>('SELECT b.price_config_enc AS e FROM conversations c JOIN pages p ON p.id = c.page_id LEFT JOIN bots b ON b.id = p.bot_id WHERE c.id=$1', [d.conversation_id]))?.e ?? null : null;
  return {
    sapo_order_url: sapoOrderUrl(storeOfConfig(enc), d.sapo_order_id),
    ...rest, approving: d.status === 'draft' && d.approve_started_at !== null, lines: ls, total_vnd: total, payable_vnd: payable, line_discount_vnd: lineDiscountTotal(ls), version: draftVersion(d, ls),
    staff_edited: d.staff_edited_at !== null,
    // Tổng Sapo tính khác tổng nháp (khuyến mãi, phí, giá đổi): cột phải báo kiểm
    total_mismatch: d.status === 'approved' && d.sapo_total_vnd !== null && d.sapo_total_vnd !== payable,
    needs_sapo_check: d.sapo_checked_at === null && (d.status === 'failed' || (d.status === 'cancelled' && d.approve_started_at !== null)),
  };
}

export interface PageInfo {
  id: number;
  name: string;
  order_bot: boolean; channel_kind: string; platform: string; price_source: 'none' | 'sapo' | 'poscake' | null; price_config_enc: string | null;
  /** Kho Sapo của đơn (Quản trị chọn ở trang Kết nối) */
  sapo_location_id: string | null;
}

export const NO_LOCATION_MSG = 'Chưa chọn kho cho đơn này. Chọn kho rồi duyệt lại.';

export async function pageOf(convId: number): Promise<PageInfo> {
  const p = await one<PageInfo>(
    `SELECT p.id::int AS id, p.name, p.order_bot, p.channel_kind, p.platform, b.price_source, b.price_config_enc, p.sapo_location_id::text AS sapo_location_id
     FROM conversations c JOIN pages p ON p.id = c.page_id LEFT JOIN bots b ON b.id = p.bot_id WHERE c.id=$1`,
    [convId],
  );
  if (!p) throw new HttpError(404, 'Không thấy hội thoại');
  return p;
}

/** Gian dựng đơn Sapo được: kênh Meta, Zalo OA hoặc Zalo cá nhân, bot có cấu hình Sapo. Sàn (Shopee, TikTok) không tạo đơn Sapo từ chat. */
export const canOrder = (p: PageInfo): boolean => {
  const b = bridgeSourceOf(p.channel_kind, p.platform);
  return (b === null || b === 'zalo_oa' || b === 'zalo_personal') && p.price_source === 'sapo' && !!p.price_config_enc;
};

/** Client Sapo của gian (400 nếu gian không tạo đơn Sapo được). fetchFn để test thay bản giả. */
export function sapoOfPage(p: PageInfo, fetchFn: typeof fetch = fetch): SapoClient {
  const s = canOrder(p) ? sapoClientFor({ price_source: 'sapo', price_config_enc: p.price_config_enc }, fetchFn) : null;
  if (!s) throw new HttpError(400, 'Gian này chưa nối Sapo (bot chưa có cấu hình Sapo), chưa tạo đơn được');
  return s;
}

/** Phí giao hàng tối đa một đơn (đồng) */
export const MAX_SHIPPING_FEE = 1_000_000;
export const NO_DISCOUNT_MSG = 'Tài khoản Sapo của bạn không có quyền giảm giá.';
export const variantIdSchema = z.string().regex(/^\d{1,20}$/);

/**
 * Số lượng tối đa của một dòng khi NHÂN VIÊN lập hoặc sửa đơn: bằng mức cột qty của draft_order_lines cho phép (1 đến 99).
 * Bot tự dựng giỏ thì bị chặn ở 10 mỗi sản phẩm (gates.ts), mua nhiều hơn phải qua nhân viên, nên nhân viên không dùng chung mức đó.
 */
export const STAFF_MAX_QTY_PER_LINE = 99;

/** Sửa người nhận của đơn đã tạo trên Sapo: cùng luật tên, số điện thoại, địa chỉ, ghi chú như đơn nháp. Địa chỉ để trống = giữ địa chỉ đang có. */
const recipientSchema = z.object({
  customer_name: z.string().trim().min(2, 'Tên người nhận quá ngắn').max(100),
  customer_phone: z.string().trim().min(8, 'Thiếu số điện thoại').max(20),
  address: z.string().trim().max(300).refine((v) => v.length === 0 || v.length >= 10, 'Địa chỉ quá ngắn: ghi đủ số nhà, phường xã, tỉnh thành').default(''),
  note: z.string().trim().max(300).nullable().default(null),
});

const editSchema = z.object({
  customer_name: z.string().trim().min(2, 'Tên người nhận quá ngắn').max(100),
  customer_phone: z.string().trim().max(20),
  // Địa chỉ để trống được (khách nhận tại cửa hàng, hoặc chưa cho địa chỉ); đã ghi thì phải đủ dài để giao
  address: z.string().trim().max(300).refine((v) => v.length === 0 || v.length >= 10, 'Địa chỉ quá ngắn: ghi đủ số nhà, phường xã, tỉnh thành, hoặc để trống nếu khách nhận tại cửa hàng'),
  note: z.string().trim().max(300).nullable().default(null),
  /** Kho của đơn (phải nằm trong kho người sửa được phân); không gửi thì giữ kho hiện có */
  location_id: variantIdSchema.optional(),
  /** Giảm giá cả đơn (cần quyền giảm giá của tài khoản Sapo) và phí giao hàng, số nguyên đồng; không gửi thì giữ nguyên */
  discount_vnd: z.number().int('Giảm giá phải là số nguyên đồng').min(0, 'Giảm giá không âm').max(2_000_000_000).optional(),
  shipping_fee_vnd: z.number().int('Phí giao hàng phải là số nguyên đồng').min(0, 'Phí giao hàng không âm').max(MAX_SHIPPING_FEE, 'Phí giao hàng tối đa 1.000.000đ').optional(),
  // Đơn bot dựng cần ít nhất một dòng; đơn nhân viên tự lập được lưu nháp chưa có dòng (kiểm lại lúc Duyệt)
  lines: z.array(z.object({
    variant_id: variantIdSchema, qty: z.number().int().min(1).max(STAFF_MAX_QTY_PER_LINE, `Mỗi sản phẩm tối đa ${STAFF_MAX_QTY_PER_LINE} trong một đơn`),
    /** Giảm giá trên mỗi đơn vị (đồng, 0 đến giá gốc; cần quyền giảm giá) và lý do; không gửi thì giữ như đang lưu. Giá gốc do máy chủ lấy từ Sapo, trình duyệt không sửa được */
    discount_vnd: z.number().int('Giảm giá dòng phải là số nguyên đồng').min(0, 'Giảm giá dòng không âm').optional(),
    discount_reason: z.string().trim().max(200, 'Lý do giảm giá tối đa 200 ký tự').nullable().optional(),
  })).max(20),
});

const approveSchema = z.object({
  /** Dấu phiên bản đơn nháp nhân viên đang thấy (draft.version) */
  version: z.string().regex(/^[0-9a-f]{24}$/, 'Thiếu phiên bản đơn nháp, tải lại'),
  /** Nhân viên đã xem cảnh báo tồn kho và vẫn duyệt */
  allow_low_stock: z.boolean().default(false),
  /** Kho của đơn khi nháp chưa có kho (đơn bot dựng); có kho rồi thì kho gửi kèm thay kho đó */
  location_id: variantIdSchema.optional(),
  /**
   * Gửi thẻ đơn hàng và tin xác nhận cho khách sau khi tạo đơn. Mặc định KHÔNG gửi: màn tạo đơn gửi rõ true khi ô tích bật,
   * nên tab còn chạy giao diện cũ (không có ô tích) không tự nhắn khách. Không gửi thì gửi sau được bằng send-card.
   */
  send_card: z.boolean().default(false),
});

export type DiffItem =
  | { kind: 'missing'; variant_id: string; title: string }
  | { kind: 'price'; variant_id: string; title: string; old_price: number; new_price: number }
  | { kind: 'stock'; variant_id: string; title: string; qty: number; stock: number };

export interface DraftOrderDeps {
  /** fetch dùng gọi Sapo (test truyền bản giả, không gọi mạng) */
  fetchFn?: typeof fetch;
  /** Hàm gửi tin ra kênh (test truyền bản giả, không gọi Meta) */
  send?: typeof sendToChannel;
}

/** Nhả khoá "đang tạo đơn" (lỗi chắc chắn, hoặc cần nhân viên xác nhận lại). restore: trả kho về giá trị trước khi giữ khoá (dấu phiên bản nhân viên đang thấy vẫn đúng). */
const release = (id: number, error: string | null = null, restore?: { prev: string | null }): Promise<unknown> =>
  query(
    `UPDATE draft_orders SET approve_started_at=NULL, approving_by=NULL, last_error=$2, updated_at=now(),
       location_id = CASE WHEN $3::boolean THEN $4::bigint ELSE location_id END WHERE id=$1`,
    [id, error, restore !== undefined, restore?.prev ?? null],
  );

export function draftOrderRoutes(deps: DraftOrderDeps = {}): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const sapoOf = (p: PageInfo): SapoClient => sapoOfPage(p, deps.fetchFn ?? fetch);
  const ids = (c: Context<AppEnv>) => ({ convId: idParam(c), draftId: idParam(c, 'orderId') });

  /** Bảng cột phải: đơn nháp đang mở (hoặc đơn gần nhất), đơn cần kiểm Sapo, giỏ của bot, thẻ sản phẩm bot đề xuất. */
  r.get('/conversations/:id/order', async (c) => {
    const convId = idParam(c);
    const conv = await loadConv(convId, c.get('user'));
    const page = await pageOf(convId);
    const latest = await one<DraftRow>(
      `SELECT ${DRAFT_COLS} FROM draft_orders d LEFT JOIN users au ON au.id = d.approved_by WHERE d.conversation_id=$1
       ORDER BY (d.status = 'draft') DESC, d.created_at DESC LIMIT 1`,
      [convId],
    );
    const unchecked = await query<{ id: string; status: string }>(`SELECT d.id, d.status FROM draft_orders d WHERE d.conversation_id=$1 AND ${UNCHECKED_SQL} ORDER BY d.id`, [convId]);
    const cart = await query<Record<string, unknown>>('SELECT variant_id, title, price_vnd, qty FROM bot_cart_items WHERE conversation_id=$1 ORDER BY added_at, variant_id', [convId]);
    // Thẻ sản phẩm bot đề xuất trong nháp đang chờ duyệt (sàn)
    let proposed: { id: string; title: string } | null = null;
    if (conv.draft_turn_id) {
      const t = await one<{ tools_used: { name?: string; args?: { id?: unknown }; count?: number }[] | null }>('SELECT tools_used FROM turns WHERE id=$1', [conv.draft_turn_id]);
      const hit = Array.isArray(t?.tools_used) ? t.tools_used.filter((u) => u?.name === 'gui_the_san_pham' && u.count === 1 && typeof u.args?.id === 'string').at(-1) : undefined;
      if (hit) {
        const id = String(hit.args!.id);
        const seen = await one<{ title: string }>("SELECT title FROM bot_seen_products WHERE conversation_id=$1 AND source='bridge' AND item_id=$2", [convId, id]);
        proposed = { id, title: seen?.title ?? `Sản phẩm ${id}` };
      }
    }
    // Quyền tạo đơn của người đang xem: nút "Tạo đơn", kho chọn được, kho mặc định
    const orderable = canOrder(page);
    const access = await orderAccess(c.get('user'));
    const canCreate = orderable && access.canCreate;
    let locations: { id: string; name: string }[] = [];
    if (canCreate) {
      // Tên kho: đệm 60 giây; Sapo trục trặc thì vẫn hiện kho theo mã
      const names = new Map((await sapoOf(page).listLocations({ fresh: false }).catch(() => [])).map((l) => [l.id, l.name]));
      locations = access.locations.map((id) => ({ id, name: names.get(id) ?? `Kho ${id}` }));
    }
    // Màn tạo đơn vừa mở (warm=1): nạp sẵn danh mục sản phẩm và tồn của kho mặc định để tìm sản phẩm ra ngay
    const defaultLoc = canCreate ? defaultLocation(access, page.sapo_location_id) : null;
    if (canCreate && defaultLoc && c.req.query('warm') === '1') {
      const sapo = sapoOf(page);
      stockViewFor(page.price_config_enc!, sapo, defaultLoc);
      void sapo.listCatalog().catch(() => undefined);
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      enabled: page.order_bot,
      can_order: orderable,
      can_create: canCreate,
      deny_reason: orderable && !access.canCreate ? access.denyReason : null,
      locations,
      can_discount: canCreate && access.canDiscount,
      staff_name: access.sapoUserName ?? c.get('user').display_name,
      channel: page.platform,
      default_location_id: defaultLoc,
      location_set: page.sapo_location_id !== null,
      max_qty: STAFF_MAX_QTY_PER_LINE,
      draft: latest ? await publicDraft(fixRow(latest)) : null,
      unchecked: unchecked.map((u) => ({ id: Number(u.id), status: u.status })),
      cart: cart.map((l) => ({ variant_id: String(l.variant_id), title: String(l.title), price_vnd: Number(l.price_vnd), qty: Number(l.qty) })),
      proposed_card: proposed,
    });
  });

  /**
   * Nhân viên sửa đơn nháp: số lượng, bỏ dòng, thêm sản phẩm mới (giá đọc từ Sapo lúc thêm), kho, tên, số điện thoại, địa chỉ, ghi chú.
   * Từ đây bot không ghi đè. Đổi kho hay thêm sản phẩm cần quyền tạo đơn; kho phải nằm trong kho được phân.
   */
  r.put('/conversations/:id/order/:orderId', async (c) => {
    const { convId, draftId } = ids(c);
    const body = await parseBody(c, editSchema);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    const phone = normalizeVnPhone(body.customer_phone);
    if (!phone) throw new HttpError(400, 'Số điện thoại chưa đúng dạng (10 số, vd 0901234567)');
    const seen = new Set<string>();
    for (const l of body.lines) {
      if (seen.has(l.variant_id)) throw new HttpError(400, 'Một sản phẩm chỉ nằm một dòng trong đơn');
      seen.add(l.variant_id);
    }
    const haveNow = new Set((await query<{ variant_id: string }>('SELECT variant_id FROM draft_order_lines WHERE draft_order_id=$1 AND draft_order_id IN (SELECT id FROM draft_orders WHERE conversation_id=$2)', [draftId, convId])).map((x) => x.variant_id));
    const added = body.lines.filter((l) => !haveNow.has(l.variant_id));
    // Kiểm quyền và đọc giá Sapo trước khi mở giao dịch (không giữ khoá dòng trong lúc gọi mạng)
    let mayDiscount = false;
    if (body.location_id || added.length || body.discount_vnd || body.lines.some((l) => l.discount_vnd)) {
      const access = await orderAccess(user);
      assertCanCreate(access);
      if (body.location_id) assertLocationAllowed(access, body.location_id);
      mayDiscount = access.canDiscount;
    }
    const fresh = new Map<string, Awaited<ReturnType<SapoClient['getVariant']>>>();
    if (added.length) {
      const sapo = sapoOf(await pageOf(convId));
      try {
        for (const l of added) fresh.set(l.variant_id, await sapo.getVariant(l.variant_id, { fresh: true }));
      } catch (e) {
        throw new HttpError(502, e instanceof SapoError ? sapoErrorText(e, false) : 'Không đọc được sản phẩm từ Sapo');
      }
      if ([...fresh.values()].some((v) => !v)) throw new HttpError(400, 'Có sản phẩm không còn bán trên Sapo, chọn sản phẩm khác');
    }
    await withTx(async (tx) => {
      const d = (await tx.query<{ status: string; approve_started_at: Date | null; source: string; discount_vnd: number }>('SELECT status, approve_started_at, source, discount_vnd FROM draft_orders WHERE id=$1 AND conversation_id=$2 FOR UPDATE', [draftId, convId])).rows[0];
      if (!d) throw new HttpError(404, 'Không thấy đơn nháp');
      if (d.status !== 'draft') throw new HttpError(409, 'Đơn này không còn là nháp');
      if (d.approve_started_at) throw new HttpError(409, 'Đơn đang được tạo trên Sapo, chưa sửa được');
      if (!body.lines.length && d.source !== 'staff') throw new HttpError(400, 'Đơn cần ít nhất một sản phẩm');
      const stored = new Map((await tx.query<{ variant_id: string; price_vnd: string; discount_vnd: string; discount_reason: string | null }>('SELECT variant_id, price_vnd, discount_vnd, discount_reason FROM draft_order_lines WHERE draft_order_id=$1', [draftId])).rows.map((x) => [x.variant_id, { price: Number(x.price_vnd), discount: Number(x.discount_vnd), reason: x.discount_reason }]));
      const have = new Set(stored.keys());
      // Dòng mới phải là dòng đã đọc giá ở trên; có người vừa đổi đơn giữa chừng thì tải lại
      for (const l of body.lines) if (!have.has(l.variant_id) && !fresh.get(l.variant_id)) throw new HttpError(409, 'Đơn nháp vừa thay đổi, tải lại rồi sửa', { code: 'stale' });
      await tx.query('DELETE FROM draft_order_lines WHERE draft_order_id=$1 AND NOT (variant_id = ANY($2::text[]))', [draftId, [...seen]]);
      for (const l of body.lines) {
        const v = fresh.get(l.variant_id);
        const old = stored.get(l.variant_id);
        // Giảm giá dòng: không gửi thì giữ như đang lưu; 0 đến giá gốc (giá gốc lấy từ Sapo, không phải từ trình duyệt); đổi sang mức > 0 cần quyền giảm giá
        const price = old?.price ?? v!.price_vnd;
        const discount = l.discount_vnd ?? old?.discount ?? 0;
        const reason = discount > 0 ? ((l.discount_reason !== undefined ? l.discount_reason : old?.reason) || null) : null;
        if (discount > price) throw new HttpError(400, 'Giảm giá dòng lớn hơn đơn giá', { code: 'line_discount_too_high' });
        if (discount > 0 && (discount !== (old?.discount ?? 0) || reason !== (old?.reason ?? null)) && !mayDiscount) throw new HttpError(403, NO_DISCOUNT_MSG, { code: 'no_discount_right' });
        if (have.has(l.variant_id)) await tx.query('UPDATE draft_order_lines SET qty=$3, discount_vnd=$4, discount_reason=$5 WHERE draft_order_id=$1 AND variant_id=$2', [draftId, l.variant_id, l.qty, discount, reason]);
        else await tx.query('INSERT INTO draft_order_lines (draft_order_id, variant_id, product_id, sku, title, price_vnd, qty, discount_vnd, discount_reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [draftId, l.variant_id, v!.product_id, v!.sku, v!.title, v!.price_vnd, l.qty, discount, reason]);
      }
      // Giảm giá mới (khác giá trị đang lưu) cần quyền giảm giá; không vượt tiền hàng của đơn sau khi sửa
      if (body.discount_vnd !== undefined && body.discount_vnd > 0 && body.discount_vnd !== Number(d.discount_vnd) && !mayDiscount) throw new HttpError(403, NO_DISCOUNT_MSG, { code: 'no_discount_right' });
      const total = Number((await tx.query<{ t: string | null }>('SELECT SUM((price_vnd - discount_vnd) * qty) AS t FROM draft_order_lines WHERE draft_order_id=$1', [draftId])).rows[0]?.t ?? 0);
      if ((body.discount_vnd ?? Number(d.discount_vnd)) > total) throw new HttpError(400, 'Giảm giá lớn hơn tổng tiền hàng', { code: 'discount_too_high' });
      await tx.query(
        `UPDATE draft_orders SET customer_name=$2, customer_phone=$3, address=$4, note=$5, location_id=COALESCE($6::bigint, location_id),
           discount_vnd=COALESCE($7::int, discount_vnd), shipping_fee_vnd=COALESCE($8::int, shipping_fee_vnd), staff_edited_at=now(), updated_at=now() WHERE id=$1`,
        [draftId, body.customer_name, phone, body.address || null, body.note || null, body.location_id ?? null, body.discount_vnd ?? null, body.shipping_fee_vnd ?? null],
      );
    });
    await audit(user.id, 'DRAFT_ORDER_EDIT', 'draft_order', draftId, undefined, { conversation_id: convId, lines: body.lines.length, ...(body.lines.some((l) => l.discount_vnd) ? { line_discounts: body.lines.filter((l) => l.discount_vnd).length } : {}), ...(added.length ? { added: added.length } : {}), ...(body.location_id ? { location_id: body.location_id } : {}), ...(body.discount_vnd !== undefined ? { discount_vnd: body.discount_vnd } : {}), ...(body.shipping_fee_vnd !== undefined ? { shipping_fee_vnd: body.shipping_fee_vnd } : {}) });
    return c.json({ draft: await publicDraft(await loadDraft(convId, draftId)) });
  });

  /**
   * Gửi (lại) thẻ đơn hàng cho khách: chỉ đơn đã tạo trên Sapo và chưa gửi xong. Một câu UPDATE có điều kiện chặn bấm đúp; đã gửi thì 409.
   * Trả lỗi gửi (nếu có) trong draft.card_error; việc gửi hỏng không phải lỗi máy chủ.
   */
  r.post('/conversations/:id/order/:orderId/send-card', async (c) => {
    const { convId, draftId } = ids(c);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    if (isMarketplace(conv.channel_kind, conv.platform)) throw new HttpError(409, MARKETPLACE_MSG, { code: 'marketplace_channel' });
    const d = await loadDraft(convId, draftId);
    if (d.status !== 'approved') throw new HttpError(409, 'Đơn chưa tạo trên Sapo, chưa có thẻ đơn hàng để gửi');
    if (d.card_status === 'sent') throw new HttpError(409, 'Thẻ đơn hàng đã gửi cho khách', { code: 'card_sent' });
    if (!(await claimOrderCard(draftId, convId))) throw new HttpError(409, 'Thẻ đơn hàng đang được gửi, đợi một chút', { code: 'card_sending' });
    const page = await pageOf(convId);
    const r = await deliverOrderCard({ draftId, convId, conv, user, deps: { send: deps.send, sapo: canOrder(page) ? sapoOf(page) : null } });
    return c.json({ ok: r.ok, ...(r.error ? { error: r.error } : {}), draft: await publicDraft(await loadDraft(convId, draftId)) });
  });

  // Sửa người nhận (tên, số điện thoại, địa chỉ, ghi chú) của đơn ĐÃ tạo trên Sapo, ngay trong botHub. Sapo chỉ cho API sửa các trường này;
  // sản phẩm, số lượng, giảm giá của đơn đã tạo vẫn phải sửa trên Sapo. Sapo từ chối (đơn đã huỷ, đã giao…) thì báo nguyên lý do, nháp giữ nguyên.
  r.post('/conversations/:id/order/:orderId/recipient', async (c) => {
    const { convId, draftId } = ids(c);
    const body = await parseBody(c, recipientSchema);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    assertCanCreate(await orderAccess(user));
    const d = await loadDraft(convId, draftId);
    if (d.status !== 'approved' || !d.sapo_order_id) throw new HttpError(409, 'Đơn chưa tạo trên Sapo: sửa ở màn tạo đơn');
    const phone = normalizeVnPhone(body.customer_phone);
    if (!phone) throw new HttpError(400, 'Số điện thoại không hợp lệ');
    const address = body.address || null;
    let total: number | null;
    try {
      total = (await sapoOf(await pageOf(convId)).updateOrderRecipient(d.sapo_order_id, { name: body.customer_name, phone, address }, body.note)).total_vnd;
    } catch (e) {
      if (!(e instanceof SapoError)) throw e;
      await audit(user.id, 'ORDER_RECIPIENT_UPDATE_FAILED', 'draft_order', draftId, undefined, { conversation_id: convId, kind: e.kind, status: e.status });
      throw new HttpError(e.unknownOutcome ? 409 : 502, e.unknownOutcome ? 'Không rõ Sapo đã nhận thay đổi chưa, mở đơn trên Sapo để kiểm' : `Sapo không nhận thay đổi: ${sapoErrorText(e, true)}`);
    }
    // Địa chỉ để trống: Sapo giữ địa chỉ cũ của đơn, nháp cũng giữ
    await query(
      `UPDATE draft_orders SET customer_name=$2, customer_phone=$3, address=COALESCE($4, address), note=$5, sapo_total_vnd=COALESCE($6, sapo_total_vnd), updated_at=now() WHERE id=$1`,
      [draftId, body.customer_name, phone, address, body.note, total],
    );
    if (address) await fillAddress(convId, address).catch(() => false);
    await audit(user.id, 'ORDER_RECIPIENT_UPDATE', 'draft_order', draftId, undefined, { conversation_id: convId, sapo_order_id: d.sapo_order_id, address_changed: address !== null && address !== d.address, note_changed: (body.note ?? '') !== (d.note ?? '') });
    return c.json({ ok: true, draft: await publicDraft(await loadDraft(convId, draftId)) });
  });

  r.post('/conversations/:id/order/:orderId/cancel', async (c) => {
    const { convId, draftId } = ids(c);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    const done = await one(
      `UPDATE draft_orders SET status='cancelled', cancelled_by=$3, cancelled_at=now(), updated_at=now()
       WHERE id=$1 AND conversation_id=$2 AND status='draft'
         AND (approve_started_at IS NULL OR approve_started_at < now() - interval '${APPROVE_STALE_MINUTES} minutes') RETURNING id`,
      [draftId, convId, user.id],
    );
    if (!done) {
      const d = await loadDraft(convId, draftId);
      throw new HttpError(409, d.status === 'approved' ? `Đơn đã tạo trên Sapo (${d.sapo_order_name ?? d.sapo_order_id}), huỷ trên Sapo nếu cần` : d.status === 'draft' ? 'Đơn đang được tạo trên Sapo, đợi xong rồi thử lại' : 'Đơn này không còn là nháp');
    }
    await audit(user.id, 'DRAFT_ORDER_CANCEL', 'draft_order', draftId, undefined, { conversation_id: convId });
    return c.json({ ok: true });
  });

  /** Nhân viên đã kiểm trên Sapo: đơn "không rõ kết quả" (hoặc huỷ khi đang tạo) KHÔNG có trên Sapo. Gỡ chặn duyệt đơn khác. */
  r.post('/conversations/:id/order/:orderId/sapo-checked', async (c) => {
    const { convId, draftId } = ids(c);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    const done = await one(
      `UPDATE draft_orders d SET sapo_checked_by=$3, sapo_checked_at=now(), status = CASE WHEN d.status='failed' THEN 'cancelled' ELSE d.status END, updated_at=now()
       WHERE d.id=$1 AND d.conversation_id=$2 AND ${UNCHECKED_SQL} RETURNING d.id`,
      [draftId, convId, user.id],
    );
    if (!done) throw new HttpError(409, 'Đơn này không cần kiểm Sapo');
    await audit(user.id, 'DRAFT_ORDER_SAPO_CHECKED', 'draft_order', draftId, undefined, { conversation_id: convId });
    return c.json({ ok: true });
  });

  /** Duyệt: đọc lại giá, tồn trên Sapo; khớp thì tạo đơn (khách gửi kèm trong đơn). Mỗi đơn nháp chỉ tạo một đơn Sapo. */
  r.post('/conversations/:id/order/:orderId/approve', async (c) => {
    const { convId, draftId } = ids(c);
    const body = await parseBody(c, approveSchema);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    const page = await pageOf(convId);
    const sapo = sapoOf(page);
    // Người duyệt phải có quyền tạo đơn và kho của đơn phải nằm trong kho được phân: kiểm trước khi giữ khoá và trước mọi lệnh tới Sapo.
    // Kho: kho gửi kèm, không thì kho đã lưu trong nháp, không thì kho mặc định (kho của gian nếu được phép, không thì kho đầu tiên của người duyệt)
    const access = await orderAccess(user);
    assertCanCreate(access);
    const stored = await loadDraft(convId, draftId);
    const storedLineDiscount = Number((await one<{ t: string }>('SELECT COALESCE(SUM(discount_vnd * qty), 0)::text AS t FROM draft_order_lines WHERE draft_order_id=$1', [draftId]))?.t ?? 0);
    if ((stored.discount_vnd > 0 || storedLineDiscount > 0) && !access.canDiscount) throw new HttpError(403, NO_DISCOUNT_MSG, { code: 'no_discount_right' });
    const wanted = body.location_id ?? stored.location_id ?? defaultLocation(access, page.sapo_location_id);
    if (!wanted) throw new HttpError(400, NO_LOCATION_MSG, { code: 'no_location' });
    assertLocationAllowed(access, wanted);

    // Còn đơn có thể đã thành đơn Sapo mà chưa ai kiểm: không tạo thêm (tránh đơn trùng)
    if (await one(`SELECT 1 FROM draft_orders d WHERE d.conversation_id=$1 AND d.id <> $2 AND ${UNCHECKED_SQL}`, [convId, draftId])) {
      throw new HttpError(409, 'Hội thoại còn một đơn không rõ đã tạo trên Sapo chưa. Kiểm trên Sapo, bấm "Đã kiểm Sapo" ở đơn đó rồi mới duyệt đơn này.', { code: 'unchecked' });
    }

    // Giữ khoá: chỉ một lần bấm thắng (bấm đúp, hai người cùng bấm). Cùng câu UPDATE ghi kho đơn nhắm tới (kho gửi kèm thì ghi đè, không thì giữ kho đã lưu,
    // chưa có thì kho mặc định) để đơn kết thúc "không rõ kết quả" vẫn cho biết đã nhắm kho nào; trả kèm kho trước đó để so dấu phiên bản.
    const claimed = await one<{ id: string; prev: string | null }>(
      `UPDATE draft_orders t SET approve_started_at=now(), approving_by=$3, updated_at=now(),
         location_id = CASE WHEN $5::boolean THEN $4::bigint ELSE COALESCE(t.location_id, $4::bigint) END
       FROM (SELECT id, location_id::text AS prev FROM draft_orders WHERE id=$1 FOR UPDATE) p
       WHERE t.id = p.id AND t.id=$1 AND t.conversation_id=$2 AND t.status='draft' AND t.approve_started_at IS NULL RETURNING t.id, p.prev`,
      [draftId, convId, user.id, wanted, body.location_id !== undefined],
    );
    if (!claimed) {
      const d = await loadDraft(convId, draftId);
      if (d.status === 'approved') throw new HttpError(409, `Đơn đã tạo trên Sapo (${d.sapo_order_name ?? d.sapo_order_id})`, { code: 'approved' });
      if (d.status === 'draft') throw new HttpError(409, 'Đơn đang được tạo trên Sapo, đợi một chút', { code: 'approving' });
      throw new HttpError(409, d.status === 'cancelled' ? 'Đơn nháp đã huỷ' : 'Lần duyệt trước không rõ kết quả, kiểm đơn trên Sapo', { code: d.status });
    }

    const d = await loadDraft(convId, draftId);
    const current = await lines(draftId);
    // Bản nhân viên thấy phải đúng bản đang lưu (dòng hàng, thông tin khách, kho trước khi giữ khoá; bot hay người khác vừa sửa thì tải lại)
    if (body.version !== draftVersion({ ...d, location_id: claimed.prev }, current)) {
      await release(draftId, null, claimed);
      throw new HttpError(409, 'Đơn nháp vừa thay đổi, tải lại rồi duyệt', { code: 'stale' });
    }
    // Kho của đơn lấy từ dòng đã giữ khoá; có người vừa đổi sang kho ngoài phạm vi người duyệt thì không tạo
    const locationId = d.location_id;
    if (!locationId || !access.locations.includes(locationId)) {
      await release(draftId, null, claimed);
      throw new HttpError(403, 'Bạn không được tạo đơn ở kho này.', { code: 'location_denied' });
    }
    const phone = normalizeVnPhone(d.customer_phone);
    // Đơn nhân viên tự lập được lưu nháp chưa có dòng: duyệt thì phải có đủ dòng, tên, số điện thoại, địa chỉ
    if (!current.length) {
      await release(draftId, null, claimed);
      throw new HttpError(400, 'Đơn cần ít nhất một sản phẩm');
    }
    if (!phone || !d.customer_name) {
      await release(draftId, null, claimed);
      throw new HttpError(400, 'Đơn nháp thiếu tên hoặc số điện thoại người nhận');
    }

    const sapoFail = async (e: unknown, write: boolean): Promise<never> => {
      if (!(e instanceof SapoError)) {
        await release(draftId, 'lỗi không rõ khi gọi Sapo', claimed);
        throw e;
      }
      const msg = sapoErrorText(e, write);
      if (e.unknownOutcome) {
        // Có thể Sapo đã tạo đơn: không nhả khoá để thử lại, nhân viên kiểm trên Sapo. Giỏ bỏ để bot không dựng lại đúng đơn đó
        await query("UPDATE draft_orders SET status='failed', last_error=$2, updated_at=now() WHERE id=$1", [draftId, msg]);
        await query('DELETE FROM bot_cart_items WHERE conversation_id=$1', [convId]);
        await audit(user.id, 'DRAFT_ORDER_APPROVE_UNKNOWN', 'draft_order', draftId, undefined, { conversation_id: convId, kind: e.kind, status: e.status });
        throw new HttpError(502, msg, { code: 'unknown_outcome' });
      }
      await release(draftId, msg, claimed);
      await audit(user.id, 'DRAFT_ORDER_APPROVE_FAILED', 'draft_order', draftId, undefined, { conversation_id: convId, kind: e.kind, status: e.status });
      throw new HttpError(e.kind === 'invalid' ? 400 : 502, msg, { code: `sapo_${e.kind}` });
    };

    // Đọc lại giá, tồn hiện tại trên Sapo (bỏ qua đệm)
    const diff: DiffItem[] = [];
    const fresh: CartLine[] = [];
    const stockOf = new Map<string, number | null>();
    try {
      for (const l of current) {
        const v = await sapo.getVariant(l.variant_id, { fresh: true });
        if (!v) {
          diff.push({ kind: 'missing', variant_id: l.variant_id, title: l.title });
          continue;
        }
        if (v.price_vnd !== l.price_vnd) diff.push({ kind: 'price', variant_id: l.variant_id, title: l.title, old_price: l.price_vnd, new_price: v.price_vnd });
        stockOf.set(l.variant_id, v.stock);
        fresh.push({ ...l, price_vnd: v.price_vnd });
      }
      // Tồn "có thể bán" tại kho của đơn thay cho tồn tổng; Sapo không cho đọc phần này (thiếu quyền, không thấy) thì giữ tồn tổng
      const tracked = fresh.filter((l) => stockOf.get(l.variant_id) !== null && stockOf.get(l.variant_id) !== undefined);
      if (tracked.length) {
        try {
          const atLocation = await sapo.stockAt(tracked.map((l) => l.variant_id), locationId, { fresh: true });
          // Biến thể không có dòng tồn ở kho này: chưa rõ, giữ tồn tổng
          for (const l of tracked) if (l.variant_id in atLocation) stockOf.set(l.variant_id, atLocation[l.variant_id]!);
        } catch (e) {
          if (!(e instanceof SapoError) || !['forbidden', 'not_found', 'invalid'].includes(e.kind)) throw e;
        }
      }
      for (const l of fresh) {
        const stock = stockOf.get(l.variant_id);
        if (stock !== null && stock !== undefined && l.qty > stock) diff.push({ kind: 'stock', variant_id: l.variant_id, title: l.title, qty: l.qty, stock });
      }
    } catch (e) {
      return sapoFail(e, false);
    }
    if (diff.some((x) => x.kind === 'price')) {
      // Lưu giá mới vào nháp: lần bấm sau nhân viên duyệt đúng giá Sapo đang bán
      for (const l of fresh) await query('UPDATE draft_order_lines SET price_vnd=$3 WHERE draft_order_id=$1 AND variant_id=$2', [draftId, l.variant_id, l.price_vnd]);
    }
    const blocking = diff.filter((x) => x.kind !== 'stock' || !body.allow_low_stock);
    if (blocking.length) {
      await release(draftId, null, claimed);
      const missing = diff.some((x) => x.kind === 'missing');
      throw new HttpError(409, missing ? 'Có sản phẩm không còn bán trên Sapo, bỏ dòng đó khỏi đơn nháp rồi duyệt lại' : 'Giá hoặc tồn trên Sapo đã đổi, xem lại rồi xác nhận', {
        code: 'changed', diff, draft: await publicDraft(await loadDraft(convId, draftId)),
      });
    }

    // Giảm giá từng dòng không vượt giá Sapo vừa đọc (giá có thể đã giảm xuống thấp hơn mức giảm), giảm giá cả đơn không vượt tiền hàng đã giảm theo dòng
    if (fresh.some((l) => (l.discount_vnd ?? 0) > l.price_vnd)) {
      await release(draftId, null, claimed);
      throw new HttpError(400, 'Giá Sapo hiện tại thấp hơn mức giảm của một dòng, sửa lại giảm giá dòng rồi tạo đơn', { code: 'line_discount_too_high' });
    }
    if (d.discount_vnd > netLineTotal(fresh)) {
      await release(draftId, null, claimed);
      throw new HttpError(400, 'Giảm giá lớn hơn tổng tiền hàng theo giá Sapo hiện tại, sửa lại giảm giá rồi tạo đơn', { code: 'discount_too_high' });
    }

    // Khách theo số điện thoại (so số đã chuẩn hoá); chưa có thì tạo khách với tên, số, địa chỉ
    const customer = { name: d.customer_name, phone, address: d.address };
    let customerId: string;
    try {
      const existingId = await sapo.findCustomerByPhone(phone);
      customerId = existingId ?? (await sapo.createCustomer(customer));
      // Khách có sẵn do kênh chat của Sapo tự tạo mang tên giữ chỗ ("Zalo User Name"): đặt tên thật theo đơn để hồ sơ khách trên Sapo
      // có tên. Khách đã có tên thật thì không đụng. Bước này lỗi cũng không chặn việc tạo đơn
      if (existingId) {
        const named = await sapo.nameCustomerIfPlaceholder(existingId, d.customer_name).catch(() => false);
        if (named) await audit(user.id, 'SAPO_CUSTOMER_NAMED', 'draft_order', draftId, undefined, { conversation_id: convId, sapo_customer_id: existingId });
      }
    } catch (e) {
      // Tạo khách không rõ kết quả: lần duyệt sau tìm theo số sẽ thấy, nên nhả khoá như lỗi thường (không có đơn nào được tạo)
      if (e instanceof SapoError && e.unknownOutcome) return sapoFail(new SapoError(e.kind, e.status, 'không rõ đã tạo khách chưa, thử duyệt lại', false), true);
      return sapoFail(e, true);
    }
    // Nguồn của hội thoại trên nền tảng (đọc lỗi thì đơn vẫn tạo, chỉ thiếu các thẻ nguồn)
    const origin = await one<{ customer_external_id: string | null; page_external_id: string | null; post_id: string | null }>(
      `SELECT c.customer_external_id, p.external_id AS page_external_id, COALESCE(c.meta->>'post_id', c.meta->>'video_id', c.meta->>'media_id') AS post_id
       FROM conversations c JOIN pages p ON p.id = c.page_id WHERE c.id=$1`, [convId],
    ).catch(() => null);
    // Giá dòng do Sapo tính theo biến thể
    let created: Awaited<ReturnType<SapoClient['createOrder']>>;
    try {
      created = await sapo.createOrder({
        customerId, locationId,
        customer, lines: fresh.map((l) => ({ variant_id: l.variant_id, qty: l.qty, discountPerUnit: l.discount_vnd ?? 0 })),
        note: d.note, idempotencyKey: d.idempotency_key, conversationId: convId,
        // Nhân viên tạo đơn: trường phụ trách của Sapo; Sapo không nhận thì tên thành thẻ của đơn
        assigneeSapoUserId: access.sapoUserId, creatorName: user.display_name, shippingFeeVnd: d.shipping_fee_vnd,
        // Giảm giá từng dòng gửi trên chính dòng (total_discount mỗi đơn vị); discount_codes chỉ mang giảm giá cả đơn. Lý do giảm chỉ lưu ở botHub
        discountVnd: d.discount_vnd,
        // Nguồn đơn theo kênh của gian, thẻ tên gian, link về hội thoại (Sapo hiện ở Mã tham chiếu)
        // Như đơn của Sapo Social: thẻ mã khách, mã gian, mã bài viết và trang nguồn ("Đơn hàng đến từ")
        customerExternalId: origin?.customer_external_id ?? null, pageExternalId: origin?.page_external_id ?? null, postId: origin?.post_id ?? null,
        referringSite: platformPageUrl(page.platform, origin?.page_external_id, page.name),
        platform: page.platform, pageName: page.name, conversationUrl: `${env().APP_ORIGIN.replace(/\/+$/, '')}/admin/p/${page.id}?c=${convId}`,
      });
    } catch (e) {
      return sapoFail(e, true);
    }
    const total = netLineTotal(fresh);
    await query(
      `UPDATE draft_orders SET status='approved', sapo_order_id=$2, sapo_order_name=$3, sapo_total_vnd=$5, approved_by=$4, approved_at=now(), location_id=$6, last_error=NULL, updated_at=now() WHERE id=$1`,
      [draftId, created.id, created.name, user.id, created.total_vnd, locationId],
    );
    // Ghi ngay vào đơn Sapo của hội thoại để biểu tượng giỏ hàng và lịch sử mua hiện liền (lượt đồng bộ sau ghi đè theo mã đơn); lỗi ở đây không làm hỏng đơn đã tạo
    await query(
      `INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, total_vnd, status, cancelled, location_id, items, matched_by, synced_at)
       VALUES ($1,$2,$3,now(),$4,'open',false,$5,$6::jsonb,$7,now())
       ON CONFLICT (conversation_id, sapo_order_id) DO UPDATE SET name = EXCLUDED.name, total_vnd = EXCLUDED.total_vnd, location_id = EXCLUDED.location_id, items = EXCLUDED.items, synced_at = now()`,
      [convId, created.id, created.name, created.total_vnd ?? (total - d.discount_vnd + d.shipping_fee_vnd), locationId, JSON.stringify(fresh.slice(0, 20).map((l) => ({ title: l.title.slice(0, 160), qty: l.qty }))), page.channel_kind === 'meta' ? 'psid' : 'phone'],
    ).catch(() => undefined);
    // Hội thoại chưa có số điện thoại thì lấy số của đơn (không ghi đè số đang có) để lần sau mở màn tạo đơn và lịch sử mua có sẵn
    await fillPhones([{ conversationId: convId, phone }]).catch(() => 0);
    // Địa chỉ cũng vậy: lần sau mở cột Thông tin hay tạo đơn tiếp là có sẵn
    await fillAddress(convId, d.address).catch(() => false);
    // Đơn đã thành: giỏ của bot làm lại từ đầu cho lần mua sau
    await query('DELETE FROM bot_cart_items WHERE conversation_id=$1', [convId]);
    await audit(user.id, 'DRAFT_ORDER_APPROVE', 'draft_order', draftId, undefined, {
      conversation_id: convId, sapo_order_id: created.id, sapo_customer_id: customerId, location_id: locationId, sapo_user_id: access.sapoUserId, source: d.source, lines: fresh.length, total_vnd: total, line_discount_vnd: lineDiscountTotal(fresh), discount_vnd: d.discount_vnd, shipping_fee_vnd: d.shipping_fee_vnd, payable_vnd: total - d.discount_vnd + d.shipping_fee_vnd, sapo_total_vnd: created.total_vnd, low_stock_confirmed: diff.length > 0,
    });
    // Thẻ đơn hàng cho khách: chỉ sau khi Sapo đã tạo đơn; lỗi gửi không làm hỏng đơn (ghi card_status = failed, gửi lại được)
    try {
      if (body.send_card) {
        if (await claimOrderCard(draftId, convId)) await deliverOrderCard({ draftId, convId, conv, user, deps: { send: deps.send, sapo } });
      } else await skipOrderCard(draftId);
    } catch {
      // thẻ là phần phụ: đơn đã tạo xong
    }
    return c.json({ ok: true, sapo_order_id: created.id, sapo_order_name: created.name, draft: await publicDraft(await loadDraft(convId, draftId)) });
  });

  return r;
}
