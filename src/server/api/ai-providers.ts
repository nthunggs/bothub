// Kết nối AI theo thứ tự dự phòng. Chỉ bật được khi đã đạt bộ chấm.
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query, withTx } from '../../db/index.js';
import { decrypt, encrypt } from '../../lib/crypto.js';
import { pingProvider } from '../external.js';
import { audit } from '../audit.js';
import { requireAdmin, type AppEnv } from '../auth-middleware.js';
import { log } from '../logger.js';
import { buildUpdate, HttpError, idParam, parseBody, safeLast4 } from '../util.js';

export const aiProviderRoutes = new Hono<AppEnv>();
aiProviderRoutes.use('*', requireAdmin);

const MIN_EVAL_SCORE = 90;

interface ProviderRow {
  id: number;
  name: string;
  kind: 'anthropic' | 'openai_compatible';
  base_url: string | null;
  model: string;
  api_key_enc: string | null;
  position: number;
  enabled: boolean;
  eval_score: string | null; // NUMERIC về dạng chuỗi
  eval_price_errors: number | null;
  eval_at: string | null;
  monthly_budget_vnd: string | null; // BIGINT về dạng chuỗi
}

function publicProvider(r: ProviderRow) {
  const enc = r.api_key_enc;
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    base_url: r.base_url,
    model: r.model,
    position: r.position,
    enabled: r.enabled,
    eval_score: r.eval_score === null ? null : Number(r.eval_score),
    eval_price_errors: r.eval_price_errors,
    eval_at: r.eval_at,
    monthly_budget_vnd: r.monthly_budget_vnd === null ? null : Number(r.monthly_budget_vnd),
    has_key: !!enc,
    last4: enc ? safeLast4(() => decrypt(enc)) : null,
    can_enable: r.eval_score !== null && Number(r.eval_score) >= MIN_EVAL_SCORE && r.eval_price_errors === 0,
  };
}

const urlField = z.string().trim().url().max(300).refine((u) => /^https?:\/\//.test(u), 'Địa chỉ phải bắt đầu bằng http hoặc https');
const fields = {
  name: z.string().trim().min(1).max(80),
  kind: z.enum(['anthropic', 'openai_compatible']),
  base_url: urlField.nullish(),
  model: z.string().trim().min(1).max(120),
  api_key: z.string().trim().min(8).max(500),
  position: z.number().int().min(0).max(10000),
  monthly_budget_vnd: z.number().int().min(0).nullish(),
};

aiProviderRoutes.get('/', async (c) => {
  const rows = await query<ProviderRow>('SELECT * FROM ai_providers ORDER BY position, id');
  return c.json({ providers: rows.map(publicProvider) });
});

aiProviderRoutes.post('/', async (c) => {
  const b = await parseBody(c, z.object({ ...fields, position: fields.position.optional(), api_key: fields.api_key.optional() }));
  if (b.kind === 'openai_compatible' && !b.base_url) throw new HttpError(400, 'AI kiểu OpenAI cần địa chỉ kết nối');
  const row = await one<ProviderRow>(
    `INSERT INTO ai_providers (name, kind, base_url, model, api_key_enc, position, monthly_budget_vnd, enabled)
     VALUES ($1,$2,$3,$4,$5, COALESCE($6, (SELECT COALESCE(max(position),0)+10 FROM ai_providers)), $7, false) RETURNING *`,
    [b.name, b.kind, b.base_url ?? null, b.model, b.api_key ? encrypt(b.api_key) : null, b.position ?? null, b.monthly_budget_vnd ?? null],
  );
  await audit(c.get('user').id, 'AI_PROVIDER_CREATE', 'ai_provider', row!.id, undefined, { name: b.name, kind: b.kind, model: b.model, base_url: b.base_url ?? null });
  return c.json({ provider: publicProvider(row!) });
});

// Đổi thứ tự: nhận danh sách id theo thứ tự mới
aiProviderRoutes.post('/reorder', async (c) => {
  const { ids } = await parseBody(c, z.object({ ids: z.array(z.coerce.number().int().positive()).min(1).max(50) }));
  if (new Set(ids).size !== ids.length) throw new HttpError(400, 'Danh sách có mã trùng');
  const before = await query<{ id: number; position: number }>('SELECT id, position FROM ai_providers ORDER BY position, id');
  if (before.length !== ids.length || !before.every((r) => ids.includes(r.id))) throw new HttpError(400, 'Danh sách không khớp với các AI hiện có');
  await withTx(async (cl) => {
    for (let i = 0; i < ids.length; i++) await cl.query('UPDATE ai_providers SET position=$2, updated_at=now() WHERE id=$1', [ids[i], (i + 1) * 10]);
  });
  await audit(c.get('user').id, 'AI_PROVIDER_REORDER', 'ai_provider', null, before.map((r) => r.id), ids);
  return c.json({ ok: true });
});

aiProviderRoutes.patch('/:id', async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, z.object({ ...fields, enabled: z.boolean() }).partial());
  const old = await one<ProviderRow>('SELECT * FROM ai_providers WHERE id=$1', [id]);
  if (!old) throw new HttpError(404, 'Không thấy AI');
  const kind = b.kind ?? old.kind;
  const baseUrl = b.base_url === undefined ? old.base_url : b.base_url;
  if (kind === 'openai_compatible' && !baseUrl) throw new HttpError(400, 'AI kiểu OpenAI cần địa chỉ kết nối');

  // Đổi model, địa chỉ hoặc khoá thì điểm chấm cũ không còn đúng: xoá điểm và tắt
  const identityChanged = (b.model !== undefined && b.model !== old.model) || (b.kind !== undefined && b.kind !== old.kind) || (b.base_url !== undefined && b.base_url !== old.base_url) || b.api_key !== undefined;
  let enabled = b.enabled;
  if (identityChanged) enabled = b.enabled === true ? undefined : false;
  if (enabled === true) {
    const ok = old.eval_score !== null && Number(old.eval_score) >= MIN_EVAL_SCORE && old.eval_price_errors === 0;
    if (!ok) throw new HttpError(409, 'Chưa đạt bộ chấm');
  }
  if (b.enabled === true && identityChanged) throw new HttpError(409, 'Chưa đạt bộ chấm');

  const patch: Record<string, unknown> = {
    name: b.name,
    kind: b.kind,
    base_url: b.base_url === undefined ? undefined : b.base_url,
    model: b.model,
    position: b.position,
    monthly_budget_vnd: b.monthly_budget_vnd,
    enabled,
    api_key_enc: b.api_key === undefined ? undefined : encrypt(b.api_key),
  };
  if (identityChanged) Object.assign(patch, { eval_score: null, eval_price_errors: null, eval_at: null });
  const upd = buildUpdate('ai_providers', id, patch);
  if (!upd) return c.json({ provider: publicProvider(old) });
  const row = await one<ProviderRow>(upd.text, upd.params);
  await audit(
    c.get('user').id,
    'AI_PROVIDER_UPDATE',
    'ai_provider',
    id,
    { name: old.name, model: old.model, base_url: old.base_url, enabled: old.enabled },
    { name: row!.name, model: row!.model, base_url: row!.base_url, enabled: row!.enabled, key_changed: b.api_key !== undefined },
  );
  return c.json({ provider: publicProvider(row!) });
});

