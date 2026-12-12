// Gọi Google Business Profile API: tài khoản, địa điểm (Business Information v1), đánh giá và trả lời đánh giá (My Business v4).
// Cùng các endpoint với máy chủ MCP Google Business nội bộ (google-ads-write-mcp/src/google_business_mcp/gateway.py).
// Không ghi token hay nội dung đánh giá ra log; lỗi trả mã ngắn để giao diện báo cho người dùng.
import { createHash } from 'node:crypto';
import { forgetAccessToken, GoogleAuthError, googleAccessToken } from './oauth.js';

export const ACCOUNTS_URL = 'https://mybusinessaccountmanagement.googleapis.com/v1';
export const INFO_URL = 'https://mybusinessbusinessinformation.googleapis.com/v1';
export const V4_URL = 'https://mybusiness.googleapis.com/v4';
const TIMEOUT_MS = 20_000;
const LOCATION_MASK = 'name,title,storefrontAddress,metadata';
export const REVIEW_PAGE_SIZE = 50;
/** Tối đa số trang đánh giá mỗi lần đồng bộ một gian (20 × 50 = 1.000 đánh giá) */
export const REVIEW_MAX_PAGES = 20;
/** Google không nhận câu trả lời dài hơn 4.096 byte */
export const REPLY_MAX_BYTES = 4096;

export type GbpErrorCode = 'auth' | 'permission' | 'not_found' | 'rate_limit' | 'temporary' | 'invalid' | 'network' | 'config';

export class GbpError extends Error {
  /**
   * @param requestSent false = lỗi xảy ra trước khi gọi API chính (lúc đổi mã truy cập): Google chắc chắn chưa nhận yêu cầu,
   * nên không coi là "không rõ đã đăng chưa".
   */
  constructor(public readonly code: GbpErrorCode, message: string, public readonly status = 0, public readonly requestSent = true) {
    super(message);
    this.name = 'GbpError';
  }
}

export interface GbpDeps {
  fetchFn?: typeof fetch;
}

/** Chuỗi lỗi ngắn cho người dùng từ phản hồi lỗi của Google (không chép nguyên thông điệp dài). */
function classify(status: number, body: unknown): GbpError {
  const err = (body as { error?: { message?: unknown; status?: unknown; details?: { reason?: unknown }[] } } | null)?.error;
  const reasons = new Set((err?.details ?? []).map((d) => String(d?.reason ?? '')));
  const msg = typeof err?.message === 'string' ? err.message.toLowerCase() : '';
  if (status === 401) return new GbpError('auth', 'Quyền Google đã hết hạn, Quản trị bấm "Nối Google Business" lại', status);
  if (status === 403) {
    if (reasons.has('SERVICE_DISABLED') || msg.includes('has not been used in project')) return new GbpError('permission', 'API Google Business chưa bật trên dự án Google Cloud của OAuth client', status);
    if (reasons.has('ACCESS_TOKEN_SCOPE_INSUFFICIENT')) return new GbpError('permission', 'Tài khoản Google chưa cấp quyền quản lý Business Profile, nối lại và tích ô quyền đó', status);
    return new GbpError('permission', 'Tài khoản Google đã nối không có quyền với địa điểm này', status);
  }
  if (status === 404) return new GbpError('not_found', 'Google không thấy địa điểm hoặc đánh giá này (có thể đã xoá)', status);
  if (status === 429) return new GbpError('rate_limit', 'Google đang giới hạn số lần gọi, thử lại sau ít phút', status);
  if (status === 400) return new GbpError('invalid', 'Google không nhận nội dung này', status);
  return new GbpError('temporary', `Google báo lỗi tạm thời (HTTP ${status})`, status);
}

const AUTH_TO_GBP: Record<GoogleAuthError['code'], GbpErrorCode> = {
  invalid_grant: 'auth', missing_scope: 'auth', network: 'network', google_error: 'temporary', not_configured: 'config',
};

