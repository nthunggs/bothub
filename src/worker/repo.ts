// Mọi truy vấn DB của worker nằm ở đây để test thay bằng bản giả (vi.mock hoặc truyền deps).
import { query, one, getSetting } from '../db/index.js';
import type { KbItem, Mode, PageConfig, Platform, Source } from '../shared/types.js';
import type { Usage } from '../lib/ai-providers/types.js';
import { productFactsSettingsOf, type ProductFactsSettings } from '../inbox/order-bot/facts-source.js';

export interface EventRow {
  id: number;
  dedupe_key: string;
  /** Tên cột cũ: giờ là mã ngoài của gian (mã page trên nền tảng, hoặc `<kênh>:<tài khoản>` với gian chưa thêm) */
  pancake_page_id: string;
  event_type: string;
  payload: unknown;
  attempts: number;
}

export interface BotRow {
  id: number;
  name: string;
  brand: string;
  price_source: 'none' | 'sapo' | 'poscake';
  price_config_enc: string | null;
}

export interface PageRow extends PageConfig {
  /** Kênh nhận tin (meta, shopee, tiktok ...); bản giả trong test có thể bỏ trống */
  channel_kind?: string;
  bot: BotRow | null;
}

export interface WorkerSettings {
  /** Nút tạm dừng khẩn: chặn mọi page */
  global_kill: boolean;
  retention_days: number;
  ai_budget_vnd: number;
  context_messages: number;
  /** Bot đọc thẻ sản phẩm, thẻ đơn của sàn (Bot › Cài đặt bot › Đọc và lưu hội thoại); mặc định tắt */
  read_platform_cards: boolean;
  /** Bot trả lời khi khách Messenger/Instagram chỉ gửi thẻ sản phẩm, không kèm chữ (Bot › Cài đặt bot); mặc định tắt */
  read_shared_product_cards: boolean;
  /** Thành phần, hướng dẫn sử dụng từ mô tả sản phẩm (Bot › Cài đặt bot); bot tự trả lời mặc định không dùng */
  product_facts: ProductFactsSettings;
  /** Bot trả lời theo ngôn ngữ của khách (Cài đặt › Translator); mặc định tắt */
  bot_reply_in_customer_language: boolean;
}

export interface TurnInsert {
  page_id: number;
  bot_id: number | null;
  conversation_id: string;
  message_id: string | null;
  source: Source;
  customer_name: string | null;
  customer_message: string;
  context_messages: unknown;
  route: 'template' | 'ai' | 'handoff' | 'skipped' | 'blocked';
  template_id: number | null;
  ai_provider_id: number | null;
  ai_raw: unknown;
  draft_text: string | null;
  tools_used: unknown;
  guard_result: unknown;
  confidence: 'high' | 'medium' | 'low' | null;
  outcome: 'drafted' | 'sending' | 'sent' | 'handoff' | 'blocked' | 'skipped' | 'error';
  outcome_reason: string | null;
  staff_final_text?: string | null;
  staff_action?: string | null;
  platform_rule_note: string | null;
  usage: Usage | null;
  cost_vnd: number | null;
  latency_ms: number | null;
  /** Số lần gọi công cụ trong lượt (thiếu = không ghi) */
  tool_calls?: number | null;
  /** Bản dịch ngược tiếng Việt của nháp bằng ngôn ngữ khác (người bật Translate xem, không dịch lần hai); '' = không cần dịch */
  draft_vi?: string | null;
}

// ---- Hàng chờ sự kiện ----
export async function claimNextEvent(): Promise<EventRow | null> {
  return one<EventRow>(
    `UPDATE events SET status='processing', attempts = attempts + 1
     WHERE id = (SELECT id FROM events WHERE status='queued' AND (next_attempt_at IS NULL OR next_attempt_at <= now())
                 ORDER BY received_at LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING id, dedupe_key, pancake_page_id, event_type, payload, attempts`,
  );
}

export async function finishEvent(id: number, status: 'done' | 'skipped'): Promise<void> {
  await query(`UPDATE events SET status=$2, processed_at=now(), last_error=NULL WHERE id=$1`, [id, status]);
}

/** Đánh dấu bỏ qua kèm lý do (ghi ở last_error) cho sự kiện worker không có đường xử lý, để hàng chờ không kẹt và không thử lại. */
export async function skipEvent(id: number, reason: string): Promise<void> {
  await query(`UPDATE events SET status='skipped', processed_at=now(), last_error=$2 WHERE id=$1`, [id, reason.slice(0, 300)]);
}

/** Chờ bao lâu (giây) trước lần thử kế tiếp, theo số lần đã thử: 10 giây, 1 phút, 5 phút. */
export const RETRY_BACKOFF_SEC = [10, 60, 300];
export const MAX_EVENT_ATTEMPTS = RETRY_BACKOFF_SEC.length + 1;

export function retryDelaySec(attempts: number): number {
  return RETRY_BACKOFF_SEC[Math.min(Math.max(attempts, 1), RETRY_BACKOFF_SEC.length) - 1]!;
}

