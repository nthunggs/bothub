// Chấm điểm CS tự động mỗi đêm: chấm chất lượng các hội thoại nhân viên trả lời trong ngày, lưu từng hội thoại (cs_auto_scores)
// để điểm tuần, tháng lấy từ các ngày đã chấm mà không chấm lại. Chỉ chấm nội bộ, không gửi gì cho khách.
// Hội thoại đủ điều kiện = nhân viên gửi từ botHub ít nhất 2 tin trong ngày (tin lịch sử kéo về và tin tự động không tính).
import { z } from 'zod';
import { getSetting, one, query, setSetting } from '../../db/index.js';
import type { GenerateInput } from '../../lib/ai-providers/types.js';
import type { RouterResult } from '../../lib/ai-providers/router.js';
import { AUTO_HINT_COLS } from '../pk-statistics/queries.js';
import { markAuto } from '../pk-statistics/metrics.js';
import { DAY_MS } from '../pk-statistics/time.js';
import { describeFailure, MISSING_IN_REPLY, summarizeFailures, type AiFailure } from './ai-error.js';
import { BOT_LABEL, PLATFORM_LABEL } from './config.js';
import { maskForAi, transcript, type CsMsg } from './metrics.js';
import { PyRandom } from './py-shuffle.js';
import {
  QUALITY_BATCH_OUTPUT, QUALITY_BATCH_SYSTEM, QUALITY_OUTPUT, QUALITY_SYSTEM, qualityBatchUserPrompt, qualityUserPrompt, scoreSample,
  type QualityBatchReply, type QualityReply, type SampleScore,
} from './quality.js';
import { MAX_RESUMES, NOT_IMPORTED, RETRY_CALL_CAP, RETRY_WAITS_MS } from './runner.js';

export const AUTO_SETTING_KEY = 'cs_auto_scoring';
/** Giờ chạy mỗi đêm, giờ Việt Nam */
export const AUTO_HOUR_VN = 23;
export const BATCH_MAX_CONVS = 10;
/** Tổng số ký tự hội thoại trong một lượt gọi gộp (thang chấm gửi một lần, hội thoại dài thì chia lượt) */
export const BATCH_MAX_CHARS = 14_000;
const AI_PARALLEL = 3;
const KEEP_DAYS = 180;
/** Cầu dao: trong BREAKER_WINDOW lượt gọi AI đầu, lỗi từ BREAKER_RATE trở lên thì dừng đêm đó (cổng AI đang lỗi). */
export const BREAKER_WINDOW = 10;
export const BREAKER_RATE = 0.6;
/** Chuỗi lỗi liên tiếp ở bất kỳ lúc nào cũng dừng (cổng AI sập giữa đêm) */
export const BREAKER_STREAK = 10;
/** Lượt đêm dừng giữa chừng được chạy tiếp ở lần khởi động sau hoặc đêm sau trong chừng này ngày */
export const RESUME_DAYS = 3;

export const autoSettingsSchema = z.object({
  enabled: z.boolean(),
  /** all = chấm toàn bộ hội thoại đủ điều kiện, gộp nhiều hội thoại một lượt gọi AI; sample = chỉ chọn mẫu mỗi người */
  mode: z.enum(['all', 'sample']),
  per_staff_day: z.number().int().min(1).max(50),
  max_per_night: z.number().int().min(10).max(5000),
});
export type AutoSettings = z.infer<typeof autoSettingsSchema>;
export const AUTO_DEFAULTS: AutoSettings = { enabled: true, mode: 'all', per_staff_day: 3, max_per_night: 800 };

export async function loadAutoSettings(): Promise<AutoSettings> {
  const raw = await getSetting<unknown>(AUTO_SETTING_KEY, {});
  const p = autoSettingsSchema.safeParse({ ...AUTO_DEFAULTS, ...(raw as object) });
  return p.success ? p.data : AUTO_DEFAULTS;
}
export const saveAutoSettings = (s: AutoSettings): Promise<void> => setSetting(AUTO_SETTING_KEY, s);

