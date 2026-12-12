// Kênh nhận tin riêng (app Meta, cầu nối app sàn): nối tài khoản, thêm gian, chọn page nhận tin qua kênh nào.
// Callback OAuth nằm ngoài requireAuth vì cookie phiên là SameSite=Strict, không đi kèm khi Meta chuyển hướng về;
// thay vào đó cookie state (Lax, ký HMAC) mang id Quản trị đã bấm nối, app Meta đã chọn và hạn 10 phút.
// Hai app Meta có thể chạy song song (app chính mặc định, app thứ hai tuỳ chọn): token page ghi kèm app (cột meta_app_id, null = app chính),
// gian chọn token của app nào bằng pages.meta_app_id. Nối bằng app mới không đè token app cũ nên gian đang chạy không gián đoạn.
import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { env } from '../../config.js';
import { integ } from '../../lib/integration-config.js';
import { one, query } from '../../db/index.js';
import { decrypt, encrypt, hmac, randomToken } from '../../lib/crypto.js';
import { isChannelKind } from '../../channels/types.js';
import { exchangeCode, fetchPageAvatarUrl, listPages, metaAdsAuthUrl, metaAuthUrl, subscribePage } from '../../channels/meta/graph.js';
import { saveAdsLogin } from './data-connections.js';
import { legacyMetaApp, metaAppColumn, metaAppOf, metaApps, newMetaApp, type MetaApp } from '../../channels/meta/apps.js';
import { whatsappApp } from '../../channels/whatsapp/app.js';
import { completeWhatsappSignup } from '../../channels/whatsapp/signup.js';
import { appWebhookReady, connectByToken, inspectToken, listAccounts, listPhones, PIN_RE, registerNumber, WhatsappTokenError } from '../../channels/whatsapp/token-connect.js';
import { cancelPairing as cancelWaPairing, logoutSession as logoutWaSession, pairingStatus as waPairingStatus, sessionState as waSessionState, startPairing as startWaPairing, WhatsappQrError } from '../../channels/whatsapp-qr/client.js';
import { fetchBridgeAccounts } from '../../channels/bridge/accounts.js';
import { BACKFILL_DEFAULT_DAYS, bridgeSourceOfPage, enqueueBackfill, latestBackfill, latestBackfills, supportsBackfill } from '../../inbox/page-backfill-jobs.js';
import { audit } from '../audit.js';
import { waQrSyncRoutes } from './wa-qr-sync.js';
import { removeLocalAvatar } from '../page-avatar.js';
import { isHttps, requireAdmin, type AppEnv } from '../auth-middleware.js';
import { log } from '../logger.js';
import { HttpError, idParam, parseBody } from '../util.js';

export const channelRoutes = new Hono<AppEnv>();
export const metaCallbackRoutes = new Hono<AppEnv>();

const STATE_COOKIE = 'botcs_meta_state';
const COOKIE_PATH = '/api/channels/meta';
const STATE_TTL_SEC = 600;

/** Nối Facebook/Instagram bật khi có ít nhất một app Meta đủ id và secret. */
const metaEnabled = () => metaApps().length > 0;
const META_OFF = 'Kênh Meta chưa bật: nhập App ID và App Secret ở khối Cấu hình app Meta (thẻ Facebook trong Connect)';

/** Nhãn app cho trang Kết nối. */
const appInfo = (a: MetaApp) => ({ id: metaAppColumn(a), key: a.legacy ? 'legacy' : 'new', label: a.legacy ? 'App chính' : 'App thứ hai' });

/** ?app=new chọn app mới (chỉ khi đã cấu hình); mặc định app cũ. */
channelRoutes.get('/meta/connect', requireAdmin, (c) => {
  if (!metaEnabled()) throw new HttpError(503, META_OFF);
  const want = c.req.query('app') ?? 'legacy';
  if (want !== 'legacy' && want !== 'new') throw new HttpError(400, 'App Meta không hợp lệ');
  const app = want === 'new' ? newMetaApp() : legacyMetaApp();
  if (!app) throw new HttpError(400, want === 'new' ? 'App thứ hai chưa được cấu hình' : META_OFF);
  const state = randomToken(16);
  const payload = `${state}.${c.get('user').id}.${Math.floor(Date.now() / 1000) + STATE_TTL_SEC}.${app.id}`;
  setCookie(c, STATE_COOKIE, `${payload}.${hmac(payload)}`, { httpOnly: true, secure: isHttps(), sameSite: 'Lax', path: COOKIE_PATH, maxAge: STATE_TTL_SEC });
  return c.redirect(metaAuthUrl(state, app));
});

const ADS_STATE_COOKIE = 'botcs_meta_ads_state';
const ADS_INFO_COOKIE = 'botcs_meta_ads_info';
/** Trang Kết nối, mục Quảng cáo (địa chỉ cũ /admin/bot/cai-dat?muc=du-lieu vẫn tự chuyển tới đây) */
const ADS_BACK = '/admin/connect?kenh=quang-cao';

/**
 * Nút "Đăng nhập Meta" ở trang Kết nối, mục Quảng cáo: xin quyền đọc quảng cáo rồi lưu mã thành một kết nối quảng cáo.
 * ?app=legacy|new chọn app Meta, ?label= tên kết nối mới, ?connection=<id> là đăng nhập lại cho kết nối đang có.
 */
channelRoutes.get('/meta/ads-connect', requireAdmin, (c) => {
  if (!metaEnabled()) throw new HttpError(503, META_OFF);
  const want = c.req.query('app') ?? 'legacy';
  const app = want === 'new' ? newMetaApp() : want === 'legacy' ? legacyMetaApp() : null;
  if (!app) throw new HttpError(400, 'App Meta không hợp lệ hoặc chưa cấu hình trên máy chủ');
  const connection = Number(c.req.query('connection') ?? 0);
  const info = { label: (c.req.query('label') ?? '').trim().slice(0, 80), connection: Number.isInteger(connection) && connection > 0 ? connection : null };
  const state = randomToken(16);
  const payload = `${state}.${c.get('user').id}.${Math.floor(Date.now() / 1000) + STATE_TTL_SEC}.${app.id}`;
  const opts = { httpOnly: true, secure: isHttps(), sameSite: 'Lax', path: COOKIE_PATH, maxAge: STATE_TTL_SEC } as const;
  setCookie(c, ADS_STATE_COOKIE, `${payload}.${hmac(payload)}`, opts);
  setCookie(c, ADS_INFO_COOKIE, Buffer.from(JSON.stringify(info)).toString('base64url'), opts);
  return c.redirect(metaAdsAuthUrl(state, app));
});

