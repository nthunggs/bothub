// Chạy chấm điểm CS: nạp tin từ DB, tính số (metrics.ts), chọn mẫu, nhờ AI chấm chất lượng (quality.ts), ghi cs_scores.
// AI và ghi chi phí truyền qua `deps` để test thay bản giả; lỗi AI ở một mẫu chỉ bỏ mẫu đó, không làm hỏng cả lượt chạy.
import { one, query, withTx } from '../../db/index.js';
import type { GenerateInput } from '../../lib/ai-providers/types.js';
import type { RouterResult } from '../../lib/ai-providers/router.js';
import { costVnd } from '../../lib/ai-providers/router.js';
import { AUTO_HINT_COLS, loadWorkHours, staffNames } from '../pk-statistics/queries.js';
import { DAY_MS, type WorkHours } from '../pk-statistics/time.js';
import { IMPORT_LAG_MS, markAuto } from '../pk-statistics/metrics.js';
import { BOT_LABEL, CS_CONFIG, defaultWorkHours, MAX_SAMPLES_PER_STAFF, MIN_SAMPLES_TO_RANK, MIN_TURNS_TO_RANK, PLATFORM_LABEL, TOKENS_IN_PER_SAMPLE, TOKENS_OUT_PER_SAMPLE } from './config.js';
import {
  composite, computeMetrics, maskForAi, pickSamples, shortId, transcript, type CsMsg, type MetricsResult,
} from './metrics.js';
import { describeFailure, summarizeFailures, type AiFailure } from './ai-error.js';
import { scoringModelInfo } from './model.js';
import { CRITERIA, GROUPS, qualityOfStaff, QUALITY_OUTPUT, QUALITY_SYSTEM, qualityUserPrompt, scoreSample, type GroupKey, type QualityReply, type SampleScore } from './quality.js';

export type AiScorer = (input: GenerateInput<QualityReply>) => Promise<RouterResult<QualityReply>>;

export interface ScoringDeps {
  runAi: AiScorer;
  /** Ghi chi phí vào usage_daily (không tính là một lượt bot) */
  recordUsage: (providerId: number, usage: { input: number; output: number; cacheRead: number }, costVnd: number) => Promise<void>;
  now: () => number;
  log: (msg: string, meta?: Record<string, unknown>) => void;
  /** Chờ giữa các vòng chấm lại mẫu lỗi (test truyền bản không chờ) */
  sleep?: (ms: number) => Promise<void>;
}

export interface RunRow {
  id: number;
  page_ids: number[];
  period_from: string;
  period_to: string;
  sample_per_staff: number;
  /** Số đã tích luỹ ở lần chạy trước (chạy tiếp sau khi khởi động lại, hoặc chấm tiếp mẫu lỗi): cộng dồn, không về 0 */
  tokens_in?: number;
  tokens_out?: number;
  cost_vnd?: number;
  ai_calls?: number;
  ai_errors?: number;
}

/** Số hội thoại AI chấm cùng lúc */
const AI_PARALLEL = 3;
/** Chờ trước mỗi vòng chấm lại mẫu lỗi (ms): tối đa 2 vòng thêm */
export const RETRY_WAITS_MS = [30_000, 90_000];
/** Tổng số lần gọi AI chấm lại trong một lượt: cổng AI chết hẳn thì không đốt thêm thời gian */
export const RETRY_CALL_CAP = 60;
/** Lượt đang chạy dở khi worker tắt được chạy tiếp tối đa chừng này lần, quá thì đánh dấu hỏng (tránh vòng lặp sập) */
export const MAX_RESUMES = 3;

export interface Prepared {
  metrics: MetricsResult;
  /** Người thật có số liệu: id người dùng theo mã `who` */
  people: { who: string; userId: number }[];
  samples: Map<string, string[]>;
  /** Tên gian theo mã hội thoại (để hiện và để mở lại hội thoại) */
  convPage: Map<string, number>;
  pageNames: Map<number, string>;
  /** Gian bị cắt đầu kỳ vì botHub nhận tin của gian sau ngày đầu kỳ */
  liveStarts: LiveStart[];
}

const vnMs = (day: string): number => Date.parse(`${day}T00:00:00+07:00`);

