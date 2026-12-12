// Điểm nối giữa server và phần lõi (nguồn giá, AI, quyết định câu trả lời).
// Server gọi qua các hàm ở đây; phần lõi giữ chữ ký riêng của nó.
import { getPriceSource, type PriceSource } from '../lib/price-sources/index.js';
import { buildProvider, generateWithFallback, type ProviderRow } from '../lib/ai-providers/router.js';
import { decideAnswer } from '../worker/pipeline.js';
import { repo } from '../worker/repo.js';
import { encrypt } from '../lib/crypto.js';
import { one } from '../db/index.js';
import type { Usage } from '../lib/ai-providers/types.js';
import type { GuardResult } from '../shared/types.js';
import { tryContext, type TryHistoryItem } from './try-context.js';
import { resolveSharedCardAsk, resolveTryExtras, sharedCardStep, type TryExtraDeps, type TryExtraInput } from './try-extras.js';
import { priceSourceFinder } from '../inbox/shared-card-ask.js';
import { loadPromoRows, promoFinderOf } from '../inbox/promo-pricing.js';
import { storeOfConfig } from './sapo-links.js';

export interface PriceSourceHandle {
  ping(): Promise<{ ok: boolean; note: string; count?: number }>;
}
/** Nguồn giá từ cấu hình rõ (chỉ dùng để kiểm kết nối trước khi lưu). */
export function createPriceSource(kind: 'sapo' | 'poscake', config: object): PriceSourceHandle {
  const src = getPriceSource({ id: 0, price_source: kind, price_config_enc: encrypt(JSON.stringify(config)) });
  if (!src) throw new Error('Không tạo được nguồn giá');
  return src;
}

/** Gọi thử AI một câu ngắn để kiểm khoá và model. Tốn vài trăm token. */
export async function pingProvider(providerRow: Record<string, unknown>): Promise<{ ok: boolean; note: string }> {
  try {
    const row = providerRow as unknown as ProviderRow;
    const impl = buildProvider({ ...row, id: Number(row.id) });
    const started = Date.now();
    const out = await impl.generate({
      system: 'Bạn là trợ lý kiểm tra kết nối. Trả lời đúng mẫu JSON, tra_loi là "ok".',
      cachedSystem: false,
      messages: [{ role: 'user', content: 'Kiểm tra kết nối.' }],
      tools: [],
      toolHandler: async () => ({}),
      maxToolRounds: 0,
    });
    return { ok: true, note: `Trả lời sau ${Date.now() - started} ms, model ${out.model}` };
  } catch (e) {
    return { ok: false, note: (e as Error).message.slice(0, 200) };
  }
}

export interface RunDryInput {
  botId: number;
  pageId?: number;
  source: 'inbox' | 'comment';
  text: string;
  /** Các câu trước của cuộc thử, để bot thấy hội thoại nhiều lượt như thật */
  history?: TryHistoryItem[];
  /** Thẻ sản phẩm của sàn hoặc ảnh khách gửi (thử bot đọc thẻ, đọc ảnh) */
  extra?: TryExtraInput;
}
export interface RunDryResult {
  draft: string;
  route: string;
  steps: string[];
  guard: GuardResult;
  confidence: string;
  latencyMs: number;
  costVnd: number;
  tools: unknown[];
  /** Câu mẫu trong sổ tay đã khớp (cả khi khớp mà bị lưới chặn giữ lại); null khi không khớp */
  template: { id: number; title: string } | null;
  /** Lý do chuyển nhân viên hoặc bị chặn; null khi bot trả lời */
  handoff_reason: string | null;
  /** AI đã soạn: "tên (model)"; null khi không gọi AI */
  ai_model: string | null;
  /** Số dòng sổ tay bot đọc ở lần thử */
  kb_count: number;
  /** Dòng mô tả thẻ sản phẩm vừa thử (null khi lượt này không gửi thẻ); dùng làm lời khách ở câu sau */
  card_text?: string | null;
  /** Dùng để ghi số liệu dùng AI; không gửi ra ngoài API. */
  provider: { id: number; name: string; model: string } | null;
  usage: Usage | null;
}

/** Tên câu mẫu đã khớp, để người thử biết dòng sổ tay nào bot dùng. */
export function templateRef(kb: { id: number; title: string }[], id: number | null): { id: number; title: string } | null {
  if (id === null) return null;
  const hit = kb.find((k) => Number(k.id) === Number(id));
  return { id: Number(id), title: hit?.title ?? `Dòng ${id}` };
}