/** App Meta đang cấu hình (không lộ secret), để nút "Nối Facebook/Instagram" cho chọn app khi có app mới. */
channelRoutes.get('/meta/apps', requireAdmin, (c) => c.json({ apps: metaApps().map(appInfo) }));

/** Trả id Quản trị và id app Meta đã chọn nếu cookie state hợp lệ, khớp state trên URL và còn hạn. */
export function readMetaState(cookie: string | undefined, queryState: string | undefined, nowSec = Math.floor(Date.now() / 1000)): { userId: number; appId: string } | null {
  if (!cookie || !queryState) return null;
  const parts = cookie.split('.');
  if (parts.length !== 5) return null;
  const [state, uid, exp, appId, sig] = parts as [string, string, string, string, string];
  const a = Buffer.from(sig);
  const b = Buffer.from(hmac(`${state}.${uid}.${exp}.${appId}`));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const s1 = Buffer.from(state);
  const s2 = Buffer.from(queryState);
  if (s1.length !== s2.length || !timingSafeEqual(s1, s2)) return null;
  if (!(Number(exp) > nowSec)) return null;
  const id = Number(uid);
  return Number.isInteger(id) && id > 0 && /^\d{5,25}$/.test(appId) ? { userId: id, appId } : null;
}

/** Lưu token (mã hoá) của một tài khoản theo app đã cấp nó; app cũ ghi meta_app_id = null. */
async function saveCredential(accountId: string, token: string, info: Record<string, unknown>, appColumn: string | null): Promise<void> {
  await query(
    `INSERT INTO channel_credentials (kind, account_id, token_enc, info, meta_app_id) VALUES ('meta', $1, $2, $3::jsonb, $4)
     ON CONFLICT (kind, account_id, meta_app_id) DO UPDATE SET token_enc=EXCLUDED.token_enc, info=EXCLUDED.info, updated_at=now()`,
    [accountId, encrypt(token), JSON.stringify(info), appColumn],
  );
}

/** Id app gửi lên → giá trị cột meta_app_id (id app cũ cũng thành null); app chưa cấu hình thì 400. */
function appColumnOf(input: string | null): string | null {
  const app = metaAppOf(input);
  if (!app) throw new HttpError(400, 'App Meta này chưa cấu hình trên máy chủ');
  return metaAppColumn(app);
}

/** Token của tài khoản theo app (null = app cũ). */
async function credentialOf<T extends Record<string, unknown>>(cols: string, accountId: string, appColumn: string | null): Promise<T | null> {
  return one<T>(`SELECT ${cols} FROM channel_credentials WHERE kind='meta' AND account_id=$1 AND meta_app_id IS NOT DISTINCT FROM $2`, [accountId, appColumn]);
}

/** Đọc tên kết nối và kết nối cần đăng nhập lại từ cookie; hỏng thì coi như kết nối mới không tên. */
export function readAdsInfo(raw: string | undefined): { label: string; connection: number | null } {
  try {
    const v = JSON.parse(Buffer.from(raw ?? '', 'base64url').toString('utf8')) as { label?: unknown; connection?: unknown };
    return { label: typeof v.label === 'string' ? v.label.slice(0, 80) : '', connection: typeof v.connection === 'number' && Number.isInteger(v.connection) && v.connection > 0 ? v.connection : null };
  } catch {
    return { label: '', connection: null };
  }
}

metaCallbackRoutes.get('/', async (c) => {
  // Lượt đăng nhập để đọc quảng cáo dùng chung địa chỉ callback này, phân biệt bằng cookie riêng
  const adsCookie = getCookie(c, ADS_STATE_COOKIE);
  const adsState = readMetaState(adsCookie, c.req.query('state'));
  if (adsCookie && adsState) {
    const info = readAdsInfo(getCookie(c, ADS_INFO_COOKIE));
    deleteCookie(c, ADS_STATE_COOKIE, { path: COOKIE_PATH }); // dùng một lần
    deleteCookie(c, ADS_INFO_COOKIE, { path: COOKIE_PATH });
    const done = (q: string) => c.redirect(`${ADS_BACK}&qc=${q}`);
    const app = metaApps().find((a) => a.id === adsState.appId);
    const isAdmin = await one<{ id: number }>("SELECT id FROM users WHERE id=$1 AND active AND role='admin'", [adsState.userId]);
    if (!app || !isAdmin) return done('khong_co_quyen');
    const code = c.req.query('code');
    if (!code) return done('huy');
    try {
      const check = await saveAdsLogin({ connectionId: info.connection, label: info.label, token: await exchangeCode(code, app), userId: adsState.userId });
      return done(check.ok ? 'ok' : 'chua_doc_duoc');
    } catch (e) {
      log.warn({ err: (e as Error).name }, 'Đăng nhập Meta để đọc quảng cáo lỗi');
      return done('loi');
    }
  }
  const back = (q: string) => c.redirect(`/admin/?${q}`);
  const cookie = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: COOKIE_PATH }); // dùng một lần
  if (!metaEnabled()) return back('meta_error=chua_bat');
  const st = readMetaState(cookie, c.req.query('state'));
  if (!st) return back('meta_error=het_han');
  const { userId } = st;
  const app = metaApps().find((a) => a.id === st.appId);
  if (!app) return back('meta_error=chua_bat');
  const admin = await one<{ id: number }>("SELECT id FROM users WHERE id=$1 AND active AND role='admin'", [userId]);
  if (!admin) return back('meta_error=khong_co_quyen');
  const code = c.req.query('code');
  if (!code) return back('meta_error=huy');

  let pages;
  try {
    pages = await listPages(await exchangeCode(code, app));
  } catch (e) {
    log.warn({ err: (e as Error).message }, 'Nối Meta lỗi');
    return back('meta_error=meta');
  }
  // Lưu token page (mã hoá) cho mọi page Facebook và tài khoản Instagram gắn kèm mà người nối quản lý.
  // Lưu quyền chưa bật nhận tin: Quản trị chọn từng page ở "Thêm từ Meta" thì mới tạo gian và đăng ký webhook.
  // Token lưu theo app đã chọn: nối bằng app mới không đè token app cũ của gian đang chạy.
  const col = metaAppColumn(app);
  let saved = 0;
  for (const p of pages) {
    await saveCredential(p.id, p.accessToken, { name: p.name, platform: 'facebook', facebook_page_id: p.id, instagram: p.instagram }, col);
    saved++;
    if (p.instagram) {
      await saveCredential(p.instagram.id, p.accessToken, { name: p.instagram.username, platform: 'instagram', facebook_page_id: p.id }, col);
      saved++;
    }
  }
  await audit(userId, 'CHANNEL_META_CONNECT', 'channel', null, undefined, { accounts: saved, meta_app_id: app.id });
  return back(`meta_connected=${saved}`);
});