/** Tin nhập về từ lịch sử (đánh dấu backfill, hoặc botHub nhận trễ hơn 1 ngày so với giờ gốc): không biết ai đã trả lời ở đâu, nên không tính. */
export const NOT_IMPORTED = `(m.meta->>'backfill') IS DISTINCT FROM 'true' AND m.created_at - m.at <= make_interval(secs => ${IMPORT_LAG_MS / 1000})`;

interface LoadedRow { conv: number; page: number; src: 'inbox' | 'comment'; shop: string; platform: string; sender: 'customer' | 'bot' | 'staff'; staff: number | null; text: string; at: number; type: string | null; flagged: boolean; tool: boolean }

/** Một gian bị cắt đầu kỳ: tu = lúc botHub nhận tin trực tiếp đầu tiên (ms UTC), null nếu gian chưa nhận tin trực tiếp nào. */
export interface LiveStart {
  page_id: number;
  gian: string;
  tu: number | null;
}

/**
 * Lúc botHub bắt đầu nhận tin trực tiếp của từng gian = lúc tin đầu tiên không phải lịch sử kéo về được lưu (created_at).
 * Chọn mốc này thay vì ngày tạo gian vì gian được tạo trước khi webhook chạy, còn tin trực tiếp đầu tiên chứng tỏ botHub đã thật sự nghe được gian.
 */
export async function loadLiveStarts(pageIds: number[]): Promise<Map<number, number>> {
  const rows = await query<{ page: number; at: number }>(
    `SELECT c.page_id AS page, (extract(epoch from min(m.created_at)) * 1000)::bigint AS at
     FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE c.page_id = ANY($1::bigint[]) AND ${NOT_IMPORTED}
     GROUP BY c.page_id`,
    [pageIds],
  );
  return new Map(rows.map((r) => [Number(r.page), Number(r.at)]));
}

/**
 * Đơn chốt, cùng định nghĩa cột "Số đơn chốt" ở Thống kê (loadClosedOrders): đơn nháp đã duyệt (status approved), tính cho người duyệt, theo lúc duyệt.
 * Doanh thu = tiền hàng sau giảm giá từng dòng và giảm giá cả đơn, không gồm phí giao hàng. Đơn tạo thẳng trên Sapo hay Pancake không qua botHub nên không có ở đây.
 * botHub chưa đồng bộ trạng thái huỷ của đơn đã duyệt từ Sapo, nên chưa loại được đơn huỷ sau khi duyệt.
 */
export async function loadOrders(pageIds: number[], fromMs: number, toMs: number): Promise<{ page: number; who: string; at: number; amount: number }[]> {
  const rows = await query<{ page: number; staff: number; at: number; amount: string }>(
    `SELECT d.page_id AS page, d.approved_by AS staff, (extract(epoch from d.approved_at) * 1000)::bigint AS at,
            GREATEST(0, COALESCE((SELECT SUM((l.price_vnd - l.discount_vnd) * l.qty) FROM draft_order_lines l WHERE l.draft_order_id = d.id), 0) - d.discount_vnd)::text AS amount
     FROM draft_orders d
     WHERE d.page_id = ANY($1::bigint[]) AND d.status = 'approved' AND d.approved_by IS NOT NULL AND d.approved_at >= $2 AND d.approved_at < $3`,
    [pageIds, new Date(fromMs), new Date(toMs)],
  );
  return rows.map((r) => ({ page: Number(r.page), who: String(r.staff), at: Number(r.at), amount: Number(r.amount) }));
}

const MSG_COLS = `m.conversation_id AS conv, c.page_id AS page, c.source AS src, p.name AS shop, p.platform, m.sender, m.staff_user_id AS staff, m.text,
            (extract(epoch from m.at) * 1000)::bigint AS at, m.meta->>'message_type' AS type, ${AUTO_HINT_COLS}`;
const MSG_FROM = 'FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id';
const MSG_OK = `(m.sender = 'customer' OR COALESCE(m.send_status, 'sent') <> 'failed') AND ${NOT_IMPORTED}`;
const toRaw = (r: LoadedRow): LoadedRow & { auto: boolean } => ({ ...r, conv: Number(r.conv), at: Number(r.at), staff: r.staff === null ? null : Number(r.staff), auto: false });