aiProviderRoutes.delete('/:id', async (c) => {
  const id = idParam(c);
  const old = await one<ProviderRow>('DELETE FROM ai_providers WHERE id=$1 RETURNING *', [id]);
  if (!old) throw new HttpError(404, 'Không thấy AI');
  await audit(c.get('user').id, 'AI_PROVIDER_DELETE', 'ai_provider', id, { name: old.name, model: old.model });
  return c.json({ ok: true });
});

aiProviderRoutes.post('/:id/ping', async (c) => {
  const id = idParam(c);
  const row = await one<ProviderRow>('SELECT * FROM ai_providers WHERE id=$1', [id]);
  if (!row) throw new HttpError(404, 'Không thấy AI');
  try {
    return c.json(await pingProvider(row as unknown as Record<string, unknown>));
  } catch (e) {
    log.warn({ err: (e as Error).message, providerId: id }, 'Kiểm AI lỗi');
    return c.json({ ok: false, note: 'Không kết nối được AI' });
  }
});

// Bộ chấm chạy ở terminal vì lâu và tốn tiền; trang chỉ chỉ lệnh
aiProviderRoutes.post('/:id/eval', async (c) => {
  const id = idParam(c);
  if (!(await one('SELECT 1 FROM ai_providers WHERE id=$1', [id]))) throw new HttpError(404, 'Không thấy AI');
  throw new HttpError(501, 'Bộ chấm chạy trong terminal', { command: `npm run eval -- --provider ${id}` });
});

// Danh sách model của AI kiểu OpenAI (ví dụ 9router) để chọn
aiProviderRoutes.get('/:id/models', async (c) => {
  const id = idParam(c);
  const row = await one<ProviderRow>('SELECT * FROM ai_providers WHERE id=$1', [id]);
  if (!row) throw new HttpError(404, 'Không thấy AI');
  if (row.kind !== 'openai_compatible' || !row.base_url) throw new HttpError(400, 'Chỉ lấy được danh sách model của AI kiểu OpenAI');
  try {
    const headers: Record<string, string> = {};
    if (row.api_key_enc) headers.Authorization = `Bearer ${decrypt(row.api_key_enc)}`;
    const res = await fetch(`${row.base_url.replace(/\/$/, '')}/models`, { headers, redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`mã ${res.status}`);
    const json = (await res.json()) as { data?: { id?: unknown }[] };
    const models = (json.data ?? []).map((m) => m.id).filter((m): m is string => typeof m === 'string').slice(0, 300);
    return c.json({ models });
  } catch (e) {
    log.warn({ err: (e as Error).message, providerId: id }, 'Lấy danh sách model lỗi');
    throw new HttpError(502, 'Không lấy được danh sách model');
  }
});