// Chọn đường nhận tin cho page. Chỉ Meta đã làm xong; kênh khác báo chưa hỗ trợ.
const appIdField = z.string().trim().regex(/^\d{5,25}$/, 'Id app Meta phải là dãy số').nullable().optional();
const channelPatch = z.object({
  channel_kind: z.string().refine(isChannelKind, 'Kênh không hợp lệ').optional(),
  external_id: z.string().trim().regex(/^\d{5,25}$/, 'Id page trên nền tảng phải là dãy số').nullable().optional(),
  // Chuyển gian Meta sang token của app khác (null = app cũ); bỏ trống = giữ app hiện tại
  meta_app_id: appIdField,
});

channelRoutes.patch('/pages/:id', requireAdmin, async (c) => {
  const id = idParam(c);
  const patch = await parseBody(c, channelPatch);
  const old = await one<{ channel_kind: string; external_id: string | null; platform: string; meta_app_id?: string | null }>('SELECT channel_kind, external_id, platform, meta_app_id FROM pages WHERE id=$1', [id]);
  if (!old) throw new HttpError(404, 'Không thấy page');
  if (old.channel_kind === 'google' || patch.channel_kind === 'google') throw new HttpError(400, 'Gian Google chỉ nhận đánh giá qua Google, không đổi kênh được');
  if (old.channel_kind === 'whatsapp_qr' || patch.channel_kind === 'whatsapp_qr') throw new HttpError(400, 'Gian WhatsApp quét mã chỉ nhận tin qua phiên quét mã, không đổi kênh được');
  const kind = patch.channel_kind ?? old.channel_kind;
  const externalId = patch.external_id === undefined ? old.external_id : patch.external_id;
  const oldApp = old.meta_app_id ?? null;
  const appCol = patch.meta_app_id === undefined ? oldApp : appColumnOf(patch.meta_app_id);
  if (appCol !== oldApp && (kind !== 'meta' || old.platform === 'whatsapp')) throw new HttpError(400, 'Chỉ gian Facebook/Instagram nhận tin qua Meta mới đổi app được');
  if (old.platform === 'whatsapp' && kind !== 'meta') throw new HttpError(400, 'Gian WhatsApp chỉ nhận tin qua app Meta');
  if (kind !== 'meta') throw new HttpError(400, 'Kênh này chưa làm xong, hiện chỉ đổi được sang Meta');
  if (kind === 'meta') {
    if (!['facebook', 'instagram'].includes(old.platform)) throw new HttpError(400, 'Kênh Meta chỉ dùng cho page Facebook và Instagram');
    if (!externalId) throw new HttpError(400, 'Cần id page trên Meta trước khi chuyển sang kênh Meta');
    const cred = await credentialOf<{ token_enc: string; info: { facebook_page_id?: string } | null }>('token_enc, info', externalId, appCol);
    if (!cred) throw new HttpError(400, appCol === oldApp ? 'Page này chưa nối với app Meta. Bấm "Nối Facebook/Instagram" trước' : 'Page này chưa cấp quyền cho app đã chọn. Bấm "Nối Facebook/Instagram" bằng app đó trước');
    // Page Facebook (hoặc page Facebook gắn với tài khoản Instagram) phải đăng ký app thì Meta mới gửi webhook
    try {
      await subscribePage(cred.info?.facebook_page_id ?? externalId, decrypt(cred.token_enc));
    } catch (e) {
      log.warn({ err: (e as Error).message, page: id }, 'Đăng ký webhook page lỗi');
      throw new HttpError(502, 'Meta không nhận đăng ký nhận tin cho page này, thử nối lại Facebook/Instagram');
    }
  }
  // Đổi app: giữ đăng ký webhook của app cũ (tin trùng bị bỏ theo mã tin), nhờ vậy không có quãng hở khi chuyển
  try {
    if (appCol === oldApp) await query('UPDATE pages SET channel_kind=$2, external_id=$3, updated_at=now() WHERE id=$1', [id, kind, externalId]);
    else await query('UPDATE pages SET channel_kind=$2, external_id=$3, meta_app_id=$4, updated_at=now() WHERE id=$1', [id, kind, externalId, appCol]);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Id này đã gắn cho page khác');
    throw e;
  }
  await audit(
    c.get('user').id, 'PAGE_CHANNEL', 'page', id,
    { channel_kind: old.channel_kind, external_id: old.external_id, ...(appCol !== oldApp ? { meta_app_id: oldApp } : {}) },
    { channel_kind: kind, external_id: externalId, ...(appCol !== oldApp ? { meta_app_id: appCol } : {}) },
  );
  return c.json({ ok: true });
});

/**
 * Lấy lại logo của gian Meta (Facebook/Instagram/WhatsApp) từ Graph bằng token đã lưu và ghi vào pages.avatar_url.
 * Trả true nếu có logo mới, false nếu Meta không có logo (ảnh mặc định). Ném lỗi khi gian không thuộc Meta hoặc Meta báo lỗi.
 */
export async function refreshMetaAvatar(pageRowId: number, fetchFn: typeof fetch = fetch): Promise<boolean> {
  const page = await one<{ platform: string; channel_kind: string; external_id: string | null; avatar_url: string | null; meta_app_id?: string | null }>(
    'SELECT platform, channel_kind, external_id, avatar_url, meta_app_id FROM pages WHERE id=$1', [pageRowId],
  );
  if (!page) throw new HttpError(404, 'Không thấy page');
  if (page.channel_kind !== 'meta' || !page.external_id || (page.platform !== 'facebook' && page.platform !== 'instagram' && page.platform !== 'whatsapp')) {
    throw new HttpError(400, 'Chỉ gian Facebook/Instagram/WhatsApp nhận tin qua app Meta mới tự lấy được logo');
  }
  const cred = await credentialOf<{ token_enc: string }>('token_enc', page.external_id, page.meta_app_id ?? null);
  if (!cred) throw new HttpError(400, 'Gian này chưa nối với app Meta');
  const url = await fetchPageAvatarUrl(page.external_id, page.platform, decrypt(cred.token_enc), fetchFn);
  if (!url) return false;
  await query('UPDATE pages SET avatar_url=$2, avatar_updated_at=now() WHERE id=$1', [pageRowId, url]);
  await removeLocalAvatar(page.avatar_url);
  return true;
}

