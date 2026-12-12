// Bài viết của một cuộc bình luận Facebook/Instagram/TikTok, hiện ở đầu khung chat để nhân viên biết khách bình luận về bài nào.
// Hội thoại tin nhắn của khách bấm quảng cáo Facebook cũng dùng thẻ này: bài của quảng cáo lấy theo mã bài trong referral (source_ref.post),
// hội thoại cũ chưa có thì thử dãy số ở tên quảng cáo (đội ads hay đặt tên quảng cáo bằng mã bài); không đọc được bài thì còn ảnh và tên quảng cáo.
// - GET /conversations/:id/post: nội dung bài (chữ, ngày, liên kết, loại) hỏi Meta Graph bằng token page, đệm trong bộ nhớ máy chủ
//   theo (gian, mã bài) 30 phút; bài không lấy được (đã xoá, bài quảng cáo ẩn, token) đệm 5 phút. Hội thoại hộp thư không gọi Meta.
// - GET /conversations/:id/post-picture: ảnh bài qua máy chủ bot (CSP trang quản trị chỉ cho nạp từ chính nó), chỉ tải từ CDN cho phép.
// - Bình luận TikTok: bài (video) hỏi app TikTok qua cầu nối, GET /internal/bot/post ký HMAC trên chuỗi rỗng; cùng bộ đệm, cùng đường ảnh.
// Ngoài phạm vi gian là 404 như mọi lệnh hội thoại. Không ghi token hay nội dung bài ra log.
import { Hono } from 'hono';
import { env } from '../../config.js';
import { one } from '../../db/index.js';
import { bridgeTarget } from '../../channels/bridge/client.js';
import { bridgeHeaders } from '../../channels/bridge/signature.js';
import { credentialFor, type MetaCredential } from '../../channels/meta/send.js';
import { allowedMediaUrl, fetchMedia } from '../../inbox/media.js';
import type { AppEnv } from '../auth-middleware.js';
import { HttpError, idParam } from '../util.js';
import { loadConv } from './inbox.js';

export interface CommentPostDeps {
  fetchFn?: typeof fetch;
  credentialFor?: (account: string) => Promise<MetaCredential | null>;
}

export type PostKind = 'photo' | 'video' | 'link' | 'status';
export interface PostInfo {
  post_id: string;
  message: string;
  created_time: string | null;
  permalink_url: string | null;
  kind: PostKind | null;
}
type Lookup = { ok: true; post: PostInfo; picture: string | null } | { ok: false; reason: string };
/** Quảng cáo khách bấm (hội thoại tin nhắn): mã và tên quảng cáo, hiện kèm bài của quảng cáo */
export interface AdInfo { id: string; title: string | null }

export const POST_TTL_MS = 30 * 60_000;
export const POST_MISS_TTL_MS = 5 * 60_000;
export const POST_CACHE_MAX = 500;
const MESSAGE_MAX = 600;
const TIMEOUT_MS = 10_000;
const cache = new Map<string, { at: number; ttl: number; value: Lookup }>();
export const clearCommentPostCache = (): void => cache.clear();

const FB_FIELDS = 'message,created_time,permalink_url,full_picture,attachments{media_type,url}';
const IG_FIELDS = 'caption,timestamp,permalink,media_url,thumbnail_url,media_type';

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

const META_HOSTS = /(^|\.)(facebook\.com|instagram\.com|fb\.com)$/i;
const TIKTOK_HOSTS = /(^|\.)tiktok\.com$/i;

/** Liên kết bài chỉ nhận https trên tên miền của chính nền tảng (không để địa chỉ lạ lọt ra giao diện). */
function safeLink(v: unknown, hosts: RegExp = META_HOSTS): string | null {
  const s = str(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && hosts.test(u.hostname) ? u.toString() : null;
  } catch {
    return null;
  }
}

const KIND: Record<string, PostKind> = {
  photo: 'photo', album: 'photo', image: 'photo', carousel_album: 'photo', video: 'video', video_inline: 'video', animated_image_share: 'photo',
  share: 'link', link: 'link', status: 'status',
};
const kindOf = (t: unknown): PostKind | null => (typeof t === 'string' ? KIND[t.toLowerCase()] ?? null : null);

/** Lời giải thích bằng tiếng thường khi Meta không trả được bài. */
function reasonOf(status: number, code: number | undefined): string {
  if (code === 190 || code === 102) return 'token của page đã hết hạn hoặc bị thu hồi, kết nối lại page';
  if (code === 10 || code === 200 || code === 299) return 'page chưa có quyền đọc bài này (bài quảng cáo ẩn hoặc thiếu quyền)';
  if (code === 100 || code === 803 || status === 404) return 'bài đã bị xoá hoặc không còn truy cập được';
  if (code === 4 || code === 17 || code === 32 || code === 613) return 'Meta đang giới hạn số lần gọi, thử lại sau ít phút';
  return 'Meta chưa trả được bài viết';
}

