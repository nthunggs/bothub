// API màn Thống kê của giao diện kiểu Pancake, gắn ở /api/pk/statistics.
// Quyền: chỉ Quản lý trở lên xem Thống kê (Trưởng nhóm CS, Chăm sóc khách bị chặn ở mọi API của nhóm này);
// Sao lưu (xuất tin nhắn, số điện thoại) chỉ Quản trị. Gian ngoài phạm vi trả 404, không đủ vai trả 403.
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { one, query } from '../../../db/index.js';
import { adsForPages } from '../../pk-statistics/ads.js';
import { adsDashboard } from '../../pk-statistics/ads-dashboard.js';
import { reviewsForPages } from '../../pk-statistics/reviews.js';
import { REVIEW_MANUAL_GAP_MS, syncPageReviews } from '../../../worker/page-reviews.js';
import { botCoverage, botScoreboard, MAX_WEEKS } from '../../pk-statistics/bot-scoreboard.js';
import { buildExport, countExportRows, EXPORT_KINDS, MAX_EXPORT_ROWS, type ExportFilters } from '../../pk-statistics/export.js';
import { AUTO_STAFF, engagement, labelStats, NO_STAFF, overview, pageTable, staffTable, type Inputs } from '../../pk-statistics/metrics.js';
import { loadInputs, staffNames, waitingNow } from '../../pk-statistics/queries.js';
import { groupUpsell, upsellCells, upsellWins, WIN_LIST_ROWS } from '../../pk-statistics/upsell.js';
import { ATTRIBUTION_DAYS, settleUpsell } from '../../../lib/upsell/events.js';
import { DAY_MS, type Mode, type Range } from '../../pk-statistics/time.js';
import { assertPageRoleMany, pagesWithRole, resolvePages, STATS_DENIED, type ResolvedPages } from '../../pk-statistics/scope.js';
import { requireRole, STATS_ROLE } from '../../access.js';
import { audit } from '../../audit.js';
import type { AppEnv } from '../../auth-middleware.js';
import { HttpError, idParam, parseBody } from '../../util.js';

export const pkStatisticsRoutes = new Hono<AppEnv>();
// Thống kê chỉ Quản lý trở lên: chặn cả nhóm, từng gian còn kiểm lại ở resolvePages
pkStatisticsRoutes.use('*', requireRole(STATS_ROLE, STATS_DENIED));

/** Tối đa 180 ngày như Pancake (cộng một ngày dung sai cho giờ lẻ). */
const MAX_SPAN_MS = 181 * DAY_MS;
const TABS = ['overview', 'page', 'user', 'engagement', 'tag', 'call-center', 'ads', 'feedback'] as const;
const UNSUPPORTED = 'Chưa hỗ trợ';

const COST_NOTE = 'botHub chưa có nguồn chi phí quảng cáo';
const NO_MARKETPLACE_REVIEWS = 'Chưa nhận đánh giá từ app sàn';
const csvIds = z
  .string()
  .regex(/^\d+(,\d+)*$/, 'Danh sách mã không hợp lệ')
  .transform((s) => [...new Set(s.split(',').map(Number))])
  .refine((a) => a.length <= 100 && a.every((n) => Number.isSafeInteger(n) && n > 0), 'Danh sách mã không hợp lệ');
const isoTime = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'Thời gian không hợp lệ');

const querySchema = z.object({
  page_ids: csvIds,
  from: isoTime,
  to: isoTime,
  mode: z.enum(['day', 'hour']).default('day'),
  user_ids: csvIds.optional(),
});

function rangeOf(from: string, to: string): Range {
  const r = { from: Date.parse(from), to: Date.parse(to) };
  if (!(r.to > r.from)) throw new HttpError(400, 'Khoảng thời gian không hợp lệ');
  if (r.to - r.from > MAX_SPAN_MS) throw new HttpError(400, 'Chỉ xem được tối đa 180 ngày');
  return r;
}

interface Ctx {
  scope: ResolvedPages;
  range: Range;
  mode: Mode;
  inputs: Inputs;
  /** Nhân viên được tính (null = cả đội) */
  only: Set<number> | null;
  selfOnly: boolean;
}

/** Đọc tham số chung (gian, khoảng thời gian) và kiểm quyền; chưa nạp số liệu. */
async function scoped(c: Context<AppEnv>) {
  const parsed = querySchema.safeParse(c.req.query());
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Tham số không hợp lệ');
  const q = parsed.data;
  const user = c.get('user');
  const scope = await resolvePages(user, q.page_ids);
  return { q, user, scope, range: rangeOf(q.from, q.to) };
}

async function context(c: Context<AppEnv>): Promise<Ctx> {
  const { q, user, scope, range } = await scoped(c);
  const selfOnly = scope.role === 'agent';
  const only = selfOnly ? new Set([user.id]) : q.user_ids ? new Set(q.user_ids) : null;
  return { scope, range, mode: q.mode, inputs: await loadInputs(scope.ids, range), only, selfOnly };
}