/** Gọi Google bằng mã làm mới của gian; 401 lần đầu thì đổi mã truy cập mới và thử lại một lần. */
export async function gbpRequest<T = Record<string, unknown>>(
  refreshToken: string, method: 'GET' | 'PUT' | 'DELETE', url: string, opts: { query?: Record<string, string>; body?: unknown } & GbpDeps = {},
): Promise<T> {
  const fetchFn = opts.fetchFn ?? fetch;
  const u = new URL(url);
  for (const [k, v] of Object.entries(opts.query ?? {})) u.searchParams.set(k, v);
  for (let attempt = 0; attempt < 2; attempt++) {
    let token: string;
    try {
      token = await googleAccessToken(refreshToken, fetchFn);
    } catch (e) {
      // Giữ đúng loại lỗi: chỉ mã làm mới hỏng hay thiếu quyền mới là "nối lại"; lỗi mạng, lỗi tạm của Google, thiếu cấu hình thì không
      if (e instanceof GoogleAuthError) throw new GbpError(AUTH_TO_GBP[e.code], e.message, 0, false);
      throw e;
    }
    let res: Response;
    try {
      res = await fetchFn(u, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
    } catch {
      throw new GbpError('network', 'Không gọi được Google, thử lại sau ít phút');
    }
    const json = await res.json().catch(() => null);
    if (res.ok) return (json ?? {}) as T;
    if (res.status === 401 && attempt === 0) {
      forgetAccessToken(refreshToken);
      continue;
    }
    throw classify(res.status, json);
  }
  throw new GbpError('auth', 'Quyền Google đã hết hạn, Quản trị bấm "Nối Google Business" lại', 401);
}

export interface GbpLocation {
  /** accounts/<a>/locations/<l>: dùng làm external_id của gian và đường dẫn API đánh giá v4 */
  externalId: string;
  accountName: string;
  title: string;
  address: string;
  /** Link viết đánh giá của địa điểm (metadata.newReviewUri), https */
  newReviewUri: string | null;
  mapsUri: string | null;
}

const httpsOrNull = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
};

function addressText(a: unknown): string {
  const o = (a ?? {}) as { addressLines?: unknown; locality?: unknown; administrativeArea?: unknown };
  const parts = [...(Array.isArray(o.addressLines) ? o.addressLines : []), o.locality, o.administrativeArea].filter((x): x is string => typeof x === 'string' && x.trim() !== '');
  return parts.join(', ').slice(0, 300);
}

async function pages<T>(refreshToken: string, url: string, key: string, query: Record<string, string>, maxItems: number, deps: GbpDeps): Promise<T[]> {
  const out: T[] = [];
  const seen = new Set<string>();
  let token = '';
  for (let i = 0; i < 50; i++) {
    const j = await gbpRequest<Record<string, unknown>>(refreshToken, 'GET', url, { ...deps, query: { ...query, ...(token ? { pageToken: token } : {}) } });
    out.push(...((Array.isArray(j[key]) ? j[key] : []) as T[]));
    token = typeof j.nextPageToken === 'string' ? j.nextPageToken : '';
    if (!token || seen.has(token) || out.length >= maxItems) break;
    seen.add(token);
  }
  return out.slice(0, maxItems);
}

/** Mọi địa điểm mà tài khoản Google này quản lý (qua mọi tài khoản doanh nghiệp, kể cả nhóm vị trí). */
export async function listGbpLocations(refreshToken: string, deps: GbpDeps = {}): Promise<GbpLocation[]> {
  const accounts = await pages<{ name?: unknown }>(refreshToken, `${ACCOUNTS_URL}/accounts`, 'accounts', { pageSize: '20' }, 200, deps);
  const out: GbpLocation[] = [];
  const seen = new Set<string>();
  for (const a of accounts) {
    const accountName = typeof a.name === 'string' && /^accounts\/\d{1,30}$/.test(a.name) ? a.name : null;
    if (!accountName) continue;
    const locs = await pages<Record<string, unknown>>(refreshToken, `${INFO_URL}/${accountName}/locations`, 'locations', { readMask: LOCATION_MASK, pageSize: '100' }, 1000, deps);
    for (const l of locs) {
      const name = typeof l.name === 'string' ? l.name : '';
      const m = /^locations\/(\d{1,30})$/.exec(name);
      if (!m) continue;
      const externalId = `${accountName}/locations/${m[1]}`;
      // Cùng một địa điểm có thể hiện ở cả tài khoản cá nhân lẫn nhóm vị trí: giữ lần đầu
      if (seen.has(m[1]!)) continue;
      seen.add(m[1]!);
      const meta = (l.metadata ?? {}) as Record<string, unknown>;
      out.push({
        externalId, accountName,
        title: typeof l.title === 'string' && l.title.trim() ? l.title.trim().slice(0, 120) : `Địa điểm ${m[1]}`,
        address: addressText(l.storefrontAddress),
        newReviewUri: httpsOrNull(meta.newReviewUri),
        mapsUri: httpsOrNull(meta.mapsUri),
      });
    }
  }
  return out;
}

