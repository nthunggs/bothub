// Thử bot tạo đơn (màn "Thử bot", chế độ "Bot tư vấn và tạo đơn (mới)"): chạy đúng decideOrderAnswer và vòng công cụ như hộp thư,
// nhưng giỏ, đơn nháp, nguồn gốc mã, số lần tra đơn sai chỉ nằm trong bộ nhớ của lần thử (trạng thái đi qua trình duyệt, có chữ ký).
// Đọc Sapo, cầu nối thật (tìm sản phẩm, chi tiết, tra đơn); không ghi DB, không ghi Sapo, không gửi thẻ, không ghi lượt.
import { env } from '../config.js';
import { one } from '../db/index.js';
import { decideOrderAnswer } from '../inbox/order-bot/decide.js';
import { decodeDryState, dryStore, emptyDryState, encodeDryState, readOnlySapo, type DryState } from '../inbox/order-bot/dry.js';
import { orderToolsContext, sapoClientFor } from '../inbox/order-bot/index.js';
import { factsSourceOf, productFactsSettingsOf } from '../inbox/order-bot/facts-source.js';
import { sapoClientOfConnectionId } from '../lib/sapo/connections.js';
import { shopifyFactsSourceOfConnectionId } from '../lib/shopify-connections.js';
import type { ToolUse } from '../inbox/order-bot/tools.js';
import { generateWithFallback } from '../lib/ai-providers/router.js';
import type { BackTranslateFn } from '../lib/translate/back-translate.js';
import type { AiRunner } from '../worker/pipeline.js';
import { repo, type BotRow } from '../worker/repo.js';
import type { ChatMessage, KbItem, Platform } from '../shared/types.js';
import { getProducts } from './bridge-products.js';
import { loadProductOrigins } from '../db/product-origins.js';
import type { ProductOrigin } from '../lib/product-origins.js';
import { templateRef, type RunDryResult } from './external.js';
import { resolveSharedCardAsk, resolveTryExtras, sharedCardStep, type TryExtraDeps, type TryExtraInput } from './try-extras.js';
import { catalogFinder } from '../inbox/shared-card-ask.js';
import { loadPromoRows, type PromoRowsLoader } from '../inbox/promo-pricing.js';

/** Số câu (khách + bot) của cuộc thử gửi kèm làm ngữ cảnh */
export const TRY_HISTORY_MAX = 10;

export interface OrderDryInput {
  userId: number;
  botId: number;
  pageId?: number;
  text: string;
  /** Các câu trước của cuộc thử, cũ đến mới */
  history: { from: 'customer' | 'bot'; text: string }[];
  /** Loại tin thử: tin nhắn (mặc định) hay bình luận (bot chỉ tra cứu, không giỏ, không đơn) */
  source?: 'inbox' | 'comment';
  /** Trạng thái thử của câu trước (chuỗi có chữ ký); không có thì bắt đầu trống */
  state?: string | null;
  /** Thẻ sản phẩm của sàn hoặc ảnh khách gửi (thử bot đọc thẻ, đọc ảnh) */
  extra?: TryExtraInput;
  /** Coi như công tắc "Bot trả lời theo ngôn ngữ của khách" đã bật/tắt để thử; không có thì theo Cài đặt › Translator */
  replyInCustomerLanguage?: boolean;
}

export interface OrderDryResult extends RunDryResult {
  mode: 'order';
  /** "Bot đã làm gì": mỗi lời gọi công cụ một dòng, tóm tắt an toàn */
  actions: string[];
  /** Việc nhân viên cần kiểm (giá không khớp, tra đơn không khớp…) */
  check_notes: string[];
  tokens: { input: number; output: number; cache_read: number } | null;
  /** Câu bot trả lời bằng ngôn ngữ khác tiếng Việt và tiếng Anh (công tắc bật): bản dịch ngược tiếng Việt đã dùng để kiểm cụm cấm, và kết luận ở gian Tự gửi. Không có = câu không cần dịch ngược. */
  back_translation?: { vi: string | null; verdict: 'send' | 'hold'; cost_vnd: number };
  /** Giỏ và đơn nháp của lần thử */
  summary: {
    cart: { title: string; qty: number; price_vnd: number }[];
    cart_total_vnd: number;
    draft: { lines: { title: string; qty: number; price_vnd: number }[]; total_vnd: number; customer: { name: string; phone: string; address: string; note: string | null } } | null;
  };
  /** Trạng thái để gửi lại ở câu sau */
  state: string;
}