/**
 * Nạp tin của kỳ (kèm 2 ngày trước để lượt khách nhắn cuối ngày hôm trước tính đúng, và 2 ngày sau để lượt cuối kỳ có tin trả lời) rồi tính số.
 * Chỉ dùng tin botHub nhận trực tiếp: tin lịch sử bị bỏ, và kỳ bắt đầu từ lúc botHub nhận tin của từng gian nếu gian nối giữa kỳ.
 * Hội thoại còn khách chờ ở cuối cửa sổ được nạp tiếp tới hiện tại để tìm câu trả lời đến muộn (nếu không, lượt đã được trả lời sau 2 ngày bị tính là chưa ai trả lời).
 */
export async function prepare(pageIds: number[], from: string, to: string, sampleN: number, nowMs: number): Promise<Prepared> {
  if (Number.isNaN(vnMs(from)) || Number.isNaN(vnMs(to))) throw new Error('Kỳ chấm không hợp lệ');
  const loadFrom = vnMs(from) - 2 * DAY_MS;
  const loadTo = vnMs(to) + 2 * DAY_MS;
  const loaded = await query<LoadedRow>(
    `SELECT ${MSG_COLS} ${MSG_FROM}
     WHERE c.page_id = ANY($1::bigint[]) AND m.at >= $2 AND m.at < $3 AND ${MSG_OK}
     ORDER BY m.conversation_id, m.at, m.id`,
    [pageIds, new Date(loadFrom), new Date(loadTo)],
  );
  let raw = loaded.map(toRaw);
  const lastKind = new Map<number, string>();
  for (const r of markAuto(raw.map((x) => ({ ...x }))).filter((x) => !x.auto)) lastKind.set(r.conv, r.sender);
  const open = [...lastKind].filter(([, sender]) => sender === 'customer').map(([conv]) => conv);
  if (open.length && nowMs > loadTo) {
    const tail = await query<LoadedRow>(
      `SELECT ${MSG_COLS} ${MSG_FROM}
       WHERE m.conversation_id = ANY($1::bigint[]) AND m.at >= $2 AND m.at < $3 AND ${MSG_OK}
       ORDER BY m.conversation_id, m.at, m.id`,
      [open, new Date(loadTo), new Date(nowMs)],
    );
    raw = [...raw, ...tail.map(toRaw)].sort((a, b) => a.conv - b.conv || a.at - b.at);
  }
  // Tin tự động (thẻ do sàn tự gửi, tin có cờ tự động của Meta, tin trang ngoài botHub đến dưới 10 giây sau tin khách) không phải người trả lời: bỏ ra, cùng quy tắc với Thống kê,
  // để lượt của khách chờ tới câu trả lời thật và dòng "Trả lời trên sàn" không đẹp hơn thực tế
  const rows = markAuto(raw).filter((r) => !r.auto);
  const liveStarts = await loadLiveStarts(pageIds);
  const wh = await loadWorkHours(pageIds);
  // Hai gian trùng tên thì thêm mã để không lẫn giờ trực
  const shopOf = new Map<number, string>();
  const used = new Set<string>();
  for (const r of rows) {
    if (shopOf.has(r.page)) continue;
    shopOf.set(r.page, used.has(r.shop) ? `${r.shop} (#${r.page})` : r.shop);
    used.add(r.shop);
  }
  const whByShop = new Map<string, WorkHours>([...shopOf].map(([id, name]) => [name, wh.get(id) ?? defaultWorkHours()]));
  const convPage = new Map<string, number>();
  const msgs: CsMsg[] = rows.map((r) => {
    convPage.set(String(r.conv), r.page);
    return {
      conversation: String(r.conv), shop: shopOf.get(r.page)!, platform: r.platform, src: r.src, sender: r.sender, at: Number(r.at), text: r.text,
      who: r.sender === 'customer' ? '' : r.sender === 'bot' ? BOT_LABEL : r.staff === null ? PLATFORM_LABEL : String(r.staff),
    };
  });
  const startByShop = new Map<string, number>([...shopOf].map(([id, name]) => [name, liveStarts.get(id) ?? Number.POSITIVE_INFINITY]));
  const orders = await loadOrders(pageIds, vnMs(from), vnMs(to) + DAY_MS);
  const metrics = computeMetrics({
    orders, msgs, from, to, dataEnd: nowMs, workHoursOf: (shop) => whByShop.get(shop) ?? defaultWorkHours(), startOf: (shop) => startByShop.get(shop) ?? null,
  });
  // Gian nối giữa kỳ (hoặc chưa có tin trực tiếp nào): báo mốc để hiện trên màn hình
  const names = await query<{ id: number; name: string }>('SELECT id, name FROM pages WHERE id = ANY($1::bigint[])', [pageIds]);
  const liveStartsOut: LiveStart[] = names
    .filter((p) => (liveStarts.get(Number(p.id)) ?? Number.POSITIVE_INFINITY) > vnMs(from))
    .map((p) => ({ page_id: Number(p.id), gian: p.name, tu: liveStarts.get(Number(p.id)) ?? null }));
  const people = metrics.thu_tu.filter((w) => /^\d+$/.test(w)).map((w) => ({ who: w, userId: Number(w) }));
  const samples = new Map<string, string[]>();
  for (const p of people) {
    const ids = pickSamples(metrics, p.who, Math.min(sampleN, MAX_SAMPLES_PER_STAFF));
    if (ids.length) samples.set(p.who, ids);
  }
  const pageNames = new Map<number, string>([...shopOf].map(([id, name]) => [id, name]));
  return { metrics, people, samples, convPage, pageNames, liveStarts: liveStartsOut };
}

