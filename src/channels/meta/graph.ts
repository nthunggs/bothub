// Gọi Graph API cho bước "Kết nối Facebook": đổi mã đăng nhập lấy token, liệt kê page, đăng ký page nhận webhook.
// Token chỉ nằm trong query/body gửi Meta; không bao giờ ghi URL, token hay thân phản hồi ra log.
// Không lời gọi nào dùng appsecret_proof hay app token: lời gọi bằng page token tự thuộc app đã cấp token đó
// (đăng ký/huỷ webhook của page, hồ sơ khách, nhắn riêng). Chỉ bước đổi mã cần secret, và dùng đúng app đã chọn khi nối.
import { env } from '../../config.js';
import { allowedMediaUrl } from '../../inbox/media.js';
import type { MetaApp } from './apps.js';

const TIMEOUT_MS = 15_000;

/** Quyền bot cần: đọc danh sách page, nhận webhook, nhắn tin, trả lời bình luận, Instagram. */
export const META_BOT_SCOPES = [
  'pages_show_list',
  'pages_manage_metadata',
  'pages_messaging',
  'pages_read_engagement',
  'pages_manage_engagement',
  'pages_read_user_content',
  'business_management',
  'instagram_basic',
  'instagram_manage_messages',
  'instagram_manage_comments',
];

/**
 * Trường webhook page đăng ký cho app (tin nhắn, echo, nút bấm, bình luận).
 * standby: khi page bật Định tuyến cuộc trò chuyện của Meta và một app khác (vd. Sapo) đang giữ hội thoại, Meta không gửi tin qua `messages`
 * mà gửi qua `standby`. Thiếu trường này thì tin của các hội thoại đó không về (đo trên một tài khoản Instagram 07/12/2026).
 * App cũng phải đăng ký `standby` ở mức app cho đối tượng tương ứng (page, instagram).
 */
export const PAGE_WEBHOOK_FIELDS = ['messages', 'message_echoes', 'messaging_postbacks', 'messaging_referrals', 'feed', 'standby'];

export class GraphError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphError';
  }
}

const graphBase = () => `https://graph.facebook.com/${env().META_GRAPH_VERSION}`;

