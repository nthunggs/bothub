// Kênh Google Business Profile: nối tài khoản Google (OAuth), liệt kê địa điểm, thêm địa điểm thành gian, đồng bộ đánh giá ngay,
// link viết đánh giá của gian. Callback OAuth nằm ngoài requireAuth vì cookie phiên (SameSite=Strict) không đi kèm khi Google chuyển về;
// thay vào đó cookie state (Lax, ký HMAC) mang id Quản trị đã bấm nối và hạn 10 phút, như luồng nối Meta.
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { one, query, withTx } from '../../db/index.js';
import { hmac, randomToken } from '../../lib/crypto.js';
import { GbpError, getGbpLocation, listGbpLocations, LOCATION_RE, type GbpLocation } from '../../channels/google/business.js';
import { bindLocationLogin, deleteGoogleLogin, listGoogleLogins, locationInfo, locationLogin, loginRefreshToken, saveGoogleLogin, updateLocationInfo } from '../../channels/google/logins.js';
import { exchangeGoogleCode, GoogleAuthError, googleAuthUrl, googleClient, googleRedirectUri, rememberAccessToken, resetGoogleTokenCache } from '../../channels/google/oauth.js';
import { CLIENT_ID_RE, deleteOAuthConfig, maskClientId, oauthConfigView, saveOAuthConfig, SECRET_MAX, SECRET_MIN } from '../../channels/google/oauth-config.js';
import { storeLink } from '../../inbox/google-review-ask.js';
import { GOOGLE_MANUAL_GAP_MS, retentionDays, syncGoogleReviews } from '../../inbox/google-review-sync.js';
import { AUTO_POST_KEY, autoReplyOn, autoStars, withAutoReply } from '../../inbox/google-page-permissions.js';
import { parseGoogleReviewSettings, SETTING_KEY as REVIEW_KEY } from '../../inbox/google-review-settings.js';
import { recordSetting, SETTING_UPDATE } from '../pk-settings/history.js';
import { pageScopeSql } from '../access.js';
import { audit } from '../audit.js';
import { isHttps, requireAdmin, type AppEnv } from '../auth-middleware.js';
import { log } from '../logger.js';
import { readMetaState } from './channels.js';
import { HttpError, idParam, parseBody } from '../util.js';

export const googleChannelRoutes = new Hono<AppEnv>();
export const googleCallbackRoutes = new Hono<AppEnv>();

const STATE_COOKIE = 'botcs_google_state';
const COOKIE_PATH = '/api/channels/google';
const STATE_TTL_SEC = 600;
/** Cookie state dùng cùng dạng với luồng Meta (state.uid.hạn.app.chữ ký); ô app ghi số cố định này */
const STATE_APP = '10000';
const OFF = 'Chưa cấu hình OAuth Google: Quản trị nhập Client ID và Client secret ở Kết nối kênh → Google Business';
const BACK = '/admin/connect';

/** Trạng thái kênh cho trang Kết nối: đã cấu hình OAuth chưa, địa chỉ chuyển hướng cần khai báo, các tài khoản Google đã nối (không mã). */
googleChannelRoutes.get('/status', requireAdmin, async (c) => {
  return c.json({ enabled: (await googleClient()) !== null, redirect_uri: googleRedirectUri(), logins: await listGoogleLogins() });
});

/** Cấu hình OAuth client: chỉ trả đã cấu hình chưa, nguồn, Client ID che bớt, lúc lưu, ai lưu. Không bao giờ trả secret. */
googleChannelRoutes.get('/oauth-config', requireAdmin, async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ ...(await oauthConfigView()), redirect_uri: googleRedirectUri() });
});