export interface Estimate {
  staff: number;
  samples: number;
  tokens: number;
  /** Ước tính VND theo bảng giá của model sẽ chạy (nhà cung cấp AI đang bật đứng đầu) */
  cost_vnd: number;
  /** Model dùng để ước tính; priced = false thì model này chưa có trong bảng giá, tính theo giá mặc định */
  model: string;
  priced: boolean;
  turns: number;
  /** Gian bị cắt đầu kỳ: tính từ lúc botHub bắt đầu nhận tin của gian */
  tinh_tu: LiveStart[];
}

/** Model sẽ chấm: nhà cung cấp AI đang bật đứng đầu danh sách (router thử theo thứ tự này). Chưa có thì dùng giá mặc định. */
export async function scoringModel(): Promise<{ model: string; priced: boolean }> {
  return scoringModelInfo();
}

interface CachedScore { result: SampleScore; /** độ dài bản hội thoại lúc chấm; null = điểm chấm tự động (không kiểm) */ fp: number | null }

/**
 * Điểm đã có sẵn cho kỳ này, theo "hội thoại:người": điểm chấm tự động các ngày trong kỳ, rồi mẫu đã chấm ở lượt tay trước cùng kỳ
 * (lượt chạy tiếp sau khi khởi động lại, hoặc chấm tiếp mẫu lỗi). Có rồi thì không gọi AI chấm lại.
 */
export async function loadScoreCache(pageIds: number[], from: string, to: string): Promise<Map<string, CachedScore>> {
  const auto = await query<{ c: string; s: string; result: SampleScore }>(
    `SELECT conversation_id::text AS c, staff_user_id::text AS s, result FROM cs_auto_scores
     WHERE page_id = ANY($1::bigint[]) AND day >= $2::date AND day <= $3::date ORDER BY day`,
    [pageIds, from, to],
  );
  const mine = await query<{ c: string; s: string; fp: number; result: SampleScore }>(
    `SELECT x.conversation_id::text AS c, x.staff_user_id::text AS s, x.fp, x.result FROM cs_run_samples x
     JOIN conversations cv ON cv.id = x.conversation_id
     WHERE cv.page_id = ANY($1::bigint[]) AND x.period_from = $2::date AND x.period_to = $3::date`,
    [pageIds, from, to],
  );
  const out = new Map<string, CachedScore>(mine.map((r) => [`${r.c}:${r.s}`, { result: r.result, fp: Number(r.fp) }]));
  for (const r of auto) out.set(`${r.c}:${r.s}`, { result: r.result, fp: null });
  return out;
}

