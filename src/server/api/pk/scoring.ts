// API chấm điểm nhân sự trực chat page (bộ quy tắc chấm điểm CS), gắn ở /api/pk/scoring.
// Quyền: Quản trị và Quản lý bấm chạy; Trưởng nhóm CS trở lên xem cả đội; Chăm sóc khách chỉ xem điểm của mình.
// Chạy nền ở worker (cs_score_runs). Điểm không tự nối vào lương, thưởng, kỷ luật.
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { one, query } from '../../../db/index.js';
import { audit } from '../../audit.js';
import type { AppEnv } from '../../auth-middleware.js';
import { AUTO_HOUR_VN, autoSettingsSchema, lastAutoRun, loadAutoSettings, saveAutoSettings } from '../../cs-scoring/auto.js';
import { CS_CONFIG, MAX_SAMPLES_PER_STAFF, MIN_SAMPLES_TO_RANK, MIN_TURNS_TO_RANK, TOKENS_PER_SAMPLE } from '../../cs-scoring/config.js';
import { estimate, estimateOf, loadAutoCache, prepare, requeueMissing, scoringModel } from '../../cs-scoring/runner.js';
import { DAY_MS, dayKey } from '../../pk-statistics/time.js';
import { assertPageRoleMany, resolvePages, STATS_DENIED, type ResolvedPages } from '../../pk-statistics/scope.js';
import { requireRole, STATS_ROLE } from '../../access.js';
import { HttpError, idParam, parseBody } from '../../util.js';

export const pkScoringRoutes = new Hono<AppEnv>();
// Chấm điểm CS là một tab của Thống kê: chặn cả nhóm, từng gian còn kiểm lại ở resolvePages
pkScoringRoutes.use('*', requireRole(STATS_ROLE, STATS_DENIED));

const MAX_DAYS = 93;
const KEEP_DAYS = 180;
const REVENUE_NOTE = 'Điểm doanh thu = 100 × doanh thu của người / doanh thu cao nhất trong những người có trả lời cùng kỳ. Doanh thu là tiền hàng (sau giảm giá, chưa gồm phí giao) của đơn nháp đã duyệt ở botHub, tính cho người bấm duyệt theo ngày duyệt; đơn tạo thẳng trên Sapo không tính. Kỳ không có đơn duyệt nào thì để trống'

const csvIds = z
  .string()
  .regex(/^\d+(,\d+)*$/, 'Danh sách mã không hợp lệ')
  .transform((s) => [...new Set(s.split(',').map(Number))])
  .refine((a) => a.length <= 50 && a.every((n) => Number.isSafeInteger(n) && n > 0), 'Danh sách mã không hợp lệ');
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày không hợp lệ')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00+07:00`)) && dayKey(Date.parse(`${s}T00:00:00+07:00`)) === s, 'Ngày không hợp lệ');
const periodShape = { from: day, to: day, sample: z.coerce.number().int().min(1).max(MAX_SAMPLES_PER_STAFF).default(MAX_SAMPLES_PER_STAFF) };

function checkPeriod(from: string, to: string): void {
  const a = Date.parse(`${from}T00:00:00+07:00`);
  const b = Date.parse(`${to}T00:00:00+07:00`);
  if (b < a) throw new HttpError(400, 'Ngày cuối phải từ ngày đầu trở đi');
  if ((b - a) / DAY_MS + 1 > MAX_DAYS) throw new HttpError(400, `Chỉ chấm tối đa ${MAX_DAYS} ngày một lượt`);
  if (a > Date.now()) throw new HttpError(400, 'Kỳ chấm chưa bắt đầu');
}

async function scopeOf(c: Context<AppEnv>, ids: number[]): Promise<ResolvedPages> {
  return resolvePages(c.get('user'), ids);
}