async function lookup(platform: string, postId: string, cred: MetaCredential, fetchFn: typeof fetch): Promise<Lookup> {
  const url = new URL(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(postId)}`);
  url.searchParams.set('fields', platform === 'instagram' ? IG_FIELDS : FB_FIELDS);
  let res: Response;
  try {
    res = await fetchFn(url, { headers: { Authorization: `Bearer ${cred.token}` }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
  } catch {
    return { ok: false, reason: 'không gọi được Meta (mạng hoặc quá thời gian chờ)' };
  }
  const j = rec(await res.json().catch(() => null));
  const err = rec(j?.error);
  if (!res.ok || err || !j) return { ok: false, reason: reasonOf(res.status, typeof err?.code === 'number' ? err.code : undefined) };
  if (platform === 'instagram') {
    const type = str(j.media_type);
    return {
      ok: true, picture: str(type === 'VIDEO' ? j.thumbnail_url ?? j.media_url : j.media_url ?? j.thumbnail_url),
      post: { post_id: postId, message: (str(j.caption) ?? '').slice(0, MESSAGE_MAX), created_time: str(j.timestamp), permalink_url: safeLink(j.permalink), kind: kindOf(type) },
    };
  }
  const att = rec((Array.isArray(rec(j.attachments)?.data) ? (rec(j.attachments)!.data as unknown[]) : [])[0]);
  return {
    ok: true, picture: str(j.full_picture),
    // Bài chỉ có chữ (kể cả chữ trên nền màu): Meta không trả ảnh hay tệp đính kèm nào, ghi rõ là bài chữ để thẻ không hiện như ảnh hỏng
    post: { post_id: postId, message: (str(j.message) ?? '').slice(0, MESSAGE_MAX), created_time: str(j.created_time), permalink_url: safeLink(j.permalink_url), kind: kindOf(att?.media_type) ?? (!att && !str(j.full_picture) ? 'status' : null) },
  };
}

const TIKTOK_REASON: Record<string, string> = {
  not_found: 'bài đã bị xoá hoặc không còn công khai trên TikTok',
  needs_reauth: 'kênh TikTok cần kết nối lại',
  not_connected: 'kênh TikTok chưa kết nối',
  account_not_enabled: 'kênh TikTok này chưa bật trên cầu nối',
};

/** Bài TikTok của một bình luận, hỏi app TikTok qua cầu nối (app đó giữ token và đệm danh sách bài). */
async function lookupTiktok(account: string, videoId: string, fetchFn: typeof fetch): Promise<Lookup> {
  const { base, secret } = bridgeTarget('tiktok_comment');
  if (!base || !secret) return { ok: false, reason: 'chưa cấu hình cầu nối TikTok' };
  const url = new URL('/internal/bot/post', base);
  url.search = new URLSearchParams({ source: 'tiktok_comment', account, post_id: videoId }).toString();
  let res: Response;
  try {
    // Hợp đồng: GET ký trên chuỗi rỗng thay thân
    res = await fetchFn(url, { headers: bridgeHeaders(secret, ''), signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
  } catch {
    return { ok: false, reason: 'không gọi được app TikTok (mạng hoặc quá thời gian chờ)' };
  }
  if (res.status === 404) {
    await res.body?.cancel().catch(() => undefined);
    return { ok: false, reason: 'app TikTok chưa hỗ trợ xem bài viết' };
  }
  const j = rec(await res.json().catch(() => null));
  const post = rec(j?.post);
  if (!res.ok || j?.ok !== true || !post) return { ok: false, reason: TIKTOK_REASON[str(j?.error) ?? ''] ?? 'TikTok chưa trả được bài viết' };
  const at = typeof post.created_at === 'number' && post.created_at > 0 ? new Date(post.created_at * 1000).toISOString() : null;
  return {
    ok: true, picture: str(post.thumbnail_url),
    post: { post_id: videoId, message: (str(post.caption) ?? '').slice(0, MESSAGE_MAX), created_time: at, permalink_url: safeLink(post.share_url, TIKTOK_HOSTS), kind: 'video' },
  };
}

export function commentPostRoutes(deps: CommentPostDeps = {}): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const fetchFn = deps.fetchFn ?? fetch;
  const credFor = deps.credentialFor ?? credentialFor;

  /** Hỏi Meta một bài (đệm theo gian + mã bài). `postId` là mã đầy đủ, hoặc hàm dựng mã từ token của page (bài quảng cáo: <mã page>_<mã bài>). */
  async function cachedLookup(account: string, platform: string, keyId: string, postId: string | ((cred: MetaCredential) => string)): Promise<Lookup> {
    return cached(`${account}|${keyId}`, async () => {
      const cred = await credFor(account).catch(() => null);
      return cred ? lookup(platform, typeof postId === 'string' ? postId : postId(cred), cred, fetchFn) : { ok: false, reason: 'page chưa có token kết nối' };
    });
  }

  /** Bộ đệm chung: bài lấy được giữ 30 phút, không lấy được giữ 5 phút. */
  async function cached(key: string, load: () => Promise<Lookup>): Promise<Lookup> {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
    const value = await load();
    if (cache.size >= POST_CACHE_MAX) cache.clear();
    cache.set(key, { at: Date.now(), ttl: value.ok ? POST_TTL_MS : POST_MISS_TTL_MS, value });
    return value;
  }

  /**
   * Bài của hội thoại: bài được bình luận, hoặc bài của quảng cáo khách bấm rồi nhắn tin. reason khi hội thoại không có bài
   * hoặc Meta không trả được. Quảng cáo không đọc được bài (bài ẩn, tên quảng cáo không chứa mã bài) vẫn trả ảnh và tên quảng cáo.
   */
  async function postOf(convId: number, account: string, platform: string, channel: string): Promise<Lookup & { ad?: AdInfo }> {
    const row = await one<{ source: string; post_id: string | null; video_id: string | null; ad_id: string | null; ad_title: string | null; ad_post: string | null; ad_photo: string | null }>(
      `SELECT source, meta->>'post_id' AS post_id, meta->>'video_id' AS video_id,
              CASE WHEN source_ref->>'type' = 'ad' THEN source_ref->>'id' END AS ad_id,
              CASE WHEN source_ref->>'type' = 'ad' THEN COALESCE(source_ref->>'title', meta->>'ad_title') END AS ad_title,
              CASE WHEN source_ref->>'type' = 'ad' THEN COALESCE(source_ref->>'post', substring(source_ref->>'title' from '^[0-9]{10,20}')) END AS ad_post,
              CASE WHEN source_ref->>'type' = 'ad' THEN COALESCE(source_ref->>'photo', source_ref->>'url') END AS ad_photo
       FROM conversations WHERE id=$1`,
      [convId],
    );
    if (!row) return { ok: false, reason: 'không thấy hội thoại' };
    if (row.source !== 'comment' && row.ad_id) {
      const ad: AdInfo = { id: row.ad_id, title: row.ad_title };
      const bare: Lookup = { ok: true, picture: row.ad_photo, post: { post_id: row.ad_post ?? '', message: '', created_time: null, permalink_url: null, kind: null } };
      if (channel !== 'meta' || platform !== 'facebook' || !row.ad_post) return { ...bare, ad };
      const adPost = row.ad_post;
      const v = await cachedLookup(account, platform, `ad-post:${adPost}`, (cred) => `${cred.facebookPageId}_${adPost}`);
      return v.ok ? { ...v, picture: v.picture ?? row.ad_photo, ad } : { ...bare, ad };
    }
    if (row.source !== 'comment') return { ok: false, reason: 'không phải hội thoại bình luận' };
    if (channel === 'tiktok' && platform === 'tiktok' && row.video_id) {
      const videoId = row.video_id;
      return cached(`${account}|tiktok:${videoId}`, () => lookupTiktok(account, videoId, fetchFn));
    }
    if (!row.post_id) return { ok: false, reason: 'không phải hội thoại bình luận' };
    if (channel !== 'meta' || (platform !== 'facebook' && platform !== 'instagram')) return { ok: false, reason: 'kênh này chưa hỗ trợ xem bài viết' };
    return cachedLookup(account, platform, row.post_id, row.post_id);
  }

  r.get('/conversations/:id/post', async (c) => {
    const id = idParam(c);
    const conv = await loadConv(id, c.get('user'));
    const v = await postOf(id, conv.account, conv.platform, conv.channel_kind);
    c.header('Cache-Control', 'private, no-store');
    if (!v.ok) return c.json({ post: null, reason: v.reason });
    return c.json({ post: { ...v.post, picture: v.picture && allowedMediaUrl(v.picture) ? `/api/pk/conversation/conversations/${id}/post-picture` : null }, ...(v.ad ? { ad: v.ad } : {}) });
  });

  r.get('/conversations/:id/post-picture', async (c) => {
    const id = idParam(c);
    const conv = await loadConv(id, c.get('user'));
    const v = await postOf(id, conv.account, conv.platform, conv.channel_kind);
    if (!v.ok || !v.picture) throw new HttpError(404, 'Không thấy ảnh bài viết');
    const m = await fetchMedia(v.picture, fetchFn);
    if (!m.ok) throw new HttpError(m.reason === 'not_allowed' ? 404 : 502, 'Không tải được ảnh bài viết');
    return new Response(new Uint8Array(m.body), {
      headers: { 'Content-Type': m.contentType, 'Content-Length': String(m.body.length), 'Cache-Control': 'private, max-age=3600', 'Content-Security-Policy': "default-src 'none'; sandbox" },
    });
  });

  return r;
}
