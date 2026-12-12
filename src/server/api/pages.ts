// Gian đã nối: danh sách, đổi chế độ, ngắt kết nối. Thêm gian đi qua các đường nối của từng kênh (channels.ts).
import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query, withTx } from '../../db/index.js';
import { fetchMedia, type MediaResult } from '../../inbox/media.js';
import { storedFullPath } from '../../inbox/attachments.js';
import { inboxRepo } from '../../inbox/repo.js';
import { audit, diff } from '../audit.js';
import { refreshMetaAvatar } from './channels.js';
import { avatarUrlSql, LOCAL_PREFIX, MAX_AVATAR_BYTES, readCapped, removeLocalAvatar, sniffAvatar, storeLocalAvatar } from '../page-avatar.js';
import { hasRole, pageScopeSql, PAGE_CODE_RE, roleForPage, roleRank } from '../access.js';
import { requireAdmin, type AppEnv } from '../auth-middleware.js';
import { log } from '../logger.js';
import { sapoClientFor } from '../../inbox/order-bot/index.js';
import { SapoError, sapoErrorText } from '../../lib/sapo/client.js';
import { logoutSession as logoutWaSession } from '../../channels/whatsapp-qr/client.js';
import { deleteLocationLogin } from '../../channels/google/logins.js';
import { buildUpdate, HttpError, idParam, parseBody, TODAY_START_SQL } from '../util.js';

export const pageRoutes = new Hono<AppEnv>();

const modeSchema = z.enum(['off', 'draft', 'auto']);

interface PageListRow {
  id: number;
  pancake_page_id: string;
  name: string;
  platform: string;
  bot_id: number | null;
  bot_name: string | null;
  enabled: boolean;
  mode_inbox: string;
  mode_comment: string;
  mode_private_reply: string;
  pilot: boolean;
  order_bot: boolean;
  sapo_location_id: string | null;
  order_confirm_text: string | null;
  last_event_at: string | null;
  connect_status: string | null;
  channel_kind: string;
  external_id: string | null;
  code: string | null;
  /** Địa chỉ nội bộ của logo (/api/pages/:id/avatar), null khi chưa có */
  avatar_url: string | null;
  today_total: number;
  today_drafted: number;
  today_sent: number;
  today_handoff: number;
}

pageRoutes.get('/', async (c) => {
  // Mỗi người chỉ thấy gian trong phạm vi được giao
  const scope = pageScopeSql(c.get('user'), 'p');
  const rows = await query<PageListRow>(
    `SELECT p.id, p.pancake_page_id, p.name, p.platform, p.bot_id, b.name AS bot_name, p.enabled,
            p.mode_inbox, p.mode_comment, p.mode_private_reply, p.pilot, p.order_bot, p.sapo_location_id::text AS sapo_location_id, p.order_confirm_text, p.last_event_at, p.connect_status, p.channel_kind, p.external_id, p.code, ${avatarUrlSql('p')},
            COALESCE(t.total,0)::int AS today_total, COALESCE(t.drafted,0)::int AS today_drafted,
            COALESCE(t.sent,0)::int AS today_sent, COALESCE(t.handoff,0)::int AS today_handoff
     FROM pages p
     LEFT JOIN bots b ON b.id = p.bot_id
     LEFT JOIN (
       SELECT page_id, count(*) total,
              count(*) FILTER (WHERE outcome='drafted') drafted,
              count(*) FILTER (WHERE outcome='sent') sent,
              count(*) FILTER (WHERE outcome='handoff') handoff
       FROM turns WHERE created_at >= ${TODAY_START_SQL} GROUP BY page_id
     ) t ON t.page_id = p.id
     WHERE ${scope.sql}
     ORDER BY p.platform, p.name`,
    scope.params,
  );
  const groups = new Map<string, PageListRow[]>();
  for (const r of rows) {
    const g = groups.get(r.platform) ?? [];
    g.push(r);
    groups.set(r.platform, g);
  }
  return c.json({ groups: [...groups].map(([platform, pages]) => ({ platform, pages })) });
});

