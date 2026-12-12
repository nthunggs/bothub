// Kết nối dữ liệu (chỉ Quản trị): kết nối Sapo API (trang Kết nối → Sapo), cửa hàng Shopify (trang Kết nối → Shopify, tệp data-connections-shopify.ts)
// và kết nối quảng cáo qua MCP (trang Kết nối → Quảng cáo), nhiều kết nối mỗi loại.
// Khoá và mã truy cập chỉ đi một chiều vào máy chủ (mã hoá khi lưu), không bao giờ trả lại trình duyệt hay ghi vào nhật ký thao tác.
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query, setSetting } from '../../db/index.js';
import { decrypt, encrypt, last4 } from '../../lib/crypto.js';
import { META_ADS_MCP_URL, metaAdsReader } from '../../lib/ads/meta-mcp.js';
import { finishMcpLogin, freshAccessToken, MCP_LOGIN_PLATFORMS, startMcpLogin } from '../../lib/ads/mcp-login.js';
import { defaultAdsSyncDeps, syncAdsAccount, syncErrorNote } from '../../lib/ads/sync.js';
import { McpOAuthError } from '../../lib/mcp/oauth.js';
import { normalizeMcpUrl, openMcp } from '../../lib/mcp/http-client.js';
import { normalizeSapoStore, type SapoConfig } from '../../lib/price-sources/sapo-source.js';
import { SapoError } from '../../lib/sapo/client.js';
import { botsUsingStore, listSapoConnections, pushConfigToBots, sapoClientOfConnection, type SapoConnectionRow } from '../../lib/sapo/connections.js';
import { requireRole } from '../access.js';
import { audit } from '../audit.js';
import type { AppEnv } from '../auth-middleware.js';
import { HttpError, idParam, parseBody } from '../util.js';
import { publicShopifyConnections, shopifyConnectionRoutes } from './data-connections-shopify.js';

export const dataConnectionRoutes = new Hono<AppEnv>();
dataConnectionRoutes.use('*', requireRole('admin', 'Chỉ Quản trị xem và đổi được kết nối dữ liệu'));

const vnDay = (offsetDays = 0): string => new Date(Date.now() + 7 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);

// ---------- Sapo ----------
const STORE_MSG = 'Tên cửa hàng Sapo không hợp lệ: nhập tên cửa hàng hoặc địa chỉ dạng https://<tên cửa hàng>.mysapo.net';
const secret = z.string().trim().min(4).max(300);
const SapoCreate = z.object({ name: z.string().trim().min(1).max(80), store: z.string().trim().min(1).max(200), apiKey: secret, apiPassword: secret }).strict();
const SapoPatch = z.object({ name: z.string().trim().min(1).max(80), apiKey: secret, apiPassword: secret }).partial().strict();

async function publicSapo(r: SapoConnectionRow) {
  let keyTail = '';
  try {
    keyTail = last4((JSON.parse(decrypt(r.config_enc)) as SapoConfig).apiKey ?? '');
  } catch {
    // cấu hình hỏng: để trống, người dùng nhập lại khoá
  }
  return { id: r.id, name: r.name, store: r.store, key_tail: keyTail, bots: (await botsUsingStore(r.store)).length, last_check_at: r.last_check_at, last_check_ok: r.last_check_ok, last_check_note: r.last_check_note };
}

async function checkSapo(row: SapoConnectionRow): Promise<{ ok: boolean; note: string }> {
  let ok = false;
  let note: string;
  try {
    const locations = await sapoClientOfConnection(row).listLocations({ fresh: true });
    ok = true;
    note = `Kết nối được, thấy ${locations.length} kho`;
  } catch (e) {
    note = e instanceof SapoError ? (e.status === 401 || e.status === 403 ? 'Sapo từ chối khoá: kiểm lại API key, mật khẩu API và quyền của ứng dụng riêng' : e.message.slice(0, 200)) : 'Không gọi được Sapo';
  }
  await query('UPDATE sapo_connections SET last_check_at=now(), last_check_ok=$2, last_check_note=$3 WHERE id=$1', [row.id, ok, note]);
  return { ok, note };
}