/** Lưu Client ID và Client secret (secret mã hoá). Dùng ngay ở máy chủ và worker; mã truy cập cũ của client trước bị bỏ. */
googleChannelRoutes.put('/oauth-config', requireAdmin, async (c) => {
  const b = await parseBody(c, z.object({
    client_id: z.string().trim().regex(CLIENT_ID_RE, 'Client ID phải có đuôi .apps.googleusercontent.com'),
    client_secret: z.string().trim().min(SECRET_MIN, 'Client secret quá ngắn').max(SECRET_MAX, 'Client secret quá dài').regex(/^\S+$/, 'Client secret không có dấu cách'),
  }).strict());
  await saveOAuthConfig(b.client_id, b.client_secret, c.get('user').id);
  resetGoogleTokenCache();
  await audit(c.get('user').id, 'GOOGLE_OAUTH_CONFIG_SAVE', 'setting', null, undefined, { client_id: maskClientId(b.client_id) });
  c.header('Cache-Control', 'no-store');
  return c.json({ ok: true, ...(await oauthConfigView()), redirect_uri: googleRedirectUri() });
});

/** Xoá cấu hình trên giao diện; sau đó dùng .env nếu máy chủ có. */
googleChannelRoutes.delete('/oauth-config', requireAdmin, async (c) => {
  const had = await deleteOAuthConfig();
  resetGoogleTokenCache();
  if (had) await audit(c.get('user').id, 'GOOGLE_OAUTH_CONFIG_DELETE', 'setting', null);
  return c.json({ ok: true, ...(await oauthConfigView()), redirect_uri: googleRedirectUri() });
});

googleChannelRoutes.get('/connect', requireAdmin, async (c) => {
  const client = await googleClient();
  if (!client) throw new HttpError(503, OFF);
  const state = randomToken(16);
  const payload = `${state}.${c.get('user').id}.${Math.floor(Date.now() / 1000) + STATE_TTL_SEC}.${STATE_APP}`;
  setCookie(c, STATE_COOKIE, `${payload}.${hmac(payload)}`, { httpOnly: true, secure: isHttps(), sameSite: 'Lax', path: COOKIE_PATH, maxAge: STATE_TTL_SEC });
  return c.redirect(googleAuthUrl(state, client));
});

googleCallbackRoutes.get('/', async (c) => {
  const back = (q: string) => c.redirect(`${BACK}?google=${q}`);
  const cookie = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: COOKIE_PATH }); // dùng một lần
  const client = await googleClient();
  if (!client) return back('chua_bat');
  const st = readMetaState(cookie, c.req.query('state'));
  if (!st || st.appId !== STATE_APP) return back('het_han');
  const admin = await one<{ id: number }>("SELECT id FROM users WHERE id=$1 AND active AND role='admin'", [st.userId]);
  if (!admin) return back('khong_co_quyen');
  const code = c.req.query('code');
  if (!code) return back('huy');
  try {
    const ex = await exchangeGoogleCode(code, client);
    const refreshed = await saveGoogleLogin(ex.identity, ex.refreshToken);
    rememberAccessToken(ex.refreshToken, ex.accessToken, ex.expiresAt);
    await audit(st.userId, 'CHANNEL_GOOGLE_CONNECT', 'channel', null, undefined, { email: ex.identity.email, pages_refreshed: refreshed });
    return back(`ok&cap_nhat=${refreshed}`);
  } catch (e) {
    if (e instanceof GoogleAuthError && e.code === 'missing_scope') return back('thieu_quyen');
    log.warn({ err: e instanceof GoogleAuthError ? e.code : (e as Error).name }, 'Nối Google lỗi');
    return back('loi');
  }
});

/** Gỡ một tài khoản Google đã nối (gian đã thêm vẫn chạy bằng bản sao mã của gian, tới khi gỡ gian). */
googleChannelRoutes.delete('/logins/:sub', requireAdmin, async (c) => {
  const sub = c.req.param('sub');
  if (!/^[0-9A-Za-z_-]{1,64}$/.test(sub)) throw new HttpError(400, 'Mã tài khoản không hợp lệ');
  if (!(await deleteGoogleLogin(sub))) throw new HttpError(404, 'Không thấy tài khoản Google này');
  await audit(c.get('user').id, 'CHANNEL_GOOGLE_LOGIN_DELETE', 'channel', null, undefined, { sub });
  return c.json({ ok: true });
});