const ZALO_PERSONAL_MSG = 'Zalo cá nhân không hỗ trợ';
async function assertBot(id: number): Promise<void> {
  if (!(await one('SELECT 1 FROM bots WHERE id=$1', [id]))) throw new HttpError(400, 'Bot không tồn tại');
}

const patchSchema = z
  .object({
    enabled: z.boolean(),
    mode_inbox: modeSchema,
    mode_comment: modeSchema,
    mode_private_reply: modeSchema,
    bot_id: z.coerce.number().int().positive().nullable(),
    pilot: z.boolean(),
    /** Bot tư vấn và tạo đơn (thử): chỉ Quản trị bật, tắt (người khác gửi trường này bị 403 ở bước kiểm khoá bên dưới) */
    order_bot: z.boolean(),
    /** Kho Sapo (location_id) cho đơn bot tạo ở gian này; null = bỏ chọn. Chỉ Quản trị */
    sapo_location_id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
    /** Mẫu tin xác nhận gửi khách sau thẻ đơn hàng (chỗ điền {ten} {ma_don} {tong_tien} {dia_chi} {ten_gian}); trống hoặc null = dùng mẫu mặc định. Chỉ Quản trị */
    order_confirm_text: z.string().trim().max(1000, 'Tin xác nhận đơn hàng tối đa 1000 ký tự').nullable().transform((v) => (v ? v : null)),
    confirm_auto: z.boolean(),
    code: z.string().trim().regex(PAGE_CODE_RE, 'Ký hiệu dạng SP·GVN: 2–3 chữ hoa, dấu chấm giữa (·), rồi 2–10 chữ hoa hoặc số').nullable(),
  })
  .partial();

const MODE_FIELDS = ['mode_inbox', 'mode_comment', 'mode_private_reply'];
const MODE_RANK: Record<string, number> = { off: 0, draft: 1, auto: 2 };

/** Bot của gian có trả lời ở kênh này không: gian bật, chế độ của kênh không tắt, đã gắn bot. */
const botRuns = (p: Record<string, unknown>, mode: 'mode_inbox' | 'mode_comment'): boolean => p.enabled === true && p[mode] !== 'off' && p.bot_id != null;

