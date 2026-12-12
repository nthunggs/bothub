// Nối WhatsApp bằng token của người dùng hệ thống (System User) thuộc chính doanh nghiệp sở hữu tài khoản WhatsApp.
// Đường này không cần cửa sổ đăng ký nhúng (Embedded Signup) nên không cần Meta duyệt quyền nâng cao cho app:
// theo tài liệu Meta, app dùng API cho tài sản WhatsApp của chính doanh nghiệp mình thì chạy được ở mức truy cập chuẩn.
// - Token phải được tạo cho đúng một app Meta đã cấu hình trên máy chủ: tin về qua webhook của app đó, botHub kiểm chữ ký bằng secret của nó.
// - Kiểm token bằng debug_token (app, còn hạn, quyền, tài khoản WhatsApp được cấp), đọc số của từng tài khoản, đăng ký app nhận webhook
//   (subscribed_apps) khi quản trị chọn số. Đăng ký số lên Cloud API (register) là lệnh riêng, chỉ gọi khi người dùng tự bấm và tự gõ PIN.
// Token đi trong header Authorization, không nằm trong URL (trừ debug_token, Meta bắt buộc tham số input_token) và không bao giờ ghi ra log.
import { env } from '../../config.js';
import { metaApps, type MetaApp } from '../meta/apps.js';

const TIMEOUT_MS = 15_000;
export const WA_SCOPES = ['whatsapp_business_management', 'whatsapp_business_messaging'] as const;
const ID_RE = /^\d{5,25}$/;
const MAX_ACCOUNTS = 20;

/** Lỗi có lời giải thích cho quản trị (tiếng Việt, không chứa token). `code` để giao diện và test phân loại. */
export class WhatsappTokenError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'WhatsappTokenError';
  }
}

export interface WaPhone {
  id: string;
  display_phone_number: string;
  verified_name: string;
  /** VERIFIED | NOT_VERIFIED | EXPIRED… (xác minh quyền sở hữu số) */
  code_verification_status: string | null;
  /** CLOUD_API | ON_PREMISE | NOT_APPLICABLE (chưa đăng ký) */
  platform_type: string | null;
  /** CONNECTED | PENDING | DISCONNECTED | FLAGGED | RESTRICTED | BANNED… */
  status: string | null;
  quality_rating: string | null;
  /** Số đang dùng song song với app WhatsApp Business trên điện thoại */
  is_on_biz_app: boolean | null;
  state: WaPhoneState;
}
export interface WaAccount { waba_id: string; name: string; phones: WaPhone[]; error?: string }
export interface WaTokenInfo {
  app: MetaApp;
  /** Giây Unix; null = không hết hạn */
  expiresAt: number | null;
  missingScopes: string[];
  /** Tài khoản WhatsApp mà token được cấp (rỗng = Meta không liệt kê, cần nhập mã tài khoản) */
  wabaIds: string[];
}

/** Số đang ở đâu so với việc chạy qua botHub: ready = nhận gửi được ngay; register = phải đăng ký lên Cloud API; còn lại là việc làm trên Meta. */
export type WaPhoneState = 'ready' | 'register' | 'verify' | 'on_premise' | 'blocked' | 'unknown';

export function phoneState(p: Pick<WaPhone, 'platform_type' | 'status' | 'code_verification_status'>): WaPhoneState {
  if (p.status === 'BANNED' || p.status === 'RESTRICTED' || p.status === 'FLAGGED') return 'blocked';
  if (p.platform_type === 'CLOUD_API') return p.status === null || p.status === 'CONNECTED' ? 'ready' : 'register';
  if (p.platform_type === 'ON_PREMISE') return 'on_premise';
  if (p.platform_type === 'NOT_APPLICABLE') return p.code_verification_status && p.code_verification_status !== 'VERIFIED' ? 'verify' : 'register';
  return 'unknown';
}

const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' ? String(v) : '');
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v.slice(0, 60) : null);

interface GraphErr { code?: number; error_subcode?: number; message?: string; type?: string }
type GraphOut = { ok: true; body: Record<string, unknown> } | { ok: false; status: number; err: GraphErr; network: boolean };