const pad = (n: number): string => String(n).padStart(2, '0');
/** Ngày theo giờ Việt Nam (YYYY-MM-DD) và giờ trong ngày của một mốc UTC ms */
export function vnDay(ms: number): { day: string; hour: number } {
  const d = new Date(ms + 7 * 3_600_000);
  return { day: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, hour: d.getUTCHours() };
}

export interface Candidate {
  conv: string;
  staff: number;
  page: number;
  msgs: CsMsg[];
  /** Đã có điểm trong cs_auto_scores (chỉ có khi nạp với includeDone) */
  done?: boolean;
}

/** Chọn hội thoại sẽ chấm: chế độ mẫu lấy tối đa N hội thoại mỗi người (cố định theo ngày và người); rồi cắt theo giới hạn đêm. */
export function planNight(cands: Candidate[], s: AutoSettings, day: string): { planned: Candidate[]; capped: boolean } {
  let list = cands;
  if (s.mode === 'sample') {
    const by = new Map<number, Candidate[]>();
    for (const c of cands) by.set(c.staff, [...(by.get(c.staff) ?? []), c]);
    list = [...by].sort((a, b) => a[0] - b[0]).flatMap(([staff, cs]) => {
      const ordered = [...cs].sort((a, b) => Number(a.conv) - Number(b.conv));
      new PyRandom(`${day}${staff}`).shuffle(ordered);
      return ordered.slice(0, s.per_staff_day);
    });
  }
  const capped = list.length > s.max_per_night;
  return { planned: capped ? list.slice(0, s.max_per_night) : list, capped };
}

interface Item { cand: Candidate; id: string; text: string }

