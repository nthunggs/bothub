// Bài viết của Zalo OA cho màn Bài viết: hỏi app cầu nối Zalo (GET /internal/bot/articles, ký trên đường dẫn kèm query), chỉ đọc.
// Zalo không có API đọc hay trả lời bình luận của bài viết OA, nên ở đây chỉ có tiêu đề, ảnh bìa, lượt xem, lượt chia sẻ, liên kết.
// Đệm trong bộ nhớ 5 phút theo (gian, loại, vị trí) để lật trang, mở lại màn không hỏi Zalo liên tục. Không ghi nội dung bài ra log.
import { bridgeTarget } from '../../channels/bridge/client.js';
import { bridgeHeaders } from '../../channels/bridge/signature.js';

export interface ZaloArticle {
  id: string;
  type: 'normal' | 'video';
  title: string;
  status: 'show' | 'hide';
  views: number;
  shares: number;
  created_at: string | null;
  updated_at: string | null;
  thumb: string | null;
  url: string | null;
}
export type ZaloArticles = { ok: true; articles: ZaloArticle[]; total: number } | { ok: false; reason: string };

export const ZALO_ARTICLES_TTL_MS = 5 * 60_000;
const TIMEOUT_MS = 12_000;
const CACHE_MAX = 200;
const cache = new Map<string, { at: number; value: ZaloArticles }>();
export const clearZaloArticlesCache = (): void => cache.clear();