interface RunDb {
  id: number;
  page_ids: number[];
  period_from: string;
  period_to: string;
  sample_per_staff: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  progress_done: number;
  progress_total: number;
  est_tokens: number;
  tokens_in: number;
  tokens_out: number;
  cost_vnd: number;
  ai_calls: number;
  ai_errors: number;
  /** Số mẫu chưa chấm được vì AI lỗi khi lượt kết thúc (0 = đủ mẫu) */
  missing_samples: number;
  fail_summary: { total: number; reasons: { code: string; reason: string; n: number }[]; example: string } | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  requested_by: number | null;
  requested_by_name: string | null;
}
const RUN_COLS = `r.id, r.page_ids, to_char(r.period_from,'YYYY-MM-DD') AS period_from, to_char(r.period_to,'YYYY-MM-DD') AS period_to, r.sample_per_staff, r.status,
  r.progress_done, r.progress_total, r.est_tokens, r.tokens_in, r.tokens_out, r.cost_vnd, r.ai_calls, r.ai_errors, r.missing_samples, r.fail_summary, r.error, r.created_at, r.started_at, r.finished_at,
  r.requested_by, u.display_name AS requested_by_name`;
const runShape = (r: RunDb) => ({ ...r, page_ids: r.page_ids.map(Number) });

async function loadRun(id: number): Promise<RunDb> {
  const r = await one<RunDb>(`SELECT ${RUN_COLS} FROM cs_score_runs r LEFT JOIN users u ON u.id = r.requested_by WHERE r.id = $1`, [id]);
  if (!r) throw new HttpError(404, 'Không thấy lượt chấm điểm');
  return r;
}

/** Ghi chú cách tính hiện cùng bảng điểm. */
function notes() {
  return {
    shift: `${Math.floor(CS_CONFIG.shift.startMin / 60)}:00-${Math.floor(CS_CONFIG.shift.endMin / 60)}:00 hoặc giờ làm việc riêng của gian ở Cài đặt chung`,
    target_min: CS_CONFIG.targetMin,
    ceiling_min: CS_CONFIG.ceilingMin,
    weights: CS_CONFIG.weights,
    max_samples: MAX_SAMPLES_PER_STAFF,
    min_turns_to_rank: MIN_TURNS_TO_RANK,
    min_samples_to_rank: MIN_SAMPLES_TO_RANK,
    tokens_per_sample: TOKENS_PER_SAMPLE,
    revenue: REVENUE_NOTE,
  };
}

pkScoringRoutes.get('/info', (c) => c.json({ notes: notes() }));

/** Lượt tự chấm mỗi đêm: cài đặt và lượt gần nhất. Xem: Quản lý trở lên; sửa: chỉ Quản trị. */
pkScoringRoutes.get('/auto', async (c) => {
  const user = c.get('user');
  return c.json({ settings: await loadAutoSettings(), last: await lastAutoRun(), hour: AUTO_HOUR_VN, can_edit: user.role === 'admin' });
});

pkScoringRoutes.put('/auto', async (c) => {
  const user = c.get('user');
  if (user.role !== 'admin') throw new HttpError(403, 'Chỉ Quản trị sửa cài đặt chấm tự động');
  const body = await parseBody(c, autoSettingsSchema);
  const before = await loadAutoSettings();
  await saveAutoSettings(body);
  await audit(user.id, 'CS_AUTO_SCORE_SETTINGS', 'settings', null, before, body);
  return c.json({ settings: body });
});

const listQuery = z.object({ page_ids: csvIds });

const RUNS_LIMIT = 90;

interface RunListDb extends RunDb {
  staff_count: number | null;
  avg_total: number | null;
  top_label: string | null;
  top_score: number | null;
}

/**
 * Các lượt chấm đã lưu của đúng nhóm gian đang xem, kỳ mới nhất trên cùng, cùng kỳ thì lần chạy sau trên trước.
 * Số tóm tắt (số người, điểm tổng trung bình của người được xếp hạng, người cao nhất) đếm bằng SQL trên cs_scores,
 * không đọc cột detail; chỉ có ở lượt đã xong và chỉ cho vai xem được cả đội.
 */