/** Chế độ gộp: gom hội thoại thành lượt gọi tối đa BATCH_MAX_CONVS hội thoại và BATCH_MAX_CHARS ký tự; chế độ mẫu: mỗi hội thoại một lượt. */
export function makeBatches(items: Item[], mode: AutoSettings['mode']): Item[][] {
  if (mode === 'sample') return items.map((i) => [i]);
  const out: Item[][] = [];
  let cur: Item[] = [];
  let chars = 0;
  for (const it of items) {
    if (cur.length && (cur.length >= BATCH_MAX_CONVS || chars + it.text.length > BATCH_MAX_CHARS)) {
      out.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(it);
    chars += it.text.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

export type AutoAi = <T>(input: GenerateInput<T>) => Promise<RouterResult<T>>;
export interface AutoDeps {
  runAi: AutoAi;
  /** Chờ giữa các vòng chấm lại (test truyền bản không chờ) */
  sleep?: (ms: number) => Promise<void>;
  /** Tiền AI đã dùng trong tháng và hạn mức tháng (Cài đặt bot); đủ hạn mức thì dừng, không gọi thêm */
  monthCostVnd: () => Promise<number>;
  budgetVnd: () => Promise<number>;
  log: (msg: string, meta?: Record<string, unknown>) => void;
}

interface LoadedMsg { conv: number; page: number; src: 'inbox' | 'comment'; shop: string; platform: string; sender: 'customer' | 'bot' | 'staff'; staff: number | null; text: string; at: number; type: string | null; flagged: boolean; tool: boolean }

/**
 * Hội thoại nhân viên đã trả lời trong ngày (giờ Việt Nam); tin có đủ cả hai bên để AI đọc.
 * Mặc định chỉ lấy hội thoại chưa chấm; includeDone lấy cả đã chấm (đánh dấu done) để lập kế hoạch cả đêm ổn định khi chạy tiếp.
 */
export async function loadCandidates(day: string, includeDone = false): Promise<Candidate[]> {
  const from = Date.parse(`${day}T00:00:00+07:00`);
  const rows = await query<LoadedMsg>(
    `SELECT m.conversation_id AS conv, c.page_id AS page, c.source AS src, p.name AS shop, p.platform, m.sender, m.staff_user_id AS staff, m.text,
            (extract(epoch from m.at) * 1000)::bigint AS at, m.meta->>'message_type' AS type, ${AUTO_HINT_COLS}
     FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id
     WHERE m.conversation_id IN (
             SELECT x.conversation_id FROM messages x
             WHERE x.at >= $1 AND x.at < $2 AND x.sender = 'staff' AND x.staff_user_id IS NOT NULL AND COALESCE(x.send_status, 'sent') <> 'failed'
               AND (x.meta->>'backfill') IS DISTINCT FROM 'true' AND x.created_at - x.at <= interval '1 day'
             GROUP BY x.conversation_id, x.staff_user_id HAVING count(*) >= 2)
       AND m.at >= $1 AND m.at < $2 AND (m.sender = 'customer' OR COALESCE(m.send_status, 'sent') <> 'failed') AND ${NOT_IMPORTED}
     ORDER BY m.conversation_id, m.at, m.id`,
    [new Date(from), new Date(from + DAY_MS)],
  );
  const kept = markAuto(rows.map((r) => ({ ...r, conv: Number(r.conv), page: Number(r.page), at: Number(r.at), staff: r.staff === null ? null : Number(r.staff), auto: false }))).filter((r) => !r.auto);
  const byConv = new Map<number, typeof kept>();
  for (const r of kept) byConv.set(r.conv, [...(byConv.get(r.conv) ?? []), r]);
  const done = new Set((await query<{ c: string; s: string }>('SELECT conversation_id::text AS c, staff_user_id::text AS s FROM cs_auto_scores WHERE day = $1', [day])).map((r) => `${r.c}:${r.s}`));
  const out: Candidate[] = [];
  for (const [conv, ms] of byConv) {
    const msgs: CsMsg[] = ms.map((r) => ({
      conversation: String(conv), shop: r.shop, platform: r.platform, src: r.src, sender: r.sender, at: r.at, text: r.text,
      who: r.sender === 'customer' ? '' : r.sender === 'bot' ? BOT_LABEL : r.staff === null ? PLATFORM_LABEL : String(r.staff),
    }));
    const counts = new Map<number, number>();
    for (const r of ms) if (r.sender === 'staff' && r.staff !== null) counts.set(r.staff, (counts.get(r.staff) ?? 0) + 1);
    for (const [staff, n] of counts) {
      if (n < 2) continue;
      const isDone = done.has(`${conv}:${staff}`);
      if (!isDone || includeDone) out.push({ conv: String(conv), staff, page: ms[0]!.page, msgs, ...(includeDone ? { done: isDone } : {}) });
    }
  }
  return out.sort((a, b) => Number(a.conv) - Number(b.conv) || a.staff - b.staff);
}

const speakerOf = (m: CsMsg): string => (m.sender === 'customer' ? 'Khách' : m.sender === 'bot' ? 'Bot' : 'Nhân viên');
const textOf = (c: Candidate): string => transcript(c.msgs, 'Hội thoại', { masker: maskForAi, speaker: speakerOf });

export type StopReason = 'het_han_muc' | 'gioi_han_dem' | 'ai_loi' | 'cong_ai_loi' | 'thieu_mau';

export interface NightResult {
  eligible: number;
  planned: number;
  scored: number;
  aiCalls: number;
  aiErrors: number;
  tokensIn: number;
  tokensOut: number;
  costVnd: number;
  /** Hội thoại định chấm mà phiên này chưa chấm được */
  unscored: number;
  stopReason: StopReason | null;
}

interface ScoreOut {
  scored: number;
  aiCalls: number;
  aiErrors: number;
  tokensIn: number;
  tokensOut: number;
  costVnd: number;
  stop: 'het_han_muc' | 'cong_ai_loi' | null;
  /** Lỗi còn lại của các hội thoại chưa chấm được */
  failures: AiFailure[];
  unscored: number;
}

/**
 * Chấm các hội thoại đã chọn; ghi từng kết quả ngay khi có để dừng giữa chừng vẫn giữ phần đã chấm.
 * Lượt gọi lỗi được chấm lại ở cuối (tối đa 2 vòng thêm, có chờ, có trần số lần). Cầu dao: 10 lượt gọi đầu lỗi từ 60% thì dừng cả đêm.
 * onProgress gọi sau mỗi lượt gọi để ghi tiến độ (chạy tiếp sau khi khởi động lại không mất số đếm).
 */
export async function scoreCandidates(planned: Candidate[], day: string, mode: AutoSettings['mode'], deps: AutoDeps, onProgress?: (r: ScoreOut) => Promise<void>): Promise<ScoreOut> {
  const items: Item[] = planned.map((cand, i) => ({ cand, id: String(i + 1), text: textOf(cand) }));
  const r: ScoreOut = { scored: 0, aiCalls: 0, aiErrors: 0, tokensIn: 0, tokensOut: 0, costVnd: 0, stop: null, failures: [], unscored: 0 };
  const saved = new Set<string>();
  const failOf = new Map<string, AiFailure>();
  const outcomes: boolean[] = [];
  let streak = 0;
  const note = (ok: boolean): void => {
    outcomes.push(ok);
    streak = ok ? 0 : streak + 1;
    if (r.stop) return;
    const trip = outcomes.length === BREAKER_WINDOW && outcomes.filter((x) => !x).length / BREAKER_WINDOW >= BREAKER_RATE;
    if (trip || streak >= BREAKER_STREAK) r.stop = 'cong_ai_loi';
  };
  const save = async (it: Item, reply: QualityReply, share: number): Promise<void> => {
    const result: SampleScore = scoreSample(reply, it.text);
    await query(
      `INSERT INTO cs_auto_scores (conversation_id, staff_user_id, day, page_id, score, result, cost_vnd) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (conversation_id, staff_user_id, day) DO NOTHING`,
      [it.cand.conv, it.cand.staff, day, it.cand.page, result.score, JSON.stringify(result), share],
    );
    saved.add(it.id);
    failOf.delete(it.id);
    r.scored++;
  };
  const doBatch = async (batch: Item[]): Promise<void> => {
    if (r.stop) return;
    if ((await deps.monthCostVnd()) >= (await deps.budgetVnd())) {
      r.stop = 'het_han_muc';
      return;
    }
    r.aiCalls++;
    try {
      if (mode === 'sample') {
        const res = await deps.runAi<QualityReply>({
          system: QUALITY_SYSTEM, cachedSystem: true, messages: [{ role: 'user', content: qualityUserPrompt(batch[0]!.text) }],
          tools: [], toolHandler: async () => null, maxToolRounds: 0, schema: QUALITY_OUTPUT,
        });
        r.tokensIn += res.usage.input + res.usage.cacheRead;
        r.tokensOut += res.usage.output;
        r.costVnd += res.costVnd;
        await save(batch[0]!, res.reply, res.costVnd);
        note(true);
        return;
      }
      const res = await deps.runAi<QualityBatchReply>({
        system: QUALITY_BATCH_SYSTEM, cachedSystem: true, messages: [{ role: 'user', content: qualityBatchUserPrompt(batch.map((b) => ({ id: b.id, text: b.text }))) }],
        tools: [], toolHandler: async () => null, maxToolRounds: 0, schema: QUALITY_BATCH_OUTPUT, maxTokens: Math.min(16_000, 2000 * batch.length),
      });
      r.tokensIn += res.usage.input + res.usage.cacheRead;
      r.tokensOut += res.usage.output;
      r.costVnd += res.costVnd;
      const byId = new Map(res.reply.results.map((x) => [x.id, x]));
      for (const it of batch) {
        const reply = byId.get(it.id);
        if (reply) await save(it, reply, res.costVnd / batch.length);
        else {
          r.aiErrors++;
          failOf.set(it.id, MISSING_IN_REPLY);
        }
      }
      note(true);
    } catch (e) {
      r.aiErrors++;
      const f = describeFailure(e);
      for (const it of batch) failOf.set(it.id, f);
      note(false);
      // Không ghi nội dung hội thoại: chỉ lý do, tên nhà cung cấp và câu lỗi của cổng AI (cắt 200 ký tự)
      deps.log('chấm tự động một lượt gọi AI lỗi', { day, ly_do: f.code, chi_tiet: f.detail });
    }
    await onProgress?.(r);
  };
  const runPass = async (batches: Item[][]): Promise<void> => {
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < batches.length && !r.stop) await doBatch(batches[next++]!);
    };
    await Promise.all(Array.from({ length: Math.min(AI_PARALLEL, batches.length) }, worker));
  };
  await runPass(makeBatches(items, mode));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)));
  let retryCalls = 0;
  for (const wait of RETRY_WAITS_MS) {
    const left = items.filter((it) => !saved.has(it.id));
    if (!left.length || r.stop || retryCalls >= RETRY_CALL_CAP) break;
    await sleep(wait);
    const before = r.scored;
    const callsBefore = r.aiCalls;
    await runPass(makeBatches(left, mode));
    retryCalls += r.aiCalls - callsBefore;
    if (r.scored === before) break; // vòng này không cứu được hội thoại nào: cổng AI vẫn lỗi
  }
  const left = items.filter((it) => !saved.has(it.id));
  r.unscored = left.length;
  r.failures = left.map((it) => failOf.get(it.id) ?? MISSING_IN_REPLY);
  return r;
}

