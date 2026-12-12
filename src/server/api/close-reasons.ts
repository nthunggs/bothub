// Lý do không chốt của hội thoại từ quảng cáo: Cài đặt (danh sách lý do, giờ AI chấm mỗi ngày, cửa sổ tính đơn) cho Quản trị,
// và ô xem/sửa lý do trong cửa sổ chat cho người có quyền ở gian đó.
import { Hono } from 'hono';
import { z } from 'zod';
import { getSetting, one, query, setSetting } from '../../db/index.js';
import { CLOSE_REASON_KEYS, DEFAULT_CLOSE_REASONS, loadCloseReasonSettings, type CloseReason } from '../../lib/ads/close-reasons.js';
import { assertPageRole, requireRole } from '../access.js';
import { audit } from '../audit.js';
import type { AppEnv } from '../auth-middleware.js';
import { LAST_RUN_KEY } from '../close-reasons/runner.js';
import { HttpError, idParam, parseBody } from '../util.js';

export const closeReasonRoutes = new Hono<AppEnv>();
const admin = requireRole('admin', 'Chỉ Quản trị đổi được cài đặt lý do không chốt');
/** Worker đọc khoá này mỗi phút để chạy một lượt chấm theo yêu cầu */
export const RUN_REQUEST_KEY = 'close_reason_run_requested';

/** Mã lý do mới sinh từ nhãn: chữ thường không dấu, nối gạch dưới; trùng thì thêm số. */
export function reasonKeyOf(label: string, taken: Set<string>): string {
  const base = label.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'ly_do';
  let key = base.length < 2 ? `${base}_x` : base;
  for (let i = 2; taken.has(key); i++) key = `${base}_${i}`;
  return key;
}

async function settingsView() {
  const s = await loadCloseReasonSettings();
  return {
    reasons: s.reasons, enabled: s.enabled, run_hour: s.runHour, max_per_run: s.maxPerRun, attribution_days: s.attributionDays, flag_no_order_days: s.flagNoOrderDays, flag_meta_ratio: s.flagMetaRatio,
    last_run: await getSetting<unknown>(LAST_RUN_KEY, null),
    run_requested: Boolean(await getSetting<string>(RUN_REQUEST_KEY, '')),
  };
}

closeReasonRoutes.get('/settings', admin, async (c) => c.json(await settingsView()));

const SettingsPatch = z
  .object({
    /** Mục có key là lý do đang có (đổi nhãn); không có key là lý do mới */
    reasons: z.array(z.object({ key: z.string().trim().max(40).optional(), label: z.string().trim().min(1).max(80) })).min(2).max(30),
    enabled: z.boolean(),
    run_hour: z.number().int().min(0).max(23),
    max_per_run: z.number().int().min(1).max(2000),
    attribution_days: z.number().int().min(1).max(30),
    flag_no_order_days: z.number().int().min(1).max(14),
    flag_meta_ratio: z.number().int().min(2).max(20),
  })
  .partial()
  .strict();

closeReasonRoutes.put('/settings', admin, async (c) => {
  const b = await parseBody(c, SettingsPatch);
  const before = await loadCloseReasonSettings();
  const k = CLOSE_REASON_KEYS;
  const changed: Record<string, unknown> = {};
  if (b.reasons) {
    const known = new Set(before.reasons.map((r) => r.key));
    const taken = new Set<string>();
    const list: CloseReason[] = [];
    for (const r of b.reasons) {
      // Chỉ giữ mã đã có; mã lạ gửi lên bị bỏ và sinh lại từ nhãn, để mã luôn do máy chủ đặt
      const key = r.key && known.has(r.key) && !taken.has(r.key) ? r.key : reasonKeyOf(r.label, new Set([...known, ...taken]));
      taken.add(key);
      list.push({ key, label: r.label });
    }
    await setSetting(k.reasons, list);
    changed.reasons = list.map((r) => r.label);
  }
  if (b.enabled !== undefined && b.enabled !== before.enabled) { await setSetting(k.enabled, b.enabled); changed.enabled = b.enabled; }
  if (b.run_hour !== undefined && b.run_hour !== before.runHour) { await setSetting(k.runHour, b.run_hour); changed.run_hour = b.run_hour; }
  if (b.max_per_run !== undefined && b.max_per_run !== before.maxPerRun) { await setSetting(k.maxPerRun, b.max_per_run); changed.max_per_run = b.max_per_run; }
  if (b.attribution_days !== undefined && b.attribution_days !== before.attributionDays) { await setSetting(k.attributionDays, b.attribution_days); changed.attribution_days = b.attribution_days; }
  if (b.flag_no_order_days !== undefined && b.flag_no_order_days !== before.flagNoOrderDays) { await setSetting(k.flagNoOrderDays, b.flag_no_order_days); changed.flag_no_order_days = b.flag_no_order_days; }
  if (b.flag_meta_ratio !== undefined && b.flag_meta_ratio !== before.flagMetaRatio) { await setSetting(k.flagMetaRatio, b.flag_meta_ratio); changed.flag_meta_ratio = b.flag_meta_ratio; }
  if (Object.keys(changed).length) await audit(c.get('user').id, 'CLOSE_REASON_SETTINGS', 'settings', null, undefined, changed);
  return c.json(await settingsView());
});

