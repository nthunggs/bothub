// Translator: dịch tự động trong khung chat, mọi gian. Cài đặt chung (công tắc tổng, mô hình, giọng văn) nằm ở settings.translator;
// công tắc "Translate" trên cửa sổ chat lưu theo tài khoản (users.translator_on). Tắt công tắc tổng thì không có lượt gọi AI nào từ tính năng này.
// Nội dung tin chỉ là dữ liệu để dịch; không ghi nội dung tin ra log.
import { z } from 'zod';
import { getSetting, one, query } from '../../db/index.js';
import { loadLarkForward } from '../../inbox/lark-forward/settings.js';
import { logger } from '../../worker/log.js';
import { monthCostVnd } from '../../worker/repo.js';
import { classifyText } from './lang-filter.js';
import { sameText, translateInbound, translateOutbound, type InboundTranslation, type OutboundTranslation, type TranslateOpts } from './translate.js';
import { cleanTone, TONE_MAX, type TranslateQuality } from './types.js';

export const TRANSLATOR_KEY = 'translator';

export const MODEL_MODES = ['fast', 'high', 'custom'] as const;
export const translatorSchema = z
  .object({
    /** Công tắc tổng: tắt thì nút Translate không hiện với ai và không có lượt dịch nào */
    enabled: z.boolean().default(false),
    /** fast = mô hình nền (rẻ), high = mô hình dịch chất lượng cao (settings.translate_model), custom = `model` */
    model_mode: z.enum(MODEL_MODES).default('fast'),
    model: z.string().trim().max(120).default(''),
    tone: z.string().max(TONE_MAX, `Giọng văn tối đa ${TONE_MAX} ký tự`).default('').transform(cleanTone),
    /** Bot trả lời theo ngôn ngữ của khách (mặc định tắt, độc lập với công tắc tổng) */
    bot_reply_in_customer_language: z.boolean().default(false),
  })
  .refine((v) => v.model_mode !== 'custom' || v.model !== '', { message: 'Chọn một mô hình trong danh sách', path: ['model'] });
export type TranslatorConfig = z.infer<typeof translatorSchema>;
export const DEFAULT_TRANSLATOR: TranslatorConfig = { enabled: false, model_mode: 'fast', model: '', tone: '', bot_reply_in_customer_language: false };

/** Đọc cài đặt; hỏng hoặc thiếu thì coi như tắt */
export async function loadTranslatorConfig(): Promise<TranslatorConfig> {
  const r = translatorSchema.safeParse(await getSetting<unknown>(TRANSLATOR_KEY, null));
  return r.success ? r.data : DEFAULT_TRANSLATOR;
}

/** Tùy chọn dịch: gian có cài đặt dịch riêng (Chuyển tin về Lark đang bật) thì theo gian, còn lại theo cài đặt chung */
export interface PageTranslateSettings { enabled: boolean; translate_quality: TranslateQuality; tone: string }
export function translateOptsFor(cfg: TranslatorConfig, page: PageTranslateSettings | null): TranslateOpts {
  if (page?.enabled) return { quality: page.translate_quality, tone: page.tone, anyLang: true };
  if (cfg.model_mode === 'custom') return { model: cfg.model, tone: cfg.tone, anyLang: true };
  return { quality: cfg.model_mode === 'high' ? 'high' : 'fast', tone: cfg.tone, anyLang: true };
}

async function pageSettings(pageId: number): Promise<PageTranslateSettings | null> {
  const v = await loadLarkForward(pageId);
  return v.enabled ? { enabled: true, translate_quality: v.translate_quality, tone: v.tone } : null;
}

export async function userTranslatorOn(userId: number): Promise<boolean> {
  return (await one<{ on: boolean }>('SELECT translator_on AS on FROM users WHERE id=$1', [userId]))?.on === true;
}

/** Trạng thái cho giao diện: công tắc tổng và lựa chọn của chính người dùng */
export async function translatorState(userId: number): Promise<{ enabled: boolean; on: boolean }> {
  const cfg = await loadTranslatorConfig();
  return { enabled: cfg.enabled, on: cfg.enabled && (await userTranslatorOn(userId)) };
}

/** Công tắc tổng bật và người này đang bật Translate */
export async function translatorActiveFor(userId: number): Promise<TranslatorConfig | null> {
  const cfg = await loadTranslatorConfig();
  return cfg.enabled && (await userTranslatorOn(userId)) ? cfg : null;
}

// ---- Tin khách → tiếng Việt ----