const ZALO_HOSTS = /(^|\.)(zalo\.me|zapps\.vn|zadn\.vn|zdn\.vn|zaloapp\.com)$/i;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** Chỉ nhận địa chỉ https trên tên miền của Zalo (ảnh bìa, liên kết xem bài). */
function zaloUrl(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && ZALO_HOSTS.test(u.hostname) ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Mã lỗi Zalo đã biết nguyên nhân (bảng mã lỗi Official Account API, đọc 08/12/2026). */
const ZALO_CODE_REASON: Record<number, string> = {
  [-209]: 'ứng dụng Zalo chưa được kích hoạt',
  [-212]: 'ứng dụng Zalo chưa đăng ký nhóm API này (Quản lý ứng dụng → Đăng ký sử dụng API → Official Account API)',
  [-221]: 'OA chưa xác thực nên chưa dùng được tính năng này',
  // -222 không có trong bảng mã lỗi; Zalo báo "OA has not authorized the app to use this api" (gọi thật 08/12/2026)
  [-222]: 'OA chưa cấp quyền cho ứng dụng dùng API bài viết. Trên Zalo for Developers (ứng dụng › Official Account › Thiết lập chung), tích "Quyền: Quản lý bài viết" trong danh sách quyền xin OA cấp, rồi vào Connect › Zalo OA › Cấu hình bấm nối OA lại',
  [-223]: 'OA chưa cấp quyền cho ứng dụng dùng API bài viết (cấp lại quyền cho ứng dụng và tích quyền quản lý bài viết)',
  [-224]: 'gói dịch vụ hiện tại của OA chưa có tính năng này (cần nâng cấp gói OA)',
  [-235]: 'loại OA này không được Zalo hỗ trợ API bài viết',
};

/** Lời giải thích bằng tiếng thường khi cầu nối không trả được bài. `code`, `message` là mã và câu báo lỗi của Zalo khi Zalo từ chối. */
export function zaloArticlesReason(error: string | null, code: number | null, message: string | null = null): string {
  if (error === 'reauth_required') return 'OA cần cấp quyền lại: vào Connect › Zalo OA › Cấu hình bấm nối OA lại';
  if (error === 'account_not_connected' || error === 'account_not_enabled') return 'OA này chưa kết nối hoặc chưa bật ở cầu nối Zalo';
  if (error === 'network') return 'không gọi được Zalo, thử lại sau ít phút';
  if (error === 'platform_rejected') {
    const known = code !== null ? ZALO_CODE_REASON[code] : undefined;
    // Mã chưa biết: đưa nguyên câu báo của Zalo để tra
    return `Zalo từ chối${code !== null ? ` (mã ${code})` : ''}: ${known ?? (message ? `Zalo báo "${message}"` : 'Zalo không nói lý do')}`;
  }
  return 'cầu nối Zalo chưa trả được bài viết';
}

function parse(body: unknown): ZaloArticles {
  const j = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  if (!j || j.ok !== true || !Array.isArray(j.articles)) return { ok: false, reason: zaloArticlesReason(str(j?.error), typeof j?.code === 'number' ? j.code : null, str(j?.message)?.slice(0, 200) ?? null) };
  const articles = (j.articles as unknown[]).flatMap((x): ZaloArticle[] => {
    const a = x && typeof x === 'object' ? (x as Record<string, unknown>) : null;
    const id = str(a?.id);
    if (!a || !id) return [];
    return [{
      id, type: a.type === 'video' ? 'video' : 'normal', title: (str(a.title) ?? '').slice(0, 300), status: a.status === 'hide' ? 'hide' : 'show',
      views: Number(a.views) || 0, shares: Number(a.shares) || 0, created_at: str(a.created_at), updated_at: str(a.updated_at), thumb: zaloUrl(a.thumb), url: zaloUrl(a.url),
    }];
  });
  return { ok: true, articles, total: Number(j.total) || articles.length };
}

export interface ZaloArticlesQuery { pageId: number; account: string; type: 'normal' | 'video'; offset: number; limit: number }

export async function zaloArticles(q: ZaloArticlesQuery, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<ZaloArticles> {
  const key = `${q.pageId}|${q.type}|${q.offset}|${q.limit}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < ZALO_ARTICLES_TTL_MS) return hit.value;
  const { base, secret } = bridgeTarget('zalo_oa');
  if (!base || !secret) return { ok: false, reason: 'chưa cấu hình cầu nối Zalo' };
  const url = new URL('/internal/bot/articles', base);
  url.search = new URLSearchParams({ source: 'zalo_oa', account: q.account, offset: String(q.offset), limit: String(q.limit), type: q.type }).toString();
  let value: ZaloArticles;
  try {
    // Hợp đồng của cầu nối Zalo: GET ký trên đường dẫn kèm query
    const res = await fetchFn(url, { headers: bridgeHeaders(secret, url.pathname + url.search), signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      value = { ok: false, reason: 'cầu nối Zalo chưa hỗ trợ đọc bài viết (cần cập nhật cầu nối)' };
    } else value = parse(await res.json().catch(() => null));
  } catch {
    return { ok: false, reason: 'không gọi được cầu nối Zalo (mạng hoặc quá thời gian chờ)' };
  }
  // Chỉ đệm kết quả lấy được; lỗi thì lần sau hỏi lại ngay (ví dụ vừa cấp quyền xong)
  if (value.ok) {
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(key, { at: now, value });
  }
  return value;
}

export interface ZaloArticleInfo {
  id: string;
  type: 'normal' | 'video';
  title: string;
  comment: 'show' | 'hide';
  /** Đổi được bình luận qua API hay không; không được thì `blocked` nói vì sao */
  editable: boolean;
  blocked: string | null;
}
export type ZaloArticleInfoResult = { ok: true; article: ZaloArticleInfo } | { ok: false; reason: string };
export type ZaloCommentResult = { ok: true; comment: 'show' | 'hide'; changed: boolean } | { ok: false; reason: string };

/** Lý do khi cầu nối không đọc hoặc không đổi được bình luận của bài. */
function articleReason(j: Record<string, unknown> | null): string {
  const error = str(j?.error);
  if (error === 'not_editable') return `bài này không đổi bình luận qua API được (${str(j?.message)?.slice(0, 200) ?? 'không rõ lý do'}). Đổi trong OA Manager của Zalo`;
  return zaloArticlesReason(error, typeof j?.code === 'number' ? j.code : null, str(j?.message)?.slice(0, 200) ?? null);
}

/** Gọi một lệnh của cầu nối Zalo (GET kèm query hoặc POST kèm thân JSON), trả thân JSON hoặc lý do không gọi được. */
export async function bridgeJson(path: string, init: { query?: Record<string, string>; body?: unknown }, fetchFn: typeof fetch): Promise<Record<string, unknown> | { unreachable: string }> {
  const { base, secret } = bridgeTarget('zalo_oa');
  if (!base || !secret) return { unreachable: 'chưa cấu hình cầu nối Zalo' };
  const url = new URL(path, base);
  if (init.query) url.search = new URLSearchParams(init.query).toString();
  const raw = init.body === undefined ? null : JSON.stringify(init.body);
  try {
    // Hợp đồng của cầu nối Zalo: GET ký trên đường dẫn kèm query, POST ký trên thân thô
    const res = await fetchFn(url, {
      method: raw === null ? 'GET' : 'POST',
      headers: raw === null ? bridgeHeaders(secret, url.pathname + url.search) : { 'Content-Type': 'application/json', ...bridgeHeaders(secret, raw) },
      ...(raw === null ? {} : { body: raw }),
      signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error',
    });
    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      return { unreachable: 'cầu nối Zalo chưa hỗ trợ lệnh này (cần cập nhật cầu nối)' };
    }
    const j = await res.json().catch(() => null);
    return j && typeof j === 'object' ? (j as Record<string, unknown>) : { unreachable: 'cầu nối Zalo trả lời sai dạng' };
  } catch {
    return { unreachable: 'không gọi được cầu nối Zalo (mạng hoặc quá thời gian chờ)' };
  }
}

/** Trạng thái bình luận của một bài viết OA (không đệm: luôn hỏi Zalo để công tắc hiện đúng). */
export async function zaloArticleInfo(account: string, id: string, fetchFn: typeof fetch = fetch): Promise<ZaloArticleInfoResult> {
  const j = await bridgeJson('/internal/bot/article', { query: { source: 'zalo_oa', account, id } }, fetchFn);
  if ('unreachable' in j) return { ok: false, reason: String(j.unreachable) };
  const a = j.ok === true && j.article && typeof j.article === 'object' ? (j.article as Record<string, unknown>) : null;
  if (!a) return { ok: false, reason: articleReason(j) };
  return {
    ok: true,
    article: { id, type: a.type === 'video' ? 'video' : 'normal', title: (str(a.title) ?? '').slice(0, 300), comment: a.comment === 'hide' ? 'hide' : 'show', editable: a.editable === true, blocked: str(a.blocked)?.slice(0, 200) ?? null },
  };
}

/** Bật hoặc tắt bình luận của một bài viết OA: cầu nối đọc bài rồi gửi lại nguyên nội dung với bình luận mới. */
export async function zaloArticleSetComment(account: string, id: string, comment: 'show' | 'hide', fetchFn: typeof fetch = fetch): Promise<ZaloCommentResult> {
  const j = await bridgeJson('/internal/bot/article-comment', { body: { source: 'zalo_oa', account, id, comment } }, fetchFn);
  if ('unreachable' in j) return { ok: false, reason: String(j.unreachable) };
  if (j.ok !== true) return { ok: false, reason: articleReason(j) };
  return { ok: true, comment: j.comment === 'hide' ? 'hide' : 'show', changed: j.changed === true };
}