export async function call(method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, string>, fetchFn: typeof fetch = fetch): Promise<Record<string, unknown>> {
  const url = new URL(`${graphBase()}/${path}`);
  let body: URLSearchParams | undefined;
  if (method !== 'POST') for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  else body = new URLSearchParams(params);
  let res: Response;
  try {
    res = await fetchFn(url, { method, body, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
  } catch {
    throw new GraphError('Không gọi được Meta (mạng hoặc quá thời gian chờ)');
  }
  let json: Record<string, unknown>;
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new GraphError(`Meta trả dữ liệu lạ (HTTP ${res.status})`);
  }
  const err = json.error as { message?: string; code?: number } | undefined;
  if (!res.ok || err) throw new GraphError(`Meta báo lỗi${err?.code ? ` ${err.code}` : ''}: ${(err?.message ?? `HTTP ${res.status}`).slice(0, 200)}`);
  return json;
}

/** App cũ xin đủ quyền; app mới bỏ các quyền chưa thêm trên Meta (META_APP2_SKIP_SCOPES), nếu không Meta chặn cả hộp thoại. */
export function scopesFor(app: Pick<MetaApp, 'legacy'>): string[] {
  if (app.legacy) return META_BOT_SCOPES;
  const skip = new Set(env().META_APP2_SKIP_SCOPES.split(',').map((s) => s.trim()).filter(Boolean));
  return META_BOT_SCOPES.filter((s) => !skip.has(s));
}

export function metaRedirectUri(): string {
  return new URL('/api/channels/meta/callback', env().APP_ORIGIN).toString();
}

/** Hộp thoại đăng nhập Facebook của đúng app Quản trị chọn (cùng địa chỉ callback cho cả hai app). */
export function metaAuthUrl(state: string, app: Pick<MetaApp, 'id' | 'legacy'>): string {
  const q = new URLSearchParams({ client_id: app.id, redirect_uri: metaRedirectUri(), state, scope: scopesFor(app).join(','), response_type: 'code' });
  return `https://www.facebook.com/${env().META_GRAPH_VERSION}/dialog/oauth?${q}`;
}

/** Quyền để đọc số liệu quảng cáo qua MCP quảng cáo của Meta (theo tài liệu Ads MCP Server): ads_mcp_management cùng ads_read. */
export const META_ADS_SCOPES = ['ads_read', 'ads_mcp_management'] as const;

/** Hộp thoại đăng nhập Facebook xin quyền đọc quảng cáo; dùng chung địa chỉ callback với nối Trang nên không phải khai thêm địa chỉ trong app Meta. */
export function metaAdsAuthUrl(state: string, app: Pick<MetaApp, 'id'>): string {
  const q = new URLSearchParams({ client_id: app.id, redirect_uri: metaRedirectUri(), state, scope: META_ADS_SCOPES.join(','), response_type: 'code' });
  return `https://www.facebook.com/${env().META_GRAPH_VERSION}/dialog/oauth?${q}`;
}

/**
 * Mã đăng nhập → token người dùng dài hạn (~60 ngày). Page token lấy từ token này không hết hạn và gắn với app đã cấp mã,
 * nên phải đổi bằng id + secret của đúng app đó.
 */
export async function exchangeCode(code: string, app: MetaApp, fetchFn: typeof fetch = fetch): Promise<string> {
  const short = await call('GET', 'oauth/access_token', { client_id: app.id, client_secret: app.secret, redirect_uri: metaRedirectUri(), code }, fetchFn);
  const long = await call('GET', 'oauth/access_token', {
    grant_type: 'fb_exchange_token', client_id: app.id, client_secret: app.secret, fb_exchange_token: String(short.access_token ?? ''),
  }, fetchFn);
  const token = long.access_token;
  if (typeof token !== 'string' || !token) throw new GraphError('Meta không trả token');
  return token;
}

export interface MetaPage {
  id: string;
  name: string;
  accessToken: string;
  instagram: { id: string; username: string | null } | null;
}

export async function listPages(userToken: string): Promise<MetaPage[]> {
  const out: MetaPage[] = [];
  let after: string | undefined;
  for (let i = 0; i < 10; i++) {
    const body = await call('GET', 'me/accounts', {
      access_token: userToken, limit: '100', fields: 'id,name,access_token,instagram_business_account{id,username}', ...(after ? { after } : {}),
    });
    for (const p of Array.isArray(body.data) ? body.data : []) {
      const o = p as Record<string, unknown>;
      const ig = o.instagram_business_account as Record<string, unknown> | undefined;
      if (typeof o.id === 'string' && typeof o.access_token === 'string') {
        out.push({ id: o.id, name: String(o.name ?? ''), accessToken: o.access_token, instagram: ig && typeof ig.id === 'string' ? { id: ig.id, username: typeof ig.username === 'string' ? ig.username : null } : null });
      }
    }
    after = ((body.paging as Record<string, unknown> | undefined)?.cursors as Record<string, unknown> | undefined)?.after as string | undefined;
    if (!after || !(body.paging as Record<string, unknown>)?.next) break;
  }
  return out;
}

/** Đăng ký page gửi webhook về app (cần pages_manage_metadata). */
export async function subscribePage(pageId: string, pageToken: string): Promise<void> {
  const body = await call('POST', `${encodeURIComponent(pageId)}/subscribed_apps`, { subscribed_fields: PAGE_WEBHOOK_FIELDS.join(','), access_token: pageToken });
  if (body.success !== true) throw new GraphError('Meta không xác nhận đăng ký webhook cho page');
}

/**
 * Địa chỉ ảnh đại diện của page Facebook hoặc tài khoản Instagram, bằng page token.
 * Facebook: /{id}/picture?redirect=false; Instagram: trường profile_picture_url; WhatsApp: /{phone-number-id}/whatsapp_business_profile?fields=profile_picture_url. Chỉ nhận địa chỉ ảnh của CDN Meta; ảnh mặc định (hình bóng) coi như chưa có.
 */
export async function fetchPageAvatarUrl(accountId: string, platform: 'facebook' | 'instagram' | 'whatsapp', token: string, fetchFn: typeof fetch = fetch): Promise<string | null> {
  let raw: unknown;
  if (platform === 'whatsapp') {
    const data = (await call('GET', `${encodeURIComponent(accountId)}/whatsapp_business_profile`, { fields: 'profile_picture_url', access_token: token }, fetchFn)).data;
    raw = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined)?.profile_picture_url : undefined;
  } else if (platform === 'instagram') {
    raw = (await call('GET', encodeURIComponent(accountId), { fields: 'profile_picture_url', access_token: token }, fetchFn)).profile_picture_url;
  } else {
    const data = (await call('GET', `${encodeURIComponent(accountId)}/picture`, { type: 'large', redirect: 'false', access_token: token }, fetchFn)).data as Record<string, unknown> | undefined;
    if (!data || data.is_silhouette === true) return null;
    raw = data.url;
  }
  return allowedMediaUrl(raw)?.toString() ?? null;
}