pkScoringRoutes.get('/runs', async (c) => {
  const q = listQuery.safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, q.error.issues[0]?.message ?? 'Tham số không hợp lệ');
  const scope = await scopeOf(c, q.data.page_ids);
  const selfOnly = scope.role === 'agent';
  const rows = await query<RunListDb>(
    `SELECT ${RUN_COLS}, s.staff_count, s.avg_total, s.top_label, s.top_score
     FROM cs_score_runs r
     LEFT JOIN users u ON u.id = r.requested_by
     LEFT JOIN LATERAL (
       SELECT count(*) FILTER (WHERE kind = 'staff')::int AS staff_count,
              round(avg(total_score) FILTER (WHERE kind = 'staff' AND ranked), 1) AS avg_total,
              (array_agg(label ORDER BY total_score DESC, id) FILTER (WHERE kind = 'staff' AND ranked AND total_score IS NOT NULL))[1] AS top_label,
              max(total_score) FILTER (WHERE kind = 'staff' AND ranked) AS top_score
       FROM cs_scores WHERE run_id = r.id
     ) s ON r.status = 'done' AND NOT $2::boolean
     WHERE r.page_ids = $1::bigint[]
     ORDER BY r.period_to DESC, r.period_from DESC, r.created_at DESC, r.id DESC LIMIT ${RUNS_LIMIT}`,
    [scope.ids, selfOnly],
  );
  const runs = rows.map(({ staff_count, avg_total, top_label, top_score, ...r }) => ({
    ...runShape(r),
    staff_count,
    avg_total,
    top: top_label !== null && top_score !== null ? { label: top_label, score: top_score } : null,
  }));
  return c.json({ role: scope.role, can_run: scope.role === 'manager' || scope.role === 'admin', self_only: selfOnly, pages: scope.pages, runs, notes: notes() });
});

const periodQuery = z.object({ page_ids: csvIds, ...periodShape });

/** Ước tính token trước khi chạy (đọc tin của kỳ, chưa gọi AI). */
pkScoringRoutes.get('/estimate', async (c) => {
  const q = periodQuery.safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, q.error.issues[0]?.message ?? 'Tham số không hợp lệ');
  const scope = await scopeOf(c, q.data.page_ids);
  assertPageRoleMany(scope, 'manager', 'Chỉ Quản trị và Quản lý chạy chấm điểm');
  checkPeriod(q.data.from, q.data.to);
  return c.json({ estimate: await estimate(scope.ids, q.data.from, q.data.to, q.data.sample) });
});

const startBody = z.object({ page_ids: z.array(z.number().int().positive()).min(1).max(50), ...periodShape, sample: z.number().int().min(1).max(MAX_SAMPLES_PER_STAFF).default(MAX_SAMPLES_PER_STAFF) });

pkScoringRoutes.post('/runs', async (c) => {
  const body = await parseBody(c, startBody);
  const user = c.get('user');
  const scope = await scopeOf(c, body.page_ids);
  assertPageRoleMany(scope, 'manager', 'Chỉ Quản trị và Quản lý chạy chấm điểm');
  checkPeriod(body.from, body.to);
  const busy = await one<{ id: number }>("SELECT id FROM cs_score_runs WHERE status IN ('queued','running') LIMIT 1");
  if (busy) throw new HttpError(409, 'Đang có một lượt chấm điểm chạy, đợi xong rồi bấm lại');
  const est = estimateOf(await prepare(scope.ids, body.from, body.to, body.sample, Date.now()), await scoringModel(), await loadAutoCache(scope.ids, body.from, body.to));
  let row: { id: number } | null;
  try {
    row = await one<{ id: number }>(
      `INSERT INTO cs_score_runs (requested_by, page_ids, period_from, period_to, sample_per_staff, est_tokens, config, progress_total)
       VALUES ($1, $2::bigint[], $3, $4, $5, $6, $7, $8) RETURNING id`,
      [user.id, scope.ids, body.from, body.to, body.sample, est.tokens, JSON.stringify({ ...CS_CONFIG, notes: notes() }), est.samples],
    );
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Đang có một lượt chấm điểm chạy, đợi xong rồi bấm lại');
    throw e;
  }
  await query(`DELETE FROM cs_score_runs WHERE created_at < now() - make_interval(days => ${KEEP_DAYS})`);
  await audit(user.id, 'CS_SCORE_RUN', 'cs_score_run', row?.id ?? null, undefined, { page_ids: scope.ids, from: body.from, to: body.to, sample: body.sample, est_tokens: est.tokens });
  return c.json({ id: row?.id, estimate: est }, 201);
});

