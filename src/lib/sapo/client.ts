// Client Sapo (https://{store}.mysapo.net/admin/*.json, Basic apiKey:apiPassword) cho bot tư vấn và tạo đơn.
// Dùng chung cấu hình nguồn giá Sapo của bot (đã mã hoá trong bots.price_config_enc). Đọc: sản phẩm, biến thể, kho, khách.
// Ghi (chỉ khi nhân viên bấm Duyệt): tạo khách (khi chưa có), tạo đơn. fetchFn truyền vào để test chạy không cần mạng.
// Không log khoá, số điện thoại, địa chỉ; lỗi chỉ mang mã HTTP và tên trường Sapo báo sai.
//
// Tài liệu: https://support.sapo.vn (Product, Product Variant, Customer, Order: "Phương thức POST của Order"), ứng dụng riêng:
// https://support.sapo.vn/ung-dung-rieng-private-apps.
// ĐÃ XÁC MINH trên cửa hàng thật 03/12/2026 (đơn thử SON357243, SON357244, tạo rồi huỷ, duyệt):
// - Tạo đơn chờ xác nhận: confirm:false (đọc lại confirmed_on null, status open). confirmed:false bị bỏ qua và status:'draft' đều tự xác nhận.
// - location_id được nhận (kho của đơn). Khách: customers.json?query=<sđt> rồi so số đã chuẩn hoá ở phía mình; chưa có thì
//   POST customers.json; đơn gửi customer {id}, phone, shipping_address và billing_address với first_name, last_name, phone, address1
//   (số nhà, đường, phường, quận), city, province, country "Vietnam". Sapo hiện tên dạng "last_name first_name".
// - Huỷ đơn (không dùng trong bot): POST /admin/orders/{id}/cancel.json thân { order_cancel: { restock: true, reason: 'other', email: false } }.
// Đo chỉ đọc: products.json, variants/{id}.json 200 (inventory_management "bizweb" = theo dõi tồn); customers/search.json 403;
// customers.json?phone= bỏ qua bộ lọc; orders.json KHÔNG nhận status=any (trạng thái: open mặc định, closed, cancelled);
// draft_orders.json 403 (quyền Đơn hàng nháp đang tắt, không dùng).
//
// Đo chỉ đọc 05/12/2026: users.json (id, first_name, last_name, email, active, account_owner, permissions[]: chủ cửa hàng có "full",
// còn lại create_orders, apply_discounts, confirm_orders, cancel_orders, read_orders; không có trường kho theo người);
// customers/{id}.json có orders_count, total_spent; orders.json?customer_id=&status=open|closed|cancelled (status=any trả rỗng, luôn lọc lại
// theo order.customer.id; tham số fields= làm hỏng phản hồi nên không dùng); inventory_levels.json?variant_ids= (available, on_hand, committed theo kho).
//
// ĐÃ XÁC MINH 05/12/2026 (chiều): inventory_levels.json?location_ids=<id>&limit=250&page=N chỉ trả đúng kho đó (mỗi biến thể một dòng; 4.343 dòng
// = 18 trang, khoảng 5 giây cả bộ; tham số location_id số ít bị bỏ qua; cửa hàng có 4.332 biến thể). products.json có images[] (id, src, position,
// variant_ids[]), host luôn bizweb.dktcdn.net, phần lớn biến thể có image_id, có sản phẩm không có ảnh. Tạo đơn nhận giảm giá và phí giao hàng:
// discount_codes [{ code: 'botHub', amount, type: 'fixed_amount' }] và shipping_lines [{ title: 'Phí giao hàng', price, code: 'custom' }] ra
// total_discounts, total_shipping_price, total_price = tiền hàng − giảm + phí giao; đơn vẫn chưa xác nhận. Quyền người dùng Sapo: create_orders,
// apply_discounts (chủ cửa hàng có full).
//
// ĐÃ XÁC MINH 05/12/2026 (đồng bộ đơn): orders.json?status=open|closed|cancelled&limit=250&page=N&created_on_min=<ISO> lọc được, nhưng trang sau có khi bỏ
// qua bộ lọc ngày (nên luôn lọc lại theo created_on và bỏ trùng theo mã); fields= làm hỏng phản hồi; status=any không ra gì. Đơn từ Sapo Social mang thẻ
// channel_user_id_<PSID> và page_id_<mã page Facebook>.
//
// ĐÃ XÁC MINH 05/12/2026 16:17 (4 đơn thử, đã huỷ): giảm giá từng dòng gửi bằng line_items[i].total_discount = số tiền giảm trên MỖI đơn vị; Sapo tạo khoản giảm thủ công,
// giữ price gốc, trả discount_allocations (amount = giảm × số lượng), discounted_unit_price, discounted_total; đơn có total_discounts, total_price đã trừ;
// discount_applications[0] target_type "line_item", allocation_method "each". discount_allocations và applied_discount gửi lên dòng bị bỏ qua nên không gửi.
//
// CHƯA XÁC MINH:
// ĐÃ XÁC MINH 05/12/2026 13:04 (đơn thử, đã huỷ): POST orders.json kèm assignee_id trả 201, đơn có assignee_id, user_id null, confirmed_on null
// (vẫn ở Đặt hàng), đúng location_id, source botHub. Vẫn tách ở buildOrderBody; Sapo từ chối trường này (422) thì createOrder gửi lại một lần
// không kèm assignee_id (422 là từ chối chắc chắn nên không sinh đơn trùng); tên nhân viên luôn nằm trong ghi chú đơn.
// orders.json trả đơn mới nhất trước, cả khi có customer_id (kiểm 05/12/2026, limit=3 ra 3 đơn mới nhất), không cần tham số sắp xếp.
//
// - Tham số query của products.json có lọc theo tên không (đã lọc lại tại chỗ cho chắc).
// - Tra đơn theo mã: tham số name của orders.json có lọc đúng không (luôn so lại mã và số điện thoại ở phía mình, xem order-status.ts).
// - Giới hạn số lần gọi (không có trong tài liệu): đệm đọc 60 giây, xử lý 429.
import { normalizeSapoStore, sapoProductDescription, sapoProductName, type SapoConfig } from '../price-sources/sapo-source.js';
import { NO_FACTS, productFactsOf, type ProductFacts } from './product-facts.js';
import { normalizeVi, tokenize } from '../text.js';
import { searchCatalog } from './catalog-search.js';
import { parseAddressUnits, resolveAddress, type AddressUnits } from './address-units.js';

export type { SapoConfig };

export const SAPO_TIMEOUT_MS = 10_000;
export const SAPO_WRITE_TIMEOUT_MS = 20_000;
/** Đệm các lệnh đọc (tìm sản phẩm, biến thể, sản phẩm) để bớt gọi Sapo; lúc Duyệt luôn đọc mới */
export const SAPO_READ_TTL_MS = 60_000;

/**
 * Trạng thái "chờ xác nhận" (Đặt hàng, không tự xác nhận) của đơn botHub (chốt 03/12/2026).
 * ĐÃ XÁC MINH 03/12/2026 với đơn thử SON357243, SON357244: trường khi tạo là confirm:false (đọc lại confirmed_on null, status open).
 * confirmed:false bị Sapo bỏ qua và status:'draft' đều làm đơn tự xác nhận. Sapo đổi cách làm thì CHỈ sửa hằng này.
 */
export const SAPO_UNCONFIRMED_STATUS = { confirm: false } as const;

/** Thẻ chính của đơn botHub trên Sapo (chốt 03/12/2026) */
export const SAPO_ORDER_TAG = 'botHub';
/** Sapo giới hạn mỗi thẻ tối đa 40 ký tự */
export const SAPO_TAG_MAX = 40;

/** Thẻ khoá idempotency: "bothub-" + uuid bỏ gạch (39 ký tự, dưới giới hạn 40) */
export const idempotencyTag = (key: string): string => `bothub-${key.replace(/[^0-9a-z]/gi, '').toLowerCase()}`.slice(0, SAPO_TAG_MAX);