/** Tên hiện cho một mã nhân viên. Mã NO_STAFF là tin trang gửi ngoài botHub (Pancake, app của sàn, tin tự động): botHub không biết ai gửi. */
const OUTSIDE_LABEL = 'Trả lời ngoài botHub';
/** Mã AUTO_STAFF: thẻ do sàn tự gửi và tin trả lời đến trong vài giây (máy gửi). */
const AUTO_LABEL = 'Tin tự động';
const staffLabel = (names: Map<number, string>, id: number): string => names.get(id) ?? (id === NO_STAFF ? OUTSIDE_LABEL : id === AUTO_STAFF ? AUTO_LABEL : 'Nhân viên đã xoá');

const header = (x: Ctx) => ({ role: x.scope.role, self_only: x.selfOnly, range: x.range, pages: x.scope.pages });

/** Nhân viên có tin trong kỳ (để chọn lọc "Tất cả tài khoản") kèm tên. */
async function staffOptions(x: Ctx, extra: number[] = []): Promise<{ id: number; name: string }[]> {
  const ids = new Set<number>(extra);
  for (const m of x.inputs.msgs) if (m.sender === 'staff' && m.staff !== null) ids.add(m.staff);
  const names = await staffNames([...ids]);
  return [...ids]
    .filter((id) => !x.selfOnly || id === x.scope.userId)
    .map((id) => ({ id, name: names.get(id) ?? 'Nhân viên đã xoá' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'));
}

pkStatisticsRoutes.get('/export', async (c) => {
  const q = z.object({ page_ids: csvIds }).safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, 'Danh sách gian không hợp lệ');
  const scope = await resolvePages(c.get('user'), q.data.page_ids);
  assertPageRoleMany(scope, 'admin', 'Chỉ Quản trị xem được lịch sử sao lưu');
  const rows = await query(
    `SELECT e.id, e.from_at, e.to_at, e.filters, e.status, e.row_count, e.file_name, e.error, e.created_at, u.display_name AS requested_by
     FROM pk_stat_exports e LEFT JOIN users u ON u.id = e.requested_by
     WHERE e.page_ids && $1::bigint[] ORDER BY e.created_at DESC LIMIT 50`,
    [scope.ids],
  );
  return c.json({ exports: rows });
});

const exportBody = z.object({
  page_ids: z.array(z.number().int().positive()).min(1).max(50),
  from: isoTime,
  to: isoTime,
  kinds: z.array(z.enum(EXPORT_KINDS)).max(4).default([]),
  label_ids: z.array(z.number().int().positive()).max(100).default([]),
  format: z.enum(['csv', 'phones_txt']).default('csv'),
});

pkStatisticsRoutes.post('/export', async (c) => {
  const body = await parseBody(c, exportBody);
  const user = c.get('user');
  const scope = await resolvePages(user, [...new Set(body.page_ids)]);
  assertPageRoleMany(scope, 'admin', 'Chỉ Quản trị tạo được yêu cầu sao lưu');
  const range = rangeOf(body.from, body.to);
  const filters: ExportFilters = { kinds: body.kinds, label_ids: body.label_ids, format: body.format };
  const n = await countExportRows(scope.ids, range, filters);
  if (n > MAX_EXPORT_ROWS) throw new HttpError(400, `Có ${n} tin, vượt mức ${MAX_EXPORT_ROWS}. Chọn khoảng thời gian ngắn hơn.`);
  const file = await buildExport(scope.ids, range, filters);
  const row = await one<{ id: number }>(
    `INSERT INTO pk_stat_exports (requested_by, page_ids, from_at, to_at, filters, row_count, file_name, content)
     VALUES ($1, $2::bigint[], $3, $4, $5, $6, $7, $8) RETURNING id`,
    [user.id, scope.ids, new Date(range.from), new Date(range.to), JSON.stringify(filters), file.rows, file.fileName, file.content],
  );
  await query("DELETE FROM pk_stat_exports WHERE created_at < now() - interval '30 days'");
  await audit(user.id, 'STAT_EXPORT', 'pk_stat_export', row?.id ?? null, undefined, { page_ids: scope.ids, from: body.from, to: body.to, ...filters, rows: file.rows });
  return c.json({ id: row?.id, row_count: file.rows, file_name: file.fileName });
});

pkStatisticsRoutes.get('/export/:id/file', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const row = await one<{ page_ids: number[]; content: string | null; file_name: string | null; status: string }>('SELECT page_ids, content, file_name, status FROM pk_stat_exports WHERE id=$1', [id]);
  if (!row) throw new HttpError(404, 'Không thấy yêu cầu sao lưu');
  const scope = await resolvePages(user, row.page_ids.map(Number));
  assertPageRoleMany(scope, 'admin', 'Chỉ Quản trị tải được file sao lưu');
  if (row.status !== 'done' || row.content === null) throw new HttpError(404, 'File sao lưu đã hết hạn hoặc lỗi');
  await audit(user.id, 'STAT_EXPORT_DOWNLOAD', 'pk_stat_export', id);
  const name = (row.file_name ?? `sao-luu-${id}.csv`).replace(/[^A-Za-z0-9._-]/g, '_');
  return new Response(row.content, {
    headers: {
      'Content-Type': name.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
    },
  });
});

const refreshBody = z.object({ page_ids: z.array(z.number().int().positive()).min(1).max(100) });

/** Nút "Làm mới" của tab Đánh giá: lấy lại đánh giá từ Meta cho các gian đang xem (mỗi gian cách lần thử trước ít nhất một phút). */
pkStatisticsRoutes.post('/feedback/refresh', async (c) => {
  const body = await parseBody(c, refreshBody);
  const scope = await resolvePages(c.get('user'), [...new Set(body.page_ids)]);
  const results = await syncPageReviews({ pageIds: scope.ids, minGapMs: REVIEW_MANUAL_GAP_MS });
  return c.json({ synced: results.length, results });
});

/**
 * Mốc botHub bắt đầu ghi nhận các gian đang xem (hội thoại đầu tiên được tạo). Trước mốc này số liệu không đầy đủ,
 * và khách đã nhắn từ trước vẫn bị tính là "khách mới" ở lần nhắn đầu tiên sau mốc.
 */
pkStatisticsRoutes.get('/coverage', async (c) => {
  const q = z.object({ page_ids: csvIds }).safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, 'Danh sách gian không hợp lệ');
  const scope = await resolvePages(c.get('user'), q.data.page_ids);
  const row = await one<{ since: string | null }>('SELECT (extract(epoch from min(created_at)) * 1000)::bigint AS since FROM conversations WHERE page_id = ANY($1::bigint[])', [scope.ids]);
  return c.json({ since: row?.since == null ? null : Number(row.since) });
});