/** Dòng chữ botHub tự thêm khi tin không có chữ của khách */
const PLACEHOLDER_RE = /^\[(?:Tin nhắn thoại|Video|Tệp(?:: .*)?)\]$/;
const INBOUND_WINDOW = 20;
const CLAIM_TTL_MS = 120_000;
const CONCURRENCY = 4;
const MAX_CHARS = 1500;

export interface TranslatorDeps {
  inbound: (text: string, opts: TranslateOpts) => Promise<InboundTranslation>;
  outbound: (text: string, customerTexts: string[], opts: TranslateOpts) => Promise<OutboundTranslation>;
  overBudget: () => Promise<boolean>;
}
export const defaultTranslatorDeps: TranslatorDeps = {
  inbound: (text, opts) => translateInbound(text, undefined, opts),
  outbound: (text, customerTexts, opts) => translateOutbound(text, customerTexts, 'en', undefined, opts),
  overBudget: async () => (await monthCostVnd()) >= Number(await getSetting('ai_budget_vnd', 300000)),
};

interface Row { id: number; text: string | null; meta: Record<string, unknown> | null }

/** Tin chữ của khách có đáng dịch không: có chữ thật, không phải thẻ sản phẩm/đơn/nhãn dán */
const isPlainText = (r: Row): boolean => !!r.text && !PLACEHOLDER_RE.test(r.text.trim()) && !(r.meta && 'message_type' in r.meta);

async function mapLimited<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  }));
  return out;
}

export interface InboundResult { items: { id: number; vi_translation: string }[]; skipped?: 'off' | 'budget' }

/**
 * Người đang bật Translate mở hội thoại (hoặc có tin mới khi đang mở): dịch các tin chữ của khách trong 20 tin gần nhất chưa có bản dịch,
 * lưu vào meta.vi_translation để mọi người dùng chung. Mỗi tin chỉ một người dịch (giữ chỗ trong meta.vi_claim); dịch lỗi thì giữ chỗ
 * 2 phút rồi mới thử lại; AI báo tin là tiếng Việt thì đánh dấu meta.vi_checked để không hỏi lại.
 */
export async function translateRecentInbound(conversationId: number, userId: number, pageId: number, deps: TranslatorDeps = defaultTranslatorDeps): Promise<InboundResult> {
  const cfg = await translatorActiveFor(userId);
  if (!cfg) return { items: [], skipped: 'off' };
  const recent = await query<Row>(
    `SELECT id::int AS id, text, meta FROM messages WHERE conversation_id=$1 AND sender='customer' AND COALESCE(text,'') <> ''
     ORDER BY at DESC, id DESC LIMIT ${INBOUND_WINDOW}`,
    [conversationId],
  );
  const todo = recent.filter((r) => isPlainText(r) && !(r.meta && ('vi_translation' in r.meta || 'vi_checked' in r.meta)) && classifyText(r.text!).kind === 'foreign');
  if (!todo.length) return { items: [] };
  if (await deps.overBudget()) return { items: [], skipped: 'budget' };
  const claimed = await query<{ id: number }>(
    `UPDATE messages SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('vi_claim', (extract(epoch from now()) * 1000)::bigint)
     WHERE id = ANY($1::bigint[]) AND NOT (COALESCE(meta, '{}'::jsonb) ? 'vi_translation') AND NOT (COALESCE(meta, '{}'::jsonb) ? 'vi_checked')
       AND (NOT (COALESCE(meta, '{}'::jsonb) ? 'vi_claim') OR (meta->>'vi_claim')::bigint < (extract(epoch from now()) * 1000)::bigint - $2)
     RETURNING id::int AS id`,
    [todo.map((r) => r.id), CLAIM_TTL_MS],
  );
  const mine = new Set(claimed.map((r) => r.id));
  const opts = translateOptsFor(cfg, await pageSettings(pageId));
  const items: InboundResult['items'] = [];
  await mapLimited(todo.filter((r) => mine.has(r.id)), CONCURRENCY, async (r) => {
    try {
      const t = await deps.inbound(r.text!.slice(0, MAX_CHARS), opts);
      if (t.vietnamese) {
        await query("UPDATE messages SET meta = (COALESCE(meta, '{}'::jsonb) - 'vi_claim') || jsonb_build_object('vi_translation', $2::text, 'vi_lang', $3::text) WHERE id=$1", [r.id, t.vietnamese, t.lang]);
        items.push({ id: r.id, vi_translation: t.vietnamese });
      } else {
        await query("UPDATE messages SET meta = (COALESCE(meta, '{}'::jsonb) - 'vi_claim') || jsonb_build_object('vi_checked', true) WHERE id=$1", [r.id]);
      }
    } catch (e) {
      // Giữ chỗ (vi_claim) làm thời gian chờ trước khi thử lại
      logger.warn({ err: (e as Error).name, conversation: conversationId }, 'Translate: chưa dịch được tin khách');
    }
  });
  return { items };
}