interface AutoRunRow { resume_count: number; scored: number; ai_calls: number; ai_errors: number; tokens_in: number; tokens_out: number; cost_vnd: number }
const AUTO_ROW = 'resume_count, scored, ai_calls, ai_errors, tokens_in::float AS tokens_in, tokens_out::float AS tokens_out, cost_vnd::float AS cost_vnd';

/**
 * Chạy lượt chấm tự động của một ngày. Mỗi ngày một dòng cs_auto_runs, theo dõi tiến độ chứ không chỉ cờ "đã bắt đầu":
 * - chưa có dòng: tạo và chạy; đã xong (done/failed) hoặc đang chạy: bỏ qua (không bao giờ chạy hai lần cùng lúc, không chấm lại hội thoại đã chấm);
 * - dòng paused (cổng AI lỗi, worker khởi động lại giữa chừng, còn hội thoại chưa chấm): nhận lại và chạy tiếp phần chưa chấm, tối đa MAX_RESUMES lần.
 * Trả null nếu không có gì để chạy hoặc tính năng đang tắt.
 */
export async function runAutoNight(day: string, deps: AutoDeps): Promise<NightResult | null> {
  const s = await loadAutoSettings();
  if (!s.enabled) return null;
  let base: AutoRunRow | null;
  const claimed = await one<{ day: string }>("INSERT INTO cs_auto_runs (day, mode) VALUES ($1, $2) ON CONFLICT (day) DO NOTHING RETURNING day::text", [day, s.mode]);
  if (claimed) base = await one<AutoRunRow>(`SELECT ${AUTO_ROW} FROM cs_auto_runs WHERE day=$1`, [day]);
  else
    base = await one<AutoRunRow>(
      `UPDATE cs_auto_runs SET status='running', resume_count=resume_count+1, stop_reason=NULL, error=NULL, finished_at=NULL
       WHERE day=$1 AND status='paused' AND resume_count < $2 RETURNING ${AUTO_ROW}`,
      [day, MAX_RESUMES],
    );
  if (!base) return null;
  const b = { resume: Number(base.resume_count), scored: Number(base.scored), calls: Number(base.ai_calls), errors: Number(base.ai_errors), tin: Number(base.tokens_in), tout: Number(base.tokens_out), cost: Number(base.cost_vnd) };
  try {
    // Lập kế hoạch trên cả các hội thoại đã chấm để "chế độ mẫu" và giới hạn đêm không đổi khi chạy tiếp, rồi chỉ chấm phần còn thiếu
    const all = await loadCandidates(day, true);
    const { planned: plan, capped } = planNight(all, s, day);
    const todo = plan.filter((c) => !c.done);
    await query('UPDATE cs_auto_runs SET eligible=$2, planned=$3 WHERE day=$1', [day, all.length, plan.length]);
    const progress = async (r: ScoreOut): Promise<void> => {
      await query(
        'UPDATE cs_auto_runs SET scored=$2, ai_calls=$3, ai_errors=$4, tokens_in=$5, tokens_out=$6, cost_vnd=$7 WHERE day=$1',
        [day, b.scored + r.scored, b.calls + r.aiCalls, b.errors + r.aiErrors, b.tin + r.tokensIn, b.tout + r.tokensOut, b.cost + r.costVnd],
      );
    };
    const r = await scoreCandidates(todo, day, s.mode, deps, progress);
    const stopReason: StopReason | null = r.stop ?? (r.unscored > 0 ? (r.scored === 0 && r.aiCalls > 0 ? 'ai_loi' : 'thieu_mau') : capped ? 'gioi_han_dem' : null);
    // Còn hội thoại chưa chấm vì AI lỗi: dừng chờ chạy tiếp (khởi động sau hoặc đêm sau); hết hạn mức tiền hay hết số lần chạy tiếp thì chốt
    const resumable = r.stop !== 'het_han_muc' && r.unscored > 0 && b.resume < MAX_RESUMES;
    const total = b.scored + r.scored;
    const status = resumable ? 'paused' : total === 0 && r.unscored > 0 && r.stop !== 'het_han_muc' ? 'failed' : 'done';
    await query(
      `UPDATE cs_auto_runs SET status=$2, scored=$3, ai_calls=$4, ai_errors=$5, tokens_in=$6, tokens_out=$7, cost_vnd=$8, stop_reason=$9, fail_summary=$10, finished_at=now() WHERE day=$1`,
      [day, status, total, b.calls + r.aiCalls, b.errors + r.aiErrors, b.tin + r.tokensIn, b.tout + r.tokensOut, b.cost + r.costVnd, stopReason, JSON.stringify(summarizeFailures(r.failures))],
    );
    await query(`DELETE FROM cs_auto_scores WHERE day < (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - ${KEEP_DAYS}`);
    await query(`DELETE FROM cs_auto_runs WHERE day < (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - ${KEEP_DAYS}`);
    return { eligible: all.length, planned: plan.length, scored: r.scored, aiCalls: r.aiCalls, aiErrors: r.aiErrors, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costVnd: r.costVnd, unscored: r.unscored, stopReason };
  } catch (e) {
    // Hỏng ngoài phần AI (DB…): dừng chờ chạy tiếp; quá số lần thì chốt hỏng
    await query("UPDATE cs_auto_runs SET status=CASE WHEN resume_count < $3 THEN 'paused' ELSE 'failed' END, error=$2, finished_at=now() WHERE day=$1", [day, `${(e as Error).name}: ${(e as Error).message}`.slice(0, 300), MAX_RESUMES]);
    throw e;
  }
}