interface LocationRow extends GbpLocation {
  sub: string;
  email: string | null;
  page_id: number | null;
}

/** Mọi địa điểm của các tài khoản Google đã nối, kèm gian đã thêm chưa. Lỗi của một tài khoản không chặn tài khoản khác. */
googleChannelRoutes.get('/locations', requireAdmin, async (c) => {
  if (!(await googleClient())) throw new HttpError(503, OFF);
  const logins = await listGoogleLogins();
  const out: LocationRow[] = [];
  const errors: { email: string | null; error: string }[] = [];
  for (const l of logins) {
    const token = await loginRefreshToken(l.sub);
    if (!token) {
      errors.push({ email: l.email, error: 'Không đọc được mã đã lưu, bấm "Nối Google Business" lại' });
      continue;
    }
    try {
      for (const loc of await listGbpLocations(token)) {
        if (out.some((o) => o.externalId === loc.externalId)) continue;
        out.push({ ...loc, sub: l.sub, email: l.email, page_id: null });
      }
    } catch (e) {
      errors.push({ email: l.email, error: e instanceof GbpError ? e.message : 'Google báo lỗi, thử lại sau' });
    }
  }
  const have = out.length ? await query<{ id: number; external_id: string }>("SELECT id, external_id FROM pages WHERE channel_kind='google' AND external_id = ANY($1::text[])", [out.map((o) => o.externalId)]) : [];
  const byExt = new Map(have.map((h) => [h.external_id, Number(h.id)]));
  c.header('Cache-Control', 'no-store');
  return c.json({
    locations: out.map((o) => ({
      external_id: o.externalId, title: o.title, address: o.address, sub: o.sub, email: o.email,
      has_review_link: o.newReviewUri !== null, page_id: byExt.get(o.externalId) ?? null,
    })),
    errors,
  });
});

/** Thêm một địa điểm thành gian Google (tắt, không bot) rồi nhập đánh giá lần đầu ở nền. Máy chủ kiểm lại quyền của tài khoản với địa điểm. */
googleChannelRoutes.post('/pages', requireAdmin, async (c) => {
  if (!(await googleClient())) throw new HttpError(503, OFF);
  const b = await parseBody(c, z.object({
    external_id: z.string().trim().regex(LOCATION_RE, 'Mã địa điểm không hợp lệ'),
    sub: z.string().trim().regex(/^[0-9A-Za-z_-]{1,64}$/, 'Mã tài khoản Google không hợp lệ'),
    bot_id: z.coerce.number().int().positive().nullable().optional(),
  }).strict());
  const token = await loginRefreshToken(b.sub);
  if (!token) throw new HttpError(400, 'Tài khoản Google này chưa nối hoặc đã gỡ, bấm "Nối Google Business" lại');
  let loc: GbpLocation;
  try {
    loc = await getGbpLocation(token, b.external_id);
  } catch (e) {
    throw new HttpError(e instanceof GbpError && (e.code === 'permission' || e.code === 'not_found') ? 400 : 502, e instanceof GbpError ? e.message : 'Google báo lỗi, thử lại sau');
  }
  if (b.bot_id && !(await one('SELECT 1 FROM bots WHERE id=$1', [b.bot_id]))) throw new HttpError(400, 'Không thấy bot đã chọn');
  const exists = await one<{ id: number }>('SELECT id FROM pages WHERE external_id=$1', [b.external_id]);
  if (exists) throw new HttpError(409, 'Địa điểm này đã là một gian');
  // Chép mã và tạo gian cùng một transaction: tạo gian lỗi (trùng) thì không để lại dòng mã mồ côi; lần đăng nhập vừa bị gỡ thì không tạo gian không mã
  let id: number;
  try {
    id = await withTx(async (client) => {
      const bound = await bindLocationLogin(b.external_id, b.sub, { title: loc.title, address: loc.address, new_review_uri: loc.newReviewUri, maps_uri: loc.mapsUri }, client);
      if (!bound) throw new HttpError(400, 'Tài khoản Google này chưa nối hoặc đã gỡ, bấm "Nối Google Business" lại');
      const row = await client.query<{ id: number }>(
        `INSERT INTO pages (pancake_page_id, name, platform, bot_id, channel_kind, external_id, connect_status) VALUES ($1,$2,'google',$3,'google',$4,'connected') RETURNING id`,
        [`google:${b.external_id.replace(/^accounts\/\d+\/locations\//, '')}`, loc.title, b.bot_id ?? null, b.external_id],
      );
      return Number(row.rows[0]!.id);
    });
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Địa điểm này đã là một gian');
    throw e;
  }
  await audit(c.get('user').id, 'PAGE_ADD_GOOGLE', 'page', id, undefined, { external_id: b.external_id, name: loc.title });
  // Nhập đánh giá lần đầu ở nền: Quản trị không phải chờ; lỗi ghi vào trạng thái đồng bộ của gian
  void syncGoogleReviews({ pageIds: [id], minGapMs: 0 }).catch((e: unknown) => log.warn({ err: (e as Error).name, page: id }, 'Nhập đánh giá Google lần đầu lỗi'));
  return c.json({ ok: true, id, name: loc.title });
});