/** Bản rút gọn cho ước tính: chỉ cần biết hội thoại nào đã có điểm. */
export async function loadAutoCache(pageIds: number[], from: string, to: string): Promise<Map<string, SampleScore>> {
  return new Map([...(await loadScoreCache(pageIds, from, to))].map(([k, v]) => [k, v.result]));
}

export function estimateOf(p: Prepared, info: { model: string; priced: boolean }, cache: Map<string, SampleScore> = new Map()): Estimate {
  const { model } = info;
  const samples = [...p.samples].reduce((a, [who, ids]) => a + ids.filter((cid) => !cache.has(`${cid}:${who}`)).length, 0);
  const usage = { input: samples * TOKENS_IN_PER_SAMPLE, output: samples * TOKENS_OUT_PER_SAMPLE, cacheRead: 0 };
  return { staff: p.samples.size, samples, tokens: usage.input + usage.output, cost_vnd: Math.round(costVnd(model, usage)), model, priced: info.priced, turns: p.metrics.turns.length, tinh_tu: p.liveStarts };
}

export async function estimate(pageIds: number[], from: string, to: string, sampleN: number, nowMs = Date.now()): Promise<Estimate> {
  return estimateOf(await prepare(pageIds, from, to, sampleN, nowMs), await scoringModel(), await loadAutoCache(pageIds, from, to));
}

interface SampleOut {
  /** Thứ tự mẫu của người này (Mẫu 1, 2…) */
  n: number;
  conversation_id: string;
  conv: string;
  page_id: number | null;
  shop: string;
  platform: string;
  date: string;
  /** Lượt chờ lâu nhất của người này trong hội thoại (phút trong giờ trực) */
  wait_min: number | null;
  ai: 'ok' | 'loi';
  result: SampleScore | null;
  /** Mẫu lỗi: lý do ngắn, mã lý do và câu lỗi của cổng AI (cắt 200 ký tự, không có nội dung hội thoại) */
  ai_error?: string;
  ai_code?: string;
  ai_detail?: string;
}

const dateOf = (t: number): string => new Date(t + 7 * 3600_000).toISOString().slice(0, 10).split('-').reverse().join('/');

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Chạy nốt một lượt đã được worker nhận (status running). Ném lỗi chỉ khi hỏng ngoài phần AI (DB…); worker đánh dấu failed.
 * Mẫu chấm xong được lưu ngay (cs_run_samples) nên lượt chạy dở được chạy tiếp từ phần đã chấm. Mẫu AI lỗi được chấm lại ở cuối lượt
 * (tối đa 2 vòng thêm, có chờ, có trần số lần); còn lỗi thì lượt xong với "thiếu mẫu" thay vì báo xong trơn.
 */