const sapoById = (id: number) => one<SapoConnectionRow>('SELECT id::int AS id, name, store, config_enc, last_check_at, last_check_ok, last_check_note FROM sapo_connections WHERE id=$1', [id]);

// ---------- Quảng cáo ----------
interface AdsConnRow {
  id: number;
  label: string;
  server_url: string;
  token_enc: string;
  last_check_at: string | null;
  last_check_ok: boolean | null;
  last_check_note: string | null;
  auth_kind: 'token' | 'meta_login' | 'mcp_oauth';
  token_set_at: string;
  platform: 'meta' | 'tiktok';
  refresh_token_enc: string | null;
  token_expires_at: string | null;
  oauth_client_id: string | null;
}
const ADS_COLS = 'id::int AS id, platform, label, server_url, token_enc, last_check_at, last_check_ok, last_check_note, auth_kind, token_set_at, refresh_token_enc, token_expires_at, oauth_client_id';
const token = z.string().trim().min(20).max(4000);
const URL_MSG = 'Địa chỉ máy chủ MCP phải là https và là tên miền công khai';
const AdsCreate = z.object({ label: z.string().trim().min(1).max(80), token, server_url: z.string().trim().max(300).optional() }).strict();
const AdsPatch = z.object({ label: z.string().trim().min(1).max(80), token, server_url: z.string().trim().max(300) }).partial().strict();

const serverUrl = (raw: string | undefined): string => {
  if (!raw) return META_ADS_MCP_URL;
  const u = normalizeMcpUrl(raw);
  if (!u) throw new HttpError(400, URL_MSG);
  return u;
};

async function publicAds(r: AdsConnRow) {
  const accounts = await query(
    `SELECT id::int AS id, external_id, name, business_name, currency, status, queryable, note, enabled, last_sync_at, last_sync_ok, last_sync_note
     FROM ads_accounts WHERE connection_id=$1 ORDER BY enabled DESC, queryable DESC, name`,
    [r.id],
  );
  return { id: r.id, platform: r.platform, label: r.label, server_url: r.server_url, is_default_server: r.server_url === META_ADS_MCP_URL, auth_kind: r.auth_kind, token_set_at: r.token_set_at, last_check_at: r.last_check_at, last_check_ok: r.last_check_ok, last_check_note: r.last_check_note, accounts };
}

/** Mở phiên MCP, đọc danh sách tài khoản quảng cáo và lưu lại (giữ nguyên lựa chọn bật/tắt đã có). */
async function refreshAccounts(conn: AdsConnRow): Promise<{ ok: boolean; note: string }> {
  let ok = false;
  let note: string;
  try {
    const session = await openMcp(conn.server_url, await freshAccessToken(conn));
    if (conn.platform !== 'meta') {
      // Nền tảng chưa có bộ đọc số liệu: xác nhận đăng nhập dùng được và ghi lại máy chủ có những công cụ nào
      const tools = await session.listTools();
      const note = `Kết nối được, máy chủ có ${tools.length} công cụ. Phần đọc số liệu của nền tảng này đang hoàn thiện`;
      await query('UPDATE ads_connections SET last_check_at=now(), last_check_ok=true, last_check_note=$2 WHERE id=$1', [conn.id, note]);
      await setSetting(`ads_mcp_tools_${conn.id}`, tools.slice(0, 200));
      return { ok: true, note };
    }
    const accounts = await metaAdsReader(session, { scheduled: false }).listAccounts();
    for (const a of accounts) {
      await query(
        `INSERT INTO ads_accounts (connection_id, external_id, name, business_name, currency, status, queryable, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (connection_id, external_id) DO UPDATE SET name=EXCLUDED.name, business_name=EXCLUDED.business_name, currency=EXCLUDED.currency, status=EXCLUDED.status,
           queryable=EXCLUDED.queryable, note=EXCLUDED.note`,
        [conn.id, a.externalId, a.name, a.businessName, a.currency, a.status, a.queryable, a.note],
      );
    }
    ok = true;
    note = `Kết nối được, thấy ${accounts.length} tài khoản quảng cáo`;
  } catch (e) {
    note = syncErrorNote(e);
  }
  await query('UPDATE ads_connections SET last_check_at=now(), last_check_ok=$2, last_check_note=$3 WHERE id=$1', [conn.id, ok, note]);
  return { ok, note };
}