const scoreboardQuery = z.object({ page_ids: csvIds, weeks: z.coerce.number().int().min(1).max(MAX_WEEKS).default(8) });

/** Bảng điểm bot theo tuần: không lộ nội dung hội thoại, nhưng là số đo của cả đội nên từ Trưởng nhóm CS trở lên. */
pkStatisticsRoutes.get('/bot-scoreboard', async (c) => {
  const q = scoreboardQuery.safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, q.error.issues[0]?.message ?? 'Tham số không hợp lệ');
  const scope = await resolvePages(c.get('user'), q.data.page_ids);
  assertPageRoleMany(scope, 'lead', 'Chỉ Trưởng nhóm CS trở lên xem được bảng điểm bot');
  const now = Date.now();
  const [weeks, coverage] = await Promise.all([botScoreboard(scope.ids, q.data.weeks, now), botCoverage(scope.ids, await pagesWithRole(c.get('user'), 'lead'), q.data.weeks, now)]);
  return c.json({ role: scope.role, pages: scope.pages, weeks, coverage });
});

/** Dashboard Ads: có doanh thu và chi phí quảng cáo nên từ Trưởng nhóm CS trở lên. */
pkStatisticsRoutes.get('/ads-dashboard', async (c) => {
  const { scope, range } = await scoped(c);
  assertPageRoleMany(scope, 'lead', 'Chỉ Trưởng nhóm CS trở lên xem được Dashboard Ads');
  return c.json({ role: scope.role, range, pages: scope.pages, data: await adsDashboard(scope.ids, range) });
});

/**
 * Up AOV (gợi ý upsell, cross-sell, CTKM sau khi duyệt đơn): số lần thẻ hiện, số lần bấm "Chèn lời mời", và doanh số ghi nhận
 * theo từng loại cho nhân viên đã mời, theo nhân viên và theo ngày, kèm danh sách dòng hàng được ghi nhận để đối chiếu.
 * Cùng bộ lọc gian, ngày và nhân viên với các tab khác; Quản lý trở lên xem cả đội, vai thấp hơn (nếu vào được) chỉ thấy số của mình.
 */