export async function executeRun(run: RunRow, deps: ScoringDeps): Promise<void> {
  const prep = await prepare(run.page_ids, run.period_from, run.period_to, run.sample_per_staff, deps.now());
  const { metrics } = prep;
  const cache = await loadScoreCache(run.page_ids.map(Number), run.period_from, run.period_to);
  const jobs: { who: string; cid: string; idx: number }[] = [];
  for (const [who, ids] of prep.samples) ids.forEach((cid, idx) => jobs.push({ who, cid, idx }));
  type Job = (typeof jobs)[number];
  await query('UPDATE cs_score_runs SET progress_total=$2, progress_done=0 WHERE id=$1', [run.id, jobs.length]);

  const items = new Map<string, SampleOut>();
  const key = (j: Job): string => `${j.cid}:${j.who}`; // cùng dạng với khoá của cache điểm có sẵn
  let done = 0;
  let tokensIn = Number(run.tokens_in ?? 0);
  let tokensOut = Number(run.tokens_out ?? 0);
  let cost = Number(run.cost_vnd ?? 0);
  let calls = Number(run.ai_calls ?? 0);
  let errors = Number(run.ai_errors ?? 0);
  const sleep = deps.sleep ?? realSleep;
  const waitOf = (who: string, cid: string): number | null => {
    const ws = metrics.turns.filter((t) => t.who === who && t.conversation === cid).map((t) => t.waitMin);
    return ws.length ? Math.round(Math.max(...ws) * 10) / 10 : null;
  };
  const flush = (): Promise<unknown> =>
    query('UPDATE cs_score_runs SET progress_done=$2, tokens_in=$3, tokens_out=$4, cost_vnd=$5, ai_calls=$6, ai_errors=$7 WHERE id=$1', [run.id, done, tokensIn, tokensOut, cost, calls, errors]);

  /** Chấm một mẫu (dùng điểm có sẵn nếu có). Trả true khi mẫu đã có điểm. */
  const attempt = async (j: Job, retry: number): Promise<boolean> => {
    const msgs = metrics.scoped.get(j.cid)!;
    const text = transcript(msgs, 'Hội thoại', { masker: maskForAi, speaker: (m) => (m.sender === 'customer' ? 'Khách' : m.sender === 'bot' ? 'Bot' : 'Nhân viên') });
    const base = {
      n: j.idx + 1, conversation_id: shortId(j.cid), conv: j.cid, page_id: prep.convPage.get(j.cid) ?? null, shop: msgs[0]!.shop, platform: msgs[0]!.platform,
      date: dateOf(msgs[0]!.at), wait_min: waitOf(j.who, j.cid),
    };
    const hit = cache.get(key(j));
    if (hit && (hit.fp === null || hit.fp === text.length)) {
      items.set(key(j), { ...base, ai: 'ok', result: hit.result });
      return true;
    }
    calls++;
    let res: Awaited<ReturnType<AiScorer>>;
    try {
      res = await deps.runAi({
        system: QUALITY_SYSTEM, cachedSystem: true, messages: [{ role: 'user', content: qualityUserPrompt(text) }],
        tools: [], toolHandler: async () => null, maxToolRounds: 0, schema: QUALITY_OUTPUT,
      });
    } catch (e) {
      errors++;
      const f: AiFailure = describeFailure(e);
      deps.log('chấm một hội thoại mẫu lỗi', { run: run.id, lan_chay_lai: retry, ly_do: f.code, chi_tiet: f.detail });
      items.set(key(j), { ...base, ai: 'loi', result: null, ai_error: f.reason, ai_code: f.code, ai_detail: f.detail });
      return false;
    }
    tokensIn += res.usage.input + res.usage.cacheRead;
    tokensOut += res.usage.output;
    cost += res.costVnd;
    await deps.recordUsage(res.provider.id, res.usage, res.costVnd).catch(() => undefined); // ghi chi phí lỗi không làm mất điểm đã chấm
    const result = scoreSample(res.reply, text);
    items.set(key(j), { ...base, ai: 'ok', result });
    await query(
      `INSERT INTO cs_run_samples (period_from, period_to, conversation_id, staff_user_id, fp, result, cost_vnd) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (period_from, period_to, conversation_id, staff_user_id) DO UPDATE SET fp=EXCLUDED.fp, result=EXCLUDED.result, cost_vnd=EXCLUDED.cost_vnd, scored_at=now()`,
      [run.period_from, run.period_to, j.cid, j.who, text.length, JSON.stringify(result), res.costVnd],
    );
    return true;
  };

  /** Chấm một danh sách mẫu, AI_PARALLEL mẫu cùng lúc; trả các mẫu còn lỗi. */
  const pass = async (list: Job[], retry: number): Promise<Job[]> => {
    const failed: Job[] = [];
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < list.length) {
        const j = list[next++]!;
        if (!(await attempt(j, retry))) failed.push(j);
        if (retry === 0) done++;
        await flush();
      }
    };
    await Promise.all(Array.from({ length: Math.min(AI_PARALLEL, list.length) }, worker));
    return failed;
  };

  let failed = await pass(jobs, 0);
  let retryCalls = 0;
  for (const [i, wait] of RETRY_WAITS_MS.entries()) {
    if (!failed.length || retryCalls >= RETRY_CALL_CAP) break;
    await sleep(wait);
    const batch = failed.slice(0, RETRY_CALL_CAP - retryCalls);
    retryCalls += batch.length;
    const still = await pass(batch, i + 1);
    // Một vòng không cứu được mẫu nào: cổng AI vẫn chết, không chờ thêm
    const recovered = batch.length - still.length;
    failed = [...still, ...failed.slice(batch.length)];
    if (recovered === 0) break;
  }
  const out = new Map<string, SampleOut[]>();
  for (const j of jobs) out.set(j.who, [...(out.get(j.who) ?? []), items.get(key(j))!]);
  const failures: AiFailure[] = [...items.values()].filter((x) => x.ai === 'loi').map((x) => ({ code: x.ai_code ?? 'khac', reason: x.ai_error ?? '', detail: x.ai_detail ?? '' }));
  const missing = failures.length;

  const names = await staffNames(prep.people.map((p) => p.userId));
  const cfg = CS_CONFIG;
  const rowsOut = metrics.thu_tu.map((who) => {
    const m = metrics.theo_nhan_vien[who]!;
    const isUser = /^\d+$/.test(who);
    const samples = (out.get(who) ?? []).sort((a, b) => a.n - b.n);
    // Hội thoại đã chấm tự động trong kỳ nhưng không nằm trong mẫu hiện: vẫn góp vào điểm chất lượng của người
    const picked = new Set(samples.map((s) => s.conv));
    const extra = isUser ? [...cache].filter(([k, v]) => v.fp === null && k.endsWith(`:${who}`) && !picked.has(k.slice(0, k.length - who.length - 1))).map(([, v]) => v.result) : [];
    const scored = [...samples.flatMap((s) => (s.result ? [s.result] : [])), ...extra];
    const q = isUser ? qualityOfStaff(scored) : { score: null, count: 0 };
    const c = isUser ? composite(m.diem_toc_do, q.score, cfg, m.diem_doanh_thu) : null;
    const groupAvg = Object.fromEntries((Object.keys(GROUPS) as GroupKey[]).map((g) => {
      const xs = scored.map((s) => s.groups[g]).filter((v): v is number => v !== undefined);
      return [g, xs.length ? Math.round((xs.reduce((a, v) => a + v, 0) / xs.length) * 10) / 10 : null];
    }));
    const critAvg = Object.fromEntries(CRITERIA.map((cr) => {
      const xs = scored.map((s) => s.criteria[cr.key].score).filter((v): v is number => v !== null);
      return [cr.key, xs.length ? Math.round((xs.reduce((a, v) => a + v, 0) / xs.length) * 10) / 10 : null];
    }));
    const ranked = isUser && m.luot_tra_loi >= MIN_TURNS_TO_RANK && q.count >= MIN_SAMPLES_TO_RANK;
    const kind = who === BOT_LABEL ? 'bot' : who === PLATFORM_LABEL ? 'platform' : 'staff';
    const label = kind === 'bot' ? BOT_LABEL : kind === 'platform' ? PLATFORM_LABEL : (names.get(Number(who)) ?? 'Nhân viên đã xoá');
    const detail = {
      do: m,
      theo_ngay: metrics.theo_ngay.filter((r) => r.nhan_vien === who),
      theo_gio: metrics.theo_gio_nhan_vien.filter((r) => r.nhan_vien === who),
      mau: samples,
      chat_luong: { so_mau: q.count, so_mau_chon: samples.length, so_mau_tu_dong: extra.length, nhom_tb: groupAvg, tieu_chi_tb: critAvg, loi_nang: scored.filter((s) => s.major_errors.length).length },
      chua_cham: c?.missing ?? [],
    };
    return { kind, userId: isUser ? Number(who) : null, label, turns: m.luot_tra_loi, speed: m.diem_toc_do, quality: q.score, revenue: m.diem_doanh_thu, revenueVnd: m.doanh_thu_vnd, orders: m.so_don, total: c?.score ?? null, sampleCount: q.count, ranked, detail };
  });

  const summary = {
    theo_gio_ca_nhom: metrics.theo_gio_ca_nhom,
    chua_tra_loi: metrics.chua_tra_loi.slice(0, 50).map((u) => ({ ma: u.ma_ngan, gian: u.gian, tu: new Date(u.tu).toISOString(), da_cho_phut: u.da_cho_phut })),
    chua_tra_loi_tong: metrics.chua_tra_loi.length,
    luot_khach_nhan: metrics.turns.length,
    binh_luan_chua_tra_loi: metrics.binh_luan_chua_tra_loi,
    tinh_tu: prep.liveStarts.map((l) => ({ page_id: l.page_id, gian: l.gian, tu: l.tu === null ? null : new Date(l.tu).toISOString() })),
    ai_loi_het: jobs.length > 0 && items.size > 0 && [...items.values()].every((x) => x.ai === 'loi'),
  };
  await withTx(async (client) => {
    await client.query('DELETE FROM cs_scores WHERE run_id=$1', [run.id]);
    for (const r of rowsOut) {
      await client.query(
        `INSERT INTO cs_scores (run_id, kind, user_id, label, turns, speed_score, quality_score, revenue_score, total_score, sample_count, ranked, detail)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$12,$8,$9,$10,$11)`,
        [run.id, r.kind, r.userId, r.label, r.turns, r.speed, r.quality, r.total, r.sampleCount, r.ranked, JSON.stringify(r.detail), r.revenue],
      );
    }
    await client.query(
      `UPDATE cs_score_runs SET status='done', finished_at=now(), summary=$2, error=NULL, progress_done=$3, missing_samples=$4, fail_summary=$5,
         tokens_in=$6, tokens_out=$7, cost_vnd=$8, ai_calls=$9, ai_errors=$10 WHERE id=$1`,
      [run.id, JSON.stringify(summary), jobs.length, missing, JSON.stringify(summarizeFailures(failures)), tokensIn, tokensOut, cost, calls, errors],
    );
  });
}