export interface OrderDryDeps extends Pick<TryExtraDeps, 'cardLookup'> {
  /** fetch dùng đọc Sapo (test thay bản giả) */
  fetchFn?: typeof fetch;
  runAi?: AiRunner;
  /** Dịch ngược câu của bot để kiểm cụm cấm (test thay bản giả) */
  backTranslate?: BackTranslateFn;
  now?: () => number;
  /** Chỉnh sổ tay chỉ cho lần thử (bộ chạy thử nạp đề xuất chưa duyệt để đo trước): thay mục cùng id, thêm mục mới */
  kbOverride?: (kb: KbItem[]) => KbItem[];
  /** Danh sách nguồn gốc sản phẩm (test thay bản giả); mặc định đọc DB */
  origins?: (botId: number) => Promise<ProductOrigin[]>;
  /** CTKM đã đồng bộ từ Lark Base (test thay bản giả); mặc định đọc DB */
  promos?: PromoRowsLoader;
}

const vnd = (n: number): string => `${n.toLocaleString('vi-VN')} đ`;

/** Tóm tắt một lời gọi công cụ cho người thử (không có số điện thoại, địa chỉ). */
export function describeToolUse(u: ToolUse, st: DryState): string {
  const a = (u.args ?? {}) as Record<string, unknown>;
  const title = (id: unknown): string => {
    const s = String(id ?? '');
    return st.seen.find((x) => x.item_id === s)?.title ?? st.cart.find((x) => x.variant_id === s)?.title ?? `mã ${s}`;
  };
  const blocked = u.args === null;
  switch (u.name) {
    case 'tim_san_pham':
      return blocked ? 'Tìm sản phẩm: lỗi hoặc bị chặn' : `Tìm "${String(a.q ?? '')}" → ${u.count} sản phẩm`;
    case 'chi_tiet_san_pham':
      return u.count ? `Xem chi tiết: ${title(a.id)}` : `Xem chi tiết mã ${String(a.id ?? '?')}: bị chặn (mã chưa tìm thấy) hoặc không còn bán`;
    case 'xem_danh_muc':
      return `Xem danh mục${a.nhom ? ` nhóm "${String(a.nhom)}"` : ''} → ${u.count} ${a.nhom ? 'sản phẩm' : 'nhóm'}`;
    case 'ton_theo_cua_hang':
      return u.count ? `Xem tồn theo cửa hàng: ${title(a.id)} → ${u.count} cửa hàng` : `Xem tồn theo cửa hàng mã ${String(a.id ?? '?')}: bị chặn (mã chưa tìm thấy) hoặc chưa có danh sách cửa hàng`;
    case 'tinh_bmi':
      return u.count ? `Tính BMI: cao ${String(a.chieu_cao_cm ?? '?')} cm, nặng ${String(a.can_nang_kg ?? '?')} kg` : 'Tính BMI: chiều cao hoặc cân nặng chưa hợp lý, hỏi lại khách';
    case 'tra_chinh_sach':
      return blocked ? 'Tra sổ tay: lỗi' : `Tra sổ tay "${String(a.q ?? '')}" → ${u.count} mục`;
    case 'xem_gio':
      return `Xem giỏ: ${u.count} dòng`;
    case 'them_vao_gio':
    case 'sua_gio': {
      if (!u.count) return `Đặt giỏ ${title(a.id)}: bị chặn (mã chưa tìm thấy hoặc quá giới hạn)`;
      if (a.so_luong === 0) return `Bỏ khỏi giỏ: ${title(a.id)}`;
      const line = st.cart.find((l) => l.variant_id === String(a.id));
      return `Đặt giỏ: ${title(a.id)} ×${line?.qty ?? String(a.so_luong ?? '?')}`;
    }
    case 'xoa_khoi_gio':
      return u.count ? `Bỏ khỏi giỏ: ${title(a.id)}` : `Bỏ khỏi giỏ ${title(a.id)}: không có trong giỏ`;
    case 'dung_don_nhap':
      return u.count && st.draft
        ? `Đơn nháp: ${st.draft.lines.length} dòng, ${vnd(st.draft.lines.reduce((s, l) => s + l.price_vnd * l.qty, 0))}`
        : 'Dựng đơn nháp: còn thiếu tên, số điện thoại, địa chỉ hoặc giỏ trống';
    case 'tra_trang_thai_don':
      return u.count ? `Tra đơn ${String(a.ma_don ?? 'của hội thoại')} → thấy ${u.count} đơn` : `Tra đơn${a.ma_don ? ` ${String(a.ma_don)}` : ''}: chưa xác minh hoặc cần thêm mã đơn, số điện thoại`;
    case 'gui_the_san_pham':
      return u.count ? `Đề xuất gửi thẻ: ${title(a.id)}` : 'Đề xuất gửi thẻ: bị chặn (mã chưa tìm thấy)';
    default:
      return `${u.name}: bị chặn`;
  }
}