pkStatisticsRoutes.get('/upsell', async (c) => {
  const { q, user, scope, range } = await scoped(c);
  const selfOnly = scope.role === 'agent';
  // Đơn vừa duyệt được chốt ngay lúc xem, không phải chờ lượt chạy nền
  await settleUpsell();
  const [cells, wins] = await Promise.all([upsellCells(scope.ids, range), upsellWins(scope.ids, range)]);
  const names = await staffNames([...new Set([...cells, ...wins].map((x) => x.staff))].filter((id) => id > 0));
  const visibleCells = selfOnly ? cells.filter((x) => x.staff === user.id) : cells;
  const visibleWins = selfOnly ? wins.filter((x) => x.staff === user.id) : wins;
  const only = selfOnly ? new Set([user.id]) : q.user_ids ? new Set(q.user_ids) : null;
  const data = groupUpsell(visibleCells, visibleWins, only);
  const label = (id: number): string => names.get(id) ?? 'Nhân viên đã xoá';
  const listed = (only ? visibleWins.filter((w) => only.has(w.staff)) : visibleWins);
  return c.json({
    role: scope.role,
    self_only: selfOnly,
    range,
    pages: scope.pages,
    attribution_days: ATTRIBUTION_DAYS,
    data: { ...data, byStaff: data.byStaff.map((s) => ({ ...s, name: label(s.staff) })) },
    wins: listed.slice(0, WIN_LIST_ROWS).map((w) => ({ id: w.id, at: w.at, staff: w.staff, name: label(w.staff), item: w.item, promo_name: w.promo_name, order_name: w.order_name, title: w.title, qty: w.qty, amount_vnd: w.amount_vnd, base_vnd: w.base_vnd, source: w.source })),
    wins_more: Math.max(0, listed.length - WIN_LIST_ROWS),
    staff: [...new Set([...visibleCells, ...visibleWins].map((x) => x.staff))].map((id) => ({ id, name: label(id) })).sort((a, b) => a.name.localeCompare(b.name, 'vi')),
  });
});

pkStatisticsRoutes.get('/:tab', async (c) => {
  const tab = c.req.param('tab') as (typeof TABS)[number];
  if (!TABS.includes(tab)) throw new HttpError(404, 'Không có tab này');
  if (tab === 'call-center') {
    const q = querySchema.pick({ page_ids: true }).safeParse(c.req.query());
    if (!q.success) throw new HttpError(400, 'Danh sách gian không hợp lệ');
    const scope = await resolvePages(c.get('user'), q.data.page_ids);
    return c.json({ role: scope.role, pages: scope.pages, unsupported: true, note: UNSUPPORTED });
  }
  if (tab === 'ads' || tab === 'feedback') {
    const { scope, range } = await scoped(c);
    const base = { role: scope.role, self_only: false, range, pages: scope.pages };
    if (tab === 'ads') return c.json({ ...base, data: await adsForPages(scope.ids, scope.pages, range), unsupported: { cost: COST_NOTE } });
    return c.json({ ...base, data: await reviewsForPages(scope.pages, range), unsupported: { marketplace: NO_MARKETPLACE_REVIEWS } });
  }
  const x = await context(c);
  const base = header(x);
  switch (tab) {
    case 'overview': {
      const data = overview(x.inputs, x.range, x.only);
      const names = await staffNames(data.topStaff.map((s) => s.staff));
      return c.json({
        ...base,
        data,
        waiting: await waitingNow(x.scope.ids),
        top_staff: data.topStaff.map((s) => ({ ...s, name: staffLabel(names, s.staff) })),
        unsupported: { rating: UNSUPPORTED, call_center: UNSUPPORTED },
      });
    }
    case 'page':
      return c.json({
        ...base,
        data: pageTable(x.inputs, x.range, x.mode),
        prev: pageTable(x.inputs, { from: x.range.from - (x.range.to - x.range.from), to: x.range.from }, 'day').total,
        unsupported: { web_login: UNSUPPORTED, web_guest: UNSUPPORTED },
      });
    case 'user': {
      const data = staffTable(x.inputs, x.range, x.mode, x.only);
      const names = await staffNames(data.byStaff.map((s) => s.staff));
      const team = x.selfOnly ? staffTable(x.inputs, x.range, 'day', null).total : null;
      return c.json({
        ...base,
        data: { ...data, names: Object.fromEntries(data.byStaff.map((s) => [s.staff, staffLabel(names, s.staff)])) },
        team_avg_resp_ms: team?.avgRespMs ?? null,
        staff: await staffOptions(x, x.inputs.orders?.flatMap((o) => (o.staff === null ? [] : [o.staff])) ?? []),
        unsupported: { msg_from_comment: UNSUPPORTED },
      });
    }
    case 'engagement': {
      const data = engagement(x.inputs, x.range, x.mode, x.only);
      const names = await staffNames(data.byStaff.map((s) => s.staff));
      return c.json({
        ...base,
        data: { ...data, byStaff: data.byStaff.map((s) => ({ ...s, name: staffLabel(names, s.staff) })) },
        staff: await staffOptions(x),
        unsupported: { orders: UNSUPPORTED, spam: UNSUPPORTED },
      });
    }
    default:
      return c.json({ ...base, data: labelStats(x.inputs, x.range, x.mode) });
  }
});