/** Nhận lượt đang chờ (một lượt một lúc). Trả null khi không có việc. */
export async function claimNextRun(): Promise<RunRow | null> {
  const r = await one<RunRow>(
    `UPDATE cs_score_runs SET status='running', started_at=now()
     WHERE id = (SELECT id FROM cs_score_runs WHERE status='queued' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING id, page_ids, to_char(period_from,'YYYY-MM-DD') AS period_from, to_char(period_to,'YYYY-MM-DD') AS period_to, sample_per_staff,
               tokens_in, tokens_out, cost_vnd, ai_calls, ai_errors`,
  );
  // pg trả BIGINT và NUMERIC dạng chuỗi
  return r && { ...r, tokens_in: Number(r.tokens_in), tokens_out: Number(r.tokens_out), cost_vnd: Number(r.cost_vnd), ai_calls: Number(r.ai_calls), ai_errors: Number(r.ai_errors) };
}

export async function failRun(id: number, err: unknown): Promise<void> {
  const msg = `${(err as Error).name}: ${(err as Error).message}`.slice(0, 300);
  await query("UPDATE cs_score_runs SET status='failed', finished_at=now(), error=$2 WHERE id=$1", [id, msg]);
}

/**
 * Lượt đang chạy dở khi worker tắt: xếp hàng lại để chạy tiếp từ các mẫu đã chấm (không bắt đầu lại từ đầu).
 * Đã chạy tiếp quá MAX_RESUMES lần mà vẫn sập thì đánh dấu hỏng.
 */