/** Lỗi: còn lượt thì hẹn giờ thử lại (giãn dần), hết lượt thì failed. */
export async function failEvent(id: number, error: string, maxAttempts = MAX_EVENT_ATTEMPTS): Promise<'queued' | 'failed'> {
  const row = await one<{ status: 'queued' | 'failed' }>(
    `UPDATE events SET status = CASE WHEN attempts >= $3 THEN 'failed' ELSE 'queued' END, last_error=$2,
       processed_at = CASE WHEN attempts >= $3 THEN now() ELSE NULL END,
       next_attempt_at = CASE WHEN attempts >= $3 THEN NULL
         ELSE now() + make_interval(secs => (ARRAY[${RETRY_BACKOFF_SEC.join(',')}])[LEAST(GREATEST(attempts,1), ${RETRY_BACKOFF_SEC.length})]) END
     WHERE id=$1 RETURNING status`,
    [id, error.slice(0, 300), maxAttempts],
  );
  return row?.status ?? 'failed';
}

/** Sự kiện kẹt ở processing quá 10 phút (worker chết giữa chừng) thì xếp lại. */
export async function requeueStale(): Promise<number> {
  const rows = await query(`UPDATE events SET status='queued' WHERE status='processing' AND received_at < now() - interval '10 minutes' RETURNING id`);
  return rows.length;
}

// ---- Page, bot, cài đặt, sổ tay ----
export async function loadPage(pancakePageId: string): Promise<PageRow | null> {
  const r = await one<
    PageConfig & { b_id: number | null; b_name: string | null; b_brand: string | null; b_src: BotRow['price_source'] | null; b_cfg: string | null }
  >(
    `SELECT p.id, p.pancake_page_id, p.name, p.platform, p.bot_id, p.enabled, p.mode_inbox, p.mode_comment, p.mode_private_reply, p.order_bot, p.channel_kind,
            b.id AS b_id, b.name AS b_name, b.brand AS b_brand, b.price_source AS b_src, b.price_config_enc AS b_cfg
     FROM pages p LEFT JOIN bots b ON b.id = p.bot_id WHERE p.pancake_page_id=$1`,
    [pancakePageId],
  );
  if (!r) return null;
  const { b_id, b_name, b_brand, b_src, b_cfg, ...cfg } = r;
  return {
    ...cfg,
    id: Number(cfg.id),
    bot_id: cfg.bot_id === null ? null : Number(cfg.bot_id),
    platform: cfg.platform as Platform,
    mode_inbox: cfg.mode_inbox as Mode,
    mode_comment: cfg.mode_comment as Mode,
    mode_private_reply: cfg.mode_private_reply as Mode,
    bot: b_id ? { id: Number(b_id), name: b_name ?? '', brand: b_brand ?? '', price_source: b_src ?? 'none', price_config_enc: b_cfg } : null,
  };
}

export async function loadSettings(): Promise<WorkerSettings> {
  return {
    global_kill: (await getSetting<boolean>('global_kill', false)) === true,
    retention_days: Number(await getSetting('retention_days', 90)),
    ai_budget_vnd: Number(await getSetting('ai_budget_vnd', 300000)),
    context_messages: Math.min(10, Math.max(5, Number(await getSetting('context_messages', 8)))),
    read_platform_cards: (await getSetting<boolean>('read_platform_cards', false)) === true,
    read_shared_product_cards: (await getSetting<boolean>('read_shared_product_cards', false)) === true,
    product_facts: productFactsSettingsOf(await getSetting<unknown>('product_facts', null)),
    bot_reply_in_customer_language: ((await getSetting<{ bot_reply_in_customer_language?: unknown } | null>('translator', null))?.bot_reply_in_customer_language) === true,
  };
}

export async function loadKb(botId: number): Promise<KbItem[]> {
  const rows = await query<KbItem>(`SELECT id, bot_id, section, title, body, keywords, status FROM kb_items WHERE bot_id=$1 AND status='active' ORDER BY id`, [botId]);
  return rows.map((r) => ({ ...r, id: Number(r.id), bot_id: Number(r.bot_id) }));
}

export async function monthCostVnd(): Promise<number> {
  const r = await one<{ total: number | null }>(`SELECT SUM(cost_vnd) AS total FROM usage_daily WHERE day >= date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`);
  return Number(r?.total ?? 0);
}

// ---- Lượt xử lý ----
export async function botMessageCount(pageId: number, conversationId: string): Promise<number> {
  const r = await one<{ n: string }>(`SELECT count(*) AS n FROM turns WHERE page_id=$1 AND conversation_id=$2 AND outcome='sent'`, [pageId, conversationId]);
  return Number(r?.n ?? 0);
}

/** Khách đã nhận tin bot trong hội thoại này chưa: bot tự gửi, hoặc nhân viên gửi nguyên văn bản nháp. */
export async function hasPriorBotTurn(pageId: number, conversationId: string): Promise<boolean> {
  const r = await one(`SELECT 1 FROM turns WHERE page_id=$1 AND conversation_id=$2 AND (outcome='sent' OR staff_action='verbatim') LIMIT 1`, [pageId, conversationId]);
  return r !== null;
}