channelRoutes.post('/pages/:id/refresh-avatar', requireAdmin, async (c) => {
  const id = idParam(c);
  let found: boolean;
  try {
    found = await refreshMetaAvatar(id);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    log.warn({ err: (e as Error).message, page: id }, 'Làm mới logo gian lỗi');
    throw new HttpError(502, 'Meta không trả logo, thử lại sau hoặc nối lại Facebook/Instagram');
  }
  await audit(c.get('user').id, 'PAGE_AVATAR', 'page', id, undefined, { source: 'meta', found });
  return c.json({ ok: true, found });
});

/**
 * Tài khoản đã nối (không trả token), mỗi app một dòng, kèm gian đã thêm vào bot chưa và gian đó đang dùng token app nào.
 * `apps`: các app Meta đang cấu hình để trang Kết nối cho chọn app khi nối (chỉ hiện lựa chọn khi có app mới).
 */
channelRoutes.get('/meta/accounts', requireAdmin, async (c) => {
  const rows = await query<{ account_id: string; info: Record<string, unknown> | null; updated_at: string; meta_app_id: string | null; page_id: number | null; page_app_id: string | null }>(
    `SELECT cc.account_id, cc.info, cc.updated_at, cc.meta_app_id, p.id AS page_id, p.meta_app_id AS page_app_id FROM channel_credentials cc
     LEFT JOIN pages p ON p.channel_kind='meta' AND p.external_id=cc.account_id
     WHERE cc.kind='meta' AND COALESCE(cc.info->>'platform', '') <> 'whatsapp'
     ORDER BY cc.info->>'facebook_page_id', cc.info->>'platform', cc.account_id, cc.meta_app_id NULLS FIRST`,
  );
  const apps = metaApps();
  return c.json({
    enabled: metaEnabled(),
    apps: apps.map(appInfo),
    accounts: rows.flatMap((r) => {
      const app = metaAppOf(r.meta_app_id);
      if (!app) return []; // token của app đã gỡ khỏi cấu hình: không dùng được nữa
      return [{
        account_id: r.account_id, name: typeof r.info?.name === 'string' ? r.info.name : r.account_id,
        platform: r.info?.platform === 'instagram' ? 'instagram' : 'facebook', updated_at: r.updated_at,
        meta_app_id: r.meta_app_id, app_label: appInfo(app).label,
        page_id: r.page_id === null ? null : Number(r.page_id), page_app_id: r.page_id === null ? null : r.page_app_id,
      }];
    }),
  });
});

/** Thêm page Facebook / tài khoản Instagram đã nối vào bot: tạo gian (tắt, chế độ Tắt) và đăng ký webhook cho page Facebook. */
channelRoutes.post('/meta-pages', requireAdmin, async (c) => {
  if (!metaEnabled()) throw new HttpError(503, META_OFF);
  const b = await parseBody(c, z.object({
    account_id: z.string().trim().regex(/^\d{5,25}$/, 'Id tài khoản phải là dãy số'),
    bot_id: z.coerce.number().int().positive().nullable().optional(),
    // Token của app nào (null hoặc bỏ trống = app cũ)
    meta_app_id: appIdField,
  }));
  const appCol = appColumnOf(b.meta_app_id ?? null);
  const cred = await credentialOf<{ token_enc: string; info: Record<string, unknown> | null }>('token_enc, info', b.account_id, appCol);
  if (!cred || cred.info?.platform === 'whatsapp') throw new HttpError(400, 'Tài khoản này chưa nối với app Meta. Bấm "Nối Facebook/Instagram" trước');
  if (b.bot_id && !(await one('SELECT 1 FROM bots WHERE id=$1', [b.bot_id]))) throw new HttpError(400, 'Không thấy bot đã chọn');
  if (await one('SELECT 1 FROM pages WHERE external_id=$1', [b.account_id])) throw new HttpError(409, 'Page này đã có trong bot (kể cả gian nhận tin kiểu cũ)');
  const platform = cred.info?.platform === 'instagram' ? 'instagram' : 'facebook';
  const name = typeof cred.info?.name === 'string' && cred.info.name ? cred.info.name : b.account_id;
  const fbPage = typeof cred.info?.facebook_page_id === 'string' ? cred.info.facebook_page_id : b.account_id;
  try {
    await subscribePage(fbPage, decrypt(cred.token_enc));
  } catch (e) {
    log.warn({ err: (e as Error).message, account: b.account_id }, 'Đăng ký webhook page lỗi');
    throw new HttpError(502, 'Meta không nhận đăng ký nhận tin cho page này, thử nối lại Facebook/Instagram');
  }
  try {
    const row = await one<{ id: number }>(
      `INSERT INTO pages (pancake_page_id, name, platform, bot_id, channel_kind, external_id, meta_app_id) VALUES ($1,$2,$3,$4,'meta',$5,$6) RETURNING id`,
      [`meta:${b.account_id}`, name, platform, b.bot_id ?? null, b.account_id, appCol],
    );
    await audit(c.get('user').id, 'PAGE_ADD_META', 'page', row!.id, undefined, { account_id: b.account_id, platform, name, meta_app_id: appCol });
    // Logo lấy thêm cho đẹp: lỗi thì bỏ qua, Quản trị bấm "Làm mới logo" sau
    await refreshMetaAvatar(Number(row!.id)).catch((e: unknown) => log.warn({ err: (e as Error).message, page: row!.id }, 'Lấy logo gian mới thêm lỗi'));
    return c.json({ ok: true, id: Number(row!.id) });
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Page này đã có trong bot');
    throw e;
  }
});

// ---- WhatsApp Business: Embedded Signup ở chế độ dùng song song với app trên điện thoại. App theo META_WA_APP (legacy | new) ----
const waEnabled = () => whatsappApp() !== null && Boolean(integ().META_WA_CONFIG_ID);

/** Trang Kết nối hỏi để biết có bật được nút nối WhatsApp không và lấy thông số khởi tạo Facebook JS SDK (đều công khai trong trình duyệt). */
channelRoutes.get('/whatsapp/config', requireAdmin, (c) => {
  const { META_WA_CONFIG_ID, META_GRAPH_VERSION } = integ();
  const app = whatsappApp();
  return c.json(app && waEnabled() ? { enabled: true, app_id: app.id, config_id: META_WA_CONFIG_ID, graph_version: META_GRAPH_VERSION } : { enabled: false });
});

