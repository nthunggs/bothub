// Công cụ của bot tư vấn và tạo đơn. Danh sách công cụ theo kênh (Sapo: giỏ, đơn nháp, đơn cũ; sàn: gửi thẻ), mọi lời gọi đi qua
// cổng trong gates.ts. Kết quả trả cho AI là JSON tiếng Việt; chữ bên thứ ba (tên, mô tả sản phẩm) đã làm sạch, mô tả nằm trong khung.
// Ghi lại mọi giá công cụ trả trong lượt (để kiểm giá câu nháp), số lần gọi, thẻ sản phẩm bot đề xuất, đơn nháp vừa dựng.
import type { ToolDef } from '../../lib/ai-providers/types.js';
import { normalizeVnPhone, SapoError, sapoErrorText, type SapoClient, type SapoVariant } from '../../lib/sapo/client.js';
import { INGREDIENTS_MAX, NO_FACTS, USAGE_MAX, type ProductFacts } from '../../lib/sapo/product-facts.js';
import { hasSections, SECTION_KEYS, SECTION_MAX, SECTIONS_TOTAL_MAX, type ProductSections, type SectionKey } from '../../lib/product-sections.js';
import { labelOfVariant, type ShopFacts, type ShopFactsSource, type ShopVariant } from '../../lib/shopify-facts.js';
import { foldName, LABEL_MAX } from '../../lib/shopify-metafields.js';
import { normalizeOrderCode, orderCodeQuery, orderMatchesCode, orderPhones, orderStatusView } from '../../lib/sapo/order-status.js';
import { tokenize } from '../../lib/text.js';
import type { KbItem } from '../../shared/types.js';
import { BMI_TOOL, bmiAdvice } from '../../worker/bmi.js';
import { extractPrices, OUT_OF_STOCK_NOTE, stockLabel, type StockSeen } from '../../worker/guardrails.js';
import { PRODUCT_ID_RE } from '../send.js';
import { PROMO_NOTE, type PromoFinder, type PromoView } from '../promo-pricing.js';
import { productVariants, type Catalog, type CatalogItem } from './catalog.js';
import { fence, sanitizeThirdParty } from './fence.js';
import {
  CALLS_GATE, CHANNEL_GATE, ITEM_ID_RE, MAX_CART_LINES, MAX_QTY_PER_LINE, MAX_SEARCH_RESULTS, MAX_TOOL_CALLS, QTY_GATE,
  capQty, held, provenanceHeld, requestedQty,
} from './gates.js';
import { lineTotal, type CartLine, type OrderBotStore, type SeenItem } from './store.js';

/** Số lần tra đơn không khớp tối đa của một hội thoại trong 1 giờ (chặn dò mã đơn, số điện thoại) */
export const MAX_LOOKUP_FAILURES_PER_HOUR = 3;
/** Số đơn bot lập trong hội thoại được tra cùng lúc (mới nhất trước) */
export const MAX_OWN_ORDERS = 3;

/** Câu trung tính khi không xác minh được: không cho biết đơn có tồn tại hay là của ai */
const LOOKUP_NOT_VERIFIED = 'Chưa xác minh được đơn với mã đơn và số điện thoại này. Xin lỗi khách, nói nhân viên sẽ kiểm và báo lại; không đoán, không nói đơn có hay không.';

/** Lỗi không phải của Sapo (DB, lỗi lạ): không đưa thông điệp thô cho AI */
const GENERIC_TOOL_ERROR = 'Công cụ tạm lỗi, chưa tra được. Nói với khách shop kiểm và báo lại ngay, đặt can_nhan_vien=true.';

export interface ToolboxCtx {
  convId: number;
  pageId: number;
  /** null = gian chưa nối danh mục (bot chưa có cấu hình Sapo, hoặc kênh không có sản phẩm) */
  catalog: Catalog | null;
  /** CTKM của bot này, đồng bộ từ Lark Base: gắn vào kết quả tra giá của sản phẩm Sapo; không có = bot báo giá thường như cũ */
  promos?: PromoFinder | null;
  /** Client Sapo để tra trạng thái đơn (chỉ kênh Sapo) */
  sapo: SapoClient | null;
  store: OrderBotStore;
  kb: KbItem[];
  /**
   * Bảng thành phần và hướng dẫn sử dụng lấy từ mô tả sản phẩm của cửa hàng (Cài đặt bot › Thành phần và hướng dẫn sử dụng).
   * Không có = lượt này không đưa hai mục đó cho AI. `sapo` = cửa hàng dùng để dò sản phẩm của gian sàn sang (theo SKU, rồi theo tên);
   * gian có danh mục Sapo thì chi_tiet_san_pham đọc ngay từ danh mục, không cần `sapo`.
   */
  facts?: { sapo: SapoClient | null; /** Cửa hàng Shopify tra theo SKU, ưu tiên trước mô tả Sapo; chưa cài thì không có */ shop?: ShopFactsSource | null } | null;
}

export interface ToolUse {
  name: string;
  /** Tham số đã bỏ thông tin cá nhân (tên, số điện thoại, địa chỉ không ghi vào lượt) */
  args: unknown;
  count: number;
  /** Tên CTKM đã gắn vào kết quả của lần gọi này (màn Thử bot hiện) */
  ctkm?: string[];
}

export interface ToolboxState {
  /** Mọi giá (VND) công cụ đã trả trong lượt: giá sản phẩm, thành tiền, tổng giỏ, tổng đơn, phí trong chính sách */
  toolPrices: number[];
  /** Sản phẩm công cụ đã trả trong lượt kèm còn hay hết (kiểm bot không gợi ý món đã hết) */
  stockSeen: StockSeen[];
  calls: number;
  /** Số lần công cụ ném lỗi trong lượt (Sapo, cầu nối không trả lời được) */
  failures: number;
  used: ToolUse[];
  /** Thẻ sản phẩm bot đề xuất gửi (sàn), nhân viên bấm gửi */
  proposedCard: { id: string; title: string } | null;
  /** Đơn nháp vừa tạo hoặc cập nhật trong lượt */
  draftOrderId: number | null;
  /** Ghi chú "Cần kiểm" cho nhân viên (vd khách bổ sung thông tin sau khi nhân viên đã sửa đơn nháp) */
  checkNotes: string[];
}

export interface Toolbox {
  defs: ToolDef[];
  handler: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  state: ToolboxState;
}

const obj = (properties: Record<string, unknown>): Record<string, unknown> => ({
  type: 'object', additionalProperties: false, required: Object.keys(properties), properties,
});
const ID_PROP = { type: 'string', description: 'Mã sản phẩm (ma) lấy từ kết quả công cụ trong hội thoại này' };