/**
 * Lưu mã truy cập vừa lấy qua nút "Đăng nhập bằng Meta": cập nhật kết nối đang có (đăng nhập lại) hoặc tạo kết nối mới, rồi đọc danh sách tài khoản.
 * Trả kết quả kiểm kết nối.
 */
export async function saveAdsLogin(input: { connectionId: number | null; label: string; token: string; userId: number }): Promise<{ ok: boolean; note: string }> {
  let row: AdsConnRow | null = null;
  if (input.connectionId) {
    row = await one<AdsConnRow>(`UPDATE ads_connections SET token_enc=$2, auth_kind='meta_login', token_set_at=now(), updated_at=now() WHERE id=$1 RETURNING ${ADS_COLS}`, [input.connectionId, encrypt(input.token)]);
  }
  row ??= await one<AdsConnRow>(
    `INSERT INTO ads_connections (label, server_url, token_enc, created_by, auth_kind) VALUES ($1,$2,$3,$4,'meta_login') RETURNING ${ADS_COLS}`,
    [input.label.trim().slice(0, 80) || 'Meta', META_ADS_MCP_URL, encrypt(input.token), input.userId],
  );
  await audit(input.userId, input.connectionId ? 'ADS_CONNECTION_UPDATE' : 'ADS_CONNECTION_CREATE', 'ads_connection', row!.id, undefined, { label: row!.label, via: 'meta_login' });
  return refreshAccounts(row!);
}

const adsById = (id: number) => one<AdsConnRow>(`SELECT ${ADS_COLS} FROM ads_connections WHERE id=$1`, [id]);

async function view() {
  const sapo = await listSapoConnections();
  const ads = await query<AdsConnRow>(`SELECT ${ADS_COLS} FROM ads_connections ORDER BY id`);
  return { sapo: await Promise.all(sapo.map(publicSapo)), ads: await Promise.all(ads.map(publicAds)), shopify: await publicShopifyConnections(), default_ads_server: META_ADS_MCP_URL };
}

dataConnectionRoutes.get('/', async (c) => c.json(await view()));

// Kết nối cửa hàng Shopify: đọc mô tả sản phẩm theo SKU để tư vấn
dataConnectionRoutes.route('/shopify', shopifyConnectionRoutes);

dataConnectionRoutes.post('/sapo', async (c) => {
  const b = await parseBody(c, SapoCreate);
  const store = normalizeSapoStore(b.store);
  if (!store) throw new HttpError(400, STORE_MSG);
  if (await one('SELECT 1 FROM sapo_connections WHERE store=$1', [store])) throw new HttpError(409, 'Cửa hàng này đã có kết nối, hãy sửa kết nối đang có');
  const cfg: SapoConfig = { store, apiKey: b.apiKey, apiPassword: b.apiPassword };
  const row = await one<SapoConnectionRow>(
    'INSERT INTO sapo_connections (name, store, config_enc) VALUES ($1,$2,$3) RETURNING id::int AS id, name, store, config_enc, last_check_at, last_check_ok, last_check_note',
    [b.name, store, encrypt(JSON.stringify(cfg))],
  );
  await audit(c.get('user').id, 'SAPO_CONNECTION_CREATE', 'sapo_connection', row!.id, undefined, { name: b.name, store });
  const check = await checkSapo(row!);
  return c.json({ ...(await view()), check });
});

