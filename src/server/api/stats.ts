// Số liệu trang chủ: hôm nay, tiền AI tháng này, 24 giờ gần nhất.
import { Hono } from 'hono';
import { getSetting, one, query } from '../../db/index.js';
import { pageScopeSql, requireRole } from '../access.js';
import type { AppEnv } from '../auth-middleware.js';
import { monthTranslateCostVnd } from '../../lib/translate/usage.js';
import { MONTH_START_SQL, TODAY_START_SQL } from '../util.js';

export const statRoutes = new Hono<AppEnv>();
statRoutes.use('*', requireRole('lead', 'Chỉ Trưởng nhóm CS trở lên xem số liệu'));

statRoutes.get('/today', async (c) => {
  // Số lượt bot chỉ tính các gian trong phạm vi của người xem; tiền AI và hàng đợi duyệt sổ tay là số chung của cả hệ thống
  const scope = pageScopeSql(c.get('user'), 'p', { minRole: 'lead' });
  const inScope = `turns.page_id IN (SELECT p.id FROM pages p WHERE ${scope.sql})`;
  const t = await one<Record<string, number>>(
    `SELECT count(*) FILTER (WHERE outcome='drafted')::int AS drafted,
            count(*) FILTER (WHERE outcome='sent')::int AS sent,
            count(*) FILTER (WHERE outcome='handoff')::int AS handoff,
            count(*) FILTER (WHERE outcome='blocked')::int AS blocked,
            count(*)::int AS "customerMessages",
            count(*) FILTER (WHERE staff_action='verbatim')::int AS "staffVerbatim",
            count(*) FILTER (WHERE staff_action='edited')::int AS "staffEdited",
            count(*) FILTER (WHERE staff_action='discarded')::int AS "staffDiscarded",
            count(*) FILTER (WHERE route='handoff' OR outcome='error')::int AS unanswered
     FROM turns WHERE created_at >= ${TODAY_START_SQL} AND ${inScope}`,
    scope.params,
  );
  const cost = await one<{ cost: string | null }>(`SELECT sum(cost_vnd)::text AS cost FROM usage_daily WHERE day >= (${MONTH_START_SQL})::date`);
  const pending = await one<{ n: number }>("SELECT count(*)::int AS n FROM kb_suggestions WHERE status='pending'");
  const hourly = await query<{ hour: string; total: number; bot: number }>(
    `SELECT h AS hour, count(t.id)::int AS total, (count(t.id) FILTER (WHERE t.outcome IN ('drafted','sent')))::int AS bot
     FROM generate_series(date_trunc('hour', now()) - interval '23 hours', date_trunc('hour', now()), interval '1 hour') h
     LEFT JOIN turns t ON t.created_at >= h AND t.created_at < h + interval '1 hour' AND t.page_id IN (SELECT p.id FROM pages p WHERE ${scope.sql})
     GROUP BY h ORDER BY h`,
    scope.params,
  );
  return c.json({
    ...t,
    costMonthVnd: Math.round(Number(cost?.cost ?? 0)),
    // Trong tiền AI tháng này: phần của Translator (dịch)
    costTranslateMonthVnd: await monthTranslateCostVnd(),
    budgetVnd: Number(await getSetting<number>('ai_budget_vnd', 0)),
    globalKill: (await getSetting<boolean>('global_kill', false)) === true,
    pendingSuggestions: pending?.n ?? 0,
    hourly,
  });
});
