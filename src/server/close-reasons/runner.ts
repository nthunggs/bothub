// AI chấm "lý do không chốt" cho hội thoại đến từ quảng cáo mà chưa ra đơn. Mỗi ngày một lượt lúc hết ca (worker gọi), hoặc khi Quản trị bấm "Chấm ngay".
// - Chọn hội thoại: có lần bấm quảng cáo trong 3 ngày gần nhất, chưa có đơn Sapo không huỷ sau lần bấm đó, và chưa chấm (hoặc AI đã chấm nhưng khách nhắn thêm sau đó).
//   Lý do do nhân viên chọn không bao giờ bị AI ghi đè.
// - Gửi cho AI: tối đa 30 tin gần nhất, mỗi tin cắt 300 ký tự, số điện thoại đã che, không kèm tên khách. Model nhỏ, một hội thoại một lần gọi.
// - Hội thoại về sau có đơn thì lý do cũ bị xoá. Nhật ký chỉ có số đếm, không có nội dung hội thoại.
import { z } from 'zod';
import { query, setSetting } from '../../db/index.js';
import { CLOSE_REASON_KEYS, FALLBACK_REASON_KEY, loadCloseReasonSettings, type CloseReason } from '../../lib/ads/close-reasons.js';
import type { RouterResult } from '../../lib/ai-providers/router.js';
import type { GenerateInput, OutputSchema } from '../../lib/ai-providers/types.js';

export const REASON_LOOKBACK_DAYS = 3;
export const REASON_MAX_MESSAGES = 30;
export const REASON_MAX_CHARS = 300;
export const REASON_CONCURRENCY = 3;
/** Lỗi liên tiếp chừng này lần (AI hỏng, hết hạn mức) thì dừng lượt, hôm sau chấm tiếp */
export const REASON_MAX_CONSECUTIVE_ERRORS = 5;
export const LAST_RUN_KEY = 'close_reason_last_run';

export interface ReasonReply {
  reason: string;
  note: string;
}
const ReplySchema = z.object({ reason: z.string().min(1).max(40), note: z.string().max(400) });

export const reasonOutput = (keys: string[]): OutputSchema<ReasonReply> => ({
  name: 'close_reason',
  json: { type: 'object', additionalProperties: false, required: ['reason', 'note'], properties: { reason: { type: 'string', enum: keys }, note: { type: 'string' } } },
  parse: (v) => ReplySchema.parse(v),
});

export function reasonSystem(reasons: CloseReason[]): string {
  return [
    'Bạn phân tích một hội thoại bán hàng qua tin nhắn. Khách đến từ quảng cáo nhưng chưa đặt đơn. Hãy chọn MỘT lý do chính khiến khách chưa mua.',
    'Chỉ dựa vào nội dung hội thoại. Không đoán thêm điều không có trong tin nhắn. Nếu khách chưa hề được trả lời hoặc được trả lời rất muộn, ưu tiên lý do về việc trả lời chậm.',
    'Danh sách lý do (mã: ý nghĩa):',
    ...reasons.map((r) => `- ${r.key}: ${r.label}`),
    'Trả về JSON gồm: reason (đúng một mã trong danh sách) và note (một câu tiếng Việt dưới 120 ký tự nêu căn cứ; không ghi tên người, số điện thoại, địa chỉ).',
  ].join('\n');
}

const PHONE_RE = /(?<![0-9])(?:\+?84|0)[0-9 .-]{8,12}(?![0-9])/g;
const WHO: Record<string, string> = { customer: 'Khách', staff: 'Nhân viên', bot: 'Bot' };

export interface TranscriptMsg {
  sender: string;
  text: string;
}

/** Bản ghi hội thoại gửi cho AI: che số điện thoại, cắt từng tin; tin không có chữ (ảnh, nhãn dán) ghi là "[tệp đính kèm]". */
export function transcript(msgs: TranscriptMsg[], adTitle: string | null): string {
  const lines = msgs.slice(-REASON_MAX_MESSAGES).map((m) => {
    const t = m.text.replace(PHONE_RE, '[số điện thoại]').replace(/\s+/g, ' ').trim().slice(0, REASON_MAX_CHARS);
    return `${WHO[m.sender] ?? 'Khác'}: ${t || '[tệp đính kèm]'}`;
  });
  return `${adTitle ? `Quảng cáo khách đã bấm: ${adTitle.slice(0, 200)}\n` : ''}Hội thoại:\n${lines.join('\n')}`;
}

export interface Candidate {
  conversation_id: number;
  ad_id: string;
  ad_title: string | null;
}

export async function pickCandidates(limit: number): Promise<Candidate[]> {
  const rows = await query<Candidate>(
    `WITH last_touch AS (
       SELECT DISTINCT ON (t.conversation_id) t.conversation_id, t.ad_id, t.at
       FROM conversation_ad_touches t WHERE t.kind = 'ad' AND t.at >= now() - make_interval(days => $2::int)
       ORDER BY t.conversation_id, t.at DESC)
     SELECT lt.conversation_id::int AS conversation_id, lt.ad_id, COALESCE(c.source_ref->>'title', c.meta->>'ad_title') AS ad_title
     FROM last_touch lt JOIN conversations c ON c.id = lt.conversation_id
     LEFT JOIN conversation_close_reasons r ON r.conversation_id = lt.conversation_id
     WHERE c.source = 'inbox'
       AND (r.conversation_id IS NULL OR (r.decided_by = 'ai' AND c.last_customer_at > r.decided_at))
       AND NOT EXISTS (SELECT 1 FROM conversation_sapo_orders so WHERE so.conversation_id = lt.conversation_id AND NOT so.cancelled AND so.created_on >= lt.at)
       AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = lt.conversation_id AND m.sender = 'customer')
     ORDER BY lt.at DESC LIMIT $1`,
    [limit, REASON_LOOKBACK_DAYS],
  );
  return rows;
}

