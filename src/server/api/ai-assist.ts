// Trợ lý soạn trả lời trong khung chat (mọi kênh trừ Google, Google có thẻ đánh giá riêng): xem nháp mới nhất, bấm "AI soạn trả lời".
// Chỉ soạn chữ cho nhân viên sửa rồi tự gửi bằng ô soạn: không gửi, không nhận hội thoại, không đổi trạng thái, không ghi lượt bot.
import { Hono } from 'hono';
import { getSetting, one, query } from '../../db/index.js';
import { aiAssistSettingsOf, assistEnabledFor, defaultAssistRunner, draftForStaff, type AssistRunner } from '../../inbox/ai-assist.js';
import { checkAction } from '../../inbox/assign-rules.js';
import { orderToolsContext, sapoClientFor, type OrderBotEnv } from '../../inbox/order-bot/index.js';
import { dbOrderBotStore } from '../../inbox/order-bot/store.js';
import { factsSourceOf, productFactsSettingsOf } from '../../inbox/order-bot/facts-source.js';
import { sapoClientOfConnectionId } from '../../lib/sapo/connections.js';
import { shopifyFactsSourceOfConnectionId } from '../../lib/shopify-connections.js';
import { context as loadContext } from '../../inbox/repo.js';
import { renderContextCards } from '../../inbox/platform-cards.js';
import { isSharedCardLine } from '../../inbox/shared-cards.js';
import { cardLookupFor } from '../card-lookup.js';
import { loadProductOrigins } from '../../db/product-origins.js';
import type { Platform } from '../../shared/types.js';
import { loadKb, monthCostVnd, upsertUsage, type BotRow } from '../../worker/repo.js';
import { getProducts } from '../bridge-products.js';
import { audit } from '../audit.js';
import type { AppEnv, AuthUser } from '../auth-middleware.js';
import { log } from '../logger.js';
import { RateLimiter } from '../rate-limit.js';
import { HttpError, idParam } from '../util.js';
import { loadConv } from './inbox.js';
import { loadPromoRows } from '../../inbox/promo-pricing.js';

export const aiAssistRoutes = new Hono<AppEnv>();

/** Mỗi người tối đa 10 lần soạn mỗi phút (mỗi lần tốn token) */
export const assistLimiter = new RateLimiter(10, 60_000);

/** Phần phụ thuộc thay được trong test (AI giả, nguồn sản phẩm giả) */
export const assistDeps: { runAi: AssistRunner; orderBot: OrderBotEnv; now: () => Date } = {
  runAi: defaultAssistRunner,
  orderBot: { store: dbOrderBotStore, sapoFor: (bot) => sapoClientFor(bot), bridgeProducts: (k) => getProducts(k), origins: loadProductOrigins, factsSource: factsSourceOf((bot) => sapoClientFor(bot), (id) => sapoClientOfConnectionId(id), (id) => shopifyFactsSourceOfConnectionId(id)), promos: loadPromoRows },
  now: () => new Date(),
};

interface ConvInfo {
  id: number;
  page_id: number;
  platform: Platform;
  channel_kind: string;
  account: string;
  page_name: string;
  source: string;
  customer_name: string | null;
  bot_id: number | null;
}

async function loadSettings() {
  return aiAssistSettingsOf(await getSetting<unknown>('ai_assist', null));
}

/** Hội thoại người này trả lời được (trong phạm vi gian, không bị người khác giữ) kèm thông tin gian */
async function loadForAssist(id: number, user: AuthUser, forDraft: boolean): Promise<ConvInfo> {
  const conv = await loadConv(id, user);
  if (forDraft) {
    const v = checkAction(conv.role, 'reply', { id: conv.assignee_user_id, name: conv.assignee_name, since: conv.assigned_at }, user.id);
    if (!v.ok) throw new HttpError(v.status, v.message, v.status === 409 ? { code: 'held' } : undefined);
  }
  const extra = await one<{ source: string; customer_name: string | null; bot_id: number | null }>(
    'SELECT c.source, c.customer_name, p.bot_id FROM conversations c JOIN pages p ON p.id = c.page_id WHERE c.id=$1',
    [id],
  );
  return {
    id: conv.id, page_id: Number(conv.page_id), platform: conv.platform as Platform, channel_kind: conv.channel_kind, account: conv.account ?? '',
    page_name: conv.page_name, source: extra?.source ?? 'inbox', customer_name: extra?.customer_name ?? null, bot_id: extra?.bot_id === null || extra?.bot_id === undefined ? null : Number(extra.bot_id),
  };
}

async function loadBot(id: number | null): Promise<BotRow | null> {
  if (id === null) return null;
  const b = await one<BotRow>('SELECT id, name, brand, price_source, price_config_enc FROM bots WHERE id=$1', [id]);
  return b ? { ...b, id: Number(b.id) } : null;
}

const draftView = (r: { text: string; note: string | null; created_at: string; by_name: string | null } | null) =>
  r ? { text: r.text, note: r.note ?? '', at: r.created_at, by: r.by_name } : null;

const latestDraft = (convId: number) =>
  one<{ text: string; note: string | null; created_at: string; by_name: string | null }>(
    'SELECT d.text, d.note, d.created_at, u.display_name AS by_name FROM ai_assist_drafts d LEFT JOIN users u ON u.id = d.created_by WHERE d.conversation_id=$1',
    [convId],
  );