/** Chạy đúng pipeline quyết định câu trả lời, không gửi gì cho khách, không ghi turn. */
export async function runDry(input: RunDryInput, extraDeps: TryExtraDeps = {}): Promise<RunDryResult> {
  const started = Date.now();
  const bot = await one<{ id: number; name: string; brand: string; price_source: 'none' | 'sapo' | 'poscake'; price_config_enc: string | null }>(
    'SELECT id, name, brand, price_source, price_config_enc FROM bots WHERE id=$1',
    [input.botId],
  );
  if (!bot) throw new Error('Không có bot này');
  const page = input.pageId
    ? await one<{ name: string; platform: string; channel_kind: string; external_id: string | null }>('SELECT name, platform, channel_kind, external_id FROM pages WHERE id=$1', [input.pageId])
    : null;
  const kb = await repo.loadKb(Number(bot.id));
  const settings = await repo.loadSettings();
  const priceSource: PriceSource | null = getPriceSource({ id: Number(bot.id), price_source: bot.price_source, price_config_enc: bot.price_config_enc });
  const budgetExceeded = (await repo.monthCostVnd()) >= Number(settings.ai_budget_vnd ?? 0);

  const steps: string[] = [];
  steps.push(`Sổ tay ${bot.brand}: ${kb.length} dòng`);
  const now = new Date();
  const extras = await resolveTryExtras(page, input.extra ?? {}, extraDeps);
  const { context, isFirstBotMessage } = tryContext(input.history ?? [], extras.cardLine ?? input.text, now, extras.images.length);
  const ask = await resolveSharedCardAsk(extras, priceSourceFinder(priceSource));
  const cardText = ask.cardText ?? extras.cardText;
  const d = await decideAnswer({
    kb,
    context,
    customerText: input.text,
    ...(cardText ? { cardText } : {}),
    ...(ask.cardAskNote ? { cardAskNote: ask.cardAskNote } : {}),
    cardNote: Boolean(extras.cardLine) || (input.history ?? []).some((h) => /^(Khách|Shop) gửi thẻ/.test(h.text)),
    images: extras.images,
    pageName: page?.name ?? bot.brand,
    platform: (page?.platform as 'facebook') ?? 'facebook',
    source: input.source,
    now,
    isFirstBotMessage,
    customerName: null,
    priceSource,
    promos: promoFinderOf(loadPromoRows, { id: Number(bot.id) }, (page?.platform as string) ?? 'facebook', [page?.name, storeOfConfig(bot.price_config_enc)]),
    recentOrders: [],
    budgetExceeded,
    runAi: (gi) => generateWithFallback(gi),
  });
  if (extras.sharedCard) steps.push(sharedCardStep(ask.found, settings.read_shared_product_cards === true));
  else if (extras.cardLine) steps.push(extras.cardText ? `Đọc thẻ sản phẩm: ${extras.cardText}` : 'Chưa đọc được tên sản phẩm của thẻ');
  if (extras.images.length) steps.push(`Khách gửi kèm ${extras.images.length} ảnh, bot xem ảnh`);
  if (d.route === 'template') steps.push('Khớp câu mẫu, không gọi AI');
  else if (budgetExceeded) steps.push('Hết hạn mức AI tháng này');
  else steps.push('Không khớp câu mẫu, hỏi AI');
  for (const t of d.toolsUsed) steps.push(`Tra cứu ${t.name}: ${t.count} kết quả`, ...(t.ctkm?.length ? [`CTKM áp vào lượt tra giá: ${t.ctkm.join('; ')}`] : []));
  if (d.ai) steps.push(`AI trả lời: ${d.ai.provider.name} (${d.ai.provider.model})`);
  if (d.guard) steps.push(d.guard.ok ? 'Lưới chặn: đạt' : `Lưới chặn: ${d.guard.reasons.join('; ')}`);
  if (d.route === 'handoff') steps.push(`Chuyển nhân viên: ${d.handoffReason}`);
  if (d.route === 'blocked') steps.push('Bị chặn, nhân viên sẽ nhận');

  return {
    draft: d.replyText ?? '',
    route: d.route,
    steps,
    guard: d.guard ?? { ok: d.route !== 'blocked', reasons: d.handoffReason ? [d.handoffReason] : [] },
    confidence: d.confidence ?? 'n/a',
    latencyMs: Date.now() - started,
    costVnd: d.ai?.costVnd ?? 0,
    tools: d.toolsUsed,
    template: templateRef(kb, d.templateId),
    handoff_reason: d.route === 'handoff' || d.route === 'blocked' ? d.handoffReason : null,
    ai_model: d.ai ? `${d.ai.provider.name} (${d.ai.provider.model})` : null,
    kb_count: kb.length,
    card_text: extras.cardLine ?? null,
    provider: d.ai ? { id: Number(d.ai.provider.id), name: d.ai.provider.name, model: d.ai.provider.model } : null,
    usage: d.ai?.usage ?? null,
  };
}
