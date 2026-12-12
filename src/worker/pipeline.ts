// Lõi quyết định câu trả lời của bot: bỏ qua / câu mẫu / AI / chuyển nhân viên, qua lưới chặn. Hộp thư (src/inbox/responder.ts),
// bot tạo đơn, màn Thử bot và bộ chấm dùng chung phần này.
import type { AiReply, ChatMessage, GuardResult, KbItem, Source } from '../shared/types.js';
import type { PriceSource } from '../lib/price-sources/index.js';
import type { AiImage, GenerateInput, ToolDef } from '../lib/ai-providers/types.js';
import { BMI_TOOL, bmiAdvice } from './bmi.js';
import type { RouterResult } from '../lib/ai-providers/router.js';
import type { BotRow, PageRow } from './repo.js';
import { amountsFromKb, bannedPhrasesFromKb, checkReply, extractPrices, findBanned, NOT_FOUND_NOTE, OUT_OF_STOCK_NOTE, stockIssues, stockLabel, translatedPriceReasons, type StockSeen } from './guardrails.js';
import { buildSystemPrompt, buildUserMessage, disclosure, rulesFor, hasCommentRules, hasDisclosure, stripDisclosure } from './prompt.js';
import { checkForeignReply, type BackTranslateFn } from '../lib/translate/back-translate.js';
import { customerWritesForeign, disclosureEn, replyLangOf } from '../lib/translate/bot-language.js';
import { matchTemplate } from './template-match.js';
import { PROMO_NOTE, type PromoFinder } from '../inbox/promo-pricing.js';

export type AiRunner = (input: GenerateInput<AiReply>) => Promise<RouterResult<AiReply>>;

export interface ProcessResult {
  status: 'done' | 'skipped';
  route: string;
  outcome: string;
  reason?: string;
}

// ---------------------------------------------------------------------------
// Quyết định câu trả lời (không đụng kênh, không đụng DB) — eval cũng dùng hàm này
// ---------------------------------------------------------------------------
export interface DecideInput {
  kb: KbItem[];
  context: ChatMessage[];
  customerText: string;
  pageName: string;
  platform: PageRow['platform'];
  source: Source;
  now: Date;
  isFirstBotMessage: boolean;
  customerName?: string | null;
  priceSource: PriceSource | null;
  /** CTKM của bot này (Lark Base): gắn vào kết quả tra giá của sản phẩm Sapo; không có = báo giá thường */
  promos?: PromoFinder | null;
  recentOrders: unknown[];
  budgetExceeded: boolean;
  runAi: AiRunner;
  /** Ảnh khách gửi trong lượt (đã tải về) để AI xem */
  images?: AiImage[];
  /** Tin của khách là thẻ của sàn không có chữ (thẻ sản phẩm, đơn…), đã đổi thành một dòng mô tả: AI xử lý như tin có nội dung */
  cardText?: string;
  /** Hội thoại có dòng thẻ của sàn: dặn AI cách đọc */
  cardNote?: boolean;
  /** Khách chỉ gửi thẻ sản phẩm và công tắc trả lời đang bật: lời dặn thêm */
  cardAskNote?: string;
  /** Bot trả lời theo ngôn ngữ của khách (Cài đặt › Translator); mặc định tắt, tắt thì lời nhắc và lưới chặn như cũ */
  replyInCustomerLanguage?: boolean;
  /** Dịch ngược câu bằng ngôn ngữ khác tiếng Việt và tiếng Anh để kiểm cụm cấm (mặc định bộ dịch chung; test thay bằng bản giả) */
  backTranslate?: BackTranslateFn;
}