/** Worker khởi động lại: lượt đêm đang chạy dở (status running) được đánh dấu dừng chờ chạy tiếp. */
export async function pauseStaleAutoRuns(): Promise<number> {
  const rows = await query("UPDATE cs_auto_runs SET status='paused', stop_reason='khoi_dong_lai' WHERE status='running' RETURNING day");
  return rows.length;
}

/** Các ngày còn dở (paused, còn lượt chạy tiếp) từ RESUME_DAYS ngày trước đến hôm nay, ngày cũ trước. */
export async function pendingAutoDays(today: string): Promise<string[]> {
  const rows = await query<{ day: string }>(
    `SELECT day::text FROM cs_auto_runs WHERE status='paused' AND resume_count < $2 AND day <= $1::date AND day >= $1::date - ${RESUME_DAYS} ORDER BY day`,
    [today, MAX_RESUMES],
  );
  return rows.map((r) => r.day);
}

/** Dòng cho màn hình: lượt tự chấm gần nhất. */
export async function lastAutoRun() {
  return one<{ day: string; mode: string; status: string; eligible: number; planned: number; scored: number; ai_errors: number; tokens_in: number; tokens_out: number; cost_vnd: number; stop_reason: string | null; error: string | null; finished_at: string | null; fail_summary: unknown; resume_count: number }>(
    `SELECT day::text, mode, status, eligible, planned, scored, ai_errors, tokens_in::int, tokens_out::int, cost_vnd::float AS cost_vnd, stop_reason, error, finished_at, fail_summary, resume_count
     FROM cs_auto_runs ORDER BY day DESC LIMIT 1`,
  );
}
