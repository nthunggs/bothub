// Nút "Đăng nhập" cho máy chủ MCP quảng cáo cho phép client tự đăng ký (hiện là TikTok): bắt đầu lượt đăng nhập, nhận mã ở callback,
// lưu thành một kết nối quảng cáo, và làm mới mã truy cập khi sắp hết hạn. Mã PKCE và mã truy cập chỉ nằm ở máy chủ.
import { env } from '../../config.js';
import { getSetting, one, query, setSetting } from '../../db/index.js';
import { decrypt, encrypt, randomToken } from '../crypto.js';
import { authorizeUrl, discoverOAuth, exchangeAuthCode, McpOAuthError, newPkce, refreshTokens, registerClient } from '../mcp/oauth.js';

export const TIKTOK_ADS_MCP_URL = 'https://business-api.tiktok.com/open_mcp/tt-ads-mcp-layer';
export const MCP_LOGIN_PLATFORMS = { tiktok: TIKTOK_ADS_MCP_URL } as const;
export type McpLoginPlatform = keyof typeof MCP_LOGIN_PLATFORMS;

export const STATE_TTL_MIN = 15;
/** Làm mới sớm hơn hạn chừng này để không dùng mã sắp hết hạn giữa một lượt đồng bộ */
export const REFRESH_MARGIN_MS = 10 * 60_000;
const CLIENTS_KEY = 'mcp_oauth_clients';
const CLIENT_NAME = 'botHub';

export const adsLoginRedirectUri = (): string => new URL('/api/ads-connect/callback', env().APP_ORIGIN).toString();

/** client_id đã đăng ký với một máy chủ MCP (theo máy chủ + địa chỉ callback); chưa có thì đăng ký một lần rồi nhớ. */
async function clientIdFor(serverUrl: string, fetchFn: typeof fetch): Promise<string> {
  const redirect = adsLoginRedirectUri();
  const key = `${serverUrl}|${redirect}`;
  const known = await getSetting<Record<string, string>>(CLIENTS_KEY, {});
  if (typeof known[key] === 'string' && known[key]) return known[key];
  const id = await registerClient(await discoverOAuth(serverUrl, fetchFn), redirect, CLIENT_NAME, fetchFn);
  await setSetting(CLIENTS_KEY, { ...known, [key]: id });
  return id;
}

export async function startMcpLogin(input: { platform: McpLoginPlatform; userId: number; label: string; connectionId: number | null }, fetchFn: typeof fetch = fetch): Promise<string> {
  const serverUrl = MCP_LOGIN_PLATFORMS[input.platform];
  const ep = await discoverOAuth(serverUrl, fetchFn);
  const clientId = await clientIdFor(serverUrl, fetchFn);
  const { verifier, challenge } = newPkce();
  const state = randomToken(24);
  await query(`DELETE FROM ads_oauth_states WHERE created_at < now() - make_interval(mins => $1::int)`, [STATE_TTL_MIN]);
  await query('INSERT INTO ads_oauth_states (state, user_id, platform, server_url, client_id, verifier, label, connection_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [
    state, input.userId, input.platform, serverUrl, clientId, encrypt(verifier), input.label.trim().slice(0, 80), input.connectionId,
  ]);
  return authorizeUrl(ep, { clientId, redirectUri: adsLoginRedirectUri(), state, challenge, resource: serverUrl });
}

export interface FinishedLogin {
  connectionId: number;
  userId: number;
  label: string;
  created: boolean;
}

/** Callback: state dùng một lần và còn hạn thì đổi mã lấy token rồi lưu kết nối. Ném McpOAuthError với lời báo gọn khi không xong. */
export async function finishMcpLogin(state: string, code: string, fetchFn: typeof fetch = fetch): Promise<FinishedLogin> {
  const st = await one<{ user_id: number; platform: string; server_url: string; client_id: string; verifier: string; label: string; connection_id: number | null; fresh: boolean }>(
    `DELETE FROM ads_oauth_states WHERE state=$1 RETURNING user_id::int AS user_id, platform, server_url, client_id, verifier, label, connection_id::int AS connection_id,
       (created_at > now() - make_interval(mins => $2::int)) AS fresh`,
    [state, STATE_TTL_MIN],
  );
  if (!st || !st.fresh) throw new McpOAuthError('Lượt đăng nhập đã hết hạn, bấm đăng nhập lại');
  const admin = await one("SELECT 1 FROM users WHERE id=$1 AND active AND role='admin'", [st.user_id]);
  if (!admin) throw new McpOAuthError('Chỉ Quản trị kết nối được quảng cáo');
  const ep = await discoverOAuth(st.server_url, fetchFn);
  const t = await exchangeAuthCode(ep, { clientId: st.client_id, redirectUri: adsLoginRedirectUri(), code, verifier: decrypt(st.verifier), resource: st.server_url }, fetchFn);
  const expiresAt = t.expiresIn ? new Date(Date.now() + t.expiresIn * 1000).toISOString() : null;
  const refreshEnc = t.refreshToken ? encrypt(t.refreshToken) : null;
  if (st.connection_id) {
    const row = await one<{ id: number }>(
      `UPDATE ads_connections SET token_enc=$2, refresh_token_enc=$3, token_expires_at=$4, oauth_client_id=$5, auth_kind='mcp_oauth', token_set_at=now(), updated_at=now()
       WHERE id=$1 AND platform=$6 RETURNING id::int AS id`,
      [st.connection_id, encrypt(t.accessToken), refreshEnc, expiresAt, st.client_id, st.platform],
    );
    if (row) return { connectionId: row.id, userId: st.user_id, label: st.label, created: false };
  }
  const row = await one<{ id: number }>(
    `INSERT INTO ads_connections (platform, label, server_url, token_enc, refresh_token_enc, token_expires_at, oauth_client_id, auth_kind, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'mcp_oauth',$8) RETURNING id::int AS id`,
    [st.platform, st.label || st.platform, st.server_url, encrypt(t.accessToken), refreshEnc, expiresAt, st.client_id, st.user_id],
  );
  return { connectionId: row!.id, userId: st.user_id, label: st.label, created: true };
}

export interface TokenRow {
  id: number;
  server_url: string;
  token_enc: string;
  auth_kind: string;
  refresh_token_enc: string | null;
  token_expires_at: string | null;
  oauth_client_id: string | null;
}

/** Mã truy cập dùng được ngay của một kết nối: kết nối đăng nhập qua OAuth của máy chủ MCP thì làm mới khi sắp hết hạn và lưu lại. */
export async function freshAccessToken(c: TokenRow, fetchFn: typeof fetch = fetch, nowMs: number = Date.now()): Promise<string> {
  const due = c.token_expires_at !== null && Date.parse(c.token_expires_at) - nowMs < REFRESH_MARGIN_MS;
  if (c.auth_kind !== 'mcp_oauth' || !due || !c.refresh_token_enc || !c.oauth_client_id) return decrypt(c.token_enc);
  const t = await refreshTokens(await discoverOAuth(c.server_url, fetchFn), { clientId: c.oauth_client_id, refreshToken: decrypt(c.refresh_token_enc), resource: c.server_url }, fetchFn);
  await query('UPDATE ads_connections SET token_enc=$2, refresh_token_enc=COALESCE($3, refresh_token_enc), token_expires_at=$4, updated_at=now() WHERE id=$1', [
    c.id, encrypt(t.accessToken), t.refreshToken ? encrypt(t.refreshToken) : null, t.expiresIn ? new Date(nowMs + t.expiresIn * 1000).toISOString() : null,
  ]);
  return t.accessToken;
}