/** Thông tin một địa điểm (link viết đánh giá, tên) theo external_id accounts/<a>/locations/<l>. */
export async function getGbpLocation(refreshToken: string, externalId: string, deps: GbpDeps = {}): Promise<GbpLocation> {
  const m = LOCATION_RE.exec(externalId);
  if (!m) throw new GbpError('invalid', 'Mã địa điểm không hợp lệ');
  const l = await gbpRequest<Record<string, unknown>>(refreshToken, 'GET', `${INFO_URL}/locations/${m[2]}`, { ...deps, query: { readMask: LOCATION_MASK } });
  const meta = (l.metadata ?? {}) as Record<string, unknown>;
  return {
    externalId, accountName: `accounts/${m[1]}`,
    title: typeof l.title === 'string' && l.title.trim() ? l.title.trim().slice(0, 120) : `Địa điểm ${m[2]}`,
    address: addressText(l.storefrontAddress), newReviewUri: httpsOrNull(meta.newReviewUri), mapsUri: httpsOrNull(meta.mapsUri),
  };
}

export const LOCATION_RE = /^accounts\/(\d{1,30})\/locations\/(\d{1,30})$/;
export const REVIEW_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;

const STARS: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };

export interface GbpReview {
  reviewId: string;
  /** 1–5; 0 khi Google không trả số sao */
  stars: number;
  reviewer: string;
  anonymous: boolean;
  avatarUrl: string | null;
  comment: string;
  createdAt: string;
  updatedAt: string;
  reply: { comment: string; updatedAt: string } | null;
}

const ANONYMOUS_NAME = 'Người dùng Google';

/** Một đánh giá của Google → dạng gọn; thiếu mã hay giờ thì bỏ. */
export function parseGbpReview(raw: unknown): GbpReview | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const fromName = typeof o.name === 'string' ? o.name.split('/').pop() ?? '' : '';
  const reviewId = typeof o.reviewId === 'string' && o.reviewId ? o.reviewId : fromName;
  if (!REVIEW_ID_RE.test(reviewId)) return null;
  const updatedAt = typeof o.updateTime === 'string' && Number.isFinite(Date.parse(o.updateTime)) ? new Date(o.updateTime).toISOString() : null;
  const createdAt = typeof o.createTime === 'string' && Number.isFinite(Date.parse(o.createTime)) ? new Date(o.createTime).toISOString() : updatedAt;
  if (!updatedAt || !createdAt) return null;
  const who = (o.reviewer ?? {}) as Record<string, unknown>;
  const anonymous = who.isAnonymous === true || typeof who.displayName !== 'string' || !who.displayName.trim();
  const rr = (o.reviewReply ?? null) as Record<string, unknown> | null;
  const replyText = rr && typeof rr.comment === 'string' ? rr.comment.trim() : '';
  const replyAt = rr && typeof rr.updateTime === 'string' && Number.isFinite(Date.parse(rr.updateTime)) ? new Date(rr.updateTime).toISOString() : updatedAt;
  return {
    reviewId,
    stars: STARS[String(o.starRating ?? '').toUpperCase()] ?? 0,
    reviewer: anonymous ? ANONYMOUS_NAME : String(who.displayName).trim().slice(0, 120),
    anonymous,
    avatarUrl: anonymous ? null : httpsOrNull(who.profilePhotoUrl),
    comment: typeof o.comment === 'string' ? o.comment.trim().slice(0, 4000) : '',
    createdAt, updatedAt,
    reply: replyText ? { comment: replyText.slice(0, 4096), updatedAt: replyAt } : null,
  };
}