const whatsappSignup = z.object({
  code: z.string().trim().min(1).max(2000),
  waba_id: z.string().trim().regex(/^\d{5,25}$/, 'Id tài khoản WhatsApp phải là dãy số'),
  phone_number_id: z.string().trim().regex(/^\d{5,25}$/, 'Id số điện thoại phải là dãy số'),
  bot_id: z.coerce.number().int().positive().nullable().optional(),
});

/**
 * Trình duyệt gửi mã từ FB.login cùng waba_id, phone_number_id nghe được từ cửa sổ Embedded Signup.
 * Máy chủ đổi mã lấy token, kiểm số thuộc tài khoản đó, đăng ký webhook, lưu token mã hoá và tạo gian (tắt, chế độ Tắt).
 * Gian đã có thì chỉ làm mới token.
 */
channelRoutes.post('/whatsapp/signup', requireAdmin, async (c) => {
  const app = whatsappApp();
  if (!app || !waEnabled()) throw new HttpError(503, 'Kênh WhatsApp chưa bật: thiếu Configuration ID đăng ký nhúng, hoặc app Meta dùng cho WhatsApp chưa được cấu hình');
  const appCol = metaAppColumn(app);
  const b = await parseBody(c, whatsappSignup);
  if (b.bot_id && !(await one('SELECT 1 FROM bots WHERE id=$1', [b.bot_id]))) throw new HttpError(400, 'Không thấy bot đã chọn');
  const existing = await one<{ id: number; channel_kind: string }>('SELECT id, channel_kind FROM pages WHERE external_id=$1', [b.phone_number_id]);
  if (existing && existing.channel_kind !== 'meta') throw new HttpError(409, 'Số này đã có trong bot qua kênh khác');
  let signup;
  try {
    signup = await completeWhatsappSignup({ code: b.code, wabaId: b.waba_id, phoneNumberId: b.phone_number_id }, fetch, (msg) => log.warn({ phone: b.phone_number_id }, msg));
  } catch (e) {
    log.warn({ err: (e as Error).message, phone: b.phone_number_id }, 'Nối WhatsApp lỗi');
    throw new HttpError(502, 'Meta không hoàn tất việc nối WhatsApp, mở lại cửa sổ nối và thử lại');
  }
  await saveCredential(b.phone_number_id, signup.token, { name: signup.name, platform: 'whatsapp', waba_id: b.waba_id, display_phone_number: signup.displayPhone }, appCol);
  if (existing) {
    // Nối lại qua app đang chọn: gian dùng token của app này từ giờ, và hết trạng thái ngắt kết nối do PARTNER_REMOVED
    await query("UPDATE pages SET meta_app_id=$2, connect_status='connected' WHERE id=$1", [existing.id, appCol]);
    await audit(c.get('user').id, 'CHANNEL_WHATSAPP_REFRESH', 'page', existing.id, undefined, { phone_number_id: b.phone_number_id });
    return c.json({ ok: true, id: Number(existing.id), name: signup.name, refreshed: true });
  }
  try {
    const row = await one<{ id: number }>(
      `INSERT INTO pages (pancake_page_id, name, platform, bot_id, channel_kind, external_id, meta_app_id, connect_status) VALUES ($1,$2,'whatsapp',$3,'meta',$4,$5,'connected') RETURNING id`,
      [`meta:${b.phone_number_id}`, signup.name, b.bot_id ?? null, b.phone_number_id, appCol],
    );
    await audit(c.get('user').id, 'PAGE_ADD_WHATSAPP', 'page', row!.id, undefined, { phone_number_id: b.phone_number_id, waba_id: b.waba_id, name: signup.name, meta_app_id: appCol });
    return c.json({ ok: true, id: Number(row!.id), name: signup.name, refreshed: false });
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Số này đã có trong bot');
    throw e;
  }
});

// ---- WhatsApp Business: nối bằng token của người dùng hệ thống (không qua cửa sổ đăng ký nhúng) ----
// Dành cho số thuộc tài khoản WhatsApp của chính doanh nghiệp sở hữu app Meta: không cần Meta duyệt quyền nâng cao.
// Token chỉ đi từ trình duyệt lên máy chủ, lưu mã hoá; không trả lại, không ghi nhật ký.
const waToken = z.string().trim().min(20, 'Token quá ngắn').max(1000, 'Token quá dài').regex(/^[A-Za-z0-9_|.-]+$/, 'Token có ký tự lạ, chép lại đúng token từ Meta');
const waId = (what: string) => z.string().trim().regex(/^\d{5,25}$/, `${what} phải là dãy số`);
/** Lỗi có lời giải thích của bước nối bằng token → 400 kèm mã để giao diện phân loại; lỗi khác để nguyên. */
const tokenFail = (e: unknown): never => {
  if (e instanceof WhatsappTokenError) throw new HttpError(e.code === 'network' || e.code === 'meta_error' || e.code === 'rate_limit' ? 502 : 400, e.message, { code: e.code });
  throw e;
};

/**
 * Bước 1: kiểm token và liệt kê tài khoản WhatsApp, số điện thoại mà token thấy, kèm trạng thái từng số và gian đã có.
 * Meta không liệt kê tài khoản nào (token cấp cho mọi tài sản) thì giao diện xin mã tài khoản WhatsApp (waba_id).
 */
channelRoutes.post('/whatsapp/token/inspect', requireAdmin, async (c) => {
  const b = await parseBody(c, z.object({ token: waToken, waba_id: waId('Mã tài khoản WhatsApp').optional() }));
  try {
    const info = await inspectToken(b.token);
    const ids = b.waba_id ? [b.waba_id] : info.wabaIds;
    const accounts = ids.length ? await listAccounts(b.token, ids) : [];
    const webhookReady = await appWebhookReady(info.app);
    const phoneIds = accounts.flatMap((a) => a.phones.map((p) => p.id));
    const have = phoneIds.length
      ? await query<{ id: number; external_id: string; name: string; channel_kind: string }>('SELECT id, external_id, name, channel_kind FROM pages WHERE external_id = ANY($1::text[])', [phoneIds])
      : [];
    const pageOf = new Map(have.map((p) => [p.external_id, p]));
    c.header('Cache-Control', 'no-store');
    return c.json({
      app: appInfo(info.app), expires_at: info.expiresAt, missing_scopes: info.missingScopes, need_waba_id: ids.length === 0, webhook_ready: webhookReady,
      accounts: accounts.map((a) => ({
        ...a,
        phones: a.phones.map((p) => ({ ...p, page_id: pageOf.has(p.id) ? Number(pageOf.get(p.id)!.id) : null, page_name: pageOf.get(p.id)?.name ?? null })),
      })),
    });
  } catch (e) {
    return tokenFail(e);
  }
});