pageRoutes.patch('/:id', async (c) => {
  const user = c.get('user');
  if (!hasRole(user, 'lead')) throw new HttpError(403, 'Chỉ Trưởng nhóm CS trở lên đổi được chế độ bot');
  const id = idParam(c);
  const { confirm_auto, ...patch } = await parseBody(c, patchSchema);
  const old = await one<Record<string, unknown> & { platform: string; code: string | null }>('SELECT * FROM pages WHERE id=$1', [id]);
  if (!old) throw new HttpError(404, 'Không thấy page');
  if (user.role !== 'admin') {
    // Trưởng nhóm và Quản lý chỉ được hạ chế độ bot (Tự gửi → Nháp → Tắt) trên gian thuộc phạm vi của mình
    const role = roleForPage(user, old.code);
    if (role === null || roleRank(role) < roleRank('lead')) {
      throw new HttpError(403, 'Gian này không thuộc phạm vi của bạn');
    }
    const keys = Object.entries(patch).filter(([, v]) => v !== undefined).map(([k]) => k);
    if (keys.some((k) => !MODE_FIELDS.includes(k))) throw new HttpError(403, 'Chỉ Quản trị đổi được phần này');
    for (const k of keys) {
      if ((MODE_RANK[String(patch[k as keyof typeof patch])] ?? 0) > (MODE_RANK[String(old[k])] ?? 0)) throw new HttpError(403, 'Chỉ Quản trị bật lên Tự gửi/Nháp');
    }
  }
  const next: Record<string, unknown> = { ...old, ...patch };
  // Ràng buộc theo nền tảng
  // Zalo cá nhân không chạy bot, nhưng vẫn đặt được ký hiệu gian để phân quyền theo gian
  const beyondCode = Object.entries(patch).some(([k, v]) => v !== undefined && k !== 'code');
  if (old.platform === 'zalo_personal' && beyondCode) throw new HttpError(400, ZALO_PERSONAL_MSG);
  if (next.mode_inbox !== 'off' && old.platform === 'threads') {
    throw new HttpError(400, 'Threads chưa có cách nhắn riêng/inbox');
  }
  if (next.mode_private_reply !== 'off' && !['facebook', 'instagram'].includes(old.platform)) {
    throw new HttpError(400, 'Nhắn riêng người comment chỉ dùng được với Facebook và Instagram');
  }
  if (old.platform === 'google' && (next.mode_inbox !== 'off' || next.mode_comment !== 'off' || next.mode_private_reply !== 'off' || patch.order_bot === true)) {
    throw new HttpError(400, 'Gian Google không có bot trả lời; AI soạn và tự trả lời đánh giá đặt ở Cài đặt, mục "Xử lý đánh giá Google"');
  }
  if (next.mode_comment !== 'off' && old.platform === 'zalo_oa') {
    throw new HttpError(400, 'Zalo OA không có comment để trả lời');
  }
  if (patch.bot_id) await assertBot(patch.bot_id);
  // Bật bot hoặc chuyển chế độ khi chưa gán bot thì bot không có sổ tay để dùng
  const turnsOn = next.enabled && (next.mode_inbox !== 'off' || next.mode_comment !== 'off' || next.mode_private_reply !== 'off');
  if (turnsOn && !next.bot_id) throw new HttpError(400, 'Chọn bot áp dụng cho page trước khi bật');

  // Bot tự gửi cho khách thật: bật page hoặc đổi một chế độ sang auto phải có xác nhận rõ ràng
  const modes = ['mode_inbox', 'mode_comment', 'mode_private_reply'] as const;
  const anyAuto = modes.some((m) => next[m] === 'auto');
  const enabling = patch.enabled === true; // gửi enabled=true khi page đã ở chế độ auto cũng phải xác nhận lại
  const autoChanged = modes.some((m) => patch[m] === 'auto' && old[m] !== 'auto');
  if (next.enabled && anyAuto && (enabling || autoChanged) && confirm_auto !== true) {
    throw new HttpError(409, 'Cần xác nhận cho bot tự gửi');
  }

  const upd = buildUpdate('pages', id, patch);
  if (!upd) return c.json({ ok: true, changed: false });
  // Quyền của nhân viên gắn theo ký hiệu gian (user_scopes.page_codes): đổi ký hiệu thì quyền đi theo trong cùng một lượt, không ai mất gian
  const renamedFrom = typeof patch.code === 'string' && old.code && patch.code !== old.code ? old.code : null;
  try {
    if (renamedFrom) {
      await withTx(async (cl) => {
        await cl.query(upd.text, upd.params);
        await cl.query('UPDATE user_scopes SET page_codes = array_replace(page_codes, $1, $2) WHERE $1 = ANY(page_codes)', [renamedFrom, patch.code]);
      });
    } else {
      await query(upd.text, upd.params);
    }
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Ký hiệu này đã gắn cho gian khác');
    throw e;
  }
  const { before, after } = diff(old, patch);
  await audit(c.get('user').id, 'PAGE_UPDATE', 'page', id, before, after);
  // Kênh vừa chuyển từ "bot không chạy" sang "bot chạy": hội thoại nhân viên đang giữ về bot từ tin tiếp theo của khách
  let botTakesOver = 0;
  for (const [mode, source] of [['mode_inbox', 'inbox'], ['mode_comment', 'comment']] as const) {
    if (!botRuns(old, mode) && botRuns(next, mode)) botTakesOver += await inboxRepo.releaseToBotOnNext(id, source);
  }
  return c.json({ ok: true, changed: true, bot_takes_over: botTakesOver });
});