const DEFS: Record<string, ToolDef> = {
  tim_san_pham: {
    name: 'tim_san_pham',
    description: 'Tìm sản phẩm đang bán theo tên, hãng, vị, size. Trả mã, tên, giá, tồn kho hiện tại. Bắt buộc dùng trước khi nói giá hay còn hàng.',
    input_schema: obj({ q: { type: 'string', description: 'Từ khoá ngắn, vd "whey gold standard 5lbs"' } }),
  },
  xem_danh_muc: {
    name: 'xem_danh_muc',
    description: 'Xem danh mục sản phẩm theo nhóm: không có nhom thì trả các nhóm (whey, isolate, mass, creatine, pre, amino, fat, omega, collagen, vitamin, food, gear, khac); có nhom thì trả tên sản phẩm, khoảng giá, còn hàng. Dùng khi khách hỏi chung theo loại, so sánh, gõ sai hay tim_san_pham ra 0. Muốn báo vị, size hay cho vào giỏ thì vẫn gọi tim_san_pham với tên sản phẩm.',
    input_schema: obj({ nhom: { type: ['string', 'null'], description: 'Mã nhóm, vd "whey", "mass"; null để xem danh sách nhóm' } }),
  },
  chi_tiet_san_pham: {
    name: 'chi_tiet_san_pham',
    description: 'Xem chi tiết một sản phẩm theo mã đã có trong kết quả tim_san_pham của hội thoại này: giá, tồn, mô tả ngắn; có thêm thanh_phan (bảng thành phần, Supplement Facts) và cach_dung (hướng dẫn sử dụng) khi cửa hàng đã viết trong mô tả; cửa hàng viết thêm thì có tom_tat, diem_noi_bat, cong_dung, luu_y, dung_kem, uu_nhuoc, so_sanh, hoi_dap, xuat_xu, thuong_hieu, danh_gia_nguoi_dung, thuoc_tinh, thong_tin_khac. Dùng khi khách hỏi thành phần, xin bảng fact, hỏi cách dùng, liều dùng, công dụng, lưu ý, hợp với ai, nên dùng kèm gì, khác gì sản phẩm khác, hãng có uy tín không, người dùng nói gì.',
    input_schema: obj({ id: ID_PROP }),
  },
  ton_theo_cua_hang: {
    name: 'ton_theo_cua_hang',
    description: 'Xem một sản phẩm còn hay hết ở từng cửa hàng (chi nhánh), theo mã đã có trong kết quả tim_san_pham của hội thoại này. Dùng khi khách hỏi còn hàng ở chi nhánh nào, hoặc muốn ghé mua, nhận tại cửa hàng. Chỉ trả còn/hết, không có số lượng.',
    input_schema: obj({ id: ID_PROP }),
  },
  thanh_phan_cach_dung: {
    name: 'thanh_phan_cach_dung',
    description: 'Tra mô tả của cửa hàng về một sản phẩm: bảng thành phần (Supplement Facts) và hướng dẫn sử dụng; cửa hàng viết thêm thì có tom_tat, diem_noi_bat, cong_dung, luu_y, dung_kem, uu_nhuoc, so_sanh, hoi_dap, xuat_xu, thuong_hieu, danh_gia_nguoi_dung, thuoc_tinh, thong_tin_khac. Dùng khi khách hỏi thành phần, bảng dinh dưỡng, xin bảng fact, hỏi cách dùng, liều dùng, công dụng, lưu ý, hợp với ai, nên dùng kèm gì, khác gì sản phẩm khác, hãng có uy tín không, người dùng nói gì. Không trả giá hay tồn: giá, tồn vẫn lấy từ tim_san_pham.',
    input_schema: obj({
      ma: { type: ['string', 'null'], description: 'Mã sản phẩm (ma) từ tim_san_pham trong hội thoại này; chưa có thì null' },
      ten: { type: 'string', description: 'Tên ngắn của sản phẩm: hãng, tên, hàm lượng, vd "now inositol 500mg"' },
      phan_loai: { type: ['string', 'null'], description: 'Tên vị, cỡ khách hỏi, chép đúng một tên trong phan_loai của kết quả trước (vd "Chocolate"); để lấy bảng thành phần trên nhãn của đúng phân loại đó. Khách chưa nói hoặc sản phẩm một phân loại thì null' },
    }),
  },
  tra_chinh_sach: {
    name: 'tra_chinh_sach',
    description: 'Tra sổ tay của cửa hàng: giao hàng, phí ship, đổi trả, bảo quản, cách dùng, công dụng được phép nói.',
    input_schema: obj({ q: { type: 'string', description: 'Câu hỏi hoặc từ khoá, vd "phí giao hàng"' } }),
  },
  tra_trang_thai_don: {
    name: 'tra_trang_thai_don',
    description: 'Tra trạng thái giao hàng và mã vận đơn của đơn khách đã đặt. Đơn khách mua qua chính hội thoại này: gọi với hai tham số null. Đơn khác: cần CẢ mã đơn và số điện thoại đặt hàng khách đưa.',
    input_schema: obj({
      ma_don: { type: ['string', 'null'], description: 'Mã đơn khách đưa, vd "SON357244", "#357244"; chưa có thì null' },
      so_dien_thoai: { type: ['string', 'null'], description: 'Số điện thoại đặt hàng khách đưa; chưa có thì null' },
    }),
  },
  xem_gio: { name: 'xem_gio', description: 'Xem giỏ nháp của khách trong hội thoại này.', input_schema: obj({}) },
  them_vao_gio: {
    name: 'them_vao_gio',
    description: `Đặt số lượng của một sản phẩm trong giỏ nháp (không cộng dồn: gọi lại với cùng mã thì số lượng mới thay số cũ). Chỉ dùng mã có trong kết quả tim_san_pham. Tối đa ${MAX_QTY_PER_LINE} mỗi sản phẩm, ${MAX_CART_LINES} dòng.`,
    input_schema: obj({ id: ID_PROP, so_luong: { type: 'integer', description: 'Tổng số lượng khách muốn mua của sản phẩm này, từ 1' } }),
  },
  sua_gio: {
    name: 'sua_gio',
    description: 'Đặt lại số lượng của một sản phẩm trong giỏ (0 = bỏ khỏi giỏ).',
    input_schema: obj({ id: ID_PROP, so_luong: { type: 'integer', description: 'Số lượng mới' } }),
  },
  xoa_khoi_gio: { name: 'xoa_khoi_gio', description: 'Bỏ một sản phẩm khỏi giỏ.', input_schema: obj({ id: ID_PROP }) },
  dung_don_nhap: {
    name: 'dung_don_nhap',
    description: 'Dựng (hoặc cập nhật) đơn nháp từ giỏ hiện tại khi đã đủ tên, số điện thoại, địa chỉ. Đơn nháp chờ nhân viên duyệt, CHƯA phải đơn thật.',
    input_schema: obj({
      ten: { type: 'string', description: 'Tên người nhận' },
      so_dien_thoai: { type: 'string', description: 'Số điện thoại người nhận, 10 số' },
      dia_chi: { type: 'string', description: 'Địa chỉ giao hàng đầy đủ (số nhà, đường, phường/xã, quận/huyện, tỉnh/thành)' },
      ghi_chu: { type: ['string', 'null'], description: 'Ghi chú của khách cho đơn, không có thì null' },
    }),
  },
  tinh_bmi: BMI_TOOL,
  gui_the_san_pham: {
    name: 'gui_the_san_pham',
    description: 'Đề xuất gửi thẻ sản phẩm của gian sàn để khách tự đặt trên sàn. Nhân viên gửi thẻ khi duyệt.',
    input_schema: obj({ id: ID_PROP }),
  },
};

