// Gọi Threads API (graph.threads.net): đăng nhập Threads Login, đọc bài của mình, đọc trả lời dưới bài, nhắc tên, trả lời, ẩn/hiện trả lời.
// App ID và secret Threads khác app Meta; nhập ở Connect › Threads › Cấu hình (integ()). Không bao giờ ghi token hay secret ra log.
import { integ } from '../../lib/integration-config.js';

export const THREADS_GRAPH = 'https://graph.threads.net';
const AUTHORIZE = 'https://threads.net/oauth/authorize';
const V = 'v1.0';

/**
 * Quyền xin khi nối: đọc trả lời, trả lời (Threads bắt cả threads_content_publish để đăng câu trả lời), ẩn trả lời, đọc nhắc tên.
 * botHub không đăng bài mới.
 */
export const THREADS_SCOPES = ['threads_basic', 'threads_read_replies', 'threads_manage_replies', 'threads_content_publish', 'threads_manage_mentions'];

/** Threads cho mỗi bài hoặc câu trả lời tối đa 500 ký tự. */
export const THREADS_TEXT_MAX = 500;

export type ThreadsErrorCode = 'auth' | 'permission' | 'rate_limit' | 'not_found' | 'invalid' | 'temporary' | 'unreachable';

export class ThreadsError extends Error {
  constructor(public code: ThreadsErrorCode, message: string, public status = 0) {
    super(message);
    this.name = 'ThreadsError';
  }
}

export interface ThreadsDeps {
  fetchFn?: typeof fetch;
}

export interface ThreadsApp {
  id: string;
  secret: string;
}

/** App Threads đang cấu hình; thiếu một trong hai thì null (nút nối tắt). */
export function threadsApp(): ThreadsApp | null {
  const { THREADS_APP_ID: id, THREADS_APP_SECRET: secret } = integ();
  return id && secret ? { id, secret } : null;
}

export function threadsRedirectUri(): string {
  return `${integ().APP_ORIGIN.replace(/\/$/, '')}/api/channels/threads/callback`;
}

export function threadsAuthUrl(state: string, app: ThreadsApp): string {
  const q = new URLSearchParams({ client_id: app.id, redirect_uri: threadsRedirectUri(), scope: THREADS_SCOPES.join(','), response_type: 'code', state });
  return `${AUTHORIZE}?${q}`;
}

/** Lỗi Threads → mã nội bộ. Mã 190 = token hỏng/hết hạn; 10, 200 = thiếu quyền; 4, 17, 32, 613 = giới hạn số lần gọi. */
export function classifyThreadsError(status: number, code: number | undefined): ThreadsErrorCode {
  if (code === 190 || status === 401) return 'auth';
  if (code === 10 || code === 200 || (code !== undefined && code >= 200 && code < 300) || status === 403) return 'permission';
  if (code === 4 || code === 17 || code === 32 || code === 613 || status === 429) return 'rate_limit';
  if (status === 404 || code === 803) return 'not_found';
  if (code === 100 || status === 400) return 'invalid';
  return 'temporary';
}

const NOTE: Record<ThreadsErrorCode, string> = {
  auth: 'Quyền Threads đã hết hạn, Quản trị bấm "Nối tài khoản Threads" lại',
  permission: 'App Threads chưa có quyền này (tài khoản chưa là người thử của app, hoặc Meta chưa duyệt quyền)',
  rate_limit: 'Threads đang giới hạn số lần gọi, thử lại sau ít phút',
  not_found: 'Threads không còn bài hoặc câu trả lời này',
  invalid: 'Threads không nhận yêu cầu này',
  temporary: 'Threads báo lỗi tạm thời',
  unreachable: 'Chưa gọi được Threads, thử lại sau ít phút',
};