pageRoutes.delete('/:id', requireAdmin, async (c) => {
  const id = idParam(c);
  const old = await one<{ name: string; pancake_page_id: string; avatar_url: string | null; channel_kind: string; external_id: string | null }>('DELETE FROM pages WHERE id=$1 RETURNING name, pancake_page_id, avatar_url, channel_kind, external_id', [id]);
  if (!old) throw new HttpError(404, 'Không thấy page');
  await removeLocalAvatar(old.avatar_url);
  // Gian Google: bỏ bản sao mã Google của gian (lần đăng nhập của tài khoản vẫn giữ để thêm lại)
  if (old.channel_kind === 'google' && old.external_id) await deleteLocationLogin(old.external_id);
  // Gian WhatsApp quét mã bị xoá: gỡ luôn thiết bị liên kết và xoá phiên ở cầu nối (không để phiên mồ côi nhận tin)
  if (old.channel_kind === 'whatsapp_qr' && old.external_id) await logoutWaSession(old.external_id).catch(() => undefined);
  await audit(c.get('user').id, 'PAGE_DISCONNECT', 'page', id, { name: old.name, pancake_page_id: old.pancake_page_id });
  return c.json({ ok: true });
});

/** Danh sách kho Sapo của bot gắn với gian (để Quản trị chọn kho cho đơn của bot tạo đơn). Chỉ đọc Sapo. */
pageRoutes.get('/:id/sapo-locations', requireAdmin, async (c) => {
  const id = idParam(c);
  const row = await one<{ price_source: 'none' | 'sapo' | 'poscake' | null; price_config_enc: string | null }>(
    'SELECT b.price_source, b.price_config_enc FROM pages p LEFT JOIN bots b ON b.id = p.bot_id WHERE p.id=$1',
    [id],
  );
  if (!row) throw new HttpError(404, 'Không thấy page');
  const sapo = row.price_source ? sapoClientFor({ price_source: row.price_source, price_config_enc: row.price_config_enc }, sapoLocationsFetch.fn) : null;
  if (!sapo) throw new HttpError(400, 'Bot của gian này chưa có cấu hình Sapo');
  try {
    return c.json({ locations: await sapo.listLocations() });
  } catch (e) {
    throw new HttpError(502, e instanceof SapoError ? sapoErrorText(e, false) : 'Không đọc được danh sách kho Sapo');
  }
});

/** fetch dùng đọc kho Sapo (test thay bản giả) */
export const sapoLocationsFetch: { fn: typeof fetch } = { fn: (...a) => fetch(...a) };

// ---- Logo gian ----
const AVATAR_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const AVATAR_FETCH_ERROR: Record<Exclude<MediaResult, { ok: true }>['reason'], string> = {
  not_allowed: 'Địa chỉ ảnh không nằm trong danh sách máy chủ ảnh được phép (Shopee, TikTok, Zalo, Facebook). Hãy tải ảnh lên từ máy',
  upstream: 'Không tải được ảnh từ địa chỉ này',
  too_large: 'Ảnh quá 1 MB',
  not_image: 'Địa chỉ này không phải ảnh',
};