/** Danh sách công cụ theo khả năng của kênh: ngoài danh sách này, handler từ chối mọi tên khác. */
export function toolNames(catalog: Catalog | null, hasSapo: boolean, factsLookup = false): string[] {
  const names = ['tim_san_pham', 'chi_tiet_san_pham', 'tra_chinh_sach', 'tinh_bmi'];
  // Gian có danh mục Sapo đọc thành phần ngay ở chi_tiet_san_pham; gian sàn (hoặc chưa nối danh mục) dò sang cửa hàng nguồn
  if (factsLookup && catalog?.source !== 'sapo') names.push('thanh_phan_cach_dung');
  if (catalog?.overview) names.push('xem_danh_muc');
  if (hasSapo) names.push('tra_trang_thai_don');
  // Tồn theo cửa hàng chỉ có ở Sapo (sàn không có khái niệm chi nhánh)
  if (hasSapo && catalog?.source === 'sapo') names.push('ton_theo_cua_hang');
  if (catalog?.canOrder) names.push('xem_gio', 'them_vao_gio', 'sua_gio', 'xoa_khoi_gio', 'dung_don_nhap');
  if (catalog?.canSendCard) names.push('gui_the_san_pham');
  return names;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * Kho Sapo là cửa hàng khách ghé được: bỏ các kho tổng (tên có "Warehouse" hoặc "Kho"), vì hàng ở kho tổng không mua tại chỗ được.
 * chốt 05/12/2026: bot chỉ nói còn/hết ở cửa hàng, không nêu số lượng, không tính kho tổng.
 */
export function customerStores<T extends { name: string }>(locations: T[]): T[] {
  return locations.filter((l) => !/(^|[^\p{L}])(warehouse|kho)([^\p{L}]|$)/iu.test(l.name));
}

/** Tìm trong sổ tay (mọi mục trừ câu cấm, câu mẫu): xếp theo số từ khớp ở tiêu đề, từ khoá, nội dung. */
export function searchKb(kb: KbItem[], q: string, max = 3): KbItem[] {
  const toks = [...new Set(tokenize(q))].filter((t) => t.length > 1);
  if (!toks.length) return [];
  const scored = kb
    .filter((k) => k.status === 'active' && k.section !== 'banned' && k.section !== 'template')
    .map((k) => {
      const head = new Set(tokenize(`${k.title} ${k.keywords.join(' ')}`));
      const body = new Set(tokenize(k.body));
      const score = toks.reduce((a, t) => a + (head.has(t) ? 2 : body.has(t) ? 1 : 0), 0);
      return { k, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.k.id - b.k.id);
  return scored.slice(0, max).map((x) => x.k);
}

export function createToolbox(ctx: ToolboxCtx): Toolbox {
  const state: ToolboxState = { toolPrices: [], stockSeen: [], calls: 0, failures: 0, used: [], proposedCard: null, draftOrderId: null, checkNotes: [] };
  const allowed = new Set(toolNames(ctx.catalog, ctx.sapo !== null, Boolean(ctx.facts?.sapo || ctx.facts?.shop)));
  const prices = (...ns: (number | null | undefined)[]): void => {
    for (const n of ns) if (typeof n === 'number' && Number.isFinite(n)) state.toolPrices.push(n);
  };
  const source = ctx.catalog?.source ?? 'sapo';
  let promoNames: string[] = [];
  /** CTKM đang áp dụng cho một sản phẩm Sapo (mã ma = mã biến thể); số tiền trong CTKM thành giá hợp lệ của lượt */
  const promosOf = async (i: { id: string; price_vnd: number | null }): Promise<PromoView[]> => {
    if (!ctx.promos || ctx.catalog?.source !== 'sapo') return [];
    const hits = await ctx.promos.find(i.id, i.price_vnd);
    for (const h of hits) {
      prices(...h.amounts);
      promoNames.push(h.name);
    }
    return hits.map((h) => h.view);
  };

  const remember = async (items: CatalogItem[]): Promise<void> => {
    const seen: SeenItem[] = items.map((i) => ({ source, item_id: i.id, product_id: i.product_id, title: i.title, sku: i.sku, price_vnd: i.price_vnd, stock: i.stock }));
    await ctx.store.rememberSeen(ctx.convId, seen);
  };
  const view = (i: { id?: string; item_id?: string; title: string; sku: string | null; price_vnd: number | null; price_max_vnd?: number | null; stock: number | null; origin?: string | null }) => {
    prices(i.price_vnd, i.price_max_vnd);
    state.stockSeen.push({ title: i.title, price_vnd: i.price_vnd, inStock: i.stock === null || i.stock > 0 });
    return {
      ma: i.id ?? i.item_id,
      ten: sanitizeThirdParty(i.title, 150),
      ...(i.sku ? { sku: sanitizeThirdParty(i.sku, 60) } : {}),
      gia_vnd: i.price_vnd,
      ...(i.price_max_vnd && i.price_max_vnd !== i.price_vnd ? { gia_den_vnd: i.price_max_vnd } : {}),
      ton_kho: i.stock,
      con_hang: stockLabel(i.stock),
      ...('origin' in i && i.origin ? { nguon_hang: sanitizeThirdParty(i.origin, 200) } : {}),
    };
  };
  const cartView = (lines: CartLine[]) => {
    const total = lineTotal(lines);
    prices(total);
    return {
      dong: lines.map((l) => {
        prices(l.price_vnd, l.price_vnd * l.qty);
        return { ma: l.variant_id, ten: sanitizeThirdParty(l.title, 150), so_luong: l.qty, gia_vnd: l.price_vnd, thanh_tien_vnd: l.price_vnd * l.qty };
      }),
      tong_vnd: total,
    };
  };
  /** Mã có nguồn gốc trong hội thoại (công cụ đã trả), hoặc null */
  /** Hai mục thành phần, cách dùng đưa cho AI: bọc khung dữ liệu cửa hàng, giữ ranh giới dòng của bảng bằng " // ". */
  const factsView = (f: ProductFacts | null | undefined): { thanh_phan?: string; cach_dung?: string } => {
    const one = (s: string | null, max: number): string => (s ? sanitizeThirdParty(s.replace(/\n+/g, ' // '), max) : '');
    // Mỗi nguồn đã tự cắt theo trần của nó (kèm dấu "…"); trần ở đây chỉ là chốt chặn, phải rộng hơn trần lớn nhất để không cắt thêm lần nữa trong im lặng
    const tp = one(f?.ingredients ?? null, Math.max(INGREDIENTS_MAX, SECTION_MAX.thanh_phan, LABEL_MAX) + 200);
    const cd = one(f?.usage ?? null, Math.max(USAGE_MAX, SECTION_MAX.cach_dung) + 100);
    // Số lớn trong bảng thành phần (vd "41,667%" giá trị hằng ngày) trông giống giá: ghi nhận để cổng kiểm giá không báo nhầm khi AI chép lại
    prices(...extractPrices(`${tp} ${cd}`));
    return { ...(tp ? { thanh_phan: fence('DU_LIEU_CUA_HANG', tp) } : {}), ...(cd ? { cach_dung: fence('DU_LIEU_CUA_HANG', cd) } : {}) };
  };
  /** Lời dặn khi mô tả thiếu mục: tra tiếp sổ tay; vẫn không có thì được trả lời bằng kiến thức chung, riêng con số của đúng sản phẩm thì để nhân viên (chốt 09/12/2026) */
  const missingFactsNote = (f: { thanh_phan?: string; cach_dung?: string }): string => {
    const gaps = [f.thanh_phan ? '' : 'bảng thành phần', f.cach_dung ? '' : 'hướng dẫn sử dụng'].filter(Boolean);
    return gaps.length ? `Mô tả của cửa hàng chưa có ${gaps.join(' và ')}. Khách hỏi mục đó thì tra tiếp sổ tay (tra_chinh_sach); sổ tay cũng không có thì trả lời bằng kiến thức chung về loại sản phẩm, nói rõ là thông tin chung và dặn dùng theo nhãn; không bịa con số riêng của sản phẩm này.` : '';
  };
  /**
   * Sản phẩm nhiều phân loại (vị, cỡ) chỉ có một mô tả chung, mà mỗi vị có bảng thành phần riêng (nêu 09/12/2026):
   * bảng trong mô tả là của một phân loại. Trả tên các phân loại và lời dặn không khẳng định bảng này cho vị khác.
   */
  const variantView = (variants: string[] | undefined): { phan_loai?: string[]; note: string } => {
    if (!variants || variants.length < 2) return { note: '' };
    return {
      phan_loai: variants.slice(0, 12).map((n) => sanitizeThirdParty(n, 60)),
      note: `Sản phẩm có ${variants.length} phân loại (vị, cỡ) dùng chung một mô tả; bảng thành phần trong mô tả là của MỘT phân loại, vị khác có thể khác. Mục nào trong thanh_phan có ghi tên vị thì dùng đúng mục của vị khách hỏi; không có mục riêng thì không khẳng định bảng này cho vị khác.`,
    };
  };
  /**
   * Các mục tư vấn khác của mô tả ở cửa hàng Shopify (tóm tắt, công dụng, lưu ý, dùng kèm, so sánh, thương hiệu, đánh giá người dùng…), kèm hãng và loại sản phẩm.
   * Thành phần và cách dùng không nằm ở đây: hai mục đó đi qua factsView để ghép được với mô tả Sapo.
   */
  const EXTRA_KEYS: [Exclude<SectionKey, 'thanh_phan' | 'cach_dung'>, string][] = [['tom_tat', 'tom_tat'], ['diem_noi_bat', 'diem_noi_bat'], ['cong_dung', 'cong_dung'], ['luu_y', 'luu_y'], ['dung_kem', 'dung_kem'], ['uu_nhuoc', 'uu_nhuoc'], ['so_sanh', 'so_sanh'], ['hoi_dap', 'hoi_dap'], ['thuong_hieu', 'thuong_hieu'], ['danh_gia_nguoi_dung', 'danh_gia_nguoi_dung'], ['khac', 'thong_tin_khac']];
  const extraView = (shop: ShopFacts | null, over = 0): Record<string, string> => {
    if (!shop) return {};
    const out: Record<string, string> = {};
    if (shop.vendor) out.hang = sanitizeThirdParty(shop.vendor, 80);
    if (shop.type) out.loai = sanitizeThirdParty(shop.type, 80);
    if (shop.origin) out.xuat_xu = sanitizeThirdParty(shop.origin, 80);
    // Bảng nhãn dài hơn bảng trong mô tả `over` ký tự: bỏ bớt mục ưu tiên thấp nhất để cả lượt vẫn trong trần tổng
    let total = over + SECTION_KEYS.reduce((n, k) => n + (shop.sections[k]?.length ?? 0), 0);
    const dropped = new Set<SectionKey>();
    for (const k of [...SECTION_KEYS].reverse()) {
      if (total <= SECTIONS_TOTAL_MAX || k === 'thanh_phan' || k === 'cach_dung') break;
      total -= shop.sections[k]?.length ?? 0;
      dropped.add(k);
    }
    // Tag "Khoá: giá trị" của sản phẩm (dạng bào chế, nhóm sản phẩm…): tên trường khác `phan_loai` để không lẫn với danh sách vị, cỡ
    if (shop.attributes.length) out.thuoc_tinh = fence('DU_LIEU_CUA_HANG', sanitizeThirdParty(shop.attributes.join('; '), 500));
    for (const [k, name] of EXTRA_KEYS) {
      const text = shop.sections[k] && !dropped.has(k) ? sanitizeThirdParty(shop.sections[k].replace(/\n+/g, ' // '), SECTION_MAX[k] + 100) : '';
      if (!text) continue;
      // Con số trong mô tả (vd "25 g", "5.000 mg") trông giống giá: ghi nhận để cổng kiểm giá không báo nhầm khi AI chép lại
      prices(...extractPrices(text));
      out[name] = fence('DU_LIEU_CUA_HANG', text);
    }
    return out;
  };
  const factsOfShop = (s: ProductSections | undefined): ProductFacts => ({ ingredients: s?.thanh_phan ?? null, usage: s?.cach_dung ?? null });
  /**
   * Bảng trên nhãn của ĐÚNG một phân loại ở cửa hàng Shopify (cửa hàng lưu riêng từng vị, cỡ): lời giải cho "mỗi vị một bảng thành phần".
   * `want` = tên vị, cỡ khách hỏi do AI truyền; không có thì lấy phân loại khớp SKU. `text` null = cửa hàng chưa lưu bảng riêng cho phân loại đó.
   * `missed` = tên AI truyền không khớp phân loại nào (khi đó trả theo phân loại khớp SKU và nói rõ).
   */
  const labelView = (shop: ShopFacts | null, want = ''): { variant: ShopVariant; text: string | null; multi: boolean; missed: boolean } | null => {
    if (!shop) return null;
    const tokens = foldName(want).split(' ').filter(Boolean);
    let variant = shop.variant;
    let missed = false;
    if (tokens.length) {
      // Tên khớp đúng cả tên phân loại, hoặc đúng một phần của tên ("Chocolate / 5 Lbs"), thắng tên chỉ chứa chữ đó:
      // khách hỏi "Chocolate" không được lấy bảng của "Chocolate Peanut Butter"
      const asked = tokens.join(' ');
      const exact = shop.variantList.filter((v) => foldName(v.title) === asked || v.title.split('/').some((part) => foldName(part) === asked));
      const hits = exact.length ? exact : shop.variantList.filter((v) => tokens.every((k) => foldName(v.title).split(' ').includes(k)));
      // Nhiều phân loại cùng tên vị (khác cỡ): ưu tiên phân loại khớp SKU, rồi phân loại có bảng riêng
      const pick = hits.find((v) => v.id === shop.variant.id) ?? hits.find((v) => labelOfVariant(shop, v)) ?? hits[0];
      if (pick) variant = pick;
      else missed = true;
    }
    return { variant, text: labelOfVariant(shop, variant), multi: shop.variants.length >= 2, missed };
  };
  const variantNames = (variants: string[]): string[] => variants.slice(0, 12).map((n) => sanitizeThirdParty(n, 60));
  /** Lời dặn đi kèm bảng nhãn của một phân loại; `how` = cách lấy bảng của phân loại khác ở gian này */
  /** Bảng nhãn quá dài đã bị cắt phần cuối: chất không thấy trong phần còn lại chưa chắc là không có */
  const cutNote = (text: string | null | undefined): string =>
    text?.endsWith('…') ? 'Bảng trên nhãn dài nên phần cuối đã bị cắt (dấu "…"): chất khách hỏi không thấy trong thanh_phan thì KHÔNG khẳng định sản phẩm không có, nói nhân viên sẽ kiểm và đặt can_nhan_vien=true.' : '';
  const labelNote = (l: { variant: ShopVariant; missed: boolean }, want: string, how: string): string =>
    `${l.missed ? `Cửa hàng không có phân loại tên "${sanitizeThirdParty(want, 60)}" (xem phan_loai). ` : ''}thanh_phan là bảng trên nhãn của đúng phân loại "${sanitizeThirdParty(l.variant.title, 60)}" (bang_cua_phan_loai), cửa hàng lưu riêng từng phân loại: khi nêu bảng thì nói rõ là của phân loại này, không dùng cho phân loại khác. Khách hỏi phân loại khác thì ${how}.`;
  /** Mô tả ở cửa hàng Shopify theo SKU (nguồn ưu tiên); chưa cài, không có SKU hay cửa hàng không trả lời kịp thì null */
  const shopFactsOf = async (sku: string | null | undefined): Promise<ShopFacts | null> => {
    const shop = ctx.facts?.shop;
    const key = sku?.trim();
    return shop && key ? shop.bySku(key).catch(() => null) : null;
  };
  /** Ghi chú đơn nháp kèm tên CTKM đang áp dụng cho hàng trong giỏ (nhân viên áp giá khi duyệt; bot không đổi giá trên đơn). Tối đa 300 ký tự */
  const withPromoNote = async (note: string | null): Promise<string | null> => {
    if (!ctx.promos || ctx.catalog?.source !== 'sapo') return note;
    try {
      const names: string[] = [];
      for (const l of await ctx.store.cart(ctx.convId)) for (const h of await ctx.promos.find(l.variant_id, l.price_vnd)) if (!names.includes(h.name)) names.push(h.name);
      if (!names.length) return note;
      const tag = sanitizeThirdParty(`CTKM đang áp dụng: ${names.join('; ')}`, 140);
      return note ? `${sanitizeThirdParty(note, 300 - tag.length - 3)} | ${tag}` : tag;
    } catch {
      return note;
    }
  };
  const seenOf = async (id: string): Promise<SeenItem | null> => (ITEM_ID_RE.test(id) ? ctx.store.getSeen(ctx.convId, source, id) : null);

  const run: Record<string, (a: Record<string, unknown>) => Promise<{ out: unknown; count: number; args?: unknown }>> = {
    async tim_san_pham(a) {
      const q = sanitizeThirdParty(str(a.q), 80);
      if (!q) return { out: { ket_qua: [], ghi_chu: 'Thiếu từ khoá tìm' }, count: 0 };
      if (!ctx.catalog) return { out: { ket_qua: [], ghi_chu: 'Gian này chưa nối danh mục sản phẩm. Không nêu giá, chuyển nhân viên.' }, count: 0 };
      const items = await ctx.catalog.search(q, MAX_SEARCH_RESULTS);
      await remember(items);
      if (!items.length) {
        // Gợi ý tên gần đúng (gõ sai, viết liền): AI hỏi lại khách hoặc tìm lại bằng tên gợi ý, không tự coi là đúng
        const goiY = ctx.catalog.similar ? await ctx.catalog.similar(q).catch(() => []) : [];
        return {
          out: goiY.length
            ? { ket_qua: [], goi_y_gan_dung: goiY.map((n) => sanitizeThirdParty(n, 150)), ghi_chu: 'Không thấy khớp đúng. Có thể khách muốn một trong các tên gần đúng: tìm lại bằng tên đó hoặc hỏi khách; không tự coi là đúng.' }
            : { ket_qua: [], ghi_chu: 'Không thấy sản phẩm khớp. Thử xem_danh_muc theo nhóm, hoặc nói với khách là chưa tìm thấy và hỏi lại tên; không đoán, không bịa.' },
          count: 0, args: { q },
        };
      }
      const out = await Promise.all(items.map(async (i) => {
        const ctkm = await promosOf(i);
        return { ...view(i), ...(ctkm.length ? { ctkm } : {}) };
      }));
      // Còn hàng xếp trước; có món hết thì nhắc AI không gợi ý món đó
      out.sort((a, b) => Number(b.con_hang !== 'hết') - Number(a.con_hang !== 'hết'));
      const anyOut = out.some((x) => x.con_hang === 'hết');
      const notes = [...(anyOut ? [OUT_OF_STOCK_NOTE] : []), ...(out.some((x) => 'ctkm' in x) ? [PROMO_NOTE] : [])];
      return { out: { ket_qua: out, ...(notes.length ? { ghi_chu: notes.join(' ') } : {}) }, count: items.length, args: { q } };
    },
    async xem_danh_muc(a) {
      if (!ctx.catalog?.overview) return { out: { ghi_chu: 'Gian này không xem danh mục theo nhóm được, dùng tim_san_pham.' }, count: 0 };
      const nhom = str(a.nhom).toLowerCase().slice(0, 20) || null;
      const out = await ctx.catalog.overview(nhom, prices);
      // Sản phẩm của nhóm kèm còn hay hết: để kiểm bot không gợi ý món đã hết
      for (const r of ((out as { san_pham?: { ten?: unknown; gia_tu_vnd?: unknown; con_hang?: unknown }[] }).san_pham ?? [])) {
        if (typeof r.ten === 'string' && typeof r.gia_tu_vnd === 'number') state.stockSeen.push({ title: r.ten, price_vnd: r.gia_tu_vnd, inStock: r.con_hang !== false });
      }
      const n = Array.isArray((out as { san_pham?: unknown[] }).san_pham) ? (out as { san_pham: unknown[] }).san_pham.length : ((out as { cac_nhom?: unknown[] }).cac_nhom?.length ?? 0);
      return { out, count: n, args: { nhom } };
    },
    async chi_tiet_san_pham(a) {
      const id = str(a.id);
      if (!ITEM_ID_RE.test(id)) return { out: { ket_qua: null, ghi_chu: 'Mã không hợp lệ' }, count: 0 };
      if (!ctx.catalog) return { out: { ket_qua: null, ghi_chu: 'Gian này chưa nối danh mục sản phẩm' }, count: 0 };
      // Chỉ mã tim_san_pham đã trả trong hội thoại (mã khách gõ, mã AI đặt không tính)
      const seen = await seenOf(id);
      if (!seen) return { out: provenanceHeld(id), count: 0, args: { id } };
      const item = await ctx.catalog.detail(id);
      if (item) {
        await remember([item]);
        const desc = item.description ? sanitizeThirdParty(item.description, 400) : '';
        // Nguồn Data là cửa hàng Shopify: chỉ lấy ở đó (khớp SKU), không trộn với mô tả của danh mục này. Không thì lấy ở mô tả của danh mục này
        const own = ctx.facts?.shop ? null : item.facts;
        const fromShop = ctx.facts ? await shopFactsOf(item.sku) : null;
        const shopF = factsOfShop(fromShop?.sections);
        // Sản phẩm của danh mục này là một phân loại cụ thể (SKU riêng): cửa hàng có bảng nhãn của đúng phân loại đó thì dùng bảng ấy
        const label = ctx.facts ? labelView(fromShop) : null;
        const facts = ctx.facts ? factsView({ ingredients: label?.text ?? shopF.ingredients ?? own?.ingredients ?? null, usage: shopF.usage ?? own?.usage ?? null }) : null;
        const vv = facts?.thanh_phan && !label?.text ? variantView(shopF.ingredients ? fromShop!.variants : item.variants) : { note: '' };
        const names = label?.text && label.multi ? variantNames(fromShop!.variants) : vv.phan_loai;
        const notes = [
          facts ? missingFactsNote(facts) : '',
          label?.text && label.multi ? labelNote(label, '', 'tìm và xem chi tiết đúng sản phẩm của phân loại đó') : vv.note,
          cutNote(label?.text),
        ].filter(Boolean).join(' ');
        const over = label?.text ? Math.max(0, label.text.length - (shopF.ingredients?.length ?? 0)) : 0;
        const ctkm = await promosOf(item);
        return {
          out: {
            ket_qua: {
              ...view(item), ...(ctkm.length ? { ctkm } : {}), ...(desc ? { mo_ta: fence('DU_LIEU_CUA_HANG', desc) } : {}), ...(facts ?? {}),
              ...(label?.text && label.multi ? { bang_cua_phan_loai: sanitizeThirdParty(label.variant.title, 60) } : {}),
              ...extraView(fromShop, over), ...(names ? { phan_loai: names } : {}),
            },
            ...(notes || ctkm.length ? { ghi_chu: [notes, ctkm.length ? PROMO_NOTE : ''].filter(Boolean).join(' ') } : {}),
          },
          count: 1, args: { id },
        };
      }
      // Sàn không có lệnh chi tiết: dùng số liệu lúc tìm. Sapo không còn thấy (xoá, ẩn): báo không còn bán
      if (ctx.catalog.source === 'bridge') return { out: { ket_qua: view(seen), ghi_chu: 'Số liệu lúc tìm gần nhất trong hội thoại' }, count: 1, args: { id } };
      return { out: { ket_qua: null, ghi_chu: 'Sản phẩm này không còn bán trên hệ thống. Không bịa; nói với khách và gợi ý tìm sản phẩm khác.' }, count: 0, args: { id } };
    },
    async ton_theo_cua_hang(a) {
      const id = str(a.id);
      if (!ITEM_ID_RE.test(id)) return { out: { ket_qua: [], ghi_chu: 'Mã không hợp lệ' }, count: 0 };
      if (!ctx.sapo) return { out: { ket_qua: [], ghi_chu: 'Kênh này không xem được tồn theo cửa hàng. Nói nhân viên sẽ kiểm.' }, count: 0 };
      // Chỉ mã tim_san_pham đã trả trong hội thoại
      const seen = await seenOf(id);
      if (!seen) return { out: provenanceHeld(id), count: 0, args: { id } };
      const stores = customerStores(await ctx.sapo.listLocations({ fresh: false }));
      if (!stores.length) return { out: { ket_qua: [], ghi_chu: 'Chưa có danh sách cửa hàng. Nói nhân viên sẽ kiểm, không đoán.' }, count: 0, args: { id } };
      // Một lệnh Sapo trả tồn của mọi kho; đọc qua đệm nên hỏi từng cửa hàng không gọi lặp
      const rows = await Promise.all(stores.map(async (s) => {
        const n = (await ctx.sapo!.stockAt([id], s.id, { fresh: false }))[id];
        return { cua_hang: sanitizeThirdParty(s.name, 80), con_hang: n === undefined ? 'không rõ' : n > 0 ? 'còn' : 'hết' };
      }));
      return {
        out: {
          san_pham: sanitizeThirdParty(seen.title, 150),
          ket_qua: rows,
          ghi_chu: 'Chỉ nói còn hay hết ở từng cửa hàng, không nêu số lượng. Tồn đổi trong ngày: khách định ghé thì khuyên nhắn trước để cửa hàng giữ hàng. Cửa hàng ghi "không rõ" thì nói nhân viên sẽ kiểm.',
        },
        count: rows.length, args: { id },
      };
    },
    async tinh_bmi(a) {
      const out = bmiAdvice(a.chieu_cao_cm, a.can_nang_kg);
      return { out, count: 'loi' in out ? 0 : 1, args: { chieu_cao_cm: Number(a.chieu_cao_cm) || null, can_nang_kg: Number(a.can_nang_kg) || null } };
    },
    async tra_chinh_sach(a) {
      const q = sanitizeThirdParty(str(a.q), 120);
      const hits = searchKb(ctx.kb, q);
      for (const h of hits) prices(...extractPrices(h.body));
      return {
        out: hits.length ? { ket_qua: hits.map((h) => ({ tieu_de: h.title, noi_dung: h.body.slice(0, 800) })) } : { ket_qua: [], ghi_chu: 'Sổ tay chưa có thông tin này. Nói chưa rõ và chuyển nhân viên.' },
        count: hits.length, args: { q },
      };
    },
    async tra_trang_thai_don(a) {
      if (!ctx.sapo) return { out: { found: false, ghi_chu: 'Kênh này không tra được đơn. Nói nhân viên sẽ kiểm.' }, count: 0 };
      const rawCode = str(a.ma_don);
      const code = normalizeOrderCode(rawCode);
      const phone = normalizeVnPhone(str(a.so_dien_thoai));
      // Lượt chỉ ghi mã đơn và 3 số cuối điện thoại
      const args = { ma_don: code ? orderCodeQuery(code) : rawCode ? sanitizeThirdParty(rawCode, 20) : null, sdt_cuoi: phone ? phone.slice(-3) : null };
      const view = (o: Record<string, unknown>) => {
        const v = orderStatusView(o);
        return { ...v, ma_don: sanitizeThirdParty(v.ma_don, 40), don_vi_van_chuyen: v.don_vi_van_chuyen ? sanitizeThirdParty(v.don_vi_van_chuyen, 80) : null, ma_van_don: v.ma_van_don ? sanitizeThirdParty(v.ma_van_don, 60) : null };
      };

      // Đường A: đơn bot lập trong chính hội thoại này, nhân viên đã duyệt: tra luôn theo mã Sapo, không cần mã đơn hay số điện thoại
      const ownIds = await ctx.store.approvedSapoOrderIds(ctx.convId, MAX_OWN_ORDERS);
      if (ownIds.length) {
        const own: Record<string, unknown>[] = [];
        for (const id of ownIds) {
          const o = await ctx.sapo.getOrder(id);
          if (o) own.push(o);
        }
        // Khách đưa mã của đơn khác thì đi đường B; không đưa mã hoặc mã là đơn của hội thoại thì trả đơn của hội thoại
        const pick = code ? own.filter((o) => orderMatchesCode(o, code)) : own;
        if (pick.length) return { out: { found: true, don: pick.map(view) }, count: pick.length, args: { ...args, duong: 'A' } };
      }

      // Đường B: cần CẢ mã đơn và số điện thoại, cả hai khớp cùng một đơn
      const need = [code ? null : 'mã đơn (vd SON357244)', phone ? null : 'số điện thoại đặt hàng'].filter((x): x is string => x !== null);
      if (need.length) return { out: { found: false, need, ghi_chu: 'Hỏi khách đủ cả mã đơn và số điện thoại đã dùng khi đặt hàng.' }, count: 0, args };
      if ((await ctx.store.lookupFailuresLastHour(ctx.convId)) >= MAX_LOOKUP_FAILURES_PER_HOUR) {
        state.checkNotes.push('khách tra đơn sai nhiều lần');
        return { out: { trang_thai: 'da_vuot_luot', found: false, ghi_chu: 'Đã tra quá số lần cho phép. Nói nhân viên sẽ kiểm đơn và báo lại, không tra thêm.' }, count: 0, args };
      }
      // Sapo có thể bỏ qua bộ lọc name: chỉ nhận đơn có đúng mã, rồi đúng số điện thoại
      const candidates = (await ctx.sapo.findOrdersByName(orderCodeQuery(code!))).filter((o) => orderMatchesCode(o, code!));
      const hit = candidates.find((o) => orderPhones(o).has(phone!));
      if (!hit) {
        await ctx.store.recordLookupFailure(ctx.convId);
        state.checkNotes.push('khách tra đơn nhưng mã đơn và số điện thoại chưa khớp');
        return { out: { found: false, ghi_chu: LOOKUP_NOT_VERIFIED }, count: 0, args };
      }
      return { out: { found: true, don: [view(hit)] }, count: 1, args: { ...args, duong: 'B' } };
    },
    async xem_gio() {
      const lines = await ctx.store.cart(ctx.convId);
      return { out: lines.length ? cartView(lines) : { dong: [], tong_vnd: 0, ghi_chu: 'Giỏ đang trống' }, count: lines.length };
    },
    async them_vao_gio(a) {
      const id = str(a.id);
      const want = requestedQty(a.so_luong);
      if (want === null) return { out: { trang_thai: 'loi', ly_do: 'so_luong phải là số nguyên từ 1' }, count: 0 };
      const seen = await seenOf(id);
      if (!seen) return { out: provenanceHeld(id), count: 0, args: { id } };
      if (seen.price_vnd === null) return { out: { trang_thai: 'loi', ly_do: 'Sản phẩm này chưa có giá, chuyển nhân viên' }, count: 0, args: { id } };
      const cart = await ctx.store.cart(ctx.convId);
      const existing = cart.find((l) => l.variant_id === id);
      if (!existing && cart.length >= MAX_CART_LINES) return { out: held(QTY_GATE, `Giỏ đã đủ ${MAX_CART_LINES} dòng`), count: 0, args: { id } };
      // Số lượng tuyệt đối: gọi lại (AI dự phòng, sự kiện chạy lại, AI đọc lại câu cũ) không làm số lượng tăng gấp đôi
      const { qty, capped } = capQty(want);
      await ctx.store.setCartLine(ctx.convId, { variant_id: id, product_id: seen.product_id, sku: seen.sku, title: seen.title, price_vnd: seen.price_vnd, qty });
      const lines = await ctx.store.cart(ctx.convId);
      return {
        out: {
          trang_thai: 'da_dat_so_luong', ma: id, so_luong_trong_gio: qty,
          ...(capped ? { gioi_han: `Tối đa ${MAX_QTY_PER_LINE} mỗi sản phẩm; mua nhiều hơn thì chuyển nhân viên` } : {}),
          ...(seen.stock !== null && qty > seen.stock ? { canh_bao: `Tồn kho lúc tra còn ${seen.stock}` } : {}),
          gio: cartView(lines),
        },
        count: 1, args: { id, so_luong: want },
      };
    },
    async sua_gio(a) {
      const id = str(a.id);
      const raw = typeof a.so_luong === 'number' ? a.so_luong : Number(a.so_luong);
      if (!Number.isFinite(raw)) return { out: { trang_thai: 'loi', ly_do: 'so_luong phải là số nguyên' }, count: 0 };
      const cart = await ctx.store.cart(ctx.convId);
      const existing = cart.find((l) => l.variant_id === id);
      // Như upstream: nhận mã có nguồn gốc trong hội thoại hoặc dòng đã nằm trong giỏ
      const seen = await seenOf(id);
      if (!seen && !existing) return { out: provenanceHeld(id), count: 0, args: { id } };
      if (raw <= 0) {
        await ctx.store.removeCartLine(ctx.convId, id);
        return { out: { trang_thai: 'da_bo', ma: id, gio: cartView(await ctx.store.cart(ctx.convId)) }, count: 1, args: { id, so_luong: 0 } };
      }
      if (!existing && cart.length >= MAX_CART_LINES) return { out: held(QTY_GATE, `Giỏ đã đủ ${MAX_CART_LINES} dòng`), count: 0, args: { id } };
      const base = seen && seen.price_vnd !== null ? { product_id: seen.product_id, sku: seen.sku, title: seen.title, price_vnd: seen.price_vnd } : existing;
      if (!base) return { out: { trang_thai: 'loi', ly_do: 'Sản phẩm này chưa có giá, chuyển nhân viên' }, count: 0, args: { id } };
      const { qty, capped } = capQty(raw);
      await ctx.store.setCartLine(ctx.convId, { variant_id: id, product_id: base.product_id, sku: base.sku, title: base.title, price_vnd: base.price_vnd, qty });
      return {
        out: { trang_thai: 'da_sua', ma: id, so_luong: qty, ...(capped ? { gioi_han: `Tối đa ${MAX_QTY_PER_LINE} mỗi sản phẩm` } : {}), gio: cartView(await ctx.store.cart(ctx.convId)) },
        count: 1, args: { id, so_luong: raw },
      };
    },
    async xoa_khoi_gio(a) {
      const id = str(a.id);
      const cart = await ctx.store.cart(ctx.convId);
      if (!cart.some((l) => l.variant_id === id) && !(await seenOf(id))) return { out: provenanceHeld(id), count: 0, args: { id } };
      const removed = await ctx.store.removeCartLine(ctx.convId, id);
      return { out: { trang_thai: removed ? 'da_bo' : 'khong_co_trong_gio', ma: id, gio: cartView(await ctx.store.cart(ctx.convId)) }, count: removed ? 1 : 0, args: { id } };
    },
    async dung_don_nhap(a) {
      const name = sanitizeThirdParty(str(a.ten), 100);
      const phone = normalizeVnPhone(str(a.so_dien_thoai));
      const address = sanitizeThirdParty(str(a.dia_chi), 300);
      const customerNote = a.ghi_chu === null || a.ghi_chu === undefined ? null : sanitizeThirdParty(str(a.ghi_chu), 300) || null;
      const missing = [name.length < 2 ? 'tên người nhận' : null, phone ? null : 'số điện thoại đúng dạng (10 số)', address.length < 10 ? 'địa chỉ giao hàng đầy đủ' : null].filter(Boolean);
      // Không ghi tên, số điện thoại, địa chỉ vào lượt: chỉ ghi có hay không
      const redacted = { co_ten: name.length >= 2, co_so_dien_thoai: phone !== null, co_dia_chi: address.length >= 10 };
      if (missing.length) return { out: { trang_thai: 'thieu_thong_tin', can_hoi: missing }, count: 0, args: redacted };
      const note = await withPromoNote(customerNote);
      const r = await ctx.store.saveDraftFromCart(ctx.convId, ctx.pageId, { name, phone: phone!, address, note });
      if (!r.ok && r.reason === 'staff_edited') {
        // Nhân viên đã sửa đơn nháp: không ghi đè, báo nhân viên xem tin khách vừa bổ sung (không ghi tên, số, địa chỉ vào ghi chú)
        state.checkNotes.push(`khách bổ sung thông tin đơn sau khi nhân viên đã sửa đơn nháp #${r.id}, xem tin khách và cập nhật tay`);
        return {
          out: { trang_thai: 'nhan_vien_da_sua', ly_do: 'Nhân viên đã sửa đơn nháp này nên bot không ghi đè. Nói với khách: shop đã ghi nhận, nhân viên sẽ cập nhật đơn.' },
          count: 0, args: { ...redacted, ma_don_nhap: r.id },
        };
      }
      if (!r.ok) {
        return {
          out: { trang_thai: 'loi', ly_do: r.reason === 'empty_cart' ? 'Giỏ đang trống, thêm sản phẩm trước' : 'Nhân viên đang duyệt đơn nháp này, không sửa được lúc này' },
          count: 0, args: redacted,
        };
      }
      state.draftOrderId = r.id;
      return {
        out: {
          trang_thai: 'da_dung_don_nhap', ma_don_nhap: r.id, ...cartView(r.lines),
          ghi_chu: 'Đơn nháp chờ nhân viên duyệt, CHƯA phải đơn thật. Nói với khách: shop đã ghi nhận, nhân viên sẽ xác nhận đơn. Không nói đã đặt thành công.',
        },
        count: 1, args: { ...redacted, ma_don_nhap: r.id },
      };
    },
    async thanh_phan_cach_dung(a) {
      const sapo = ctx.facts?.sapo ?? null;
      const id = str(a.ma);
      const ten = sanitizeThirdParty(str(a.ten), 80);
      const want = sanitizeThirdParty(str(a.phan_loai), 60);
      const args = { ma: ITEM_ID_RE.test(id) ? id : null, ten, ...(want ? { phan_loai: want } : {}) };
      const OTHER = 'Tra tiếp sổ tay (tra_chinh_sach); sổ tay cũng không có thì trả lời bằng kiến thức chung về loại sản phẩm, nói rõ là thông tin chung và dặn dùng theo nhãn; không bịa con số riêng của sản phẩm này.';
      if (!sapo && !ctx.facts?.shop) return { out: { ket_qua: null, ghi_chu: `Gian này chưa có nguồn thành phần, hướng dẫn sử dụng. ${OTHER}` }, count: 0, args };
      const seen = await seenOf(id);
      const sku = seen?.sku?.trim().toLowerCase() ?? '';
      // Nguồn 1: cửa hàng Shopify, chỉ theo SKU của sản phẩm đã thấy ở gian sàn (sàn và cửa hàng đồng bộ sản phẩm bằng SKU)
      const fromShop = await shopFactsOf(seen?.sku);
      const shopF = factsOfShop(fromShop?.sections);
      // Cửa hàng Shopify có viết gì về đúng SKU này: sản phẩm đã xác định, không dò thêm theo tên ở Sapo
      const shopHas = fromShop !== null && (hasSections(fromShop.sections) || fromShop.labels.length > 0 || fromShop.infoFacts !== null);
      // Bảng trên nhãn của đúng phân loại khách hỏi (AI truyền tên), không thì của phân loại khớp SKU
      const label = shopHas ? labelView(fromShop, want) : null;
      // Nguồn 2: mô tả của cửa hàng Sapo, theo SKU; nguồn 1 không có gì thì mới dò thêm theo tên
      let hit: SapoVariant | null = null;
      let others: string[] = [];
      let full: SapoVariant | null = null;
      if (sapo) {
        if (sku) hit = (await sapo.listCatalog()).find((v) => v.published !== false && v.sku?.trim().toLowerCase() === sku) ?? null;
        const matched = hit !== null;
        if (!hit && ten && !shopHas) {
          const found = await sapo.searchVariants(ten, MAX_SEARCH_RESULTS);
          hit = found[0] ?? null;
          // Tên các sản phẩm khác gần giống (mỗi sản phẩm một dòng, không lặp theo vị, size) để AI biết còn lựa chọn nào
          others = [...new Set(found.filter((v) => v.product_id !== hit?.product_id).map((v) => v.title))].slice(0, 3);
        }
        const got = hit ? await sapo.getVariant(hit.variant_id) : null;
        full = got && got.published !== false ? got : null;
        // Mục của Sapo chỉ ghép với mục của Shopify khi cả hai khớp cùng SKU (cùng một sản phẩm)
        if (full && shopHas && !matched) full = null;
      }
      const bySku = shopHas || (full !== null && hit !== null && hit.sku?.trim().toLowerCase() === sku && sku !== '');
      const NOT_FOUND = `Không thấy sản phẩm này trong mô tả của cửa hàng. ${OTHER}`;
      if (!fromShop && !full) return { out: { ket_qua: null, ghi_chu: NOT_FOUND }, count: 0, args };
      const sapoF = full?.facts ?? NO_FACTS;
      const facts = factsView({ ingredients: label?.text ?? shopF.ingredients ?? sapoF.ingredients, usage: shopF.usage ?? sapoF.usage });
      const san_pham = sanitizeThirdParty(shopHas || !full ? fromShop!.title : full.title, 150);
      const extra = shopHas ? extraView(fromShop, label?.text ? Math.max(0, label.text.length - (shopF.ingredients?.length ?? 0)) : 0) : {};
      if (!facts.thanh_phan && !facts.cach_dung && !shopHas) {
        return { out: { ket_qua: null, san_pham, ghi_chu: missingFactsNote(facts) }, count: 0, args };
      }
      const byLabel = Boolean(label?.text && label.multi);
      const variants = shopHas && (label?.text || shopF.ingredients) ? fromShop!.variants : sapo && full ? productVariants(await sapo.listCatalog().catch(() => []), full.product_id) : [];
      const vv = facts.thanh_phan && !byLabel ? variantView(variants) : { note: '' };
      // Cửa hàng có lưu bảng riêng theo phân loại nhưng chưa có của phân loại này: nói rõ, để AI không coi bảng trong mô tả là của vị khách hỏi
      const noOwn = label && !label.text && label.multi && fromShop!.labels.length > 0
        ? `${label.missed ? `Cửa hàng không có phân loại tên "${want}" (xem phan_loai). ` : ''}Cửa hàng chưa lưu bảng nhãn riêng cho phân loại "${sanitizeThirdParty(label.variant.title, 60)}".`
        : '';
      const names = byLabel ? variantNames(variants) : vv.phan_loai;
      const notes = [
        bySku ? '' : 'Khớp theo tên: chỉ dùng khi san_pham đúng là sản phẩm khách hỏi (cùng hãng, tên, hàm lượng, dạng viên hay bột). Khác thì gọi lại với tên khác hoặc nói nhân viên sẽ kiểm.',
        missingFactsNote(facts),
        byLabel ? labelNote(label!, want, 'gọi lại công cụ này với phan_loai là đúng tên phân loại đó') : vv.note,
        noOwn,
        cutNote(label?.text),
      ].filter(Boolean);
      return {
        out: {
          ket_qua: {
            san_pham, khop_theo: bySku ? 'SKU' : 'tên', ...facts, ...(byLabel ? { bang_cua_phan_loai: sanitizeThirdParty(label!.variant.title, 60) } : {}),
            ...extra, ...(names ? { phan_loai: names } : {}),
          },
          ...(others.length ? { ten_gan_giong: others.map((n) => sanitizeThirdParty(n, 150)) } : {}),
          ...(notes.length ? { ghi_chu: notes.join(' ') } : {}),
        },
        count: 1, args,
      };
    },
    async gui_the_san_pham(a) {
      const id = str(a.id);
      const seen = PRODUCT_ID_RE.test(id) ? await seenOf(id) : null;
      if (!seen) return { out: provenanceHeld(id), count: 0, args: { id } };
      state.proposedCard = { id, title: seen.title };
      return { out: { trang_thai: 'da_de_xuat', ma: id, ghi_chu: 'Nhân viên sẽ gửi thẻ sản phẩm khi duyệt nháp. Trong câu trả lời chỉ giới thiệu ngắn, không dán link.' }, count: 1, args: { id } };
    },
  };

  const handler = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    state.calls++;
    promoNames = [];
    if (state.calls > MAX_TOOL_CALLS) {
      state.used.push({ name, args: null, count: 0 });
      return held(CALLS_GATE, `Đã gọi công cụ ${MAX_TOOL_CALLS} lần trong lượt này. Trả lời khách bằng thông tin đã có.`);
    }
    const fn = allowed.has(name) ? run[name] : undefined;
    if (!fn) {
      state.used.push({ name, args: null, count: 0 });
      return held(CHANNEL_GATE, 'Công cụ này không dùng được ở gian này');
    }
    try {
      const r = await fn(args ?? {});
      state.used.push({ name, args: r.args ?? null, count: r.count, ...(promoNames.length ? { ctkm: [...new Set(promoNames)] } : {}) });
      return r.out;
    } catch (e) {
      state.used.push({ name, args: null, count: 0 });
      state.failures++;
      // Lỗi công cụ báo cho AI, không làm sập lượt (AI sẽ nói chưa tra được và chuyển nhân viên)
      return { loi: e instanceof SapoError ? sapoErrorText(e, false) : GENERIC_TOOL_ERROR };
    }
  };

  return { defs: [...allowed].map((n) => DEFS[n]!), handler, state };
}