/** Chấm tiếp các mẫu lỗi của một lượt đã xong nhưng thiếu mẫu: chỉ chấm phần thiếu, mẫu đã chấm dùng lại. */
pkScoringRoutes.post('/runs/:id/continue', async (c) => {
  const run = await loadRun(idParam(c));
  const user = c.get('user');
  const scope = await scopeOf(c, run.page_ids.map(Number));
  assertPageRoleMany(scope, 'manager', 'Chỉ Quản trị và Quản lý chạy chấm điểm');
  if (run.status !== 'done' || run.missing_samples <= 0) throw new HttpError(409, 'Lượt này không còn mẫu nào cần chấm tiếp');
  try {
    if (!(await requeueMissing(run.id))) throw new HttpError(409, 'Lượt này không còn mẫu nào cần chấm tiếp');
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Đang có một lượt chấm điểm chạy, đợi xong rồi bấm lại');
    throw e;
  }
  await audit(user.id, 'CS_SCORE_RUN_CONTINUE', 'cs_score_run', run.id, undefined, { missing: run.missing_samples });
  return c.json({ id: run.id }, 202);
});

interface ScoreDb {
  id: number;
  kind: 'staff' | 'bot' | 'platform';
  user_id: number | null;
  label: string;
  turns: number;
  speed_score: number | null;
  quality_score: number | null;
  revenue_score: number | null;
  total_score: number | null;
  sample_count: number;
  ranked: boolean;
}

/** Một lượt chấm: bảng điểm cả đội (Trưởng nhóm CS trở lên) hoặc chỉ dòng của mình (Chăm sóc khách). */
pkScoringRoutes.get('/runs/:id', async (c) => {
  const run = await loadRun(idParam(c));
  const scope = await scopeOf(c, run.page_ids.map(Number));
  const selfOnly = scope.role === 'agent';
  const rows = await query<ScoreDb & { measures: unknown; quality: unknown }>(
    `SELECT id, kind, user_id, label, turns, speed_score, quality_score, revenue_score, total_score, sample_count, ranked,
            detail->'do' AS measures, detail->'chat_luong' AS quality
     FROM cs_scores WHERE run_id = $1 ${selfOnly ? 'AND user_id = $2' : ''} ORDER BY id`,
    selfOnly ? [run.id, scope.userId] : [run.id],
  );
  const sum = selfOnly || run.status !== 'done' ? null : await one<{ summary: unknown }>('SELECT summary FROM cs_score_runs WHERE id=$1', [run.id]);
  return c.json({
    role: scope.role, self_only: selfOnly, pages: scope.pages, run: runShape(run), scores: rows,
    summary: sum?.summary ?? null, notes: notes(),
  });
});

/** Chi tiết một người: số đo, theo ngày, theo giờ, từng hội thoại mẫu kèm điểm và câu trích. */
pkScoringRoutes.get('/runs/:id/scores/:scoreId', async (c) => {
  const run = await loadRun(idParam(c));
  const scoreId = idParam(c, 'scoreId');
  const scope = await scopeOf(c, run.page_ids.map(Number));
  const row = await one<ScoreDb & { detail: unknown }>(
    `SELECT id, kind, user_id, label, turns, speed_score, quality_score, revenue_score, total_score, sample_count, ranked, detail
     FROM cs_scores WHERE run_id = $1 AND id = $2`,
    [run.id, scoreId],
  );
  // Chăm sóc khách chỉ thấy điểm của mình: dòng người khác coi như không có
  if (!row || (scope.role === 'agent' && row.user_id !== scope.userId)) throw new HttpError(404, 'Không thấy dòng điểm');
  return c.json({ role: scope.role, run: runShape(run), score: row, notes: notes() });
});