export async function resumeStaleRuns(): Promise<{ resumed: number; failed: number }> {
  const rows = await query<{ status: string }>(
    `UPDATE cs_score_runs SET resume_count = resume_count + 1,
       status = CASE WHEN resume_count >= $1 THEN 'failed' ELSE 'queued' END,
       finished_at = CASE WHEN resume_count >= $1 THEN now() END,
       error = CASE WHEN resume_count >= $1 THEN 'Worker khởi động lại nhiều lần giữa chừng, bấm chấm lại' END
     WHERE status='running' RETURNING status`,
    [MAX_RESUMES],
  );
  return { resumed: rows.filter((r) => r.status === 'queued').length, failed: rows.filter((r) => r.status === 'failed').length };
}

/** Chấm tiếp các mẫu lỗi của một lượt đã xong nhưng thiếu mẫu: xếp hàng lại đúng lượt đó; mẫu đã chấm được dùng lại. Trả false nếu không có gì để chấm tiếp. */
export async function requeueMissing(id: number): Promise<boolean> {
  const rows = await query(
    "UPDATE cs_score_runs SET status='queued', error=NULL, finished_at=NULL, resume_count=0 WHERE id=$1 AND status='done' AND missing_samples > 0 RETURNING id",
    [id],
  );
  return rows.length > 0;
}
