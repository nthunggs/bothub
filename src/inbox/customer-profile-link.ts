// Đường dẫn để nhân viên xem trang cá nhân của khách trên nền tảng, hỏi lúc bấm (không lưu lại):
//  - Instagram: trang của khách (instagram.com/<tên người dùng>).
//  - Bình luận Facebook: chính bình luận đó trên Facebook; bấm tên người bình luận ở đó là ra trang cá nhân.
//  - Tin nhắn Facebook: hội thoại này trong hộp thư Meta Business Suite, ở đó có nút "Xem trang cá nhân".
//    Meta không cho mở thẳng trang cá nhân từ mã khách của Page (mã chỉ có nghĩa với Page), nên phải đi qua hộp thư.
import { env } from '../config.js';
import type { MetaCredential } from '../channels/meta/send.js';

export interface ProfileLinkConv {
  platform: string;
  channelKind: string;
  source: string;
  /** Mã Page/tài khoản Instagram của gian (pages.external_id) */
  account: string | null;
  /** external_id của hội thoại: m:<mã khách> hoặc c:<mã bình luận> */
  externalId: string;
  customerExternalId: string | null;
  customerName: string | null;
}

export type ProfileLinkKind = 'instagram_profile' | 'facebook_comment' | 'facebook_inbox';

export type ProfileLinkResult =
  | { ok: true; url: string; kind: ProfileLinkKind }
  | { ok: false; reason: 'unsupported' | 'no_customer' | 'no_credential' | 'not_found' | 'graph_error' };

export interface ProfileLinkDeps { credentialFor: (account: string) => Promise<MetaCredential | null>; fetchFn?: typeof fetch }

const IG_USERNAME_RE = /^[A-Za-z0-9._]{1,30}$/;
const FB_COMMENT_ID_RE = /^\d+_\d+$/;
const FB_THREAD_LINK_RE = /^\/\d+\/inbox\/\d+\/(?:\?section=messages)?$/;

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Kênh có đường xem trang cá nhân: Facebook và Instagram nhận qua App Meta. */
export function profileLinkSupported(c: Pick<ProfileLinkConv, 'platform' | 'channelKind'>): boolean {
  return c.channelKind === 'meta' && (c.platform === 'facebook' || c.platform === 'instagram');
}

async function graphGet(token: string, path: string, params: Record<string, string>, fetchFn: typeof fetch): Promise<Record<string, unknown> | null> {
  const url = new URL(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${path}`);
  url.search = new URLSearchParams(params).toString();
  try {
    const res = await fetchFn(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000), redirect: 'error' });
    const j = rec(await res.json().catch(() => null));
    return res.ok && j && !rec(j.error) ? j : null;
  } catch {
    return null;
  }
}

const igUrl = (username: string): string => `https://www.instagram.com/${username}/`;

/** Không ghi mã khách, tên người dùng hay token ra log. */
export async function resolveCustomerProfileLink(c: ProfileLinkConv, deps: ProfileLinkDeps): Promise<ProfileLinkResult> {
  if (!profileLinkSupported(c) || !c.account) return { ok: false, reason: 'unsupported' };
  const fetchFn = deps.fetchFn ?? fetch;

  // Bình luận Facebook: mã bình luận đã đủ để mở, không cần hỏi Meta
  if (c.platform === 'facebook' && c.source === 'comment') {
    const commentId = c.externalId.startsWith('c:') ? c.externalId.slice(2) : '';
    return FB_COMMENT_ID_RE.test(commentId) ? { ok: true, url: `https://www.facebook.com/${commentId}`, kind: 'facebook_comment' } : { ok: false, reason: 'not_found' };
  }

  if (!c.customerExternalId) return { ok: false, reason: 'no_customer' };
  const cred = await deps.credentialFor(c.account).catch(() => null);
  if (!cred) return { ok: false, reason: 'no_credential' };

  if (c.platform === 'instagram') {
    const j = await graphGet(cred.token, encodeURIComponent(c.customerExternalId), { fields: 'username' }, fetchFn);
    const username = typeof j?.username === 'string' ? j.username : null;
    if (username && IG_USERNAME_RE.test(username)) return { ok: true, url: igUrl(username), kind: 'instagram_profile' };
    // Người bình luận Instagram: tên hiển thị chính là tên người dùng
    if (c.source === 'comment' && c.customerName && IG_USERNAME_RE.test(c.customerName)) return { ok: true, url: igUrl(c.customerName), kind: 'instagram_profile' };
    return { ok: false, reason: j ? 'not_found' : 'graph_error' };
  }

  // Tin nhắn Facebook: Meta trả đường dẫn hộp thư của đúng hội thoại này (dạng /<mã Page>/inbox/<mã luồng>/)
  const j = await graphGet(cred.token, `${encodeURIComponent(cred.facebookPageId)}/conversations`, { user_id: c.customerExternalId, fields: 'link' }, fetchFn);
  if (!j) return { ok: false, reason: 'graph_error' };
  const first = Array.isArray(j.data) ? rec(j.data[0]) : null;
  const link = typeof first?.link === 'string' ? first.link : null;
  return link && FB_THREAD_LINK_RE.test(link) ? { ok: true, url: `https://www.facebook.com${link}`, kind: 'facebook_inbox' } : { ok: false, reason: 'not_found' };
}

export const PROFILE_LINK_ERROR: Record<Exclude<ProfileLinkResult, { ok: true }>['reason'], string> = {
  unsupported: 'Kênh này chưa có đường xem trang cá nhân của khách',
  no_customer: 'Hội thoại này chưa có mã khách của nền tảng nên chưa mở được',
  no_credential: 'Gian chưa kết nối với nền tảng, không hỏi được đường dẫn',
  not_found: 'Nền tảng không trả đường dẫn cho khách này',
  graph_error: 'Chưa hỏi được nền tảng, thử lại sau giây lát',
};
