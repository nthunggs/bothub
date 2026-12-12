// Đăng nhập OAuth 2.0 của máy chủ MCP: tự tìm địa chỉ đăng nhập, đăng ký client động (public client, không có secret), PKCE S256,
// đổi mã lấy token và làm mới token. Dùng cho máy chủ MCP cho phép client tự đăng ký (vd. MCP quảng cáo của TikTok).
// Không ghi token hay mã PKCE ra log.
import { createHash, randomBytes } from 'node:crypto';

export const OAUTH_TIMEOUT_MS = 20_000;

export interface OAuthEndpoints {
  register: string | null;
  authorize: string;
  token: string;
  scopes: string[];
}

export class McpOAuthError extends Error {
  /** reauth: mã làm mới không còn dùng được, người dùng phải đăng nhập lại */
  constructor(message: string, public reauth = false) {
    super(message);
    this.name = 'McpOAuthError';
  }
}

const https = (u: unknown): string | null => {
  if (typeof u !== 'string') return null;
  try {
    return new URL(u).protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
};

async function getJson(url: string, fetchFn: typeof fetch): Promise<Record<string, unknown> | null> {
  try {
    const r = await fetchFn(url, { signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS) });
    return r.ok ? ((await r.json()) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Tìm địa chỉ đăng nhập của một máy chủ MCP theo đặc tả MCP: /.well-known/oauth-protected-resource<đường dẫn> cho biết máy chủ cấp quyền,
 * rồi đọc cấu hình của máy chủ cấp quyền (openid-configuration hoặc oauth-authorization-server). Chỉ nhận địa chỉ https.
 */
export async function discoverOAuth(serverUrl: string, fetchFn: typeof fetch = fetch): Promise<OAuthEndpoints> {
  const u = new URL(serverUrl);
  const res = await getJson(`${u.origin}/.well-known/oauth-protected-resource${u.pathname.replace(/\/+$/, '')}`, fetchFn);
  const servers = Array.isArray(res?.authorization_servers) ? res.authorization_servers : [];
  const as = https(servers[0]) ?? serverUrl;
  const asUrl = new URL(as);
  const asPath = asUrl.pathname.replace(/\/+$/, '');
  const candidates = [`${as.replace(/\/+$/, '')}/.well-known/openid-configuration`, `${as.replace(/\/+$/, '')}/.well-known/oauth-authorization-server`, `${asUrl.origin}/.well-known/oauth-authorization-server${asPath}`, `${u.origin}/.well-known/oauth-authorization-server${u.pathname.replace(/\/+$/, '')}`];
  for (const c of candidates) {
    const m = await getJson(c, fetchFn);
    const authorize = https(m?.authorization_endpoint);
    const token = https(m?.token_endpoint);
    if (!authorize || !token) continue;
    const scopes = (Array.isArray(m?.scopes_supported) ? m.scopes_supported : Array.isArray(res?.scopes_supported) ? res.scopes_supported : []).filter((s): s is string => typeof s === 'string');
    return { register: https(m?.registration_endpoint), authorize, token, scopes };
  }
  throw new McpOAuthError('Không tìm thấy địa chỉ đăng nhập của máy chủ MCP này');
}

/** Đăng ký client động (RFC 7591). Trả client_id. */
export async function registerClient(ep: OAuthEndpoints, redirectUri: string, clientName: string, fetchFn: typeof fetch = fetch): Promise<string> {
  if (!ep.register) throw new McpOAuthError('Máy chủ MCP này không cho client tự đăng ký');
  let r: Response;
  try {
    r = await fetchFn(ep.register, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: clientName, redirect_uris: [redirectUri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
      signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    });
  } catch {
    throw new McpOAuthError('Không gọi được máy chủ MCP để đăng ký');
  }
  const j = (await r.json().catch(() => ({}))) as { client_id?: unknown; error?: unknown; error_description?: unknown };
  if (!r.ok || typeof j.client_id !== 'string' || !j.client_id) {
    throw new McpOAuthError(`Máy chủ MCP từ chối đăng ký (HTTP ${r.status}${j.error ? `, ${String(j.error).slice(0, 60)}` : ''}${j.error_description ? `: ${String(j.error_description).slice(0, 120)}` : ''})`);
  }
  return j.client_id;
}

export function newPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function authorizeUrl(ep: OAuthEndpoints, p: { clientId: string; redirectUri: string; state: string; challenge: string; resource: string }): string {
  const q = new URLSearchParams({ response_type: 'code', resource: p.resource, client_id: p.clientId, redirect_uri: p.redirectUri, code_challenge: p.challenge, code_challenge_method: 'S256', state: p.state });
  if (ep.scopes.length) q.set('scope', ep.scopes.join(' '));
  return `${ep.authorize}${ep.authorize.includes('?') ? '&' : '?'}${q}`;
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  /** Số giây access token còn dùng được; null khi máy chủ không nói */
  expiresIn: number | null;
}

async function tokenRequest(ep: OAuthEndpoints, form: Record<string, string>, fetchFn: typeof fetch): Promise<TokenSet> {
  let r: Response;
  try {
    r = await fetchFn(ep.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(form), signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS) });
  } catch {
    throw new McpOAuthError('Không gọi được máy chủ MCP để lấy mã truy cập');
  }
  const j = (await r.json().catch(() => ({}))) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; error?: unknown };
  if (!r.ok || typeof j.access_token !== 'string' || !j.access_token) {
    const code = String(j.error ?? '');
    throw new McpOAuthError(`Máy chủ MCP từ chối cấp mã truy cập (HTTP ${r.status}${code ? `, ${code.slice(0, 60)}` : ''})`, r.status === 401 || /invalid_grant|invalid_token/.test(code));
  }
  const exp = Number(j.expires_in);
  return { accessToken: j.access_token, refreshToken: typeof j.refresh_token === 'string' && j.refresh_token ? j.refresh_token : null, expiresIn: Number.isFinite(exp) && exp > 0 ? exp : null };
}

export const exchangeAuthCode = (ep: OAuthEndpoints, p: { clientId: string; redirectUri: string; code: string; verifier: string; resource: string }, fetchFn: typeof fetch = fetch): Promise<TokenSet> =>
  tokenRequest(ep, { grant_type: 'authorization_code', code: p.code, redirect_uri: p.redirectUri, client_id: p.clientId, code_verifier: p.verifier, resource: p.resource }, fetchFn);

export const refreshTokens = (ep: OAuthEndpoints, p: { clientId: string; refreshToken: string; resource: string }, fetchFn: typeof fetch = fetch): Promise<TokenSet> =>
  tokenRequest(ep, { grant_type: 'refresh_token', refresh_token: p.refreshToken, client_id: p.clientId, resource: p.resource }, fetchFn);
