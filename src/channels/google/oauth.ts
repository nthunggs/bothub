// Đăng nhập Google (OAuth 2.0, luồng web, xin quyền offline) để đọc và trả lời đánh giá Google Business Profile.
// Mã làm mới (refresh token) lưu mã hoá trong channel_credentials; mã truy cập ngắn hạn chỉ giữ trong bộ nhớ tiến trình.
// Không ghi token, mã làm mới hay thân phản hồi của Google ra log.
import { createHash } from 'node:crypto';
import { env } from '../../config.js';
import { resolveGoogleClient, type GoogleClient } from './oauth-config.js';

export type { GoogleClient };

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GBP_SCOPE = 'https://www.googleapis.com/auth/business.manage';
const SCOPES = ['openid', 'email', 'profile', GBP_SCOPE];
const TIMEOUT_MS = 15_000;
/** Đổi mã truy cập sớm hơn hạn này để không dùng mã sắp hết giữa chừng */
const MARGIN_MS = 120_000;

export class GoogleAuthError extends Error {
  /** invalid_grant = mã làm mới hết hạn hoặc bị thu hồi: cần đăng nhập lại; còn lại là lỗi tạm hoặc cấu hình */
  constructor(public readonly code: 'not_configured' | 'invalid_grant' | 'missing_scope' | 'network' | 'google_error', message: string) {
    super(message);
    this.name = 'GoogleAuthError';
  }
}

/** OAuth client đang dùng (cấu hình trên giao diện trước, rồi .env); chưa có thì null (nút nối Google tắt). Đọc lại mỗi lần gọi. */
export async function googleClient(): Promise<GoogleClient | null> {
  return (await resolveGoogleClient())?.client ?? null;
}

export const googleRedirectUri = (): string => `${env().APP_ORIGIN.replace(/\/+$/, '')}/api/channels/google/callback`;

/** Trang đăng nhập Google. prompt=consent để Google luôn trả mã làm mới (cả khi tài khoản đã cấp quyền trước đó). */
export function googleAuthUrl(state: string, client: GoogleClient): string {
  const u = new URL(GOOGLE_AUTH_URL);
  u.search = new URLSearchParams({
    client_id: client.id,
    redirect_uri: googleRedirectUri(),
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent select_account',
    include_granted_scopes: 'true',
    state,
  }).toString();
  return u.toString();
}

export interface GoogleIdentity {
  /** Mã tài khoản Google (sub), không đổi theo email */
  sub: string;
  email: string | null;
  name: string | null;
}

/** Đọc phần thân id_token. Mã nhận thẳng từ máy chủ token của Google qua TLS nên không cần kiểm chữ ký; chỉ dùng để biết tài khoản nào vừa đăng nhập. */
export function identityFromIdToken(idToken: unknown): GoogleIdentity | null {
  if (typeof idToken !== 'string') return null;
  const part = idToken.split('.')[1];
  if (!part) return null;
  try {
    const o = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
    const sub = typeof o.sub === 'string' && /^[0-9A-Za-z_-]{1,64}$/.test(o.sub) ? o.sub : null;
    if (!sub) return null;
    return {
      sub,
      email: typeof o.email === 'string' ? o.email.slice(0, 200) : null,
      name: typeof o.name === 'string' ? o.name.slice(0, 120) : null,
    };
  } catch {
    return null;
  }
}

async function tokenCall(body: Record<string, string>, fetchFn: typeof fetch): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetchFn(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error',
    });
  } catch {
    throw new GoogleAuthError('network', 'Không gọi được Google, thử lại sau ít phút');
  }
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !json) {
    if (json?.error === 'invalid_grant') throw new GoogleAuthError('invalid_grant', 'Quyền Google đã hết hạn hoặc bị thu hồi, Quản trị bấm "Nối Google Business" lại');
    throw new GoogleAuthError('google_error', `Google từ chối (HTTP ${res.status}${typeof json?.error === 'string' ? `, ${json.error.slice(0, 60)}` : ''})`);
  }
  return json;
}

export interface CodeExchange {
  refreshToken: string;
  accessToken: string;
  expiresAt: number;
  identity: GoogleIdentity;
}

/** Đổi mã đăng nhập lấy mã làm mới. Thiếu quyền business.manage (người đăng nhập bỏ tích ô quyền) thì báo lỗi. */
export async function exchangeGoogleCode(code: string, client: GoogleClient, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<CodeExchange> {
  const j = await tokenCall({ code, client_id: client.id, client_secret: client.secret, redirect_uri: googleRedirectUri(), grant_type: 'authorization_code' }, fetchFn);
  const scopes = typeof j.scope === 'string' ? j.scope.split(/\s+/) : [];
  if (!scopes.includes(GBP_SCOPE)) throw new GoogleAuthError('missing_scope', 'Chưa cấp quyền quản lý Google Business Profile: đăng nhập lại và tích ô quyền đó');
  const identity = identityFromIdToken(j.id_token);
  if (typeof j.refresh_token !== 'string' || typeof j.access_token !== 'string' || !identity) {
    throw new GoogleAuthError('google_error', 'Google không trả mã làm mới; gỡ quyền của app trong tài khoản Google rồi nối lại');
  }
  return { refreshToken: j.refresh_token, accessToken: j.access_token, expiresAt: now + Number(j.expires_in ?? 3600) * 1000, identity };
}

// Mã truy cập theo mã làm mới (khoá là băm của mã làm mới, không giữ chuỗi gốc làm khoá Map)
const cache = new Map<string, { token: string; expiresAt: number }>();
const inflight = new Map<string, Promise<string>>();

const cacheKey = (refreshToken: string): string => createHash('sha256').update(refreshToken).digest('hex');

/** Chỉ dùng trong test */
export function resetGoogleTokenCache(): void {
  cache.clear();
  inflight.clear();
}

/** Ghi sẵn mã truy cập vừa nhận lúc đăng nhập để lời gọi đầu (liệt kê địa điểm) khỏi phải đổi mã lần nữa. */
export function rememberAccessToken(refreshToken: string, accessToken: string, expiresAt: number): void {
  cache.set(cacheKey(refreshToken), { token: accessToken, expiresAt });
}

/** Mã truy cập còn hạn cho mã làm mới này (đổi mới khi sắp hết hạn; nhiều lời gọi cùng lúc chỉ đổi một lần). */
export async function googleAccessToken(refreshToken: string, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<string> {
  const key = cacheKey(refreshToken);
  const hit = cache.get(key);
  if (hit && hit.expiresAt - MARGIN_MS > now) return hit.token;
  const running = inflight.get(key);
  if (running) return running;
  const p = (async () => {
    const client = await googleClient();
    if (!client) throw new GoogleAuthError('not_configured', 'Chưa cấu hình OAuth Google: Quản trị nhập Client ID và Client secret ở Kết nối kênh → Google Business');
    const j = await tokenCall({ refresh_token: refreshToken, client_id: client.id, client_secret: client.secret, grant_type: 'refresh_token' }, fetchFn);
    if (typeof j.access_token !== 'string') throw new GoogleAuthError('google_error', 'Google không trả mã truy cập');
    cache.set(key, { token: j.access_token, expiresAt: now + Number(j.expires_in ?? 3600) * 1000 });
    return j.access_token;
  })();
  inflight.set(key, p);
  try {
    return await p;
  } finally {
    inflight.delete(key);
  }
}

/** Mã truy cập bị Google từ chối (401): bỏ khỏi bộ nhớ để lần sau đổi mã mới. */
export function forgetAccessToken(refreshToken: string): void {
  cache.delete(cacheKey(refreshToken));
}