export interface Decision {
  route: 'template' | 'ai' | 'handoff' | 'blocked';
  replyText: string | null;
  /** Lý do chi tiết, ghi vào turns.outcome_reason */
  handoffReason: string | null;
  /** Lý do ngắn, chung chung, hiện cho nhân viên (không chứa lỗi thô của AI) */
  handoffNote?: string | null;
  templateId: number | null;
  ai: RouterResult<AiReply> | null;
  toolsUsed: { name: string; args: unknown; count: number; ctkm?: string[] }[];
  guard: GuardResult | null;
  confidence: 'high' | 'medium' | 'low' | null;
  /** Việc nhân viên cần kiểm do ngôn ngữ (câu trả lời bằng ngôn ngữ chưa kiểm được): nháp giữ lại, không tự gửi */
  languageNotes?: string[];
  /** Bản dịch ngược tiếng Việt của câu bằng ngôn ngữ khác ('' = câu vốn tiếng Việt); lưu vào turns.draft_vi cho người bật Translate */
  draftVi?: string | null;
  /** Tiền lượt dịch ngược (đã ghi vào thống kê Translator), để hiện ở màn Thử bot */
  backTranslateCostVnd?: number;
}

const TOOLS: ToolDef[] = [
  {
    name: 'tra_gia_ton_kho',
    description: 'Tra giá bán và tồn kho hiện tại của sản phẩm. Bắt buộc dùng trước khi nhắc giá hay hỏi còn hàng.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['ten_san_pham', 'vi', 'size', 'sku'],
      properties: {
        ten_san_pham: { type: 'string', description: 'Tên sản phẩm khách hỏi' },
        vi: { type: ['string', 'null'], description: 'Vị, nếu khách nói' },
        size: { type: ['string', 'null'], description: 'Dung tích/size, nếu khách nói' },
        sku: { type: ['string', 'null'], description: 'Mã SKU nếu biết' },
      },
    },
  },
  {
    name: 'xem_don_cu',
    description: 'Xem các đơn gần đây của khách đang chat (chỉ đọc).',
    input_schema: { type: 'object', additionalProperties: false, required: [], properties: {} },
  },
  BMI_TOOL,
];

const optStr = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Rút gọn đơn cũ: chỉ giữ trường kiểu chuỗi/số, bỏ trường có thể là thông tin liên hệ. */
export function summarizeOrders(orders: unknown[]): unknown[] {
  return orders.slice(0, 3).map((o) => {
    if (!o || typeof o !== 'object') return {};
    return Object.fromEntries(
      Object.entries(o as Record<string, unknown>).filter(
        ([k, v]) => ['string', 'number', 'boolean'].includes(typeof v) && !/phone|address|email|name|note/i.test(k),
      ),
    );
  });
}

/**
 * Tin bot đầu tiên của hội thoại mở bằng lời tự giới thiệu, đứng riêng một đoạn, rồi mới tới câu trả lời (không dựa vào AI nhớ luật).
 * AI lỡ chép lời giới thiệu vào câu trả lời thì gỡ ra trước, để lời mở đầu luôn đúng một lần và đúng câu chữ.
 */
export function applyDisclosure(text: string, pageName: string, isFirst: boolean, source: Source = 'inbox', foreignCustomer = false): string {
  // Bình luận công khai: không giới thiệu, và gỡ câu giới thiệu nếu AI lỡ chép vào
  if (source === 'comment') return stripDisclosure(text, pageName);
  if (!isFirst) return text;
  const body = hasDisclosure(text) ? stripDisclosure(text, pageName) : text.trim();
  const intro = foreignCustomer ? disclosureEn(pageName) : disclosure(pageName);
  return body ? `${intro}\n\n${body}` : intro;
}

/** Lý do ghi vào lượt khi bot im lặng trước một bình luận không cần trả lời */
export const COMMENT_SILENT_NOTE = 'bình luận không cần trả lời';

/** Bình luận công khai mà AI để trống câu trả lời và không đề nghị nhân viên: bot im lặng */
export const silentComment = (source: Source, reply: Pick<AiReply, 'tra_loi' | 'can_nhan_vien'>): boolean =>
  source === 'comment' && !reply.can_nhan_vien && !stripDisclosure(reply.tra_loi).trim();