/** Giá trị mặc định của đơn tạo từ botHub. Một chỗ duy nhất để sửa khi đối chiếu tài liệu Sapo. */
export const SAPO_ORDER_DEFAULTS = {
  /** Chưa thu tiền (mặc định của Sapo là paid, nên phải gửi rõ) */
  financial_status: 'pending',
  /** Nguồn đơn hiện trên Sapo */
  source_name: 'botHub',
  /** Không gửi thư xác nhận cho khách từ Sapo */
  send_receipt: false,
  /**
   * Đơn giữ tồn kho ("đang giữ") ngay khi tạo, giống đơn lập trong Sapo. Không gửi thì Sapo mặc định bỏ qua tồn kho với đơn tạo qua API:
   * đơn xác nhận, giao xong vẫn không trừ tồn (Sapo, đã thử 08/12/2026: đơn SON361220 không giữ, SON361221 và SON361222 có giữ, huỷ thì trả lại).
   * "ignoring_policy": hết hàng vẫn tạo được đơn và tồn âm, như khi nhân viên lập đơn trong Sapo; botHub tự cảnh báo thiếu tồn ở bước duyệt.
   */
  inventory_behaviour: 'decrement_ignoring_policy',
  send_fulfillment_receipt: false,
} as const;

export interface SapoVariant {
  variant_id: string;
  product_id: string | null;
  title: string;
  sku: string | null;
  /** Phân loại (vị, cỡ) của biến thể, chỉ có ở danh mục; null khi biến thể mặc định */
  variant?: string | null;
  /** Ảnh sản phẩm (https, host bizweb.dktcdn.net), chỉ có ở danh mục; null khi không có */
  image_url?: string | null;
  /** Đường dẫn sản phẩm trên web (alias của sản phẩm cha) và đã đăng web chưa; chỉ có ở danh mục */
  alias?: string | null;
  published?: boolean;
  price_vnd: number;
  /** null = Sapo không theo dõi tồn của biến thể này */
  stock: number | null;
  /** Mô tả ngắn của sản phẩm (chữ thô, đã bỏ thẻ HTML), chỉ có ở getVariant */
  description?: string | null;
  /** Mục thành phần và hướng dẫn sử dụng tách từ mô tả đầy đủ, chỉ có ở getVariant */
  facts?: ProductFacts;
}

export type SapoErrorKind = 'network' | 'auth' | 'forbidden' | 'not_found' | 'invalid' | 'rate_limited' | 'server' | 'bad_config';

/** Lỗi Sapo. `unknownOutcome` = lệnh ghi có thể đã được Sapo nhận (mất mạng, hết giờ chờ, lỗi 5xx): không tự thử lại. */
export class SapoError extends Error {
  constructor(
    public readonly kind: SapoErrorKind,
    public readonly status: number | null,
    message: string,
    public readonly unknownOutcome = false,
  ) {
    super(message);
    this.name = 'SapoError';
  }
}

/** Câu báo tiếng Việt cho nhân viên theo loại lỗi. */
export function sapoErrorText(e: SapoError, write: boolean): string {
  switch (e.kind) {
    case 'auth':
      return 'Khoá Sapo sai hoặc đã bị thu hồi. Quản trị kiểm lại ứng dụng riêng trên Sapo và dán lại khoá vào bot.';
    case 'forbidden':
      return write
        ? 'Ứng dụng Sapo của bot chưa có quyền ghi. Cần cấp quyền Khách hàng đọc + ghi và Đơn hàng đọc + ghi trong Sapo (Cấu hình → Ứng dụng → Ứng dụng riêng).'
        : 'Ứng dụng Sapo của bot chưa có quyền đọc phần này (Sản phẩm, Tồn kho, Khách hàng hoặc Đơn hàng).';
    case 'not_found':
      return 'Sapo không thấy sản phẩm hoặc dữ liệu này (có thể đã xoá).';
    case 'invalid':
      return `Sapo từ chối dữ liệu đơn: ${e.message}`;
    case 'rate_limited':
      return 'Sapo đang giới hạn số lần gọi, thử lại sau ít phút.';
    case 'bad_config':
      return 'Cấu hình Sapo của bot không hợp lệ (tên cửa hàng hoặc khoá).';
    case 'network':
    case 'server':
      return e.unknownOutcome
        ? 'Không rõ Sapo đã tạo đơn chưa (mất kết nối hoặc Sapo lỗi). Kiểm đơn trên Sapo trước khi làm lại.'
        : 'Không kết nối được Sapo, thử lại sau.';
  }
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const idStr = (v: unknown): string | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? String(v) : typeof v === 'string' && /^\d{1,20}$/.test(v) ? v : null);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Số điện thoại Việt Nam về dạng 0xxxxxxxxx (10 số); sai dạng thì null. */
export function normalizeVnPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/[^\d+]/g, '');
  if (d.startsWith('+84')) d = `0${d.slice(3)}`;
  else if (d.startsWith('84') && d.length === 11) d = `0${d.slice(2)}`;
  return /^0[35789]\d{8}$/.test(d) ? d : null;
}

/** Bỏ thẻ HTML và khoảng trắng thừa của mô tả sản phẩm. */
export function stripHtml(html: string, max: number): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Sản phẩm đang kinh doanh: không lưu trữ hay nháp. Cửa hàng vẫn bán được kể cả khi không đăng lên web. Thiếu trường thì coi là đang bán. */
export function productActive(p: Rec): boolean {
  return !(typeof p.status === 'string' && p.status !== '' && p.status !== 'active');
}

/** Sản phẩm còn bán và hiện trên web: đang kinh doanh, không bị ẩn rõ ràng (published_on/published_at = null). Bot nói với khách chỉ dùng loại này. */
export function productSellable(p: Rec): boolean {
  if (!productActive(p)) return false;
  for (const k of ['published_on', 'published_at', 'published']) {
    if (k in p && (p[k] === null || p[k] === false)) return false;
  }
  return true;
}