async function call(method: 'GET' | 'POST', path: string, params: Record<string, string>, deps: ThreadsDeps = {}): Promise<Record<string, unknown>> {
  const q = new URLSearchParams(params);
  const url = method === 'GET' ? `${THREADS_GRAPH}/${path}?${q}` : `${THREADS_GRAPH}/${path}`;
  let res: Response;
  try {
    res = await (deps.fetchFn ?? fetch)(url, {
      method,
      ...(method === 'POST' ? { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: q.toString() } : {}),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ThreadsError('unreachable', NOTE.unreachable);
  }
  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    if (!res.ok) throw new ThreadsError(classifyThreadsError(res.status, undefined), NOTE[classifyThreadsError(res.status, undefined)], res.status);
    throw new ThreadsError('temporary', 'Threads trả dữ liệu lạ', res.status);
  }
  const err = json.error as { message?: string; code?: number } | undefined;
  if (!res.ok || err) {
    const code = classifyThreadsError(res.status, err?.code);
    throw new ThreadsError(code, `${NOTE[code]}${err?.code ? ` (mã ${err.code})` : ''}`, res.status);
  }
  return json;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);

/** Đổi mã đăng nhập lấy token ngắn hạn (1 giờ) rồi token dài hạn (60 ngày). */
export async function exchangeThreadsCode(code: string, app: ThreadsApp, deps: ThreadsDeps = {}): Promise<{ userId: string; token: string; expiresAt: Date }> {
  const short = await call('POST', 'oauth/access_token', { client_id: app.id, client_secret: app.secret, grant_type: 'authorization_code', redirect_uri: threadsRedirectUri(), code }, deps);
  const shortToken = str(short.access_token);
  const userId = str(short.user_id);
  if (!shortToken || !userId) throw new ThreadsError('invalid', 'Threads không trả token');
  const long = await call('GET', 'access_token', { grant_type: 'th_exchange_token', client_secret: app.secret, access_token: shortToken }, deps);
  const token = str(long.access_token);
  if (!token) throw new ThreadsError('invalid', 'Threads không đổi được token dài hạn');
  return { userId, token, expiresAt: new Date(Date.now() + (Number(long.expires_in) || 60 * 86_400) * 1000) };
}

/** Gia hạn token dài hạn (token phải đã sống ít nhất 24 giờ và còn hạn). */
export async function refreshThreadsToken(token: string, deps: ThreadsDeps = {}): Promise<{ token: string; expiresAt: Date }> {
  const r = await call('GET', 'refresh_access_token', { grant_type: 'th_refresh_token', access_token: token }, deps);
  const next = str(r.access_token);
  if (!next) throw new ThreadsError('invalid', 'Threads không gia hạn được token');
  return { token: next, expiresAt: new Date(Date.now() + (Number(r.expires_in) || 60 * 86_400) * 1000) };
}

export interface ThreadsProfile {
  id: string;
  username: string | null;
  name: string | null;
  picture: string | null;
}

export async function threadsMe(token: string, deps: ThreadsDeps = {}): Promise<ThreadsProfile> {
  const r = await call('GET', `${V}/me`, { fields: 'id,username,name,threads_profile_picture_url', access_token: token }, deps);
  const id = str(r.id);
  if (!id) throw new ThreadsError('invalid', 'Threads không trả hồ sơ');
  return { id, username: str(r.username), name: str(r.name), picture: str(r.threads_profile_picture_url) };
}

export interface ThreadsPost {
  id: string;
  text: string;
  timestamp: string;
  permalink: string | null;
}

/** Trả lời (ở mọi cấp) dưới một bài, hoặc một lần nhắc tên. */
export interface ThreadsReply {
  id: string;
  text: string;
  username: string | null;
  timestamp: string;
  /** Mã bài hoặc câu trả lời cha */
  repliedTo: string | null;
  rootPost: string | null;
  ownedByMe: boolean;
  hidden: boolean;
  permalink: string | null;
  mediaType: string | null;
}

type Page = { data?: unknown[]; paging?: { cursors?: { after?: string }; next?: string } };

/** Đọc tối đa `maxPages` trang của một danh sách có phân trang theo con trỏ. */
async function listAll(path: string, params: Record<string, string>, maxPages: number, deps: ThreadsDeps): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let after: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const r = (await call('GET', path, { ...params, ...(after ? { after } : {}) }, deps)) as Page;
    for (const d of r.data ?? []) if (d && typeof d === 'object') out.push(d as Record<string, unknown>);
    after = r.paging?.next ? r.paging.cursors?.after : undefined;
    if (!after) break;
  }
  return out;
}