dataConnectionRoutes.patch('/sapo/:id', async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, SapoPatch);
  const old = await sapoById(id);
  if (!old) throw new HttpError(404, 'Không thấy kết nối');
  if ((b.apiKey === undefined) !== (b.apiPassword === undefined)) throw new HttpError(400, 'Đổi khoá thì nhập cả API key và mật khẩu API');
  let enc = old.config_enc;
  let bots = 0;
  if (b.apiKey && b.apiPassword) {
    enc = encrypt(JSON.stringify({ store: old.store, apiKey: b.apiKey, apiPassword: b.apiPassword } satisfies SapoConfig));
    bots = await pushConfigToBots(old.store, enc);
  }
  await query('UPDATE sapo_connections SET name=$2, config_enc=$3, updated_at=now() WHERE id=$1', [id, b.name ?? old.name, enc]);
  await audit(c.get('user').id, 'SAPO_CONNECTION_UPDATE', 'sapo_connection', id, { name: old.name }, { name: b.name ?? old.name, key_changed: enc !== old.config_enc, bots_updated: bots });
  const check = enc !== old.config_enc ? await checkSapo((await sapoById(id))!) : null;
  return c.json({ ...(await view()), check });
});

dataConnectionRoutes.post('/sapo/:id/check', async (c) => {
  const row = await sapoById(idParam(c));
  if (!row) throw new HttpError(404, 'Không thấy kết nối');
  const check = await checkSapo(row);
  return c.json({ ...(await view()), check });
});

dataConnectionRoutes.delete('/sapo/:id', async (c) => {
  const id = idParam(c);
  const row = await sapoById(id);
  if (!row) throw new HttpError(404, 'Không thấy kết nối');
  const bots = await botsUsingStore(row.store);
  if (bots.length) throw new HttpError(409, `Còn ${bots.length} bot đang dùng cửa hàng này làm nguồn giá. Đổi nguồn giá của bot trước rồi mới xoá kết nối`);
  await query('DELETE FROM sapo_connections WHERE id=$1', [id]);
  await audit(c.get('user').id, 'SAPO_CONNECTION_DELETE', 'sapo_connection', id, { name: row.name, store: row.store });
  return c.json(await view());
});

dataConnectionRoutes.post('/ads', async (c) => {
  const b = await parseBody(c, AdsCreate);
  const url = serverUrl(b.server_url);
  const row = await one<AdsConnRow>(`INSERT INTO ads_connections (label, server_url, token_enc, created_by) VALUES ($1,$2,$3,$4) RETURNING ${ADS_COLS}`, [b.label, url, encrypt(b.token), c.get('user').id]);
  await audit(c.get('user').id, 'ADS_CONNECTION_CREATE', 'ads_connection', row!.id, undefined, { label: b.label, server_url: url });
  const check = await refreshAccounts(row!);
  return c.json({ ...(await view()), check });
});

dataConnectionRoutes.patch('/ads/:id', async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, AdsPatch);
  const old = await adsById(id);
  if (!old) throw new HttpError(404, 'Không thấy kết nối');
  const url = b.server_url !== undefined ? serverUrl(b.server_url || undefined) : old.server_url;
  const enc = b.token ? encrypt(b.token) : old.token_enc;
  await query("UPDATE ads_connections SET label=$2, server_url=$3, token_enc=$4, updated_at=now(), auth_kind = CASE WHEN $5 THEN 'token' ELSE auth_kind END, token_set_at = CASE WHEN $5 THEN now() ELSE token_set_at END WHERE id=$1", [id, b.label ?? old.label, url, enc, !!b.token]);
  await audit(c.get('user').id, 'ADS_CONNECTION_UPDATE', 'ads_connection', id, { label: old.label, server_url: old.server_url }, { label: b.label ?? old.label, server_url: url, token_changed: !!b.token });
  const check = b.token || url !== old.server_url ? await refreshAccounts((await adsById(id))!) : null;
  return c.json({ ...(await view()), check });
});

/** Bắt đầu đăng nhập OAuth của máy chủ MCP (hiện có TikTok). Trả địa chỉ trang đăng nhập để trình duyệt chuyển sang. */
dataConnectionRoutes.post('/ads/login/start', async (c) => {
  const b = await parseBody(c, z.object({ platform: z.enum(Object.keys(MCP_LOGIN_PLATFORMS) as [keyof typeof MCP_LOGIN_PLATFORMS]), label: z.string().trim().max(80).default(''), connection_id: z.number().int().positive().optional() }).strict());
  try {
    return c.json({ url: await startMcpLogin({ platform: b.platform, userId: c.get('user').id, label: b.label, connectionId: b.connection_id ?? null }) });
  } catch (e) {
    throw new HttpError(502, e instanceof McpOAuthError ? e.message : 'Chưa bắt đầu được lượt đăng nhập, thử lại sau ít phút');
  }
});