/**
 * Bước 2: nối một số đã chọn. Máy chủ kiểm lại token và số, đăng ký app nhận webhook của tài khoản WhatsApp, lưu token mã hoá và tạo gian
 * (tắt, chế độ Tắt như mọi gian mới). Gian đã có thì chỉ đổi sang token này. Không đăng ký số lên Cloud API ở bước này.
 */
channelRoutes.post('/whatsapp/token/connect', requireAdmin, async (c) => {
  const b = await parseBody(c, z.object({
    token: waToken, waba_id: waId('Mã tài khoản WhatsApp'), phone_number_id: waId('Mã số điện thoại'), bot_id: z.coerce.number().int().positive().nullable().optional(),
  }));
  if (b.bot_id && !(await one('SELECT 1 FROM bots WHERE id=$1', [b.bot_id]))) throw new HttpError(400, 'Không thấy bot đã chọn');
  const existing = await one<{ id: number; channel_kind: string; platform: string }>('SELECT id, channel_kind, platform FROM pages WHERE external_id=$1', [b.phone_number_id]);
  if (existing && (existing.channel_kind !== 'meta' || existing.platform !== 'whatsapp')) throw new HttpError(409, 'Mã này đã có trong bot ở một gian không phải WhatsApp');
  let r;
  try {
    r = await connectByToken({ token: b.token, wabaId: b.waba_id, phoneNumberId: b.phone_number_id });
  } catch (e) {
    if (!(e instanceof WhatsappTokenError)) log.warn({ err: (e as Error).name, phone: b.phone_number_id }, 'Nối WhatsApp bằng token lỗi');
    return tokenFail(e);
  }
  const appCol = metaAppColumn(r.app);
  await saveCredential(b.phone_number_id, b.token, { name: r.name, platform: 'whatsapp', waba_id: b.waba_id, display_phone_number: r.displayPhone, auth: 'system_token', token_expires_at: r.expiresAt }, appCol);
  const out = { name: r.name, state: r.phone.state, display_phone_number: r.displayPhone };
  if (existing) {
    await query("UPDATE pages SET meta_app_id=$2, connect_status='connected' WHERE id=$1", [existing.id, appCol]);
    await audit(c.get('user').id, 'CHANNEL_WHATSAPP_REFRESH', 'page', existing.id, undefined, { phone_number_id: b.phone_number_id, by: 'system_token' });
    return c.json({ ok: true, id: Number(existing.id), refreshed: true, ...out });
  }
  try {
    const row = await one<{ id: number }>(
      `INSERT INTO pages (pancake_page_id, name, platform, bot_id, channel_kind, external_id, meta_app_id, connect_status) VALUES ($1,$2,'whatsapp',$3,'meta',$4,$5,'connected') RETURNING id`,
      [`meta:${b.phone_number_id}`, r.name, b.bot_id ?? null, b.phone_number_id, appCol],
    );
    await audit(c.get('user').id, 'PAGE_ADD_WHATSAPP', 'page', row!.id, undefined, { phone_number_id: b.phone_number_id, waba_id: b.waba_id, name: r.name, meta_app_id: appCol, by: 'system_token' });
    return c.json({ ok: true, id: Number(row!.id), refreshed: false, ...out });
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Số này đã có trong bot');
    throw e;
  }
});

/** Gian WhatsApp cùng token đã lưu và mã tài khoản WhatsApp của nó; không phải gian WhatsApp hoặc chưa có token thì báo lỗi. */
async function whatsappPageToken(id: number): Promise<{ phoneNumberId: string; wabaId: string | null; token: string }> {
  const page = await one<{ external_id: string | null; platform: string; channel_kind: string; meta_app_id: string | null }>('SELECT external_id, platform, channel_kind, meta_app_id FROM pages WHERE id=$1', [id]);
  if (!page || page.channel_kind !== 'meta' || page.platform !== 'whatsapp' || !page.external_id) throw new HttpError(400, 'Đây không phải gian WhatsApp');
  const cred = await credentialOf<{ token_enc: string; info: { waba_id?: string } | null }>('token_enc, info', page.external_id, page.meta_app_id);
  if (!cred) throw new HttpError(400, 'Gian này chưa có token, nối lại trước');
  return { phoneNumberId: page.external_id, wabaId: cred.info?.waba_id ?? null, token: decrypt(cred.token_enc) };
}

/** Trạng thái hiện tại của số trên Meta (đã đăng ký Cloud API chưa, có dùng song song app điện thoại không), đọc bằng token đã lưu. */
channelRoutes.get('/pages/:id/whatsapp-status', requireAdmin, async (c) => {
  const p = await whatsappPageToken(idParam(c));
  if (!p.wabaId) throw new HttpError(400, 'Gian này thiếu mã tài khoản WhatsApp, nối lại để cập nhật');
  try {
    const phone = (await listPhones(p.token, p.wabaId)).find((x) => x.id === p.phoneNumberId) ?? null;
    c.header('Cache-Control', 'no-store');
    return c.json({ phone });
  } catch (e) {
    return tokenFail(e);
  }
});

/**
 * Đăng ký số lên Cloud API. Lệnh riêng, chỉ chạy khi quản trị tự gõ PIN 6 số và xác nhận đã hiểu hệ quả:
 * số đăng ký bằng lệnh này không còn dùng được trên app WhatsApp Business ở điện thoại. Nhật ký không ghi PIN.
 */
channelRoutes.post('/pages/:id/whatsapp-register', requireAdmin, async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, z.object({
    pin: z.string().regex(PIN_RE, 'PIN phải gồm đúng 6 chữ số'),
    understood: z.literal(true, { error: 'Cần xác nhận đã hiểu số này sẽ không dùng được trên app WhatsApp Business ở điện thoại' }),
  }));
  const p = await whatsappPageToken(id);
  let ok = false;
  try {
    await registerNumber(p.token, p.phoneNumberId, b.pin);
    ok = true;
  } catch (e) {
    await audit(c.get('user').id, 'CHANNEL_WHATSAPP_REGISTER', 'page', id, undefined, { phone_number_id: p.phoneNumberId, ok: false, error: e instanceof WhatsappTokenError ? e.code : 'internal' });
    return tokenFail(e);
  }
  await audit(c.get('user').id, 'CHANNEL_WHATSAPP_REGISTER', 'page', id, undefined, { phone_number_id: p.phoneNumberId, ok });
  return c.json({ ok: true });
});

