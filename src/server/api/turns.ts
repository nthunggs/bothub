// Hội thoại: các lượt bot xử lý, đưa câu sửa vào sổ tay.
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query } from '../../db/index.js';
import { audit } from '../audit.js';
import { assertPageRole, pageScopeSql, requireRole } from '../access.js';
import type { AppEnv, AuthUser } from '../auth-middleware.js';
import { HttpError, idParam, parseQuery } from '../util.js';

export const turnRoutes = new Hono<AppEnv>();
// Trang Hội thoại: từ Trưởng nhóm CS trở lên, và chỉ thấy lượt của gian mình phụ trách
turnRoutes.use('*', requireRole('lead', 'Chỉ Trưởng nhóm CS trở lên xem được trang Hội thoại'));

const OUTCOMES = ['drafted', 'sent', 'handoff', 'blocked', 'skipped', 'error'] as const;

// Bộ lọc chung cho danh sách và bảng đếm: page, nguồn tin, từ khoá, mốc thời gian, cách nhân viên xử lý câu bot soạn
const filterQuery = z.object({
  page_id: z.coerce.number().int().positive().optional(),
  source: z.enum(['inbox', 'comment', 'private_reply']).optional(),
  q: z.string().trim().max(100).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  staff: z.enum(['verbatim', 'edited', 'discarded', 'none']).optional(),
});
const listQuery = filterQuery.extend({
  status: z.enum(OUTCOMES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.coerce.number().int().positive().optional(),
});

type TurnFilter = z.infer<typeof filterQuery> & { status?: string; cursor?: number };

/** Điều kiện WHERE (t = turns, p = pages) và tham số theo thứ tự; luôn kèm phạm vi gian của người xem. */
function turnWhere(user: AuthUser, f: TurnFilter): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const add = (v: unknown): string => {
    params.push(v);
    return `$${params.length}`;
  };
  const where: string[] = [];
  if (f.page_id) where.push(`t.page_id=${add(f.page_id)}`);
  if (f.status) where.push(`t.outcome=${add(f.status)}`);
  if (f.source) where.push(`t.source=${add(f.source)}`);
  if (f.from) where.push(`t.created_at >= ${add(f.from)}::timestamptz`);
  if (f.staff === 'none') where.push('t.staff_action IS NULL');
  else if (f.staff) where.push(`t.staff_action=${add(f.staff)}`);
  if (f.q) {
    const like = add(`%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    where.push(`(t.customer_message ILIKE ${like} OR t.draft_text ILIKE ${like} OR t.staff_final_text ILIKE ${like})`);
  }
  if (f.cursor) where.push(`t.id < ${add(f.cursor)}`);
  const scope = pageScopeSql(user, 'p', { param: params.length + 1, minRole: 'lead' });
  where.push(scope.sql);
  params.push(...scope.params);
  return { sql: where.join(' AND '), params };
}

turnRoutes.get('/', async (c) => {
  const q = parseQuery(c, listQuery);
  const w = turnWhere(c.get('user'), q);
  const rows = await query<{ id: number }>(
    `SELECT t.id, t.page_id, p.name AS page_name, p.platform, t.source, t.customer_name, t.customer_message, t.draft_text,
            t.staff_final_text, t.staff_action, t.outcome, t.outcome_reason, t.route, t.confidence, t.platform_rule_note, t.created_at
     FROM turns t JOIN pages p ON p.id = t.page_id
     WHERE ${w.sql}
     ORDER BY t.id DESC LIMIT $${w.params.length + 1}`,
    [...w.params, q.limit + 1],
  );
  const more = rows.length > q.limit;
  const items = more ? rows.slice(0, q.limit) : rows;
  return c.json({ items, next_cursor: more ? items[items.length - 1]!.id : null });
});

// Số lượt theo kết quả và theo cách nhân viên xử lý câu bot soạn; cùng bộ lọc với danh sách, trừ lọc kết quả và cách xử lý
turnRoutes.get('/counts', async (c) => {
  const f = parseQuery(c, filterQuery);
  const w = turnWhere(c.get('user'), { ...f, staff: undefined });
  const counts = await one<Record<string, number>>(
    `SELECT count(*)::int AS "all",
            ${OUTCOMES.map((o) => `count(*) FILTER (WHERE t.outcome='${o}')::int AS "${o}"`).join(',\n            ')},
            count(*) FILTER (WHERE t.staff_action='edited')::int AS "edited",
            count(*) FILTER (WHERE t.staff_action='discarded')::int AS "discarded"
     FROM turns t JOIN pages p ON p.id = t.page_id WHERE ${w.sql}`,
    w.params,
  );
  return c.json({ counts });
});

turnRoutes.get('/:id', async (c) => {
  const scope = pageScopeSql(c.get('user'), 'p', { param: 2, minRole: 'lead' });
  const row = await one(
    `SELECT t.id, t.page_id, p.name AS page_name, p.platform, t.bot_id, t.conversation_id, t.message_id, t.source, t.customer_name, t.customer_message,
            t.context_messages, t.route, t.draft_text, t.tools_used, t.guard_result, t.confidence, t.outcome, t.outcome_reason,
            t.staff_final_text, t.staff_action, t.platform_rule_note, t.input_tokens, t.output_tokens, t.cost_vnd, t.latency_ms, t.created_at
     FROM turns t JOIN pages p ON p.id = t.page_id WHERE t.id=$1 AND ${scope.sql}`,
    [idParam(c), ...scope.params],
  );
  if (!row) throw new HttpError(404, 'Không thấy lượt này');
  return c.json({ turn: row });
});

turnRoutes.post('/:id/to-suggestion', async (c) => {
  const id = idParam(c);
  const t = await one<{ id: number; page_id: number; bot_id: number | null; page_bot_id: number | null; customer_message: string; staff_final_text: string | null }>(
    'SELECT t.id, t.page_id, t.bot_id, p.bot_id AS page_bot_id, t.customer_message, t.staff_final_text FROM turns t JOIN pages p ON p.id=t.page_id WHERE t.id=$1',
    [id],
  );
  if (!t) throw new HttpError(404, 'Không thấy lượt này');
  await assertPageRole(c.get('user'), t.page_id, 'lead');
  if (!t.staff_final_text?.trim()) throw new HttpError(400, 'Lượt này chưa có câu nhân viên trả lời');
  const botId = t.bot_id ?? t.page_bot_id;
  if (!botId) throw new HttpError(400, 'Lượt này chưa gắn với bot nào');
  if (await one("SELECT 1 FROM kb_suggestions WHERE status='pending' AND $1 = ANY(source_turn_ids)", [id])) throw new HttpError(409, 'Lượt này đã có đề xuất đang chờ duyệt');
  const row = await one<{ id: number }>(
    `INSERT INTO kb_suggestions (bot_id, section, title, body, rationale, source_turn_ids)
     VALUES ($1,'template',$2,$3,$4,ARRAY[$5::bigint]) RETURNING id`,
    [botId, t.customer_message.slice(0, 200), t.staff_final_text.trim(), `Từ câu nhân viên trả lời ở lượt #${id}`, id],
  );
  await audit(c.get('user').id, 'TURN_TO_SUGGESTION', 'turn', id, undefined, { suggestion_id: row!.id });
  return c.json({ ok: true, suggestion_id: row!.id });
});