dataConnectionRoutes.post('/ads/:id/refresh', async (c) => {
  const row = await adsById(idParam(c));
  if (!row) throw new HttpError(404, 'Không thấy kết nối');
  const check = await refreshAccounts(row);
  return c.json({ ...(await view()), check });
});

dataConnectionRoutes.delete('/ads/:id', async (c) => {
  const id = idParam(c);
  const row = await adsById(id);
  if (!row) throw new HttpError(404, 'Không thấy kết nối');
  // Xoá kết nối kéo theo tài khoản và số liệu quảng cáo đã đồng bộ của kết nối đó (khoá ngoài ON DELETE CASCADE)
  await query('DELETE FROM ads_connections WHERE id=$1', [id]);
  await audit(c.get('user').id, 'ADS_CONNECTION_DELETE', 'ads_connection', id, { label: row.label });
  return c.json(await view());
});

dataConnectionRoutes.patch('/ads/accounts/:id', async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, z.object({ enabled: z.boolean() }).strict());
  const acc = await one<{ name: string; enabled: boolean; queryable: boolean }>('SELECT name, enabled, queryable FROM ads_accounts WHERE id=$1', [id]);
  if (!acc) throw new HttpError(404, 'Không thấy tài khoản quảng cáo');
  if (b.enabled && !acc.queryable) throw new HttpError(400, 'Meta chưa cho đọc tài khoản này nên chưa bật được');
  await query('UPDATE ads_accounts SET enabled=$2 WHERE id=$1', [id, b.enabled]);
  await audit(c.get('user').id, 'ADS_ACCOUNT_UPDATE', 'ads_account', id, { enabled: acc.enabled }, { enabled: b.enabled, name: acc.name });
  // Vừa bật: lấy ngay số liệu 7 ngày gần nhất để Dashboard có dữ liệu
  const sync = b.enabled ? await syncAdsAccount(id, vnDay(-7), vnDay(0), defaultAdsSyncDeps(false)) : null;
  return c.json({ ...(await view()), sync });
});

dataConnectionRoutes.post('/ads/accounts/:id/sync', async (c) => {
  const id = idParam(c);
  if (!(await one('SELECT 1 FROM ads_accounts WHERE id=$1 AND enabled', [id]))) throw new HttpError(400, 'Bật tài khoản này trước rồi mới đồng bộ');
  const sync = await syncAdsAccount(id, vnDay(-7), vnDay(0), defaultAdsSyncDeps(false));
  return c.json({ ...(await view()), sync });
});

/**
 * Callback đăng nhập OAuth của máy chủ MCP. Trình duyệt quay về từ trang đăng nhập bên ngoài nên route này nằm ngoài lớp kiểm phiên;
 * an toàn nhờ state ngẫu nhiên dùng một lần, lưu ở máy chủ kèm người bấm và mã PKCE.
 */
export const adsConnectCallbackRoutes = new Hono<AppEnv>();
adsConnectCallbackRoutes.get('/', async (c) => {
  const done = (q: string) => c.redirect(`/admin/connect?kenh=quang-cao&qc=${q}`);
  const state = c.req.query('state');
  const code = c.req.query('code');
  if (!state) return done('loi');
  if (!code) {
    await query('DELETE FROM ads_oauth_states WHERE state=$1', [state]);
    return done('huy');
  }
  try {
    const fin = await finishMcpLogin(state, code);
    await audit(fin.userId, fin.created ? 'ADS_CONNECTION_CREATE' : 'ADS_CONNECTION_UPDATE', 'ads_connection', fin.connectionId, undefined, { label: fin.label, via: 'mcp_oauth' });
    const check = await refreshAccounts((await adsById(fin.connectionId))!);
    return done(check.ok ? 'ok_mcp' : 'chua_doc_duoc');
  } catch {
    return done('loi');
  }
});