interface GooglePageRow {
  id: number;
  name: string;
  bot_id: number | null;
  address: string | null;
  email: string | null;
  has_token: boolean;
  imported: number;
  unreplied: number;
  google_total: number | null;
  sync_status: string | null;
  sync_detail: string | null;
  synced_at: string | null;
  review_value: unknown;
  auto_post_value: unknown;
}

/** Bảng gian Google cho trang Connect: địa chỉ, tài khoản, số đánh giá đã nhập so với Google, đồng bộ, hai quyền tự động. Không có mã. */
async function googlePages(id?: number) {
  const rows = await query<GooglePageRow>(
    `SELECT p.id, p.name, p.bot_id, cc.info->>'address' AS address, cc.info->>'email' AS email, (cc.token_enc IS NOT NULL) AS has_token,
       (SELECT count(*)::int FROM google_reviews g WHERE g.page_id = p.id) AS imported,
       (SELECT count(*)::int FROM google_reviews g WHERE g.page_id = p.id AND NOT g.has_reply) AS unreplied,
       s.all_total AS google_total, s.status AS sync_status, s.detail AS sync_detail, s.succeeded_at AS synced_at,
       r.value AS review_value, a.value AS auto_post_value
     FROM pages p
     LEFT JOIN channel_credentials cc ON cc.kind='google' AND cc.account_id = p.external_id AND cc.meta_app_id IS NULL
     LEFT JOIN page_review_sync s ON s.page_id = p.id
     LEFT JOIN page_settings r ON r.page_id = p.id AND r.key = $2
     LEFT JOIN page_settings a ON a.page_id = p.id AND a.key = $3
     WHERE p.channel_kind = 'google' AND ($1::bigint IS NULL OR p.id = $1)
     ORDER BY p.name`,
    [id ?? null, REVIEW_KEY, AUTO_POST_KEY],
  );
  return rows.map(({ review_value, auto_post_value, ...r }) => {
    const rv = parseGoogleReviewSettings(review_value);
    return {
      ...r, id: Number(r.id), bot_id: r.bot_id === null ? null : Number(r.bot_id),
      google_total: r.google_total === null ? null : Number(r.google_total),
      auto_reply: autoReplyOn(rv), review_enabled: rv.enabled, auto_stars: autoStars(rv), auto_post: auto_post_value === true,
    };
  });
}

googleChannelRoutes.get('/pages', requireAdmin, async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ pages: await googlePages(), retention_days: await retentionDays() });
});

/**
 * Bật, tắt hai quyền tự động của một gian Google. Ghi vào cài đặt của gian (cùng chỗ với Cài đặt › Xử lý đánh giá Google),
 * ghi lịch sử thay đổi như khi lưu ở màn Cài đặt (khôi phục được).
 */