closeReasonRoutes.post('/settings/reset-reasons', admin, async (c) => {
  await setSetting(CLOSE_REASON_KEYS.reasons, DEFAULT_CLOSE_REASONS);
  await audit(c.get('user').id, 'CLOSE_REASON_SETTINGS', 'settings', null, undefined, { reasons: 'về mặc định' });
  return c.json(await settingsView());
});

closeReasonRoutes.post('/run', admin, async (c) => {
  await setSetting(RUN_REQUEST_KEY, new Date().toISOString());
  await audit(c.get('user').id, 'CLOSE_REASON_RUN', 'settings', null);
  return c.json(await settingsView());
});

interface ConvRow {
  page_id: number;
  ad_id: string | null;
  has_order: boolean;
}
const convOf = (id: number) =>
  one<ConvRow>(
    `SELECT c.page_id::int AS page_id,
            (SELECT t.ad_id FROM conversation_ad_touches t WHERE t.conversation_id = c.id AND t.kind = 'ad' ORDER BY t.at DESC LIMIT 1) AS ad_id,
            EXISTS (SELECT 1 FROM conversation_sapo_orders so WHERE so.conversation_id = c.id AND NOT so.cancelled
              AND so.created_on >= COALESCE((SELECT max(t.at) FROM conversation_ad_touches t WHERE t.conversation_id = c.id AND t.kind = 'ad'), 'epoch')) AS has_order
     FROM conversations c WHERE c.id=$1`,
    [id],
  );

async function convView(id: number) {
  const s = await loadCloseReasonSettings();
  const conv = (await convOf(id))!;
  const r = await one<{ reason_key: string; note: string | null; decided_by: 'ai' | 'staff'; decided_at: string; user_name: string | null }>(
    `SELECT r.reason_key, r.note, r.decided_by, r.decided_at, u.display_name AS user_name FROM conversation_close_reasons r LEFT JOIN users u ON u.id = r.user_id WHERE r.conversation_id=$1`,
    [id],
  );
  return { ad_id: conv.ad_id, has_order: conv.has_order, reasons: s.reasons, reason: r ? { key: r.reason_key, label: s.reasons.find((x) => x.key === r.reason_key)?.label ?? r.reason_key, note: r.note, by: r.decided_by, at: r.decided_at, user_name: r.user_name } : null };
}

async function guard(c: { get: (k: 'user') => AppEnv['Variables']['user'] }, id: number): Promise<ConvRow> {
  const conv = await convOf(id);
  if (!conv) throw new HttpError(404, 'Không thấy hội thoại');
  await assertPageRole(c.get('user'), conv.page_id, 'agent');
  return conv;
}

closeReasonRoutes.get('/conversations/:id', async (c) => {
  const id = idParam(c);
  await guard(c, id);
  return c.json(await convView(id));
});

closeReasonRoutes.put('/conversations/:id', async (c) => {
  const id = idParam(c);
  const conv = await guard(c, id);
  const b = await parseBody(c, z.object({ reason_key: z.string().trim().max(40).nullable() }).strict());
  if (b.reason_key === null) {
    await query('DELETE FROM conversation_close_reasons WHERE conversation_id=$1', [id]);
  } else {
    const s = await loadCloseReasonSettings();
    if (!s.reasons.some((r) => r.key === b.reason_key)) throw new HttpError(400, 'Lý do không có trong danh sách');
    await query(
      `INSERT INTO conversation_close_reasons (conversation_id, ad_id, reason_key, note, decided_by, user_id, decided_at) VALUES ($1,$2,$3,NULL,'staff',$4,now())
       ON CONFLICT (conversation_id) DO UPDATE SET ad_id=EXCLUDED.ad_id, reason_key=EXCLUDED.reason_key, note=NULL, decided_by='staff', user_id=EXCLUDED.user_id, decided_at=now()`,
      [id, conv.ad_id, b.reason_key, c.get('user').id],
    );
  }
  return c.json(await convView(id));
});
