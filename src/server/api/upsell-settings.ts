// Up AOV của từng bot (chỉ Quản trị), mở từ Bot › Cài đặt bot › nút "Up AOV" của mỗi bot: dán link nguồn (Lark Base hoặc Google Sheets, tự nhận loại),
// bấm "Đồng bộ ngay", xem giờ đồng bộ gần nhất, số dòng hợp lệ, danh sách dòng cần sửa và phần đang áp dụng. botHub chỉ đọc nguồn, không ghi vào nguồn.
// Link và trạng thái nằm trong bot_upsell_sources; dữ liệu đồng bộ do lib/upsell/sync.ts ghi.
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query } from '../../db/index.js';
import { integ } from '../../lib/integration-config.js';
import { vnToday } from '../../lib/upsell/suggest.js';
import { loadSource, loadState, removeSource, saveSource, SYNC_EVERY_MS, syncUpsell, type SyncDeps, type SyncState } from '../../lib/upsell/sync.js';
import { parseSourceLink } from '../../lib/upsell/source-link.js';
import { TEMPLATE_FILE_NAME, upsellTemplateSheets } from '../../lib/upsell/template.js';
import { requireRole } from '../access.js';
import { audit } from '../audit.js';
import type { AppEnv } from '../auth-middleware.js';
import { HttpError, idParam, parseBody } from '../util.js';

/** Hai lần bấm "Đồng bộ ngay" của cùng một bot cách nhau ít nhất chừng này (Lark, Google và Sapo có giới hạn số lần gọi) */
export const MANUAL_GAP_MS = 10_000;

/** Số CTKM còn hạn tối đa liệt kê trong hộp Up AOV */
export const LIVE_PROMOS_SHOWN = 20;

/** Những gì nhân viên và bot đang dùng của bot này: số cặp gợi ý đang bật; CTKM đang bật còn hạn hôm nay (giờ Việt Nam), chưa tới ngày, đã hết hạn */
async function applied(botId: number, nowMs: number): Promise<Record<string, unknown>> {
  const today = vnToday(nowMs);
  const [pairs, counts, live] = await Promise.all([
    one<{ n: number }>('SELECT count(*)::int AS n FROM upsell_pairs WHERE bot_id=$1 AND enabled', [botId]),
    one<{ live: number; upcoming: number; expired: number }>(
      `SELECT count(*) FILTER (WHERE date_from <= $2::date AND date_to >= $2::date)::int AS live,
              count(*) FILTER (WHERE date_from > $2::date)::int AS upcoming,
              count(*) FILTER (WHERE date_to < $2::date)::int AS expired
       FROM upsell_promos WHERE bot_id=$1 AND enabled`,
      [botId, today],
    ),
    query<{ name: string; date_to: string; channels: string[] }>(
      `SELECT name, date_to::text AS date_to, channels FROM upsell_promos
       WHERE bot_id=$1 AND enabled AND date_from <= $2::date AND date_to >= $2::date ORDER BY date_to, id LIMIT ${LIVE_PROMOS_SHOWN}`,
      [botId, today],
    ),
  ]);
  return { pairs_enabled: pairs?.n ?? 0, promos_live: live, promos_live_count: counts?.live ?? 0, promos_upcoming: counts?.upcoming ?? 0, promos_expired: counts?.expired ?? 0 };
}

async function view(botId: number, nowMs: number): Promise<Record<string, unknown>> {
  const [source, state, nowApplied] = await Promise.all([loadSource(botId), loadState(botId), applied(botId, nowMs)]);
  const e = integ();
  return {
    bot_id: botId,
    link: source?.url ?? null,
    kind: source?.kind ?? null,
    lark_ready: Boolean(e.LARK_APP_ID && e.LARK_APP_SECRET),
    every_minutes: SYNC_EVERY_MS / 60_000,
    /** Lỗi gần nhất là chưa được cấp quyền đọc nguồn: giao diện hiện cách chia sẻ */
    no_permission: state.errorKind === 'no_permission',
    state,
    applied: nowApplied,
    template: { file_name: TEMPLATE_FILE_NAME, sheets: upsellTemplateSheets() },
  };
}