/** alias của sản phẩm (đường dẫn trên web): chữ thường, số, gạch ngang, gạch dưới, chấm; khác thì bỏ (không để chuỗi lạ vào link gửi khách) */
function safeAlias(v: unknown): string | null {
  return typeof v === 'string' && /^[a-z0-9][a-z0-9._-]{0,199}$/.test(v) ? v : null;
}
/** Tên cửa hàng hiện cho khách: chữ thừa bỏ đi, Sapo trả toàn chữ hoa ("GYMPLAZA") thì viết hoa chữ đầu mỗi từ ("Gymplaza") */
export function storeDisplayName(v: unknown): string | null {
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  if (!t) return null;
  return t === t.toUpperCase() && t !== t.toLowerCase() ? t.toLowerCase().replace(/(^|\s)(\S)/gu, (_m, sp: string, ch: string) => sp + ch.toUpperCase()) : t;
}
/** Tên miền cửa hàng hợp lệ (chữ thường, số, gạch ngang, dấu chấm) */
export const STORE_DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** Ảnh chỉ nhận https trên CDN của Sapo (chặn host lạ lọt vào trang quản trị) */
export const SAPO_IMAGE_HOST = 'bizweb.dktcdn.net';
function safeImage(src: unknown): string | null {
  if (typeof src !== 'string') return null;
  try {
    const u = new URL(src);
    return u.protocol === 'https:' && u.hostname === SAPO_IMAGE_HOST ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Ảnh của biến thể: ảnh liệt kê biến thể này trong variant_ids, không thì ảnh có id = image_id của biến thể, không thì ảnh đầu của sản phẩm. */
export function variantImage(v: unknown, product: Rec): string | null {
  const images = (Array.isArray(product.images) ? product.images : []).filter(isRec);
  if (!images.length || !isRec(v)) return images.length ? safeImage(images[0]!.src) : null;
  const vid = idStr(v.id);
  const own = images.find((im) => Array.isArray(im.variant_ids) && vid !== null && im.variant_ids.some((x) => idStr(x) === vid));
  const byId = images.find((im) => idStr(im.id) !== null && idStr(im.id) === idStr(v.image_id));
  return safeImage((own ?? byId ?? images[0])!.src);
}

/** Một biến thể Sapo về dạng chung; thiếu mã, giá âm hay giá 0 (quà tặng) thì null. */
export function mapVariant(v: unknown, productTitle: string | null, productId: string | null = null): SapoVariant | null {
  if (!isRec(v)) return null;
  const id = idStr(v.id);
  const price = numOrNull(v.price);
  if (!id || price === null || price <= 0) return null;
  const vt = text(v.title, 120);
  const base = text(productTitle ?? '', 200);
  const title = vt && !/^default title$/i.test(vt) ? (base ? `${base} - ${vt}` : vt) : base || vt;
  // Biến thể không bật quản lý tồn (inventory_management rỗng; "bizweb" = Sapo theo dõi) thì không nói số tồn
  const tracked = !('inventory_management' in v) || (typeof v.inventory_management === 'string' && v.inventory_management !== '');
  const qty = typeof v.inventory_quantity === 'number' && Number.isFinite(v.inventory_quantity) ? Math.trunc(v.inventory_quantity) : null;
  return {
    variant_id: id, product_id: idStr(v.product_id) ?? productId, title: title || `Biến thể ${id}`,
    sku: text(v.sku, 60) || null, price_vnd: Math.round(price), stock: tracked ? qty : null,
  };
}

/** Lọc tại chỗ: mọi từ khoá phải có trong tên hoặc SKU (không lấy cả danh sách khi không khớp, khác nguồn giá cũ). */
export function matchesQuery(v: Pick<SapoVariant, 'title' | 'sku'>, q: string): boolean {
  const toks = tokenize(q);
  if (!toks.length) return false;
  const hay = normalizeVi(`${v.title} ${v.sku ?? ''}`);
  return toks.every((t) => hay.includes(t));
}

export interface OrderCustomer {
  name: string;
  phone: string;
  /** Trống khi khách nhận tại cửa hàng hoặc chưa cho địa chỉ: đơn và khách mới không gửi địa chỉ */
  address: string | null;
}

/**
 * Địa chỉ theo các khoá Sapo hiện đúng (đã thử 03/12/2026). Có danh mục địa chỉ của Sapo và dòng địa chỉ dò được tỉnh thì gửi đủ
 * province, district, ward kèm mã (để Sapo điền đúng ô Tỉnh/Thành, Quận/Huyện, Phường/Xã), address1 chỉ còn số nhà, tên đường.
 * Không dò được thì như cũ: cả dòng vào address1, phần sau dấu phẩy cuối là tỉnh.
 */
export function sapoAddress(c: OrderCustomer, units: AddressUnits | null = null): Record<string, unknown> {
  const name = splitName(c.name);
  const r = units ? resolveAddress(c.address ?? '', units) : null;
  if (r?.province) {
    return {
      ...name, phone: c.phone, address1: r.line || (c.address ?? '').trim(), city: r.province.name, province: r.province.name, province_code: r.province.code,
      ...(r.district ? { district: r.district.name, district_code: r.district.code } : {}), ...(r.ward ? { ward: r.ward.name, ward_code: r.ward.code } : {}), country: 'Vietnam',
    };
  }
  const addr = splitAddress(c.address ?? '');
  return { ...name, phone: c.phone, address1: addr.address1, ...(addr.province ? { city: addr.province, province: addr.province } : {}), country: 'Vietnam' };
}

export interface OrderLineInput {
  variant_id: string;
  qty: number;
  /** Giảm giá trên mỗi đơn vị (đồng), chỉ gửi khi > 0: Sapo tạo khoản giảm thủ công cho dòng, giữ giá gốc (đã thử thật 05/12/2026) */
  discountPerUnit?: number;
}

export interface OrderInput {
  /** Mã khách Sapo (tìm theo số điện thoại hoặc vừa tạo) */
  customerId: string;
  /** Kho Sapo của đơn (location_id) */
  locationId: string;
  customer: OrderCustomer;
  lines: OrderLineInput[];
  note: string | null;
  idempotencyKey: string;
  conversationId: number;
  /** Tài khoản Sapo của nhân viên tạo đơn (gửi assignee_id khi có) */
  assigneeSapoUserId?: string | null;
  /** Tên nhân viên botHub tạo đơn: ghi thành thẻ khi đơn không có nhân viên phụ trách trên Sapo */
  creatorName?: string | null;
  /** Mã khách trên kênh (PSID, mã Zalo…), mã gian trên nền tảng, mã bài viết của hội thoại bình luận: ghi thành thẻ của đơn như Sapo Social */
  customerExternalId?: string | null;
  pageExternalId?: string | null;
  postId?: string | null;
  /** Địa chỉ trang của gian trên nền tảng (Sapo hiện ở "Đơn hàng đến từ") */
  referringSite?: string | null;
  /** Kênh của gian (pages.platform): quyết định nguồn đơn trên Sapo */
  platform?: string | null;
  /** Tên gian, ghi vào thẻ đơn */
  pageName?: string | null;
  /** Link mở hội thoại trong botHub, gửi làm source_url */
  conversationUrl?: string | null;
  /** Giảm giá cả đơn (đồng), chỉ gửi khi > 0 */
  discountVnd?: number;
  /** Phí giao hàng (đồng), chỉ gửi khi > 0 */
  shippingFeeVnd?: number;
}

/** "Nguyễn Thị Lan" → họ và tên đệm (last_name) "Nguyễn Thị", tên (first_name) "Lan". */
export function splitName(full: string): { first_name: string; last_name: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  const first = parts.pop() ?? '';
  return { first_name: first, last_name: parts.join(' ') };
}

/**
 * Tên giữ chỗ, không phải tên thật của khách: trống, hoặc kiểu "Zalo User Name" mà kênh chat của Sapo (Sapo Social) tự đặt
 * khi khách để lại số điện thoại trong lúc nhắn tin.
 */
export function isPlaceholderCustomerName(name: string | null | undefined): boolean {
  const n = (name ?? '').trim().toLowerCase();
  return n === '' || /^(zalo|facebook|messenger|instagram|tiktok|shopee)?\s*user(\s*name)?$/.test(n);
}

/** "12 Lê Lợi, Bến Nghé, Quận 1, TP.HCM" → address1 "12 Lê Lợi, Bến Nghé, Quận 1", tỉnh "TP.HCM" (phần sau dấu phẩy cuối). */
export function splitAddress(full: string): { address1: string; province: string | null } {
  const parts = full.split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return { address1: full.trim(), province: null };
  const province = parts.pop()!;
  return { address1: parts.join(', '), province };
}

/**
 * Nguồn đơn trên Sapo theo kênh của gian, đúng tên Sapo đang dùng cho đơn của Sapo Social (đọc từ đơn thật 07/12/2026: "facebook", "zalo-oa").
 * Kênh chưa có tên tương ứng thì ghi nguồn mặc định. botHub chỉ còn là thẻ của đơn (chốt 07/12/2026).
 */
const SAPO_SOURCE_BY_PLATFORM: Record<string, string> = { facebook: 'facebook', instagram: 'instagram', zalo_oa: 'zalo-oa' };
export const sapoSourceName = (platform: string | null | undefined): string => (platform && SAPO_SOURCE_BY_PLATFORM[platform]) || SAPO_ORDER_DEFAULTS.source_name;

/** Mỗi thẻ Sapo tối đa 40 ký tự, các thẻ cách nhau bằng dấu phẩy */
const tagOf = (text: string): string => text.replace(/[,\s]+/g, ' ').trim().slice(0, 40).trim();

/** Địa chỉ trang của gian trên nền tảng, cho ô "Đơn hàng đến từ" của Sapo; kênh không có trang công khai thì null. */
export function platformPageUrl(platform: string | null | undefined, pageExternalId: string | null | undefined, pageName: string | null | undefined): string | null {
  if (platform === 'facebook' && pageExternalId && /^\d{5,25}$/.test(pageExternalId)) return `https://www.facebook.com/profile.php?id=${pageExternalId}`;
  if (platform === 'instagram' && pageName && /^[A-Za-z0-9._]{1,30}$/.test(pageName)) return `https://www.instagram.com/${pageName}`;
  if (platform === 'zalo_oa' && pageExternalId && /^\d{5,25}$/.test(pageExternalId)) return `https://zalo.me/${pageExternalId}`;
  return null;
}

/** Mã tham chiếu của đơn trên Sapo: mã hội thoại botHub (Sapo hiện thành link khi có source_url). */
export const sapoReference = (conversationId: number): string => `botHub-${conversationId}`;

/**
 * Thẻ của đơn: "botHub" (thay thẻ "Bot+" cũ, chốt 07/12/2026), tên gian (như Sapo Social ghi page_<tên>), tên người tạo khi Sapo không có nhân viên phụ trách,
 * và khoá chống tạo trùng.
 */
export function orderTags(o: Pick<OrderInput, 'idempotencyKey' | 'pageName' | 'assigneeSapoUserId' | 'creatorName' | 'customerExternalId' | 'pageExternalId' | 'postId'>): string {
  // Mã của nền tảng chỉ nhận chữ, số, gạch; mã lạ thì bỏ thẻ đó
  const idTag = (prefix: string, id: string | null | undefined): string | null => (id && /^[A-Za-z0-9_.:-]{1,60}$/.test(id) ? tagOf(`${prefix}${id}`) : null);
  return [
    SAPO_ORDER_TAG,
    // Như Sapo Social ghi trên đơn của nó: mã khách trên kênh, tên gian, mã gian, mã bài viết (đối chiếu đơn SON360579 ngày 07/12/2026)
    idTag('channel_user_id_', o.customerExternalId),
    o.pageName?.trim() ? tagOf(`page_${o.pageName}`) : null,
    idTag('page_id_', o.pageExternalId),
    idTag('post_id_', o.postId),
    !o.assigneeSapoUserId && o.creatorName?.trim() ? tagOf(`Tạo bởi ${o.creatorName}`) : null,
    idempotencyTag(o.idempotencyKey),
  ].filter(Boolean).join(', ');
}

/** Thân POST /admin/orders.json. Tách riêng để test kiểm đúng hình dạng. Không gửi giá dòng: Sapo lấy giá biến thể. */
export function buildOrderBody(o: OrderInput, units: AddressUnits | null = null): Record<string, unknown> {
  // Không có địa chỉ (khách nhận tại cửa hàng, giao sau): không gửi shipping_address, billing_address
  const address = o.customer.address?.trim() ? sapoAddress(o.customer, units) : null;
  return {
    order: {
      line_items: o.lines.map((l) => ({ variant_id: Number(l.variant_id), quantity: l.qty, ...(l.discountPerUnit && l.discountPerUnit > 0 ? { total_discount: l.discountPerUnit } : {}) })),
      customer: { id: Number(o.customerId) },
      location_id: Number(o.locationId),
      phone: o.customer.phone,
      ...(address ? { shipping_address: address, billing_address: address } : {}),
      // Ghi chú chỉ là chữ nhân viên gõ (để ghi việc giao hàng); mã hội thoại, gian, người tạo nằm ở mã tham chiếu và thẻ
      ...(o.note?.trim() ? { note: o.note.trim() } : {}),
      // Nhân viên phụ trách và nhân viên tạo đơn trên Sapo: chỉ gửi khi người tạo có tài khoản Sapo
      ...(o.assigneeSapoUserId ? { assignee_id: Number(o.assigneeSapoUserId), user_id: Number(o.assigneeSapoUserId) } : {}),
      // "Đơn hàng đến từ" trên Sapo: địa chỉ trang của gian trên nền tảng
      ...(o.referringSite ? { referring_site: o.referringSite } : {}),
      // Giảm giá và phí giao hàng đúng dạng đã thử trên Sapo thật, chỉ gửi khi > 0
      ...(o.discountVnd && o.discountVnd > 0 ? { discount_codes: [{ code: 'botHub', amount: o.discountVnd, type: 'fixed_amount' }] } : {}),
      ...(o.shippingFeeVnd && o.shippingFeeVnd > 0 ? { shipping_lines: [{ title: 'Phí giao hàng', price: o.shippingFeeVnd, code: 'custom' }] } : {}),
      tags: orderTags(o),
      ...SAPO_ORDER_DEFAULTS,
      // Nguồn đơn theo kênh, mã tham chiếu là mã hội thoại, bấm vào mở hội thoại trong botHub (đã thử trên Sapo 07/12/2026, đơn SON360144)
      source_name: sapoSourceName(o.platform),
      source_identifier: sapoReference(o.conversationId),
      ...(o.conversationUrl ? { source_url: o.conversationUrl } : {}),
      ...SAPO_UNCONFIRMED_STATUS,
    },
  };
}

/**
 * Thân PUT /admin/orders/{id}.json để sửa người nhận của đơn đã tạo: số điện thoại, địa chỉ giao hàng (tên, số, địa chỉ), ghi chú.
 * Sapo chỉ cho API sửa các trường này (tài liệu docs.sapo.vn); sản phẩm, số lượng, giảm giá của đơn đã tạo không sửa được qua API.
 * Không có địa chỉ thì không đụng địa chỉ giao hàng đang có trên đơn.
 */
export function buildOrderRecipientBody(orderId: string, c: OrderCustomer, note: string | null, units: AddressUnits | null = null): Record<string, unknown> {
  return { order: { id: Number(orderId), phone: c.phone, note: note?.trim() ?? '', ...(c.address?.trim() ? { shipping_address: sapoAddress(c, units) } : {}) } };
}

/** Thân POST /admin/customers.json cho khách mới. */
export function buildCustomerBody(c: OrderCustomer, units: AddressUnits | null = null): Record<string, unknown> {
  return { customer: { ...splitName(c.name), phone: c.phone, ...(c.address?.trim() ? { addresses: [sapoAddress(c, units)] } : {}) } };
}

export interface CreatedOrder {
  id: string;
  name: string;
  /** Tổng Sapo tính (VND), null nếu phản hồi không có */
  total_vnd: number | null;
}

/** Tài khoản nhân viên trên Sapo */
export interface SapoStaffUser {
  id: string;
  name: string;
  active: boolean;
  /** Đang hoạt động và có quyền create_orders (hoặc full) */
  can_create_orders: boolean;
  /** Đang hoạt động và có quyền apply_discounts (hoặc full) */
  can_discount: boolean;
  /** Chỉ để máy chủ khớp người (không gửi ra trình duyệt) */
  email: string | null;
  account_owner: boolean;
}

/** Khách khớp số điện thoại; số đơn, tổng đã mua null khi danh sách khách của Sapo không kèm (khi đó dùng getCustomer) */
export interface SapoCustomerSummary {
  id: string;
  orders_count: number | null;
  total_spent_vnd: number | null;
}

/** Một hồ sơ khách của Sapo có số điện thoại khớp đúng (chỉ để màn tạo đơn gợi ý; không email, không mã khách ra ngoài) */
export interface SapoCustomerProfile {
  id: string;
  name: string;
  orders_count: number;
  total_spent_vnd: number;
  /** Mỗi địa chỉ một dòng chữ (số nhà, phường, quận, tỉnh), địa chỉ mặc định đứng đầu, tối đa 5 */
  addresses: string[];
}

export interface SapoCustomerStats {
  orders_count: number;
  total_spent_vnd: number;
}

/** Một đơn của khách trên Sapo, đủ để hiện lịch sử mua (không có tên, số điện thoại, địa chỉ) */
export interface SapoOrderSummary {
  /** Mã số đơn trên Sapo (để bỏ trùng và dựng link xem đơn) */
  id: string;
  name: string;
  created_on: string | null;
  total_vnd: number;
  status: 'open' | 'closed' | 'cancelled';
  financial_status: string | null;
  fulfillment_status: string | null;
  location_id: string | null;
  items: { title: string; qty: number }[];
  /** Người tạo đơn theo Sapo (tên nếu Sapo trả, không thì mã tài khoản Sapo) */
  by_name: string | null;
  by_id: string | null;
}

export interface SapoClient {
  searchVariants(q: string, limit: number): Promise<SapoVariant[]>;
  /** Mọi biến thể đang bán (danh mục đệm CATALOG_TTL_MS), để xem theo nhóm và gợi ý gần đúng */
  listCatalog(): Promise<SapoVariant[]>;
  /** fresh = bỏ qua đệm (lúc Duyệt) */
  getVariant(id: string, opts?: { fresh?: boolean }): Promise<SapoVariant | null>;
  /** fresh mặc định true (lúc Duyệt phải đọc tươi); lịch sử mua gọi fresh:false để dùng đệm 60 giây */
  findCustomerByPhone(phone: string, opts?: { fresh?: boolean }): Promise<string | null>;
  /** Như findCustomerByPhone nhưng trả cả số đơn, tổng đã mua có sẵn trong kết quả tìm (đỡ một lệnh đọc khách) */
  findCustomerSummary(phone: string, opts?: { fresh?: boolean }): Promise<SapoCustomerSummary | null>;
  createCustomer(c: OrderCustomer): Promise<string>;
  /** Sửa người nhận (tên, số điện thoại, địa chỉ giao hàng) và ghi chú của đơn đã tạo; trả tổng tiền Sapo đang tính cho đơn. */
  updateOrderRecipient(orderId: string, c: OrderCustomer, note: string | null): Promise<{ total_vnd: number | null }>;
  /** Khách có sẵn đang mang tên giữ chỗ (isPlaceholderCustomerName): đặt tên theo đơn. Trả true nếu đã đổi tên; khách đã có tên thật thì giữ nguyên. */
  nameCustomerIfPlaceholder(id: string, name: string): Promise<boolean>;
  /** Mọi hồ sơ khách Sapo có số điện thoại khớp đúng (customers.json?query=, lọc lại theo phone của hồ sơ và của địa chỉ) */
  findCustomerProfiles(phone: string): Promise<SapoCustomerProfile[]>;
  /** fresh mặc định true (Quản trị chọn kho); màn nhân viên gọi fresh:false để dùng đệm 60 giây */
  listLocations(opts?: { fresh?: boolean }): Promise<{ id: string; name: string }[]>;
  /** Danh mục tỉnh/thành, quận/huyện, phường/xã của Sapo kèm mã (đệm ADDRESS_UNITS_TTL_MS theo cửa hàng) */
  listAddressUnits(): Promise<AddressUnits>;
  /** Đơn theo mã Sapo (null = không thấy). Trả thân đơn thô: bên gọi chỉ được lấy trạng thái, mã vận đơn (order-status.ts) */
  getOrder(id: string): Promise<Record<string, unknown> | null>;
  /** Đơn theo mã (tham số query), hỏi từng trạng thái open, closed, cancelled (Sapo không nhận status=any). Bên gọi PHẢI so lại mã */
  findOrdersByName(name: string): Promise<Record<string, unknown>[]>;
  createOrder(o: OrderInput): Promise<CreatedOrder>;
  /** Một trang đơn (250) theo trạng thái open, closed hoặc cancelled, mới nhất trước; createdOnMin chỉ là gợi ý (trang sau có khi Sapo bỏ qua), bên gọi PHẢI lọc lại theo created_on. Không đệm. */
  listOrdersPage(status: 'open' | 'closed' | 'cancelled', page: number, createdOnMin?: string, createdOnMax?: string): Promise<Record<string, unknown>[]>;
  /** Tài khoản nhân viên Sapo (một lệnh users.json) */
  listUsers(): Promise<SapoStaffUser[]>;
  /** Tồn "có thể bán" (available) của mọi biến thể tại một kho: đọc hết các trang inventory_levels.json?location_ids= (khoảng 18 trang) */
  listInventoryAt(locationId: string): Promise<Map<string, number>>;
  /** Tên miền web của cửa hàng (store.json, đệm vài giờ), null khi không đọc được hoặc không hợp lệ: link sản phẩm = https://<domain>/<alias> */
  storeDomain(): Promise<string | null>;
  /** Tên cửa hàng trên Sapo (store.json, đệm cùng storeDomain) để điền vào tin gửi khách; null khi không có */
  storeName(): Promise<string | null>;
  /** Số đơn và tổng đã mua của khách (null = không thấy khách) */
  getCustomer(id: string): Promise<SapoCustomerStats | null>;
  /** Đơn của khách, gộp open, closed, cancelled, mới nhất trước, lọc lại theo mã khách */
  listOrdersByCustomer(customerId: string, limit: number): Promise<SapoOrderSummary[]>;
  /** Tồn "có thể bán" (available) của từng biến thể tại một kho, hỏi từng nhóm 10 biến thể; cặp biến thể-kho không có dòng tồn thì không có khoá (chưa rõ, không phải 0) */
  stockAt(variantIds: string[], locationId: string, opts?: { fresh?: boolean }): Promise<Record<string, number>>;
}

// Đệm đọc dùng chung theo cửa hàng + đường dẫn + tham số (client được dựng mới mỗi lượt)
const readCache = new Map<string, { at: number; data: Rec }>();
/** Số bản đọc đang giữ trong bộ đệm (để test kiểm lệnh đọc hàng loạt không làm bộ đệm phình) */
export const sapoReadCacheSize = (): number => readCache.size;
/** Danh mục địa chỉ ít khi đổi: đệm một ngày theo cửa hàng (ba lệnh gọi, khoảng 12 nghìn dòng) */
export const ADDRESS_UNITS_TTL_MS = 24 * 3_600_000;
export const ADDRESS_UNITS_MISS_MS = 10 * 60_000;
const unitsCache = new Map<string, { at: number; units: AddressUnits }>();
export const clearAddressUnitsCache = (): void => unitsCache.clear();
const READ_CACHE_MAX = 500;
// Danh mục đầy đủ để tìm theo từ (tham số query của Sapo chỉ khớp cả cụm): đệm 5 phút; lúc Duyệt đơn vẫn đọc tươi từng biến thể
export const CATALOG_TTL_MS = 5 * 60_000;
const CATALOG_PAGE_SIZE = 250;
const USERS_PAGE_SIZE = 250;
const INVENTORY_MAX_PAGES = 60;
const USERS_MAX_PAGES = 10;
/** Mỗi lệnh inventory_levels hỏi tối đa chừng này biến thể (mỗi biến thể một dòng cho mỗi kho, trang Sapo 250 dòng) */
const STOCK_CHUNK = 10;
/** Mã tồn kho (inventory_item_id) của từng biến thể theo cửa hàng; không đổi nên nhớ suốt đời tiến trình */
const inventoryItemIds = new Map<string, string>();
const CATALOG_MAX_PAGES = 20;
/** Danh mục quá hạn nhưng chưa quá mức này: trả ngay bản đang có và làm mới ở nền (giá lúc Duyệt đơn vẫn đọc tươi) */
export const CATALOG_STALE_MAX_MS = 30 * 60_000;
const DOMAIN_TTL_MS = 6 * 3_600_000;
const DOMAIN_MISS_TTL_MS = 5 * 60_000;
const domainCache = new Map<string, { at: number; domain: string | null; name: string | null }>();
const catalogCache = new Map<string, { at: number; items: SapoVariant[] }>();
/** Lượt tải danh mục đang chạy theo cửa hàng: nhiều nơi hỏi cùng lúc chỉ đọc Sapo một lần */
const catalogLoading = new Map<string, Promise<SapoVariant[]>>();
export function clearSapoCache(): void {
  readCache.clear();
  catalogCache.clear();
  domainCache.clear();
  catalogLoading.clear();
}

/** Hồ sơ có đúng số này ở chính hồ sơ, địa chỉ mặc định hoặc một địa chỉ (tìm kiếm của Sapo khớp cả trường khác) */
function customerHasPhone(c: Rec, phone: string): boolean {
  const phones = [c.phone, isRec(c.default_address) ? c.default_address.phone : null, ...(Array.isArray(c.addresses) ? c.addresses.filter(isRec).map((a) => a.phone) : [])];
  return phones.some((p) => normalizeVnPhone(typeof p === 'string' ? p : null) === phone);
}

/** Địa chỉ một dòng từ các trường Sapo (số nhà, phường, quận, tỉnh); bỏ phần trống và phần lặp */
export function addressLine(a: Rec): string {
  const parts: string[] = [];
  for (const k of ['address1', 'address2', 'ward', 'district', 'province', 'city']) {
    const t = text(a[k], 120);
    if (t && !parts.some((x) => x.toLowerCase() === t.toLowerCase() || x.toLowerCase().endsWith(t.toLowerCase()))) parts.push(t);
  }
  return parts.join(', ');
}

/** Người tạo đơn: trường user hoặc assignee (đối tượng hoặc chữ) nếu Sapo trả, không thì mã user_id, assignee_id */
function creatorOf(o: Rec): { by_name: string | null; by_id: string | null } {
  for (const k of ['user', 'assignee']) {
    const v = o[k];
    if (isRec(v)) {
      const n = [text(v.last_name, 60), text(v.first_name, 60)].filter(Boolean).join(' ') || text(v.name, 80);
      if (n) return { by_name: n, by_id: idStr(v.id) };
    } else if (typeof v === 'string' && v.trim()) return { by_name: text(v, 80), by_id: null };
  }
  return { by_name: null, by_id: idStr(o.assignee_id) ?? idStr(o.user_id) };
}

export function createSapoClient(getConfig: () => SapoConfig, fetchFn: typeof fetch = fetch, now: () => number = Date.now): SapoClient {
  // `keep = false`: không giữ bản đọc trong bộ đệm. Dùng cho lệnh đọc hàng loạt mà không ai đọc lại (trang đơn của lượt đồng bộ):
  // mỗi trang 250 đơn, mỗi ngày một khoá khác nhau, giữ lại thì kéo lùi vài chục ngày là hết bộ nhớ của tiến trình.
  const call = async (method: 'GET' | 'POST' | 'PUT', path: string, params: Record<string, string> = {}, body?: unknown, fresh = false, keep = true): Promise<Rec> => {
    let cfg: SapoConfig;
    try {
      cfg = getConfig();
    } catch {
      throw new SapoError('bad_config', null, 'cấu hình Sapo không đọc được');
    }
    // Tên cửa hàng (nhận cả địa chỉ đầy đủ đã lưu) về tên miền con của mysapo.net: chặn đổi host
    const store = normalizeSapoStore(cfg?.store);
    if (!store) throw new SapoError('bad_config', null, 'tên cửa hàng Sapo không hợp lệ');
    const url = new URL(`https://${store}.mysapo.net/admin/${path}.json`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const write = method !== 'GET';
    const key = `${store}|${url.pathname}${url.search}`;
    if (!write && !fresh) {
      const hit = readCache.get(key);
      if (hit && now() - hit.at < SAPO_READ_TTL_MS) return hit.data;
    }
    let res: Response;
    try {
      res = await fetchFn(url, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${cfg.apiKey}:${cfg.apiPassword}`).toString('base64')}`,
          Accept: 'application/json',
          ...(write ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(write ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(write ? SAPO_WRITE_TIMEOUT_MS : SAPO_TIMEOUT_MS),
        redirect: 'error',
      });
    } catch {
      throw new SapoError('network', null, 'mất kết nối hoặc quá thời gian chờ', write);
    }
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (!isRec(data)) throw new SapoError('server', res.status, 'Sapo trả thân không đọc được', write);
      if (!write && keep) {
        if (readCache.size >= READ_CACHE_MAX) readCache.clear();
        readCache.set(key, { at: now(), data });
      }
      return data;
    }
    const errBody = (await res.json().catch(() => null)) as unknown;
    if (res.status === 401) throw new SapoError('auth', 401, 'sai khoá');
    if (res.status === 403) throw new SapoError('forbidden', 403, 'thiếu quyền');
    if (res.status === 404) throw new SapoError('not_found', 404, 'không thấy');
    if (res.status === 429) throw new SapoError('rate_limited', 429, 'quá giới hạn gọi');
    if (res.status === 400 || res.status === 422) {
      // Chỉ lấy tên trường bị báo sai, không chép nội dung (có thể chứa dữ liệu khách)
      const fields = isRec(errBody) && isRec(errBody.errors) ? Object.keys(errBody.errors).slice(0, 5).join(', ') : '';
      throw new SapoError('invalid', res.status, fields ? `trường ${fields} không hợp lệ` : `HTTP ${res.status}`);
    }
    throw new SapoError('server', res.status, `HTTP ${res.status}`, write && res.status >= 500);
  };

  /** Đọc mọi trang products.json thành danh sách biến thể đang bán */
  const fetchCatalog = async (): Promise<SapoVariant[]> => {
    const items: SapoVariant[] = [];
    for (let page = 1; page <= CATALOG_MAX_PAGES; page++) {
      const data = await call('GET', 'products', { limit: String(CATALOG_PAGE_SIZE), page: String(page) }, undefined, true);
      const products = Array.isArray(data.products) ? data.products : [];
      for (const p of products) {
        // Giữ cả sản phẩm không đăng web (cửa hàng vẫn bán, nhân viên cần tìm và xem tồn); bot nói với khách tự lọc theo published
        if (!isRec(p) || !productActive(p)) continue;
        // Chuỗi rỗng ở published_on cũng là chưa đăng web (Sapo trả "" cho sản phẩm chưa đăng)
        const published = productSellable(p) && !('published_on' in p && !p.published_on);
        const title = text(sapoProductName(p), 200);
        for (const v of Array.isArray(p.variants) ? p.variants : []) {
          const m = mapVariant(v, title, idStr(p.id));
          if (!m) continue;
          const vt = isRec(v) ? text(v.title, 120) : '';
          items.push({ ...m, variant: vt && !/^default title$/i.test(vt) ? vt : null, image_url: variantImage(v, p), alias: safeAlias(p.alias), published });
        }
      }
      if (products.length < CATALOG_PAGE_SIZE) break;
    }
    return items;
  };

  /**
   * Toàn bộ biến thể đang bán, đệm theo cửa hàng. Còn hạn CATALOG_TTL_MS: trả ngay. Quá hạn nhưng chưa quá CATALOG_STALE_MAX_MS:
   * trả ngay bản đang có và làm mới ở nền. Chưa có hoặc quá cũ: chờ lượt tải; các lời hỏi cùng lúc dùng chung một lượt.
   */
  /** store.json (tên miền web, tên cửa hàng): đọc một lần cho cả hai, đệm vài giờ; lỗi thì để trống và thử lại sau 5 phút */
  const loadStore = async (): Promise<{ domain: string | null; name: string | null }> => {
    let store = '';
    try {
      store = normalizeSapoStore(getConfig()?.store) ?? '';
    } catch {
      return { domain: null, name: null };
    }
    const hit = domainCache.get(store);
    if (hit && now() - hit.at < (hit.domain ? DOMAIN_TTL_MS : DOMAIN_MISS_TTL_MS)) return hit;
    let domain: string | null = null;
    let name: string | null = null;
    try {
      const data = await call('GET', 'store', {}, undefined, true);
      if (isRec(data.store)) {
        const d = typeof data.store.domain === 'string' ? data.store.domain.trim().toLowerCase() : '';
        domain = STORE_DOMAIN_RE.test(d) ? d : null;
        name = storeDisplayName(data.store.name);
      }
    } catch {
      domain = null;
    }
    const entry = { at: now(), domain, name };
    domainCache.set(store, entry);
    return entry;
  };

  const loadCatalog = async (): Promise<SapoVariant[]> => {
    let store = '';
    try {
      store = normalizeSapoStore(getConfig()?.store) ?? '';
    } catch {
      // cấu hình hỏng: lời gọi bên dưới báo bad_config
    }
    const hit = catalogCache.get(store);
    const age = hit ? now() - hit.at : Infinity;
    if (hit && age < CATALOG_TTL_MS) return hit.items;
    let loading = catalogLoading.get(store);
    if (!loading) {
      loading = fetchCatalog()
        .then((items) => {
          catalogCache.set(store, { at: now(), items });
          return items;
        })
        .finally(() => {
          catalogLoading.delete(store);
        });
      catalogLoading.set(store, loading);
    }
    if (hit && age < CATALOG_STALE_MAX_MS) {
      loading.catch(() => undefined); // làm mới ở nền: lỗi thì giữ bản đang có
      return hit.items;
    }
    return loading;
  };

  /** Khách có đúng số này trong kết quả customers.json?query= (kèm số đơn, tổng đã mua nếu danh sách có) */
  const matchCustomer = async (phone: string, fresh: boolean): Promise<SapoCustomerSummary | null> => {
    // customers/search.json bị 403; customers.json?phone= bỏ qua bộ lọc. Dùng ?query= rồi so số đã chuẩn hoá ở phía mình
    const data = await call('GET', 'customers', { query: phone, limit: '10' }, undefined, fresh);
    for (const c of Array.isArray(data.customers) ? data.customers : []) {
      if (!isRec(c)) continue;
      const phones = [c.phone, isRec(c.default_address) ? c.default_address.phone : null, ...(Array.isArray(c.addresses) ? c.addresses.filter(isRec).map((a) => a.phone) : [])];
      // Chỉ nhận khách có đúng số này (tìm kiếm của Sapo có thể khớp gần đúng hoặc bỏ qua bộ lọc)
      if (phones.some((p) => normalizeVnPhone(typeof p === 'string' ? p : null) === phone)) {
        const id = idStr(c.id);
        if (!id) continue;
        const count = numOrNull(c.orders_count);
        const spent = numOrNull(c.total_spent);
        return { id, orders_count: count === null ? null : Math.max(0, Math.trunc(count)), total_spent_vnd: spent === null ? null : Math.max(0, Math.round(spent)) };
      }
    }
    return null;
  };


  /** Danh mục địa chỉ của cửa hàng này (đệm một ngày). Khoá đệm theo tên cửa hàng đã chuẩn hoá. */
  const listAddressUnits = async (): Promise<AddressUnits> => {
    let key = '';
    try {
      key = normalizeSapoStore(getConfig()?.store) ?? '';
    } catch {
      key = '';
    }
    const hit = unitsCache.get(key);
    if (hit && now() - hit.at < ADDRESS_UNITS_TTL_MS) return hit.units;
    const [p, d, w] = await Promise.all([call('GET', 'provinces'), call('GET', 'districts'), call('GET', 'wards')]);
    const units = parseAddressUnits(p.provinces, d.districts, w.wards);
    if (units.provinces.length) unitsCache.set(key, { at: now(), units });
    return units;
  };
  /**
   * Lúc tạo khách, tạo đơn: không đọc được danh mục thì vẫn tạo với địa chỉ dạng một dòng như trước, và nghỉ hỏi lại ADDRESS_UNITS_MISS_MS
   * để một lần Sapo trục trặc không làm mỗi đơn tốn thêm ba lệnh gọi.
   */
  let unitsMissAt = 0;
  const unitsOrNull = async (): Promise<AddressUnits | null> => {
    if (unitsMissAt && now() - unitsMissAt < ADDRESS_UNITS_MISS_MS) return null;
    const u = await listAddressUnits().catch(() => null);
    if (u?.provinces.length) return u;
    unitsMissAt = now();
    return null;
  };
  return {
    async searchVariants(q, limit) {
      // Bot trả lời khách: chỉ sản phẩm đang hiện trên web
      return searchCatalog((await loadCatalog()).filter((v) => v.published !== false), q, limit);
    },
    listCatalog: loadCatalog,
    async getVariant(id, opts = {}) {
      if (!/^\d{1,20}$/.test(id)) return null;
      let v: Rec;
      try {
        v = await call('GET', `variants/${id}`, {}, undefined, opts.fresh);
      } catch (e) {
        if (e instanceof SapoError && e.kind === 'not_found') return null;
        throw e;
      }
      const raw = isRec(v.variant) ? v.variant : null;
      const pid = raw ? idStr(raw.product_id) : null;
      let productTitle: string | null = null;
      let description: string | null = null;
      let facts: ProductFacts = NO_FACTS;
      let published = true;
      if (pid) {
        const p = await call('GET', `products/${pid}`, {}, undefined, opts.fresh).catch((e: unknown) => {
          if (e instanceof SapoError && e.kind === 'not_found') return null;
          throw e;
        });
        const prod = p && isRec(p.product) ? p.product : null;
        // Sản phẩm đã xoá hay lưu trữ: coi như không còn bán. Không đăng web vẫn bán ở cửa hàng: trả kèm published=false để bot nói với khách tự bỏ
        if (!prod || !productActive(prod)) return null;
        published = productSellable(prod) && !('published_on' in prod && !prod.published_on);
        productTitle = text(sapoProductName(prod), 200);
        const html = sapoProductDescription(prod);
        description = stripHtml(html, 400) || null;
        facts = productFactsOf(html);
      }
      const m = mapVariant(raw, productTitle, pid);
      return m ? { ...m, description, facts, published } : null;
    },
    async findCustomerByPhone(phone, opts = {}) {
      return (await matchCustomer(phone, opts.fresh ?? true))?.id ?? null;
    },
    async findCustomerProfiles(phone) {
      const data = await call('GET', 'customers', { query: phone, limit: '10' }, undefined, true);
      const out: SapoCustomerProfile[] = [];
      for (const c of Array.isArray(data.customers) ? data.customers : []) {
        if (!isRec(c) || !customerHasPhone(c, phone)) continue;
        const id = idStr(c.id);
        if (!id) continue;
        const lines: string[] = [];
        for (const a of [isRec(c.default_address) ? c.default_address : null, ...(Array.isArray(c.addresses) ? c.addresses : [])]) {
          const t = isRec(a) ? addressLine(a) : '';
          if (t && !lines.includes(t)) lines.push(t);
        }
        const name = [text(c.last_name, 60), text(c.first_name, 60)].filter(Boolean).join(' ') || text(c.name, 120);
        out.push({ id, name, orders_count: Math.max(0, Math.trunc(numOrNull(c.orders_count) ?? 0)), total_spent_vnd: Math.max(0, Math.round(numOrNull(c.total_spent) ?? 0)), addresses: lines.slice(0, 5) });
      }
      return out;
    },
    async findCustomerSummary(phone, opts = {}) {
      return matchCustomer(phone, opts.fresh ?? true);
    },
    async createCustomer(c) {
      const data = await call('POST', 'customers', {}, buildCustomerBody(c, c.address?.trim() ? await unitsOrNull() : null));
      const id = isRec(data.customer) ? idStr(data.customer.id) : null;
      if (!id) throw new SapoError('server', 200, 'Sapo không trả mã khách', true);
      return id;
    },
    async updateOrderRecipient(orderId, c, note) {
      if (!/^\d{1,20}$/.test(orderId)) throw new SapoError('invalid', null, 'mã đơn không hợp lệ');
      const data = await call('PUT', `orders/${orderId}`, {}, buildOrderRecipientBody(orderId, c, note, c.address?.trim() ? await unitsOrNull() : null));
      const total = isRec(data.order) ? numOrNull(data.order.total_price) : null;
      return { total_vnd: total === null ? null : Math.round(total) };
    },
    async nameCustomerIfPlaceholder(id, name) {
      if (!/^\d{1,20}$/.test(id) || isPlaceholderCustomerName(name)) return false;
      const data = await call('GET', `customers/${id}`, {}, undefined, true);
      const c = isRec(data.customer) ? data.customer : null;
      if (!c) return false;
      const current = [text(c.last_name, 60), text(c.first_name, 60)].filter(Boolean).join(' ') || text(c.name, 120);
      if (!isPlaceholderCustomerName(current)) return false;
      await call('PUT', `customers/${id}`, {}, { customer: { id: Number(id), ...splitName(name) } });
      return true;
    },
    listAddressUnits,
    async listLocations(opts = {}) {
      const data = await call('GET', 'locations', {}, undefined, opts.fresh ?? true);
      return (Array.isArray(data.locations) ? data.locations : []).filter(isRec)
        .map((l) => ({ id: idStr(l.id), name: text(l.name, 120) }))
        .filter((l): l is { id: string; name: string } => l.id !== null)
        .map((l) => ({ id: l.id, name: l.name || `Kho ${l.id}` }));
    },
    async getOrder(id) {
      if (!/^\d{1,20}$/.test(id)) return null;
      try {
        const data = await call('GET', `orders/${id}`, {}, undefined, true);
        return isRec(data.order) ? data.order : null;
      } catch (e) {
        if (e instanceof SapoError && e.kind === 'not_found') return null;
        throw e;
      }
    },
    async findOrdersByName(name) {
      const out: Rec[] = [];
      for (const status of ['open', 'closed', 'cancelled']) {
        // Sapo bỏ qua tham số name; query=<mã đơn> mới lọc đúng (kiểm trên cửa hàng thật 03/12: query=SON357244 trả đúng 1 đơn)
        const data = await call('GET', 'orders', { query: name, status, limit: '10' }, undefined, true);
        for (const o of Array.isArray(data.orders) ? data.orders : []) if (isRec(o)) out.push(o);
      }
      return out;
    },
    async listOrdersPage(status, page, createdOnMin, createdOnMax) {
      const data = await call('GET', 'orders', { status, limit: '250', page: String(page), ...(createdOnMin ? { created_on_min: createdOnMin } : {}), ...(createdOnMax ? { created_on_max: createdOnMax } : {}) }, undefined, true, false);
      return (Array.isArray(data.orders) ? data.orders : []).filter(isRec);
    },
    async listUsers() {
      const out: SapoStaffUser[] = [];
      // Đọc đủ các trang (250 mỗi trang, tối đa 10 trang) đến khi gặp trang ngắn
      for (let page = 1; page <= USERS_MAX_PAGES; page++) {
        const data = await call('GET', 'users', { limit: String(USERS_PAGE_SIZE), page: String(page) }, undefined, true);
        if (!Array.isArray(data.users)) throw new SapoError('server', 200, 'Sapo trả danh sách tài khoản không đọc được');
        for (const u of data.users) {
          if (!isRec(u)) continue;
          const id = idStr(u.id);
          if (!id) continue;
          const active = u.active !== false;
          const perms = Array.isArray(u.permissions) ? u.permissions : [];
          const name = [text(u.last_name, 60), text(u.first_name, 60)].filter(Boolean).join(' ') || text(u.email, 120) || `Tài khoản ${id}`;
          const has = (p: string): boolean => active && (perms.includes('full') || perms.includes(p));
          out.push({ id, name, active, can_create_orders: has('create_orders'), can_discount: has('apply_discounts'), email: text(u.email, 200).toLowerCase() || null, account_owner: u.account_owner === true });
        }
        if (data.users.length < USERS_PAGE_SIZE) break;
      }
      return out;
    },
    async getCustomer(id) {
      if (!/^\d{1,20}$/.test(id)) return null;
      try {
        const data = await call('GET', `customers/${id}`);
        const c = isRec(data.customer) ? data.customer : null;
        if (!c) return null;
        return { orders_count: Math.max(0, Math.trunc(numOrNull(c.orders_count) ?? 0)), total_spent_vnd: Math.max(0, Math.round(numOrNull(c.total_spent) ?? 0)) };
      } catch (e) {
        if (e instanceof SapoError && e.kind === 'not_found') return null;
        throw e;
      }
    },
    async listOrdersByCustomer(customerId, limit) {
      if (!/^\d{1,20}$/.test(customerId)) return [];
      const out: (SapoOrderSummary & { ts: number })[] = [];
      // Một đơn có thể nằm ở nhiều danh sách trạng thái (vd. đơn đã xong rồi bị huỷ có ở cả closed và cancelled): bỏ trùng theo mã, đơn huỷ giữ nhãn huỷ
      const seen = new Map<string, number>();
      // Ba trạng thái hỏi song song
      const statuses = ['open', 'closed', 'cancelled'] as const;
      const pages = await Promise.all(statuses.map((status) => call('GET', 'orders', { customer_id: customerId, status, limit: String(Math.min(Math.max(limit, 1), 50)) })));
      for (const [i, data] of pages.entries()) {
        const status = statuses[i]!;
        for (const o of Array.isArray(data.orders) ? data.orders : []) {
          if (!isRec(o)) continue;
          // Sapo có thể bỏ qua customer_id: chỉ nhận đơn đúng khách
          const owner = isRec(o.customer) ? idStr(o.customer.id) : idStr(o.customer_id);
          if (owner !== customerId) continue;
          const created = typeof o.created_on === 'string' ? o.created_on : null;
          const ts = created ? Date.parse(created) : NaN;
          const total = numOrNull(o.total_price);
          const oid = idStr(o.id);
          const dup = oid ? seen.get(oid) : undefined;
          if (dup !== undefined) {
            if (o.cancelled_on || status === 'cancelled') out[dup]!.status = 'cancelled';
            continue;
          }
          if (oid) seen.set(oid, out.length);
          out.push({
            id: oid ?? '', name: text(o.name, 40) || `#${idStr(o.id) ?? ''}`, created_on: created, total_vnd: total === null ? 0 : Math.round(total),
            status: o.cancelled_on ? 'cancelled' : status, financial_status: text(o.financial_status, 30) || null, fulfillment_status: text(o.fulfillment_status, 30) || null,
            location_id: idStr(o.location_id), ...creatorOf(o),
            items: (Array.isArray(o.line_items) ? o.line_items : []).filter(isRec).slice(0, 20).map((l) => ({ title: text(l.name ?? l.title, 160), qty: Math.max(1, Math.trunc(numOrNull(l.quantity) ?? 1)) })),
            ts: Number.isFinite(ts) ? ts : 0,
          });
        }
      }
      return out.sort((a, b) => b.ts - a.ts).slice(0, limit).map(({ ts: _ts, ...rest }) => rest);
    },
    async stockAt(variantIds, locationId, opts = {}) {
      const ids = [...new Set(variantIds.filter((v) => /^\d{1,20}$/.test(v)))];
      const wanted = new Set(ids);
      const out: Record<string, number> = {};
      // Sapo lọc tồn theo mã tồn kho (inventory_item_ids); bộ lọc variant_ids bị bỏ qua, trả 250 dòng không liên quan (đã thử 08/12/2026).
      // Mã tồn kho đa số trùng mã biến thể nhưng không phải luôn luôn, nên đọc từ biến thể rồi nhớ lại.
      const store = normalizeSapoStore(getConfig().store) ?? '';
      const itemIds: string[] = [];
      for (const v of ids) {
        const key = `${store}|${v}`;
        let item = inventoryItemIds.get(key);
        if (!item) {
          const data = await call('GET', `variants/${v}`, {}, undefined, false).catch((e: unknown) => {
            if (e instanceof SapoError && e.kind === 'not_found') return null;
            throw e;
          });
          item = (data && isRec(data.variant) ? idStr(data.variant.inventory_item_id) : null) ?? undefined;
          if (item) inventoryItemIds.set(key, item);
        }
        // Sapo không trả mã tồn kho thì hỏi bằng mã biến thể (đa số trùng nhau); dòng trả về vẫn được so đúng biến thể ở dưới
        itemIds.push(item ?? v);
      }
      for (let i = 0; i < itemIds.length; i += STOCK_CHUNK) {
        const data = await call('GET', 'inventory_levels', { inventory_item_ids: itemIds.slice(i, i + STOCK_CHUNK).join(','), limit: '250' }, undefined, opts.fresh);
        for (const l of Array.isArray(data.inventory_levels) ? data.inventory_levels : []) {
          if (!isRec(l) || idStr(l.location_id) !== locationId) continue;
          const v = idStr(l.variant_id);
          const avail = numOrNull(l.available);
          // Chỉ nhận dòng của biến thể đang hỏi: Sapo có bỏ qua bộ lọc lần nữa thì cũng không lấy nhầm tồn của sản phẩm khác
          if (v && wanted.has(v) && avail !== null) out[v] = Math.trunc(avail);
        }
      }
      return out;
    },
    async storeDomain() {
      return (await loadStore()).domain;
    },
    async storeName() {
      return (await loadStore()).name;
    },
    async listInventoryAt(locationId) {
      const out = new Map<string, number>();
      if (!/^\d{1,20}$/.test(locationId)) return out;
      for (let page = 1; page <= INVENTORY_MAX_PAGES; page++) {
        const data = await call('GET', 'inventory_levels', { location_ids: locationId, limit: '250', page: String(page) }, undefined, true);
        const rows = Array.isArray(data.inventory_levels) ? data.inventory_levels : [];
        for (const l of rows) {
          if (!isRec(l) || idStr(l.location_id) !== locationId) continue;
          const v = idStr(l.variant_id);
          const avail = numOrNull(l.available);
          if (v && avail !== null) out.set(v, Math.trunc(avail));
        }
        if (rows.length < 250) break;
      }
      return out;
    },
    async createOrder(o) {
      let data: Rec;
      const units = o.customer.address?.trim() ? await unitsOrNull() : null;
      try {
        data = await call('POST', 'orders', {}, buildOrderBody(o, units));
      } catch (e) {
        // Sapo từ chối chắc chắn (422) khi có gửi nhân viên phụ trách, nhân viên tạo đơn hoặc trang nguồn: gửi lại một lần không kèm các trường đó.
        // Lỗi không rõ kết quả thì không bao giờ gửi lại
        if (!(e instanceof SapoError) || e.kind !== 'invalid' || e.unknownOutcome || (!o.assigneeSapoUserId && !o.referringSite)) throw e;
        data = await call('POST', 'orders', {}, buildOrderBody({ ...o, assigneeSapoUserId: null, referringSite: null }, units));
      }
      const order = isRec(data.order) ? data.order : null;
      const id = order ? idStr(order.id) : null;
      // Sapo trả 2xx mà không có mã đơn: có thể đã tạo, không thử lại
      if (!order || !id) throw new SapoError('server', 200, 'Sapo không trả mã đơn', true);
      const total = numOrNull(order.total_price);
      return { id, name: text(order.name, 40) || `#${id}`, total_vnd: total === null ? null : Math.round(total) };
    },
  };
}