async function graph(method: 'GET' | 'POST', path: string, opts: { token?: string; query?: Record<string, string>; json?: Record<string, unknown> }, fetchFn: typeof fetch): Promise<GraphOut> {
  const url = new URL(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${path}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetchFn(url, {
      method,
      headers: { ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}), ...(opts.json ? { 'Content-Type': 'application/json' } : {}) },
      ...(opts.json ? { body: JSON.stringify(opts.json) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error',
    });
  } catch {
    return { ok: false, status: 0, err: {}, network: true };
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const err = body?.error as GraphErr | undefined;
  if (!res.ok || err || !body) return { ok: false, status: res.status, err: err ?? {}, network: false };
  return { ok: true, body };
}

const NETWORK = 'Không gọi được Meta (mạng hoặc quá thời gian chờ), thử lại sau ít phút';
/** Lời giải thích cho lỗi Meta trả khi dùng token (190 = token hỏng/hết hạn; 10, 200 = thiếu quyền; 100 = không thấy đối tượng). */
function explain(o: Extract<GraphOut, { ok: false }>, what: string): WhatsappTokenError {
  if (o.network) return new WhatsappTokenError('network', NETWORK);
  const c = o.err.code;
  if (c === 190) return new WhatsappTokenError('token_invalid', 'Token đã hết hạn hoặc bị thu hồi. Tạo token mới cho người dùng hệ thống rồi dán lại');
  if (c === 10 || c === 200 || c === 3) {
    return new WhatsappTokenError('permission', `Token chưa đủ quyền để ${what}. Token cần hai quyền ${WA_SCOPES.join(', ')} và người dùng hệ thống phải được gán tài khoản WhatsApp này (Cài đặt doanh nghiệp → Người dùng hệ thống → Gán tài sản, quyền Toàn quyền)`);
  }
  if (c === 100) return new WhatsappTokenError('not_found', `Meta không thấy đối tượng khi ${what}: mã không đúng, hoặc token không được cấp cho tài khoản WhatsApp này`);
  if (c === 4 || c === 80008 || c === 613) return new WhatsappTokenError('rate_limit', 'Meta đang giới hạn số lần gọi, thử lại sau ít phút');
  return new WhatsappTokenError('meta_error', `Meta báo lỗi${c ? ` ${c}` : ` (HTTP ${o.status})`} khi ${what}`);
}

/**
 * Kiểm token: thuộc app nào trong các app Meta đã cấu hình, còn hạn không, có đủ hai quyền WhatsApp không, được cấp cho tài khoản WhatsApp nào.
 * debug_token chỉ trả lời khi hỏi bằng đúng app đã tạo token, nên lần lượt hỏi bằng từng app; không app nào nhận thì token thuộc app khác.
 */
export async function inspectToken(token: string, fetchFn: typeof fetch = fetch): Promise<WaTokenInfo> {
  const apps = metaApps();
  if (!apps.length) throw new WhatsappTokenError('not_configured', 'Chưa cấu hình app Meta nào: nhập ở khối Cấu hình app Meta (thẻ Facebook trong Connect)');
  let network = false;
  for (const app of apps) {
    const r = await graph('GET', 'debug_token', { query: { input_token: token, access_token: `${app.id}|${app.secret}` } }, fetchFn);
    if (!r.ok) {
      network ||= r.network;
      continue;
    }
    const d = (r.body.data ?? {}) as Record<string, unknown>;
    if (str(d.app_id) !== app.id) continue;
    if (d.is_valid !== true) throw new WhatsappTokenError('token_invalid', 'Token đã hết hạn hoặc bị thu hồi. Tạo token mới cho người dùng hệ thống rồi dán lại');
    const scopes = Array.isArray(d.scopes) ? d.scopes.map((s) => String(s)) : [];
    const granular = Array.isArray(d.granular_scopes) ? (d.granular_scopes as Record<string, unknown>[]) : [];
    const ids = new Set<string>();
    for (const g of granular) {
      if (!WA_SCOPES.includes(String(g?.scope) as (typeof WA_SCOPES)[number])) continue;
      for (const t of Array.isArray(g.target_ids) ? g.target_ids : []) if (ID_RE.test(String(t))) ids.add(String(t));
    }
    const exp = typeof d.expires_at === 'number' && d.expires_at > 0 ? d.expires_at : null;
    return { app, expiresAt: exp, missingScopes: WA_SCOPES.filter((s) => !scopes.includes(s)), wabaIds: [...ids].slice(0, MAX_ACCOUNTS) };
  }
  if (network) throw new WhatsappTokenError('network', NETWORK);
  throw new WhatsappTokenError(
    'wrong_app',
    'Token này không hợp lệ, hoặc được tạo cho một app Meta khác với app botHub đang dùng. Khi tạo token cho người dùng hệ thống, chọn đúng app Meta đã nối với botHub (app có webhook WhatsApp trỏ về botHub)',
  );
}

const PHONE_FIELDS = 'id,display_phone_number,verified_name,code_verification_status,quality_rating,platform_type,status,is_on_biz_app';
const PHONE_FIELDS_MIN = 'id,display_phone_number,verified_name';

/** Số điện thoại của một tài khoản WhatsApp. Phiên bản Graph không biết trường trạng thái nào thì đọc lại với ba trường cơ bản. */
export async function listPhones(token: string, wabaId: string, fetchFn: typeof fetch = fetch): Promise<WaPhone[]> {
  let r = await graph('GET', `${wabaId}/phone_numbers`, { token, query: { fields: PHONE_FIELDS, limit: '50' } }, fetchFn);
  if (!r.ok && !r.network && r.err.code === 100 && /field|nonexisting/i.test(r.err.message ?? '')) {
    r = await graph('GET', `${wabaId}/phone_numbers`, { token, query: { fields: PHONE_FIELDS_MIN, limit: '50' } }, fetchFn);
  }
  if (!r.ok) throw explain(r, 'đọc số điện thoại của tài khoản WhatsApp');
  const out: WaPhone[] = [];
  for (const raw of Array.isArray(r.body.data) ? r.body.data : []) {
    const p = raw as Record<string, unknown>;
    const id = str(p.id);
    if (!ID_RE.test(id)) continue;
    const base = {
      id, display_phone_number: str(p.display_phone_number, 40) || id, verified_name: str(p.verified_name, 120),
      code_verification_status: strOrNull(p.code_verification_status), platform_type: strOrNull(p.platform_type), status: strOrNull(p.status),
      quality_rating: strOrNull(p.quality_rating), is_on_biz_app: typeof p.is_on_biz_app === 'boolean' ? p.is_on_biz_app : null,
    };
    out.push({ ...base, state: phoneState(base) });
  }
  return out;
}

/** Tên và số của các tài khoản WhatsApp. Một tài khoản đọc lỗi không làm hỏng các tài khoản khác (ghi lý do vào `error`). */
export async function listAccounts(token: string, wabaIds: string[], fetchFn: typeof fetch = fetch): Promise<WaAccount[]> {
  const out: WaAccount[] = [];
  for (const wabaId of wabaIds.slice(0, MAX_ACCOUNTS)) {
    const info = await graph('GET', wabaId, { token, query: { fields: 'id,name' } }, fetchFn);
    const name = info.ok ? str(info.body.name, 120) : '';
    try {
      out.push({ waba_id: wabaId, name, phones: await listPhones(token, wabaId, fetchFn) });
    } catch (e) {
      out.push({ waba_id: wabaId, name, phones: [], error: (e as Error).message });
    }
  }
  return out;
}

/** App của token có webhook WhatsApp đang bật và trỏ về botHub không. null = không kiểm được (lỗi mạng). */
export async function appWebhookReady(app: MetaApp, fetchFn: typeof fetch = fetch): Promise<boolean | null> {
  const r = await graph('GET', `${app.id}/subscriptions`, { query: { access_token: `${app.id}|${app.secret}` } }, fetchFn);
  if (!r.ok) return r.network ? null : false;
  const origin = new URL(env().APP_ORIGIN).host;
  return (Array.isArray(r.body.data) ? r.body.data : []).some((s) => {
    const x = s as Record<string, unknown>;
    if (x.object !== 'whatsapp_business_account' || x.active === false) return false;
    try {
      return new URL(String(x.callback_url)).host === origin;
    } catch {
      return false;
    }
  });
}

export interface WaConnectResult { app: MetaApp; name: string; displayPhone: string; phone: WaPhone; expiresAt: number | null }

/**
 * Nối một số: kiểm lại token và số ngay trên máy chủ (không tin dữ liệu trình duyệt gửi lên), kiểm app có webhook WhatsApp trỏ về botHub,
 * rồi đăng ký app nhận webhook của tài khoản WhatsApp đó. Không đăng ký số lên Cloud API ở đây.
 */
export async function connectByToken(input: { token: string; wabaId: string; phoneNumberId: string }, fetchFn: typeof fetch = fetch): Promise<WaConnectResult> {
  const info = await inspectToken(input.token, fetchFn);
  if (info.missingScopes.length) {
    throw new WhatsappTokenError('permission', `Token còn thiếu quyền ${info.missingScopes.join(', ')}. Tạo lại token cho người dùng hệ thống và tích đủ hai quyền ${WA_SCOPES.join(', ')}`);
  }
  const phone = (await listPhones(input.token, input.wabaId, fetchFn)).find((p) => p.id === input.phoneNumberId);
  if (!phone) throw new WhatsappTokenError('not_found', 'Số này không thuộc tài khoản WhatsApp mà token được cấp');
  const hook = await appWebhookReady(info.app, fetchFn);
  if (hook === false) {
    throw new WhatsappTokenError('webhook', 'App Meta của token chưa bật webhook WhatsApp trỏ về botHub nên tin của khách sẽ không về. Vào app trên Meta → WhatsApp → Cấu hình, đặt địa chỉ gọi lại (Callback URL) của botHub và đăng ký trường messages, rồi nối lại');
  }
  const sub = await graph('POST', `${input.wabaId}/subscribed_apps`, { token: input.token }, fetchFn);
  if (!sub.ok) throw explain(sub, 'đăng ký nhận tin (webhook) cho tài khoản WhatsApp');
  if (sub.body.success !== true) throw new WhatsappTokenError('meta_error', 'Meta không xác nhận đăng ký nhận tin (webhook) cho tài khoản WhatsApp');
  return { app: info.app, name: (phone.verified_name || `WhatsApp ${phone.display_phone_number}`).slice(0, 120), displayPhone: phone.display_phone_number, phone, expiresAt: info.expiresAt };
}

export const PIN_RE = /^\d{6}$/;

/**
 * Đăng ký số lên Cloud API bằng PIN 6 số (PIN xác minh hai bước của số; số chưa bật xác minh hai bước thì PIN này thành PIN mới).
 * Chỉ gọi khi người dùng tự bấm: số đã đăng ký qua lệnh này không còn dùng được trên app WhatsApp Business ở điện thoại.
 */
export async function registerNumber(token: string, phoneNumberId: string, pin: string, fetchFn: typeof fetch = fetch): Promise<void> {
  if (!PIN_RE.test(pin)) throw new WhatsappTokenError('bad_pin', 'PIN phải gồm đúng 6 chữ số');
  const r = await graph('POST', `${phoneNumberId}/register`, { token, json: { messaging_product: 'whatsapp', pin } }, fetchFn);
  if (r.ok) {
    if (r.body.success !== true) throw new WhatsappTokenError('meta_error', 'Meta không xác nhận đã đăng ký số');
    return;
  }
  // Mã lỗi đăng ký số của WhatsApp: 133005 sai PIN, 133008/133009 đoán PIN quá nhiều hoặc quá nhanh; 133006 số cần xác minh lại, 133015/133016 gọi đăng ký quá dày
  if (!r.network && (r.err.code === 133005 || r.err.code === 133008 || r.err.code === 133009)) {
    throw new WhatsappTokenError('bad_pin', 'PIN không khớp với PIN xác minh hai bước của số này, hoặc đã nhập sai quá nhiều lần. Quên PIN thì đặt lại trong Trình quản lý WhatsApp → Số điện thoại → Xác minh hai bước');
  }
  if (!r.network && (r.err.code === 133006 || r.err.code === 133015 || r.err.code === 133016)) {
    throw new WhatsappTokenError('not_ready', 'Meta chưa cho đăng ký số này lúc này (số chưa xác minh, vừa bị xoá, hoặc đã gọi lệnh đăng ký quá nhiều lần trong 72 giờ). Xác minh số trong Trình quản lý WhatsApp rồi thử lại sau');
  }
  throw explain(r, 'đăng ký số lên Cloud API');
}