// ---- WhatsApp quét mã QR (thiết bị liên kết, cách không chính thức): phiên chạy ở dịch vụ cầu nối riêng (container bot-cs-wa) ----
// Quản trị bấm quét → hiện mã QR → quét bằng điện thoại → tạo gian (platform 'whatsapp_qr', luôn tắt, chưa gắn bot). Phiên đăng nhập do cầu nối giữ (mã hoá),
// botHub không bao giờ thấy khoá phiên. Không ghi số điện thoại ra log.
const PAIR_ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
const waQrFail = (e: unknown): never => {
  if (e instanceof WhatsappQrError) throw new HttpError(e.code === 'busy' ? 409 : e.code === 'not_found' ? 404 : 502, e.message, { code: e.code });
  throw e;
};

channelRoutes.post('/whatsapp-qr/pair', requireAdmin, async (c) => {
  try {
    const id = await startWaPairing();
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, id });
  } catch (e) {
    return waQrFail(e);
  }
});

/** Trạng thái phiên quét: mã QR hiện tại (trình duyệt vẽ thành ảnh), hoặc đã nối xong thì tạo gian (nối lại cùng số thì dùng lại gian cũ). */
channelRoutes.get('/whatsapp-qr/pair/:pairId', requireAdmin, async (c) => {
  const pairId = c.req.param('pairId');
  if (!PAIR_ID_RE.test(pairId)) throw new HttpError(404, 'Phiên quét mã không có');
  c.header('Cache-Control', 'no-store');
  let st;
  try {
    st = await waPairingStatus(pairId);
  } catch (e) {
    return waQrFail(e);
  }
  if (st.status === 'qr') return c.json({ status: 'qr', qr: st.qr });
  if (st.status !== 'connected') return c.json({ status: st.status });
  const name = `WhatsApp QR · ${st.name?.trim() || `+${st.phone}`}`.slice(0, 120);
  const existing = await one<{ id: number; channel_kind: string }>('SELECT id, channel_kind FROM pages WHERE external_id=$1 AND channel_kind=$2', [st.account, 'whatsapp_qr']);
  if (existing) {
    await query("UPDATE pages SET connect_status='connected' WHERE id=$1", [existing.id]);
    await audit(c.get('user').id, 'CHANNEL_WHATSAPP_QR_RELINK', 'page', existing.id, undefined, { account: st.account });
    return c.json({ status: 'connected', page_id: Number(existing.id), refreshed: true });
  }
  try {
    const row = await one<{ id: number }>(
      `INSERT INTO pages (pancake_page_id, name, platform, bot_id, channel_kind, external_id, connect_status) VALUES ($1,$2,'whatsapp_qr',NULL,'whatsapp_qr',$3,'connected') RETURNING id`,
      [`waqr:${st.account}`, name, st.account],
    );
    await audit(c.get('user').id, 'PAGE_ADD_WHATSAPP_QR', 'page', row!.id, undefined, { account: st.account });
    return c.json({ status: 'connected', page_id: Number(row!.id), refreshed: false });
  } catch (e) {
    if ((e as { code?: string }).code === '23505') {
      const again = await one<{ id: number }>('SELECT id FROM pages WHERE external_id=$1', [st.account]);
      if (again) return c.json({ status: 'connected', page_id: Number(again.id), refreshed: true });
    }
    throw e;
  }
});

channelRoutes.delete('/whatsapp-qr/pair/:pairId', requireAdmin, async (c) => {
  const pairId = c.req.param('pairId');
  if (PAIR_ID_RE.test(pairId)) await cancelWaPairing(pairId);
  return c.json({ ok: true });
});

/** Trạng thái thật của từng gian WhatsApp quét mã (hỏi cầu nối): open = đang nối, reconnecting = đang tự nối lại, relink = cần quét lại. */
channelRoutes.get('/whatsapp-qr/sessions', requireAdmin, async (c) => {
  const pages = await query<{ id: number; name: string; external_id: string }>("SELECT id, name, external_id FROM pages WHERE channel_kind='whatsapp_qr' ORDER BY id");
  const sessions = await Promise.all(pages.map(async (p) => ({ page_id: Number(p.id), name: p.name, state: await waSessionState(p.external_id) })));
  c.header('Cache-Control', 'no-store');
  return c.json({ sessions });
});

/** Đăng xuất: gỡ thiết bị liên kết khỏi WhatsApp và xoá phiên ở cầu nối. Gian và lịch sử tin giữ nguyên; quét lại cùng số thì dùng lại gian. */
channelRoutes.post('/whatsapp-qr/pages/:id/logout', requireAdmin, async (c) => {
  const id = idParam(c);
  const page = await one<{ external_id: string | null; channel_kind: string }>('SELECT external_id, channel_kind FROM pages WHERE id=$1', [id]);
  if (!page || page.channel_kind !== 'whatsapp_qr' || !page.external_id) throw new HttpError(400, 'Đây không phải gian WhatsApp quét mã');
  try {
    await logoutWaSession(page.external_id);
  } catch (e) {
    return waQrFail(e);
  }
  await query("UPDATE pages SET connect_status='disconnected' WHERE id=$1", [id]);
  await audit(c.get('user').id, 'CHANNEL_WHATSAPP_QR_LOGOUT', 'page', id, undefined, { account: page.external_id });
  return c.json({ ok: true });
});

channelRoutes.route('/whatsapp-qr', waQrSyncRoutes);

// ---- Gian qua cầu nối app riêng (Shopee, TikTok Shop, bình luận TikTok, Zalo OA, nick Zalo cá nhân) ----
const BRIDGE_KIND = {
  shopee: { channel: 'shopee', platform: 'shopee' },
  tiktok_shop: { channel: 'tiktok', platform: 'tiktok_shop' },
  tiktok_comment: { channel: 'tiktok', platform: 'tiktok' },
  zalo_oa: { channel: 'zalo', platform: 'zalo_oa' },
  zalo_personal: { channel: 'zalo', platform: 'zalo_personal' },
} as const;