export interface ReviewPage {
  reviews: GbpReview[];
  /** Tổng số đánh giá và số sao trung bình của địa điểm (Google trả ở trang đầu) */
  total: number | null;
  average: number | null;
  /** Còn trang sau nhưng đã dừng vì chạm mốc `until` hoặc giới hạn trang */
  stoppedEarly: boolean;
}

/**
 * Đánh giá mới nhất trước (orderBy updateTime desc). Dừng khi gặp đánh giá sửa trước mốc `until` (đã có từ lần trước)
 * hoặc hết REVIEW_MAX_PAGES trang.
 */
export async function listGbpReviews(refreshToken: string, externalId: string, until: number | null, deps: GbpDeps = {}): Promise<ReviewPage> {
  if (!LOCATION_RE.test(externalId)) throw new GbpError('invalid', 'Mã địa điểm không hợp lệ');
  const url = `${V4_URL}/${externalId}/reviews`;
  const reviews: GbpReview[] = [];
  let total: number | null = null;
  let average: number | null = null;
  let token = '';
  const seen = new Set<string>();
  for (let page = 0; page < REVIEW_MAX_PAGES; page++) {
    const j = await gbpRequest<Record<string, unknown>>(refreshToken, 'GET', url, {
      ...deps, query: { pageSize: String(REVIEW_PAGE_SIZE), orderBy: 'updateTime desc', ...(token ? { pageToken: token } : {}) },
    });
    if (page === 0) {
      total = Number.isFinite(Number(j.totalReviewCount)) ? Number(j.totalReviewCount) : null;
      average = Number.isFinite(Number(j.averageRating)) && Number(j.averageRating) > 0 ? Number(j.averageRating) : null;
    }
    let reachedOld = false;
    for (const raw of Array.isArray(j.reviews) ? j.reviews : []) {
      const r = parseGbpReview(raw);
      if (!r) continue;
      if (until !== null && Date.parse(r.updatedAt) < until) {
        reachedOld = true;
        break;
      }
      reviews.push(r);
    }
    token = typeof j.nextPageToken === 'string' ? j.nextPageToken : '';
    if (reachedOld || !token || seen.has(token)) return { reviews, total, average, stoppedEarly: reachedOld && !!token };
    seen.add(token);
  }
  return { reviews, total, average, stoppedEarly: true };
}

/** Đăng (hoặc thay) câu trả lời công khai của doanh nghiệp cho một đánh giá. */
export async function putGbpReply(refreshToken: string, externalId: string, reviewId: string, comment: string, deps: GbpDeps = {}): Promise<void> {
  if (!LOCATION_RE.test(externalId) || !REVIEW_ID_RE.test(reviewId)) throw new GbpError('invalid', 'Mã địa điểm hoặc đánh giá không hợp lệ');
  if (Buffer.byteLength(comment, 'utf8') > REPLY_MAX_BYTES) throw new GbpError('invalid', 'Câu trả lời dài quá giới hạn của Google (4.096 byte)');
  await gbpRequest(refreshToken, 'PUT', `${V4_URL}/${externalId}/reviews/${reviewId}/reply`, { ...deps, body: { comment } });
}

/** Dấu ngắn của một đoạn chữ: mã tin của đánh giá và câu trả lời đổi khi nội dung đổi. */
export const textSig = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 16);

/** Mã tin trong hộp thư của câu trả lời: gửi từ botHub và lần đồng bộ sau dùng cùng mã nên không nhân đôi. */
export const replyMessageId = (reviewId: string, comment: string): string => `reply:${reviewId}:${textSig(comment.trim())}`;
/** Mã tin của nội dung đánh giá (số sao + lời): khách sửa đánh giá thì thành tin mới. */
export const reviewMessageId = (r: Pick<GbpReview, 'reviewId' | 'stars' | 'comment'>): string => `r:${r.reviewId}:${textSig(`${r.stars}|${r.comment}`)}`;

/** Chữ hiện trong khung chat và dòng xem trước: hàng sao rồi lời đánh giá. */
export function reviewText(r: Pick<GbpReview, 'stars' | 'comment'>): string {
  const stars = r.stars > 0 ? `${'★'.repeat(r.stars)}${'☆'.repeat(5 - r.stars)}` : '';
  if (!r.comment) return stars ? `${stars} (không viết lời)` : '(đánh giá không có lời)';
  return stars ? `${stars}\n${r.comment}` : r.comment;
}