/** Bài của chính tài khoản đăng từ `since` (giây Unix). Bỏ bài là câu trả lời (Threads liệt kê cả câu trả lời mình đăng). */
export async function listMyThreads(token: string, since: number, deps: ThreadsDeps = {}): Promise<ThreadsPost[]> {
  const rows = await listAll(`${V}/me/threads`, { fields: 'id,text,timestamp,permalink,is_reply', since: String(since), limit: '50', access_token: token }, 4, deps);
  return rows
    .filter((r) => r.is_reply !== true)
    .map((r) => ({ id: str(r.id) ?? '', text: str(r.text) ?? '', timestamp: str(r.timestamp) ?? '', permalink: str(r.permalink) }))
    .filter((p) => p.id && p.timestamp);
}

const REPLY_FIELDS = 'id,text,username,timestamp,replied_to,root_post,is_reply_owned_by_me,hide_status,permalink,media_type';

function toReply(r: Record<string, unknown>): ThreadsReply | null {
  const id = str(r.id);
  const timestamp = str(r.timestamp);
  if (!id || !timestamp) return null;
  const ref = (v: unknown): string | null => (v && typeof v === 'object' ? str((v as Record<string, unknown>).id) : null);
  return {
    id, timestamp, text: str(r.text) ?? '', username: str(r.username), repliedTo: ref(r.replied_to), rootPost: ref(r.root_post),
    ownedByMe: r.is_reply_owned_by_me === true, hidden: str(r.hide_status) === 'HIDDEN', permalink: str(r.permalink), mediaType: str(r.media_type),
  };
}

/** Mọi câu trả lời dưới một bài, ở mọi cấp (cũ → mới). Cần threads_read_replies. */
export async function listConversation(token: string, postId: string, deps: ThreadsDeps = {}): Promise<ThreadsReply[]> {
  const rows = await listAll(`${V}/${encodeURIComponent(postId)}/conversation`, { fields: REPLY_FIELDS, reverse: 'false', limit: '100', access_token: token }, 5, deps);
  return rows.map(toReply).filter((r): r is ThreadsReply => r !== null);
}

/** Các lần người khác nhắc tên tài khoản từ `since` (giây Unix). Cần threads_manage_mentions. */
export async function listMentions(token: string, since: number, deps: ThreadsDeps = {}): Promise<ThreadsReply[]> {
  const rows = await listAll(`${V}/me/mentions`, { fields: 'id,text,username,timestamp,permalink,media_type,root_post', since: String(since), limit: '50', access_token: token }, 2, deps);
  return rows.map(toReply).filter((r): r is ThreadsReply => r !== null);
}

/** Bước 1 đăng câu trả lời: tạo khung chứa chữ gắn vào `replyToId`. Lỗi ở bước này nghĩa là chưa có gì lên Threads. */
export async function createReplyContainer(token: string, userId: string, replyToId: string, text: string, deps: ThreadsDeps = {}): Promise<string> {
  const box = await call('POST', `${V}/${encodeURIComponent(userId)}/threads`, { media_type: 'TEXT', text, reply_to_id: replyToId, access_token: token }, deps);
  const id = str(box.id);
  if (!id) throw new ThreadsError('invalid', 'Threads không tạo được câu trả lời');
  return id;
}

/**
 * Bước 2: đăng khung chứa, trả mã câu trả lời đã đăng. Khung chứa có thể chưa xử lý xong (Threads báo lỗi tham số):
 * thử lại tối đa 3 lần, cách nhau `waitMs`.
 */
export async function publishContainer(token: string, userId: string, creationId: string, deps: ThreadsDeps & { waitMs?: number } = {}): Promise<string> {
  const wait = deps.waitMs ?? 3000;
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await call('POST', `${V}/${encodeURIComponent(userId)}/threads_publish`, { creation_id: creationId, access_token: token }, deps);
      const id = str(r.id);
      if (!id) throw new ThreadsError('temporary', 'Threads không trả mã câu trả lời đã đăng');
      return id;
    } catch (e) {
      if (e instanceof ThreadsError && e.code === 'invalid' && attempt < 3) {
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      throw e;
    }
  }
}

/** Ẩn hoặc hiện lại một câu trả lời cấp 1 dưới bài của mình. Cần threads_manage_replies. */
export async function manageThreadsReply(token: string, replyId: string, hide: boolean, deps: ThreadsDeps = {}): Promise<void> {
  const r = await call('POST', `${V}/${encodeURIComponent(replyId)}/manage_reply`, { hide: hide ? 'true' : 'false', access_token: token }, deps);
  if (r.success === false) throw new ThreadsError('temporary', 'Threads không ẩn/hiện được câu trả lời');
}