/** Logo của gian: kiểm phạm vi gian của người xem, trả tệp đã lưu hoặc tải từ địa chỉ gốc (không lộ địa chỉ gốc hay token ra trình duyệt). */
pageRoutes.get('/:id/avatar', async (c) => {
  const id = idParam(c);
  const scope = pageScopeSql(c.get('user'), 'p', { param: 2 });
  const row = await one<{ stored: string | null; channel_kind: string }>(`SELECT p.avatar_url AS stored, p.channel_kind FROM pages p WHERE p.id=$1 AND ${scope.sql}`, [id, ...scope.params]);
  if (!row?.stored) throw new HttpError(404, 'Không có logo');
  let body: Buffer;
  let contentType: string;
  if (row.stored.startsWith(LOCAL_PREFIX)) {
    const rel = row.stored.slice(LOCAL_PREFIX.length);
    try {
      body = await readFile(storedFullPath(rel));
    } catch {
      throw new HttpError(404, 'Không có logo');
    }
    contentType = AVATAR_MIME[rel.slice(rel.lastIndexOf('.') + 1)] ?? 'application/octet-stream';
  } else {
    let r = await fetchMedia(row.stored);
    // Địa chỉ ảnh Meta có hạn; hết hạn thì lấy địa chỉ mới một lần rồi tải lại
    if (!r.ok && row.channel_kind === 'meta') {
      const fresh = await refreshMetaAvatar(id).catch((e: unknown) => {
        log.warn({ err: (e as Error).message, page: id }, 'Làm mới logo khi hết hạn lỗi');
        return false;
      });
      if (fresh) {
        const again = await one<{ stored: string | null }>('SELECT avatar_url AS stored FROM pages WHERE id=$1', [id]);
        if (again?.stored) r = await fetchMedia(again.stored);
      }
    }
    if (!r.ok) throw new HttpError(404, 'Không tải được logo');
    body = r.body;
    contentType = r.contentType;
  }
  return new Response(new Uint8Array(body), {
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(body.length),
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
});

/**
 * Đổi logo (Quản trị). Hai cách gửi: JSON { url } (máy chủ tải về từ máy chủ ảnh được phép) hoặc thân là ảnh png/jpg/webp (Content-Type image/*).
 * Mọi cách đều kiểm theo byte đầu của ảnh, tối đa 1 MB, rồi lưu thành tệp trong thư mục uploads.
 */
pageRoutes.put('/:id/avatar', requireAdmin, async (c) => {
  const id = idParam(c);
  const old = await one<{ avatar_url: string | null }>('SELECT avatar_url FROM pages WHERE id=$1', [id]);
  if (!old) throw new HttpError(404, 'Không thấy page');
  const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  let data: Buffer;
  let source: string;
  if (type === 'application/json') {
    const { url } = await parseBody(c, z.object({ url: z.string().trim().max(2000) }));
    const r = await fetchMedia(url);
    if (!r.ok) throw new HttpError(400, AVATAR_FETCH_ERROR[r.reason]);
    data = r.body;
    source = `url:${new URL(url).hostname}`;
  } else if (type.startsWith('image/')) {
    if (Number(c.req.header('content-length') ?? 0) > MAX_AVATAR_BYTES) throw new HttpError(400, 'Ảnh quá 1 MB');
    const got = await readCapped(c.req.raw.body, MAX_AVATAR_BYTES);
    if (!got) throw new HttpError(400, 'Ảnh quá 1 MB');
    data = got;
    source = 'upload';
  } else {
    throw new HttpError(400, 'Gửi ảnh png, jpg, webp hoặc địa chỉ ảnh');
  }
  const sniffed = sniffAvatar(data);
  if (!sniffed.ok) throw new HttpError(400, sniffed.error);
  const stored = await storeLocalAvatar(id, data, sniffed.image);
  await query('UPDATE pages SET avatar_url=$2, avatar_updated_at=now() WHERE id=$1', [id, stored]);
  await removeLocalAvatar(old.avatar_url);
  await audit(c.get('user').id, 'PAGE_AVATAR', 'page', id, undefined, { source, bytes: data.length });
  return c.json({ ok: true });
});

pageRoutes.delete('/:id/avatar', requireAdmin, async (c) => {
  const id = idParam(c);
  const old = await one<{ avatar_url: string | null }>('SELECT avatar_url FROM pages WHERE id=$1', [id]);
  if (!old) throw new HttpError(404, 'Không thấy page');
  await query('UPDATE pages SET avatar_url=NULL, avatar_updated_at=now() WHERE id=$1', [id]);
  await removeLocalAvatar(old.avatar_url);
  await audit(c.get('user').id, 'PAGE_AVATAR', 'page', id, undefined, { source: 'remove' });
  return c.json({ ok: true });
});
