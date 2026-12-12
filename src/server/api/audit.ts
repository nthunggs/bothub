// Nhật ký thao tác: chỉ Quản trị xem.
import { Hono } from 'hono';
import { z } from 'zod';
import { query } from '../../db/index.js';
import { requireAdmin, type AppEnv } from '../auth-middleware.js';
import { parseQuery } from '../util.js';

export const auditRoutes = new Hono<AppEnv>();
auditRoutes.use('*', requireAdmin);

auditRoutes.get('/', async (c) => {
  const q = parseQuery(c, z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }));
  const rows = await query(
    `SELECT a.id, a.action, a.entity, a.entity_id, a.before, a.after, a.created_at, u.display_name AS user_name
     FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT $1`,
    [q.limit],
  );
  return c.json({ entries: rows });
});