/** Trạng thái trợ lý của hội thoại: dùng được không (lý do nếu không) và nháp mới nhất. */
aiAssistRoutes.get('/conversations/:id/ai-assist', async (c) => {
  const id = idParam(c);
  const conv = await loadForAssist(id, c.get('user'), false);
  const s = await loadSettings();
  const enabled = conv.platform !== 'google' && assistEnabledFor(s, conv.page_id);
  return c.json({ enabled, draft: enabled ? draftView(await latestDraft(id)) : null });
});

/** Giữ một lượt trong giới hạn ngày (một câu lệnh, không vượt khi nhiều người bấm cùng lúc). false = đã hết lượt hôm nay. */
async function takeDailySlot(limit: number): Promise<boolean> {
  const r = await query(
    `INSERT INTO ai_assist_daily (day, n) VALUES ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 1)
     ON CONFLICT (day) DO UPDATE SET n = ai_assist_daily.n + 1 WHERE ai_assist_daily.n < $1 RETURNING n`,
    [limit],
  );
  return r.length > 0;
}

/** AI soạn câu trả lời cho tin cuối của khách; lưu làm nháp mới nhất của hội thoại và trả về cho ô soạn. */
aiAssistRoutes.post('/conversations/:id/ai-assist/draft', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  if (!assistLimiter.take(String(user.id))) throw new HttpError(429, 'Bấm AI soạn nhiều quá, đợi một phút rồi thử lại');
  const conv = await loadForAssist(id, user, true);
  if (conv.platform === 'google') throw new HttpError(400, 'Đánh giá Google dùng nút AI soạn trên thẻ đánh giá');
  const s = await loadSettings();
  if (!assistEnabledFor(s, conv.page_id)) throw new HttpError(403, 'Trợ lý soạn trả lời đang tắt cho gian này (Bot › Cài đặt › Trợ lý soạn trả lời)');
  if ((await monthCostVnd()) >= Number(await getSetting('ai_budget_vnd', 300000))) throw new HttpError(429, 'Đã hết hạn mức tiền AI của tháng (Cài đặt › Agent AI › Hạn mức tiền AI mỗi tháng)');
  // Trợ lý soạn không gửi gì cho khách nên luôn đọc thẻ của sàn (không theo công tắc của bot)
  const lookup = cardLookupFor(conv.channel_kind, conv.platform, conv.account);
  const loaded = await loadContext(id, s.context_messages, { cards: lookup !== null });
  const { context: msgs, rendered } = lookup ? await renderContextCards(loaded, lookup) : { context: loaded, rendered: false };
  const cardNote = rendered || msgs.some((m) => isSharedCardLine(m.text));
  if (!msgs.some((m) => m.from === 'customer')) throw new HttpError(400, 'Hội thoại chưa có tin của khách để soạn trả lời');
  if (!(await takeDailySlot(s.daily_limit))) throw new HttpError(429, `Đã dùng hết ${s.daily_limit} lượt AI soạn của hôm nay`);

  const bot = await loadBot(conv.bot_id ?? s.fallback_bot_id);
  const comment = conv.source === 'comment';
  // Trợ lý soạn không gửi gì cho khách nên luôn đọc thành phần, hướng dẫn sử dụng (không theo công tắc của bot); cửa hàng nguồn theo Cài đặt bot
  const pf = productFactsSettingsOf(await getSetting<unknown>('product_facts', null));
  const facts = (await assistDeps.orderBot.factsSource?.(bot, pf.sapo_connection_id, pf.shopify_connection_id)) ?? null;
  let draft;
  try {
    draft = await draftForStaff({
      kb: bot ? await loadKb(bot.id) : [], tone: s.tone, pageName: conv.page_name, platform: conv.platform, comment, now: assistDeps.now(),
      customerName: conv.customer_name, context: msgs, cardNote, runAi: assistDeps.runAi,
      tools: orderToolsContext(assistDeps.orderBot, { id: conv.page_id, channel_kind: conv.channel_kind, platform: conv.platform, bot, name: conv.page_name }, id, conv.account, comment ? 'comment' : 'inbox', facts),
    });
  } catch (e) {
    const msg = (e as Error).message ?? '';
    log.warn({ err: (e as Error).name, conversation: id }, 'trợ lý soạn trả lời lỗi');
    throw new HttpError(502, `AI chưa soạn được${msg ? ` (${msg.replace(/\s+/g, ' ').slice(0, 160)})` : ''}. Thử lại hoặc trả lời tay`);
  }
  const { ai } = draft;
  await upsertUsage(ai.provider.id, ai.usage, ai.costVnd, false);
  const row = await one<{ created_at: string }>(
    `INSERT INTO ai_assist_drafts (conversation_id, text, note, created_by, ai_provider_id, cost_vnd, created_at) VALUES ($1,$2,$3,$4,$5,$6, now())
     ON CONFLICT (conversation_id) DO UPDATE SET text=EXCLUDED.text, note=EXCLUDED.note, created_by=EXCLUDED.created_by,
       ai_provider_id=EXCLUDED.ai_provider_id, cost_vnd=EXCLUDED.cost_vnd, created_at=now()
     RETURNING created_at`,
    [id, draft.text, draft.note || null, user.id, ai.provider.id, ai.costVnd],
  );
  await audit(user.id, 'AI_ASSIST_DRAFT', 'conversation', id, undefined, { page_id: conv.page_id, cost_vnd: ai.costVnd });
  return c.json({ text: draft.text, note: draft.note, at: row?.created_at ?? new Date().toISOString(), by: user.display_name });
});