/** Một lượt thử của bot tạo đơn. Lỗi đọc DB ném ra như runDry (route báo 502). */
export async function runOrderDry(input: OrderDryInput, deps: OrderDryDeps = {}): Promise<OrderDryResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const bot = await one<BotRow>('SELECT id, name, brand, price_source, price_config_enc FROM bots WHERE id=$1', [input.botId]);
  if (!bot) throw new Error('Không có bot này');
  const page = input.pageId
    ? await one<{ id: number; name: string; platform: string; channel_kind: string; external_id: string | null }>('SELECT id, name, platform, channel_kind, external_id FROM pages WHERE id=$1', [input.pageId])
    : null;
  const key = { userId: input.userId, botId: Number(bot.id), pageId: page ? Number(page.id) : null };
  const secret = env().SESSION_SECRET;
  const source = input.source ?? 'inbox';
  const st = input.state ? decodeDryState(input.state, key, secret, now()) : emptyDryState(now());
  const loaded = await repo.loadKb(Number(bot.id));
  const kb = deps.kbOverride ? deps.kbOverride(loaded) : loaded;
  const settings = await repo.loadSettings();
  const budgetExceeded = (await repo.monthCostVnd()) >= Number(settings.ai_budget_vnd ?? 0);

  const botRow: BotRow = { id: Number(bot.id), name: bot.name, brand: bot.brand, price_source: bot.price_source, price_config_enc: bot.price_config_enc };
  const fetchFn = deps.fetchFn ?? fetch;
  // Không chọn gian: coi như gian Facebook nhận qua App Meta (tra Sapo)
  const pseudo = { name: page?.name, id: page ? Number(page.id) : 0, channel_kind: page?.channel_kind ?? 'meta', platform: (page?.platform ?? 'facebook') as Platform, bot: botRow };
  const sapoFor = (b: BotRow) => { const c = sapoClientFor(b, fetchFn); return c ? readOnlySapo(c) : null; };
  // Thử bot chạy đúng như bot thật: chỉ đọc thành phần, hướng dẫn sử dụng khi công tắc ở Cài đặt bot đang bật
  const pf = productFactsSettingsOf((settings as { product_facts?: unknown }).product_facts);
  const facts = pf.bot_enabled
    ? await factsSourceOf(sapoFor, async (id) => { const c = await sapoClientOfConnectionId(id, fetchFn); return c ? readOnlySapo(c) : null; }, (id) => shopifyFactsSourceOfConnectionId(id, fetchFn))(botRow, pf.sapo_connection_id, pf.shopify_connection_id)
    : null;
  const tools = orderToolsContext(
    { store: dryStore(st, now), sapoFor, bridgeProducts: (k) => getProducts(k, { fetchFn }), origins: deps.origins ?? loadProductOrigins, promos: deps.promos ?? loadPromoRows },
    pseudo, 0, page?.external_id ?? '', source, facts,
  );

  const history = input.history.slice(-TRY_HISTORY_MAX);
  const extras = await resolveTryExtras(page, input.extra ?? {}, { fetchFn, cardLookup: deps.cardLookup });
  const context: ChatMessage[] = [
    ...history.map((h, i) => ({ id: `h${i}`, from: h.from === 'bot' ? ('page' as const) : ('customer' as const), text: h.text, at: '' })),
    { id: 'now', from: 'customer', text: extras.cardLine ?? input.text, at: '', ...(extras.images.length ? { attachments: extras.images.length } : {}) },
  ];
  const ask = await resolveSharedCardAsk(extras, catalogFinder(tools.catalog));
  const cardText = ask.cardText ?? extras.cardText;
  const d = await decideOrderAnswer({
    kb, context, customerText: input.text, images: extras.images,
    ...(cardText ? { cardText } : {}),
    ...(ask.cardAskNote ? { cardAskNote: ask.cardAskNote } : {}),
    cardNote: Boolean(extras.cardLine) || history.some((h) => /^(Khách|Shop) gửi thẻ/.test(h.text)), pageName: page?.name ?? bot.brand, platform: pseudo.platform, source, now: new Date(now()),
    isFirstBotMessage: !history.some((h) => h.from === 'bot'), customerName: null, budgetExceeded,
    runAi: deps.runAi ?? ((gi) => generateWithFallback(gi)), tools,
    replyInCustomerLanguage: input.replyInCustomerLanguage ?? settings.bot_reply_in_customer_language === true,
    ...(deps.backTranslate ? { backTranslate: deps.backTranslate } : {}),
  });

  const steps = [`Bot tư vấn và tạo đơn (thử, không ghi gì): sổ tay ${bot.brand} ${kb.length} dòng`];
  if (extras.sharedCard) steps.push(sharedCardStep(ask.found, settings.read_shared_product_cards === true));
  else if (extras.cardLine) steps.push(extras.cardText ? `Đọc thẻ sản phẩm: ${extras.cardText}` : 'Chưa đọc được tên sản phẩm của thẻ');
  if (extras.images.length) steps.push(`Khách gửi kèm ${extras.images.length} ảnh, bot xem ảnh`);
  if (source === 'comment') steps.push('Bình luận: bot chỉ tra cứu, không giỏ, không đơn nháp, không tra đơn');
  if (!tools.catalog) steps.push('Chưa nối danh mục: bot chưa có cấu hình Sapo (hoặc gian sàn chưa có danh sách sản phẩm)');
  if (d.route === 'template') steps.push('Khớp câu mẫu, không gọi AI');
  else if (budgetExceeded) steps.push('Hết hạn mức AI tháng này');
  if (d.ai) steps.push(`AI trả lời: ${d.ai.provider.name} (${d.ai.provider.model}), ${d.toolCalls} lần gọi công cụ`);
  for (const t of d.toolsUsed) if (t.ctkm?.length) steps.push(`CTKM áp vào lượt tra giá: ${t.ctkm.join('; ')}`);
  if (d.route === 'handoff') steps.push(`Chuyển nhân viên: ${d.handoffReason}`);
  if (d.route === 'blocked') steps.push(`Bị chặn: ${d.handoffReason}`);
  const checkNotes = [...d.priceIssues, ...d.stockIssues, ...d.checkNotes];
  // Câu có dịch ngược: nói rõ ở gian Tự gửi câu này sẽ tự gửi hay giữ nháp (cùng điều kiện giữ nháp với hộp thư thật)
  const backTr = d.draftVi !== undefined && d.backTranslateCostVnd !== undefined;
  const verdict = d.route === 'ai' && d.replyText && d.guard?.ok !== false && checkNotes.length === 0 && d.proposedCard === null ? 'send' as const : 'hold' as const;
  if (backTr) steps.push(d.draftVi === null ? 'Dịch ngược sang tiếng Việt để kiểm cụm cấm: lỗi' : 'Dịch ngược sang tiếng Việt để kiểm cụm cấm: xong');

  const view = (l: { title: string; qty: number; price_vnd: number }) => ({ title: l.title, qty: l.qty, price_vnd: l.price_vnd });
  return {
    mode: 'order',
    draft: d.replyText ?? '',
    route: d.route,
    steps,
    actions: d.toolsUsed.map((u) => `${describeToolUse(u, st)}${u.ctkm?.length ? ` · CTKM: ${u.ctkm.join('; ')}` : ''}`),
    check_notes: checkNotes,
    guard: d.guard ?? { ok: d.route !== 'blocked', reasons: d.handoffReason ? [d.handoffReason] : [] },
    confidence: d.confidence ?? 'n/a',
    latencyMs: now() - started,
    costVnd: (d.ai?.costVnd ?? 0) + (d.backTranslateCostVnd ?? 0),
    tools: d.toolsUsed.map((u) => ({ name: u.name, count: u.count })),
    template: templateRef(kb, d.templateId),
    handoff_reason: d.route === 'handoff' || d.route === 'blocked' ? d.handoffReason : null,
    ai_model: d.ai ? `${d.ai.provider.name} (${d.ai.provider.model})` : null,
    kb_count: kb.length,
    card_text: extras.cardLine ?? null,
    ...(backTr ? { back_translation: { vi: d.draftVi ?? null, verdict, cost_vnd: d.backTranslateCostVnd ?? 0 } } : {}),
    tokens: d.ai ? { input: d.ai.usage.input, output: d.ai.usage.output, cache_read: d.ai.usage.cacheRead } : null,
    summary: {
      cart: st.cart.map(view),
      cart_total_vnd: st.cart.reduce((s, l) => s + l.price_vnd * l.qty, 0),
      draft: st.draft ? { lines: st.draft.lines.map(view), total_vnd: st.draft.lines.reduce((s, l) => s + l.price_vnd * l.qty, 0), customer: st.draft.customer } : null,
    },
    state: encodeDryState(st, key, secret, now()),
    provider: d.ai ? { id: Number(d.ai.provider.id), name: d.ai.provider.name, model: d.ai.provider.model } : null,
    usage: d.ai?.usage ?? null,
  };
}