// ---- Câu nhân viên gõ → ngôn ngữ của khách ----

export type TranslatorOutResult =
  /** Không dịch: gửi đúng chữ đã gõ */
  | { applies: false }
  /** Đã quyết định theo ngôn ngữ khách. translated = false: khách viết tiếng Việt, gửi nguyên văn */
  | { applies: true; translated: boolean; text: string; original: string };

export interface TranslatorOutInput {
  conversationId: number;
  pageId: number;
  userId: number;
  text: string;
  /** Mẫu trả lời nhanh (chèn nguyên hoặc sửa mà nội dung trùng mẫu): không dịch */
  isTemplate?: boolean;
}

/** Các tin chữ gần nhất của khách (cũ → mới) để đoán ngôn ngữ */
async function recentCustomerTexts(conversationId: number, limit = 8): Promise<string[]> {
  const rows = await query<Row>(
    `SELECT id::int AS id, text, meta FROM messages WHERE conversation_id=$1 AND sender='customer' AND COALESCE(text,'') <> '' ORDER BY at DESC, id DESC LIMIT ${limit}`,
    [conversationId],
  );
  return rows.filter(isPlainText).map((r) => r.text!.slice(0, 500)).reverse();
}

/**
 * Quyết định và dịch câu nhân viên gõ. Chỉ dịch khi: công tắc tổng bật, người gửi bật Translate, câu gõ là tiếng Việt, và tin chữ gần nhất
 * của khách (đoán trên máy) là ngôn ngữ khác tiếng Việt. Ném lỗi khi cần dịch mà AI hỏng: bên gọi không gửi gì, giữ chữ trong ô soạn.
 */
export async function translateOutgoingForStaff(i: TranslatorOutInput, deps: TranslatorDeps = defaultTranslatorDeps): Promise<TranslatorOutResult> {
  if (i.isTemplate || !i.text.trim()) return { applies: false };
  const cfg = await translatorActiveFor(i.userId);
  if (!cfg) return { applies: false };
  if (classifyText(i.text).kind !== 'vi') return { applies: false };
  const texts = await recentCustomerTexts(i.conversationId);
  // Ngôn ngữ khách: tin chữ gần nhất đoán được trên máy (bỏ tin quá ngắn, số, emoji)
  let customerLang: 'vi' | 'foreign' | null = null;
  for (const t of [...texts].reverse()) {
    const k = classifyText(t).kind;
    if (k !== 'skip') {
      customerLang = k;
      break;
    }
  }
  if (customerLang !== 'foreign') return { applies: false };
  if (await deps.overBudget()) throw new Error('Đã hết hạn mức tiền AI của tháng');
  const opts = translateOptsFor(cfg, await pageSettings(i.pageId));
  const out = await deps.outbound(i.text, texts.filter((t) => classifyText(t).kind === 'foreign').slice(-5), opts);
  if (out.lang === 'vi') return { applies: true, translated: false, text: i.text, original: i.text };
  // Bản dịch trùng câu gốc tiếng Việt là dịch hỏng, không gửi
  if (sameText(out.text, i.text)) throw new Error('AI không dịch được, trả lại câu gốc');
  return { applies: true, translated: true, text: out.text, original: i.text };
}

// ---- Nháp của bot bằng tiếng nước ngoài → tiếng Việt cho người duyệt ----

/** Bản dịch tiếng Việt của nháp bot (lưu ở turns.draft_vi, dịch một lần). null = nháp là tiếng Việt hoặc không cần dịch. */
export async function translateDraftFor(turnId: number, userId: number, pageId: number, deps: TranslatorDeps = defaultTranslatorDeps): Promise<string | null> {
  const cfg = await translatorActiveFor(userId);
  if (!cfg) return null;
  const turn = await one<{ draft_text: string | null; draft_vi: string | null }>('SELECT draft_text, draft_vi FROM turns WHERE id=$1', [turnId]);
  if (!turn?.draft_text) return null;
  if (turn.draft_vi !== null) return turn.draft_vi || null;
  if (classifyText(turn.draft_text).kind !== 'foreign') return null;
  if (await deps.overBudget()) return null;
  const t = await deps.inbound(turn.draft_text.slice(0, MAX_CHARS), translateOptsFor(cfg, await pageSettings(pageId)));
  // '' = đã kiểm, không cần dịch: lần sau khỏi gọi AI
  await query('UPDATE turns SET draft_vi=$2 WHERE id=$1 AND draft_text=$3', [turnId, t.vietnamese ?? '', turn.draft_text]);
  return t.vietnamese;
}