/** Quyết định "im lặng": câu trả lời rỗng, nơi gọi thấy rỗng ở bình luận thì ghi lượt bỏ qua, không gửi, không chuyển nhân viên */
export function silentDecision(base: Pick<Decision, 'ai' | 'toolsUsed'>): Decision {
  return { ...base, guard: { ok: true, reasons: [] }, confidence: 'high', templateId: null, route: 'ai', replyText: '', handoffReason: COMMENT_SILENT_NOTE };
}

export const CONFIDENCE = { cao: 'high', vua: 'medium', thap: 'low' } as const;

/** Quyết định chuyển nhân viên (không có câu trả lời). */
export function handoffDecision(reason: string, extra: Partial<Decision> = {}, note?: string): Decision {
  return { route: 'handoff', replyText: null, handoffReason: reason, handoffNote: note ?? reason, templateId: null, ai: null, toolsUsed: [], guard: null, confidence: null, ...extra };
}

/** Bản tiếng Việt của nháp: lời tự giới thiệu đầu hội thoại (bản tiếng Việt) cộng bản dịch ngược của câu trả lời */
export const draftViOf = (vi: string, i: Pick<DecideInput, 'pageName' | 'isFirstBotMessage' | 'source'>): string => applyDisclosure(vi, i.pageName, i.isFirstBotMessage, i.source);

/** Phần quyết định trước khi gọi AI (tin không có chữ, câu mẫu). null = cần gọi AI. Bot tạo đơn dùng chung. */
/** Công tắc "bot trả lời theo ngôn ngữ khách" đang bật và khách đang viết ngôn ngữ khác tiếng Việt */
export const foreignCustomerOf = (i: Pick<DecideInput, 'context' | 'customerText' | 'replyInCustomerLanguage'>): boolean =>
  i.replyInCustomerLanguage === true && customerWritesForeign([...i.context.filter((m) => m.from === 'customer').map((m) => m.text ?? ''), i.customerText]);

export function earlyDecision(i: Pick<DecideInput, 'customerText' | 'kb' | 'pageName' | 'isFirstBotMessage' | 'images' | 'cardText'> & Partial<Pick<DecideInput, 'source' | 'context' | 'replyInCustomerLanguage'>>): Decision | null {
  const handoff = handoffDecision;

  // Tin không có chữ: có ảnh đã tải được thì để AI xem ảnh; còn lại (video, tệp, thẻ sản phẩm, ảnh không tải được) chuyển nhân viên.
  // Tin chỉ có nhãn dán hoặc biểu tượng đã được bỏ qua từ trước (responder).
  if (!/[\p{L}\p{N}]/u.test(i.customerText) && !i.images?.length && !i.cardText) return handoff('khách chỉ gửi ảnh, icon hoặc tin không có chữ');

  // Khách viết tiếng nước ngoài: câu mẫu trong sổ tay là tiếng Việt, không gửi; để AI trả lời bằng ngôn ngữ của khách
  const foreign = foreignCustomerOf({ context: i.context ?? [], customerText: i.customerText, replyInCustomerLanguage: i.replyInCustomerLanguage });
  const hit = foreign ? null : matchTemplate(i.customerText, i.kb);
  if (hit) {
    // Câu mẫu cũng phải qua lưới chặn: có cụm cấm thì không dùng; có giá thì phải để công cụ tra giá kiểm
    const banned = findBanned(hit.item.body, bannedPhrasesFromKb(i.kb));
    if (banned.length) {
      const reason = `câu mẫu có cụm cấm: ${banned.map((b) => `"${b}"`).join(', ')}`;
      return handoff(reason, { templateId: hit.item.id, guard: { ok: false, reasons: [reason] }, confidence: 'high' }, 'câu mẫu có cụm cấm, cần kiểm');
    }
    if (extractPrices(hit.item.body).length) {
      const reason = 'câu mẫu có giá, cần kiểm';
      return handoff(reason, { templateId: hit.item.id, guard: { ok: false, reasons: [reason] }, confidence: 'high' });
    }
    return {
      route: 'template', replyText: applyDisclosure(hit.item.body, i.pageName, i.isFirstBotMessage, i.source), handoffReason: null,
      templateId: hit.item.id, ai: null, toolsUsed: [], guard: null, confidence: 'high',
    };
  }
  return null;
}