/** Hội thoại đã ra đơn sau lần bấm quảng cáo gần nhất thì không còn là "không chốt": bỏ lý do cũ. Trả số dòng đã bỏ. */
export async function dropReasonsOfWon(): Promise<number> {
  const rows = await query(
    `DELETE FROM conversation_close_reasons r USING conversation_sapo_orders so
     WHERE so.conversation_id = r.conversation_id AND NOT so.cancelled
       AND so.created_on >= (SELECT max(t.at) FROM conversation_ad_touches t WHERE t.conversation_id = r.conversation_id AND t.kind = 'ad')
     RETURNING r.conversation_id`,
  );
  return new Set(rows.map((r) => String(r.conversation_id))).size;
}

export type ReasonAi = (input: GenerateInput<ReasonReply>) => Promise<RouterResult<ReasonReply>>;

export interface ReasonDeps {
  runAi: ReasonAi;
  recordUsage: (providerId: number, usage: { input: number; output: number; cacheRead: number }, costVnd: number) => Promise<void>;
  now: () => number;
  log: (msg: string, meta?: Record<string, unknown>) => void;
}

export interface ReasonRunResult {
  candidates: number;
  scored: number;
  failed: number;
  dropped: number;
  costVnd: number;
}

async function scoreOne(c: Candidate, reasons: CloseReason[], deps: ReasonDeps): Promise<number> {
  const msgs = await query<TranscriptMsg>(
    'SELECT sender, text FROM (SELECT sender, text, at, id FROM messages WHERE conversation_id=$1 ORDER BY at DESC, id DESC LIMIT $2) x ORDER BY at, id',
    [c.conversation_id, REASON_MAX_MESSAGES],
  );
  const keys = reasons.map((r) => r.key);
  const res = await deps.runAi({
    system: reasonSystem(reasons), cachedSystem: true, messages: [{ role: 'user', content: transcript(msgs, c.ad_title) }],
    tools: [], toolHandler: async () => null, maxToolRounds: 0, schema: reasonOutput(keys),
  });
  await deps.recordUsage(res.provider.id, res.usage, res.costVnd).catch(() => undefined);
  const key = keys.includes(res.reply.reason) ? res.reply.reason : keys.includes(FALLBACK_REASON_KEY) ? FALLBACK_REASON_KEY : keys[keys.length - 1]!;
  const note = res.reply.note.replace(PHONE_RE, '[số điện thoại]').replace(/\s+/g, ' ').trim().slice(0, 200) || null;
  // Nhân viên vừa chọn lý do trong lúc AI đang chấm thì giữ lựa chọn của nhân viên
  await query(
    `INSERT INTO conversation_close_reasons (conversation_id, ad_id, reason_key, note, decided_by, decided_at) VALUES ($1,$2,$3,$4,'ai',now())
     ON CONFLICT (conversation_id) DO UPDATE SET ad_id=EXCLUDED.ad_id, reason_key=EXCLUDED.reason_key, note=EXCLUDED.note, decided_at=now()
     WHERE conversation_close_reasons.decided_by = 'ai'`,
    [c.conversation_id, c.ad_id, key, note],
  );
  return res.costVnd;
}

/** `limit`: chấm ít hơn trần trong Cài đặt (dùng khi chạy thử để đo chi phí). */
export async function runCloseReasons(deps: ReasonDeps, limit?: number): Promise<ReasonRunResult> {
  const settings = await loadCloseReasonSettings();
  const dropped = await dropReasonsOfWon();
  const list = await pickCandidates(Math.min(settings.maxPerRun, limit ?? settings.maxPerRun));
  let scored = 0;
  let failed = 0;
  let consecutive = 0;
  let costVnd = 0;
  let stop = false;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (!stop && next < list.length) {
      const c = list[next++]!;
      try {
        costVnd += await scoreOne(c, settings.reasons, deps);
        scored++;
        consecutive = 0;
      } catch (e) {
        failed++;
        // Chỉ ghi tên lỗi: thông điệp có thể chứa nội dung hội thoại
        deps.log('chấm lý do một hội thoại lỗi', { err: (e as Error).name });
        if (++consecutive >= REASON_MAX_CONSECUTIVE_ERRORS) stop = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(REASON_CONCURRENCY, list.length) }, worker));
  const result: ReasonRunResult = { candidates: list.length, scored, failed, dropped, costVnd: Math.round(costVnd) };
  await setSetting(LAST_RUN_KEY, { at: new Date(deps.now()).toISOString(), ...result, stopped_early: stop });
  deps.log('chấm lý do không chốt xong', { ...result });
  return result;
}

const VN_OFFSET_MS = 7 * 3_600_000;
export const vnDay = (ms: number): string => new Date(ms + VN_OFFSET_MS).toISOString().slice(0, 10);
export const vnHour = (ms: number): number => new Date(ms + VN_OFFSET_MS).getUTCHours();

/** Đến giờ chạy lượt hằng ngày chưa: đang bật, đã qua giờ hết ca, và hôm nay chưa chạy. */
export function dueToday(nowMs: number, s: { enabled: boolean; runHour: number }, lastRunDay: string): boolean {
  return s.enabled && vnHour(nowMs) >= s.runHour && lastRunDay !== vnDay(nowMs);
}

export { CLOSE_REASON_KEYS };