const TURN_COLUMNS = `page_id, bot_id, conversation_id, message_id, source, customer_name, customer_message, context_messages, route, template_id,
       ai_provider_id, ai_raw, draft_text, tools_used, guard_result, confidence, outcome, outcome_reason, staff_final_text, staff_action, platform_rule_note,
       input_tokens, output_tokens, cache_read_tokens, cost_vnd, latency_ms, tool_calls, draft_vi`;
const TURN_VALUES = '$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28';

function turnParams(t: TurnInsert): unknown[] {
  return [
    t.page_id, t.bot_id, t.conversation_id, t.message_id, t.source, t.customer_name, t.customer_message, JSON.stringify(t.context_messages ?? null),
    t.route, t.template_id, t.ai_provider_id, JSON.stringify(t.ai_raw ?? null), t.draft_text, JSON.stringify(t.tools_used ?? null),
    JSON.stringify(t.guard_result ?? null), t.confidence, t.outcome, t.outcome_reason, t.staff_final_text ?? null, t.staff_action ?? null,
    t.platform_rule_note, t.usage?.input ?? null, t.usage?.output ?? null, t.usage?.cacheRead ?? null, t.cost_vnd, t.latency_ms, t.tool_calls ?? null, t.draft_vi ?? null,
  ];
}

export async function insertTurn(t: TurnInsert): Promise<number> {
  const r = await one<{ id: number }>(`INSERT INTO turns (${TURN_COLUMNS}) VALUES (${TURN_VALUES}) RETURNING id`, turnParams(t));
  return Number(r!.id);
}

/**
 * Giữ chỗ gửi: ghi lượt với outcome 'sending' TRƯỚC khi gửi tin. Trả null nếu tin này đã có lượt đang gửi hoặc đã gửi
 * (chỉ mục duy nhất theo page + message), khi đó không được gửi nữa.
 */
export async function claimSend(t: TurnInsert): Promise<number | null> {
  const r = await one<{ id: number }>(
    `INSERT INTO turns (${TURN_COLUMNS}) VALUES (${TURN_VALUES})
     ON CONFLICT (page_id, message_id) WHERE outcome IN ('sending','sent') AND message_id IS NOT NULL DO NOTHING RETURNING id`,
    turnParams({ ...t, outcome: 'sending' }),
  );
  return r ? Number(r.id) : null;
}

export async function markSent(turnId: number, sentMessageId: string | null, latencyMs: number): Promise<void> {
  await query(`UPDATE turns SET outcome='sent', sent_message_id=$2, latency_ms=$3 WHERE id=$1`, [turnId, sentMessageId, latencyMs]);
}

/** Gửi không thành: bỏ khỏi chỉ mục duy nhất để lần thử lại gửi được. */
export async function abortSend(turnId: number, outcome: 'error' | 'skipped', reason: string): Promise<void> {
  await query(`UPDATE turns SET outcome=$2, outcome_reason=$3 WHERE id=$1`, [turnId, outcome, reason.slice(0, 300)]);
}

export async function setStaffAction(turnId: number, action: string, finalText: string): Promise<void> {
  await query(`UPDATE turns SET staff_action=$2, staff_final_text=$3 WHERE id=$1 AND staff_action IS NULL`, [turnId, action, finalText]);
}

/** Ghi chi phí AI theo ngày giờ Việt Nam. `countTurn=false` cho lần gọi lỗi (vẫn tốn token nhưng không phải một lượt). */
export async function upsertUsage(providerId: number, usage: Usage, costVnd: number, countTurn = true): Promise<void> {
  await query(
    `INSERT INTO usage_daily (day, ai_provider_id, turns, input_tokens, output_tokens, cache_read_tokens, cost_vnd)
     VALUES ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, $1, $6, $2, $3, $4, $5)
     ON CONFLICT (day, ai_provider_id) DO UPDATE SET turns = usage_daily.turns + EXCLUDED.turns,
       input_tokens = usage_daily.input_tokens + EXCLUDED.input_tokens, output_tokens = usage_daily.output_tokens + EXCLUDED.output_tokens,
       cache_read_tokens = usage_daily.cache_read_tokens + EXCLUDED.cache_read_tokens, cost_vnd = usage_daily.cost_vnd + EXCLUDED.cost_vnd`,
    [providerId, usage.input, usage.output, usage.cacheRead, costVnd, countTurn ? 1 : 0],
  );
}

// ---- Trạng thái page ----
export async function touchPage(pageId: number, connectStatus?: string): Promise<void> {
  await query(`UPDATE pages SET last_event_at=now(), connect_status = COALESCE($2, connect_status) WHERE id=$1`, [pageId, connectStatus ?? null]);
}

/** Gói để truyền vào responder; test truyền bản giả cùng hình dạng. */
export const repo = {
  loadPage, loadSettings, loadKb, monthCostVnd, botMessageCount, hasPriorBotTurn,
  insertTurn, claimSend, markSent, abortSend, setStaffAction, upsertUsage, touchPage,
};
export type Repo = typeof repo;