/** Dòng tóm tắt của một bot cho danh sách bot: chưa có nguồn, số gợi ý và CTKM đang bật, hoặc lỗi đồng bộ gần nhất */
interface Brief {
  kind: 'lark_base' | 'google_sheets' | null;
  ok: boolean;
  error: string | null;
  synced: boolean;
  pairs_enabled: number;
  promos_enabled: number;
}

async function briefs(nowMs: number): Promise<Record<string, Brief>> {
  const today = vnToday(nowMs);
  const rows = await query<{ bot_id: string; kind: Brief['kind']; state: Partial<SyncState> | null; pairs_enabled: number; promos_enabled: number }>(
    `SELECT b.id::text AS bot_id, s.kind, s.state,
            (SELECT count(*)::int FROM upsell_pairs p WHERE p.bot_id = b.id AND p.enabled) AS pairs_enabled,
            (SELECT count(*)::int FROM upsell_promos m WHERE m.bot_id = b.id AND m.enabled AND m.date_to >= $1::date) AS promos_enabled
     FROM bots b LEFT JOIN bot_upsell_sources s ON s.bot_id = b.id ORDER BY b.id`,
    [today],
  );
  return Object.fromEntries(rows.map((r) => [r.bot_id, { kind: r.kind, ok: r.state?.ok === true, error: r.state?.error ?? null, synced: !!r.state?.okAt, pairs_enabled: r.pairs_enabled, promos_enabled: r.promos_enabled }]));
}

async function assertBot(id: number): Promise<void> {
  if (!(await one('SELECT 1 FROM bots WHERE id=$1', [id]))) throw new HttpError(404, 'Không thấy bot');
}

export function upsellSettingsRoutes(deps: SyncDeps = {}): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  r.use('*', requireRole('admin', 'Chỉ Quản trị xem và đổi được cài đặt Up AOV'));
  r.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    await next();
  });
  const lastManual = new Map<number, number>();
  const now = (): number => (deps.now ?? Date.now)();

  /** Tóm tắt Up AOV của mọi bot, cho dòng trạng thái ở danh sách bot */
  r.get('/summary', async (c) => c.json({ bots: await briefs(now()) }));

  r.get('/bots/:id', async (c) => {
    const id = idParam(c);
    await assertBot(id);
    return c.json(await view(id, now()));
  });

  /** Dán link mới (hoặc để trống để gỡ link và xoá dữ liệu đã đồng bộ của bot), rồi đồng bộ ngay */
  r.put('/bots/:id/link', async (c) => {
    const id = idParam(c);
    await assertBot(id);
    const body = await parseBody(c, z.object({ url: z.string().max(500) }));
    const user = c.get('user');
    if (body.url.trim() === '') {
      const before = await loadSource(id);
      await removeSource(id);
      await audit(user.id, 'UPSELL_LINK_REMOVE', 'bot', id, before ? { kind: before.kind } : undefined);
      return c.json(await view(id, now()));
    }
    const parsed = parseSourceLink(body.url);
    if (!parsed.ok) throw new HttpError(400, parsed.error);
    await saveSource(id, parsed.link);
    await audit(user.id, 'UPSELL_LINK_SET', 'bot', id, undefined, { kind: parsed.link.kind });
    lastManual.set(id, Date.now());
    await syncUpsell(id, { force: true }, deps);
    return c.json(await view(id, now()));
  });

  r.post('/bots/:id/sync', async (c) => {
    const id = idParam(c);
    await assertBot(id);
    if (!(await loadSource(id))) throw new HttpError(400, 'Bot này chưa dán link nguồn Up AOV');
    const at = Date.now();
    if (at - (lastManual.get(id) ?? 0) < MANUAL_GAP_MS) throw new HttpError(429, 'Vừa đồng bộ xong, đợi vài giây rồi bấm lại');
    lastManual.set(id, at);
    await syncUpsell(id, { force: true }, deps);
    await audit(c.get('user').id, 'UPSELL_SYNC', 'bot', id);
    return c.json(await view(id, now()));
  });

  return r;
}