googleChannelRoutes.put('/pages/:id/permissions', requireAdmin, async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, z.object({ auto_reply: z.boolean().optional(), auto_post: z.boolean().optional() }).strict()
    .refine((v) => v.auto_reply !== undefined || v.auto_post !== undefined, 'Chưa có quyền nào để đổi'));
  const page = await one<{ id: number }>("SELECT id FROM pages WHERE id=$1 AND channel_kind='google'", [id]);
  if (!page) throw new HttpError(404, 'Không thấy gian Google');
  const cur = await query<{ key: string; value: unknown }>('SELECT key, value FROM page_settings WHERE page_id=$1 AND key = ANY($2::text[])', [id, [REVIEW_KEY, AUTO_POST_KEY]]);
  const review = parseGoogleReviewSettings(cur.find((r) => r.key === REVIEW_KEY)?.value);
  const autoPost = cur.find((r) => r.key === AUTO_POST_KEY)?.value === true;
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  if (b.auto_reply !== undefined && b.auto_reply !== autoReplyOn(review)) {
    before[REVIEW_KEY] = review;
    after[REVIEW_KEY] = withAutoReply(review, b.auto_reply);
  }
  if (b.auto_post !== undefined && b.auto_post !== autoPost) {
    before[AUTO_POST_KEY] = autoPost;
    after[AUTO_POST_KEY] = b.auto_post;
  }
  const keys = Object.keys(after);
  if (keys.length) {
    const userId = c.get('user').id;
    await withTx(async (cx) => {
      for (const k of keys) {
        await cx.query(
          `INSERT INTO page_settings (page_id, key, value, updated_by, updated_at) VALUES ($1,$2,$3,$4, now())
           ON CONFLICT (page_id, key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
          [id, k, JSON.stringify(after[k]), userId],
        );
      }
    });
    await recordSetting(userId, 'general', id, SETTING_UPDATE, before, after);
  }
  return c.json({ ok: true, changed: keys.length > 0, page: (await googlePages(id))[0] ?? null });
});

/** Đồng bộ đánh giá ngay cho một gian Google (Quản trị bấm). Gọi Google lại sau ít nhất 1 phút. */
googleChannelRoutes.post('/pages/:id/sync', requireAdmin, async (c) => {
  const id = idParam(c);
  const page = await one<{ id: number }>("SELECT id FROM pages WHERE id=$1 AND channel_kind='google'", [id]);
  if (!page) throw new HttpError(404, 'Không thấy gian Google');
  const [r] = await syncGoogleReviews({ pageIds: [id], minGapMs: GOOGLE_MANUAL_GAP_MS });
  const st = await one<{ status: string; detail: string | null; fetched: number }>('SELECT status, detail, fetched FROM page_review_sync WHERE page_id=$1', [id]);
  return c.json({ ran: Boolean(r), status: st?.status ?? 'never', detail: st?.detail ?? null, fetched: Number(st?.fetched ?? 0), fresh: r?.fresh ?? 0 });
});

/**
 * Link viết đánh giá của gian Google (để chép, dán vào hội thoại, in mã QR). Mọi người có quyền xem gian đều xem được.
 * Chưa có link lưu sẵn thì hỏi lại Google một lần.
 */
googleChannelRoutes.get('/pages/:id/review-link', async (c) => {
  const id = idParam(c);
  const scope = pageScopeSql(c.get('user'), 'p', { param: 2 });
  const page = await one<{ external_id: string; name: string }>(`SELECT p.external_id, p.name FROM pages p WHERE p.id=$1 AND p.channel_kind='google' AND ${scope.sql}`, [id, ...scope.params]);
  if (!page) throw new HttpError(404, 'Không thấy gian Google');
  const { link } = await storeLink(id, true);
  const info = (await locationInfo(page.external_id)) ?? {};
  return c.json({
    name: page.name,
    review_url: link,
    maps_url: typeof info.maps_uri === 'string' ? info.maps_uri : null,
  });
});