export async function decideAnswer(i: DecideInput): Promise<Decision> {
  const handoff = handoffDecision;
  const early = earlyDecision(i);
  if (early) return early;

  if (i.budgetExceeded) return handoff('hết hạn mức AI');

  const toolPrices: number[] = [];
  const stockSeen: StockSeen[] = [];
  const toolsUsed: Decision['toolsUsed'] = [];
  const toolHandler: GenerateInput<AiReply>['toolHandler'] = async (name, args) => {
    if (name === 'tra_gia_ton_kho') {
      if (!i.priceSource) {
        toolsUsed.push({ name, args, count: 0 });
        return { ket_qua: [], ghi_chu: 'chưa nối nguồn giá cho thương hiệu này' };
      }
      const items = await i.priceSource.lookup({ name: optStr(args.ten_san_pham), flavor: optStr(args.vi), size: optStr(args.size), sku: optStr(args.sku) });
      toolPrices.push(...items.map((x) => x.price_vnd));
      // CTKM đang áp dụng của bot: số tiền trong CTKM thành giá hợp lệ của lượt
      const promoOf = await Promise.all(items.map((x) => (i.promos && x.variant_id ? i.promos.find(x.variant_id, x.price_vnd) : Promise.resolve([]))));
      const promoNames = [...new Set(promoOf.flatMap((hits) => hits.map((h) => h.name)))];
      for (const hits of promoOf) for (const h of hits) toolPrices.push(...h.amounts);
      toolsUsed.push({ name, args, count: items.length, ...(promoNames.length ? { ctkm: promoNames } : {}) });
      stockSeen.push(...items.map((x) => ({ title: x.name, price_vnd: x.price_vnd, inStock: x.stock === null || x.stock > 0 })));
      // Còn hàng xếp trước; có món hết thì nhắc AI không gợi ý món đó
      const out = items.map((x, n) => ({ sku: x.sku, ten: x.name, gia_vnd: x.price_vnd, ton_kho: x.stock, con_hang: stockLabel(x.stock), ...(promoOf[n]!.length ? { ctkm: promoOf[n]!.map((h) => h.view) } : {}) }));
      out.sort((a, b) => Number(b.con_hang !== 'hết') - Number(a.con_hang !== 'hết'));
      return { ket_qua: out, ghi_chu: [NOT_FOUND_NOTE, ...(out.some((x) => x.con_hang === 'hết') ? [OUT_OF_STOCK_NOTE] : []), ...(promoNames.length ? [PROMO_NOTE] : [])].join(' ') };
    }
    if (name === 'xem_don_cu') {
      toolsUsed.push({ name, args, count: i.recentOrders.length });
      return { don_gan_day: summarizeOrders(i.recentOrders) };
    }
    if (name === 'tinh_bmi') {
      const out = bmiAdvice(args.chieu_cao_cm, args.can_nang_kg);
      toolsUsed.push({ name, args, count: 'loi' in out ? 0 : 1 });
      return out;
    }
    return { loi: 'công cụ không tồn tại' };
  };

  let ai: RouterResult<AiReply>;
  try {
    ai = await i.runAi({
      system: buildSystemPrompt(i.kb, rulesFor(i.replyInCustomerLanguage === true)),
      cachedSystem: true,
      messages: [{ role: 'user', content: buildUserMessage({ commentRulesInKb: hasCommentRules(i.kb), pageName: i.pageName, platform: i.platform, source: i.source, now: i.now, isFirstBotMessage: i.isFirstBotMessage, customerName: i.customerName, context: i.context, imageCount: i.images?.length, cardNote: i.cardNote, ...(i.cardAskNote ? { cardAskNote: i.cardAskNote } : {}) }) }],
      ...(i.images?.length ? { images: i.images } : {}),
      tools: TOOLS,
      toolHandler,
      maxToolRounds: 3,
    });
  } catch (e) {
    return handoff(`AI lỗi: ${(e as Error).message}`.slice(0, 200), { toolsUsed }, 'AI tạm thời lỗi');
  }

  const reply = ai.reply;
  if (silentComment(i.source, reply)) return silentDecision({ ai, toolsUsed });
  // Bật "trả lời theo ngôn ngữ khách": câu tiếng Anh kiểm cụm cấm bản tiếng Anh; ngôn ngữ khác không kiểm được thì giữ nháp cho nhân viên
  const lang = i.replyInCustomerLanguage === true ? replyLangOf(reply.tra_loi) : 'vi';
  const guardCtx = { toolPrices, bannedPhrases: bannedPhrasesFromKb(i.kb), kbAmounts: amountsFromKb(i.kb), lang };
  const checked = checkReply(reply, guardCtx);
  // Ngôn ngữ khác tiếng Việt và tiếng Anh: dịch ngược sang tiếng Việt rồi kiểm cụm cấm trên bản dịch; câu có cụm cấm hoặc dịch ngược lỗi thì giữ nháp.
  // Giá và hàng hết chạy thêm trên bản dịch (chữ báo hết và cách viết giá của ngôn ngữ khác bộ dò tiếng Việt không đọc được)
  const foreign = lang === 'other' && reply.tra_loi.trim() && !reply.can_nhan_vien && reply.do_chac !== 'thap' ? await checkForeignReply(reply.tra_loi, guardCtx.bannedPhrases, i.backTranslate) : null;
  const languageNotes = foreign?.notes ?? [];
  const translatedPrices = foreign?.vi ? translatedPriceReasons(foreign.vi, reply, guardCtx) : [];
  // Bot nêu giá sản phẩm đã hết hàng mà không báo hết: chặn như giá sai, nhân viên trả lời
  const outOfStock = stockIssues(foreign?.vi ?? reply.tra_loi, reply.gia_nhac_toi.map((g) => g.gia_vnd), stockSeen);
  const guardReasons = [...new Set([...checked.reasons, ...translatedPrices, ...outOfStock])];
  const guard = guardReasons.length === checked.reasons.length ? checked : { ok: false, reasons: guardReasons };
  const base = { ai, toolsUsed, guard, confidence: CONFIDENCE[reply.do_chac], templateId: null };
  if (reply.can_nhan_vien || reply.do_chac === 'thap') {
    return { ...base, route: 'handoff', replyText: null, handoffReason: reply.ly_do || 'AI đề nghị chuyển nhân viên', handoffNote: 'Bot AI đề nghị nhân viên xử lý' };
  }
  if (!guard.ok) return { ...base, route: 'blocked', replyText: null, handoffReason: `lưới chặn: ${guard.reasons.join('; ')}`, handoffNote: 'câu trả lời chưa qua kiểm tra' };
  return { ...base, route: 'ai', replyText: applyDisclosure(reply.tra_loi, i.pageName, i.isFirstBotMessage, i.source, foreignCustomerOf(i)), handoffReason: null, ...(languageNotes.length ? { languageNotes } : {}), ...(foreign ? { draftVi: foreign.vi === null ? null : draftViOf(foreign.vi, i), backTranslateCostVnd: foreign.costVnd } : {}) };
}

// ---------------------------------------------------------------------------
// Kênh trả lời theo cấu hình page
// ---------------------------------------------------------------------------
/** Inbox theo mode_inbox. Comment theo mode_comment; nếu tắt mà mode_private_reply bật thì nhắn riêng. */
export function pickChannel(page: Pick<PageRow, 'mode_inbox' | 'mode_comment' | 'mode_private_reply'>, src: 'inbox' | 'comment'): { source: Source; mode: PageRow['mode_inbox'] } {
  if (src === 'inbox') return { source: 'inbox', mode: page.mode_inbox };
  if (page.mode_comment !== 'off') return { source: 'comment', mode: page.mode_comment };
  if (page.mode_private_reply !== 'off') return { source: 'private_reply', mode: page.mode_private_reply };
  return { source: 'comment', mode: 'off' };
}