/**
 * Tài khoản app nguồn đã gửi tin sang trong 60 ngày (lấy từ sự kiện), để hộp "Thêm gian" gợi ý thay vì bắt gõ bí danh.
 * Đánh dấu tài khoản đã có gian. Chỉ đọc; không lộ nội dung tin.
 */
channelRoutes.get('/bridge-accounts', requireAdmin, async (c) => {
  const rows = await query<{ source: string; account: string; page_id: number | null; page_name: string | null; last_at: string }>(
    `SELECT e.payload->>'platform' AS source, e.payload->>'account' AS account, p.id AS page_id, p.name AS page_name, max(e.received_at)::text AS last_at
     FROM events e LEFT JOIN pages p ON p.pancake_page_id = e.pancake_page_id
     WHERE e.event_type = 'inbox' AND e.received_at > now() - interval '60 days'
       AND e.payload->>'platform' IN ('shopee','tiktok_shop','tiktok','zalo_oa','zalo_personal') AND e.payload->>'account' IS NOT NULL
     GROUP BY 1, 2, 3, 4 ORDER BY max(e.received_at) DESC LIMIT 200`,
  );
  // platform 'tiktok' của cầu nối là nguồn bình luận TikTok
  const accounts = rows.map((r) => ({ source: r.source === 'tiktok' ? 'tiktok_comment' : r.source, account: r.account, page_id: r.page_id === null ? null : Number(r.page_id), page_name: r.page_name, last_at: r.last_at }));
  // ?source=…: hỏi thêm app nguồn danh sách gian đã nối (phụ lục hợp đồng 03/12 (4)) để hộp "Thêm gian" chọn bằng dropdown
  const src = c.req.query('source');
  if (!src || !(src in BRIDGE_KIND)) return c.json({ accounts, remote: null });
  const source = src as keyof typeof BRIDGE_KIND;
  const list = await fetchBridgeAccounts(source);
  if (!list) return c.json({ accounts, remote: null });
  const k = BRIDGE_KIND[source];
  const added = list.length
    ? await query<{ id: number; name: string; external_id: string }>(
        `SELECT id, name, external_id FROM pages WHERE pancake_page_id = ANY($1::text[])`,
        [list.map((a) => `${k.channel}:${a.account}`)],
      )
    : [];
  const byAccount = new Map(added.map((p) => [p.external_id, p]));
  const remote = list.map((a) => {
    const p = byAccount.get(a.account);
    return { ...a, page_id: p ? Number(p.id) : null, page_name: p?.name ?? null };
  });
  return c.json({ accounts, remote });
});

/** Thêm gian: bí danh đúng như BOT_BRIDGE_ACCOUNTS của app nguồn. Gian mới luôn tắt, chế độ Tắt. Nick Zalo cá nhân: bot không bao giờ soạn hay gửi, mọi tin vào thẳng "Chờ nhân viên". */
channelRoutes.post('/bridge-pages', requireAdmin, async (c) => {
  const b = await parseBody(c, z.object({
    source: z.enum(['shopee', 'tiktok_shop', 'tiktok_comment', 'zalo_oa', 'zalo_personal']),
    account: z.string().trim().regex(/^[a-z0-9:_.-]{2,64}$/i, 'Bí danh chỉ gồm chữ, số, : _ . -'),
    name: z.string().trim().min(1).max(120),
    bot_id: z.coerce.number().int().positive().nullable().optional(),
  }));
  const k = BRIDGE_KIND[b.source];
  try {
    const row = await one<{ id: number }>(
      `INSERT INTO pages (pancake_page_id, name, platform, bot_id, channel_kind, external_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [`${k.channel}:${b.account}`, b.name, k.platform, b.bot_id ?? null, k.channel, b.account],
    );
    await audit(c.get('user').id, 'PAGE_ADD_BRIDGE', 'page', row!.id, undefined, { source: b.source, account: b.account, name: b.name });
    // Gian mới: kéo lịch sử 7 ngày. Lỗi xếp việc không làm hỏng việc thêm gian (Quản trị bấm kéo lại được)
    let backfill = false;
    if (supportsBackfill(b.source)) {
      backfill = (await enqueueBackfill(Number(row!.id), BACKFILL_DEFAULT_DAYS, c.get('user').id).catch((e: unknown) => {
        log.warn({ err: (e as Error).name }, 'không xếp được việc kéo lịch sử cho gian mới');
        return null;
      })) !== null;
    }
    return c.json({ ok: true, id: row!.id, backfill });
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Gian này đã có');
    throw e;
  }
});

/** Việc kéo lịch sử gần nhất của mọi gian (bảng gian hiện trạng thái một lần hỏi). */
channelRoutes.get('/backfills', requireAdmin, async (c) => c.json({ jobs: await latestBackfills() }));

/** Trạng thái việc kéo lịch sử gần nhất của một gian; job = null khi chưa từng kéo. */
channelRoutes.get('/pages/:id/backfill', requireAdmin, async (c) => c.json({ job: await latestBackfill(idParam(c)) }));

/** Quản trị bấm "Kéo lịch sử": body { days: 1..30 } (mặc định 7). Gian đang có việc chờ hoặc chạy thì từ chối. */
channelRoutes.post('/pages/:id/backfill', requireAdmin, async (c) => {
  const id = idParam(c);
  const raw: unknown = await c.req.json().catch(() => ({}));
  const body = z.object({ days: z.coerce.number().int().min(1, 'Số ngày từ 1 đến 30').max(30, 'Số ngày từ 1 đến 30').default(BACKFILL_DEFAULT_DAYS) }).safeParse(raw ?? {});
  if (!body.success) throw new HttpError(400, body.error.issues[0]?.message ?? 'Dữ liệu không hợp lệ');
  const page = await one<{ id: number; channel_kind: string; platform: string }>('SELECT id, channel_kind, platform FROM pages WHERE id=$1', [id]);
  if (!page) throw new HttpError(404, 'Không tìm thấy gian');
  if (!supportsBackfill(bridgeSourceOfPage(page.channel_kind, page.platform))) throw new HttpError(400, 'Kênh này chưa hỗ trợ kéo lịch sử');
  const job = await enqueueBackfill(id, body.data.days, c.get('user').id);
  if (!job) throw new HttpError(409, 'Gian này đang kéo lịch sử, đợi xong rồi bấm lại');
  await audit(c.get('user').id, 'PAGE_BACKFILL', 'page', id, undefined, { days: body.data.days });
  return c.json({ ok: true, job });
});
