// Ảnh đại diện khách: trình duyệt không gọi thẳng CDN nền tảng (địa chỉ có hạn, có chữ ký, là dữ liệu cá nhân).
// Máy chủ kiểm phạm vi gian, tải ảnh bằng danh sách máy chủ ảnh cho phép rồi trả về, không lưu ảnh lên đĩa.
import type { Context } from 'hono';
import { bridgeTarget } from '../channels/bridge/client.js';
import { fetchQrAvatar } from '../channels/whatsapp-qr/client.js';
import { allowedMediaUrl } from '../inbox/media.js';
import { parseBridgeEvents } from '../channels/bridge/parse.js';
import { bridgeHeaders } from '../channels/bridge/signature.js';
import { one } from '../db/index.js';
import { fetchMedia } from '../inbox/media.js';
import { inboxRepo } from '../inbox/repo.js';
import { credentialFor as metaCredentialFor, metaProfile, type MetaSendDeps } from '../channels/meta/send.js';
import { pageScopeSql } from './access.js';
import type { AppEnv } from './auth-middleware.js';
import { log } from './logger.js';
import { HttpError, idParam } from './util.js';

/** Địa chỉ ảnh vừa lấy trong khoảng này mà tải vẫn lỗi thì không hỏi lại nền tảng (tránh gọi liên tục cho một ảnh hỏng). */
export const REFRESH_MIN_AGE_MS = 10 * 60_000;

interface Row {
  url: string | null;
  at: Date | string | null;
  platform: string;
  channel_kind: string;
  account: string | null;
  customer_id: string | null;
  /** Mã hội thoại trên nền tảng */
  conversation: string;
  source: string;
}

/** SQL trả địa chỉ nội bộ của ảnh khách (kèm mốc để trình duyệt lấy lại khi đổi ảnh); null khi chưa có. Không bao giờ trả địa chỉ gốc. */
export const customerAvatarUrlSql = (alias: string): string =>
  `CASE WHEN ${alias}.customer_avatar_url IS NOT NULL THEN '/api/inbox/conversations/' || ${alias}.id || '/avatar?v=' || COALESCE(extract(epoch FROM ${alias}.customer_avatar_at)::bigint, 0) END`;

const BRIDGE_TIMEOUT_MS = 10_000;

/** Bình luận TikTok: ảnh hồ sơ đi kèm từng bình luận, địa chỉ có hạn khoảng 2 ngày. Hỏi lại lịch sử hội thoại qua cầu nối để lấy địa chỉ mới. */
async function tiktokCommentAvatar(row: Row, fetchFn: typeof fetch = fetch): Promise<string | null> {
  const { base, secret } = bridgeTarget('tiktok_comment');
  if (!base || !secret || !row.account) return null;
  const url = new URL('/internal/bot/history', base);
  url.search = new URLSearchParams({ source: 'tiktok_comment', account: row.account, conversation_id: row.conversation, limit: '20' }).toString();
  const res = await fetchFn(url, { headers: bridgeHeaders(secret, ''), signal: AbortSignal.timeout(BRIDGE_TIMEOUT_MS), redirect: 'error' });
  const events = parseBridgeEvents('tiktok_comment', await res.json().catch(() => null));
  return events.find((e) => e.sender === 'customer' && e.customerAvatar)?.customerAvatar ?? null;
}

/** Hỏi lại nền tảng (Messenger/Instagram, bình luận TikTok, WhatsApp quét mã) và lưu địa chỉ mới; trả địa chỉ mới hoặc null. */
async function refresh(convId: number, row: Row, deps: MetaSendDeps): Promise<string | null> {
  if (row.channel_kind === 'tiktok' && row.platform === 'tiktok' && row.source === 'comment') {
    const fresh = await tiktokCommentAvatar(row, deps.fetchFn);
    if (fresh) await inboxRepo.setCustomerProfile(convId, null, fresh);
    return fresh;
  }
  if (row.channel_kind === 'whatsapp_qr' && row.account) {
    // Cầu nối nhớ kết quả trong ngày nên không hỏi WhatsApp dồn dập; chỉ nhận địa chỉ thuộc CDN cho phép
    const fresh = allowedMediaUrl(await fetchQrAvatar(row.account, row.conversation, deps.fetchFn))?.toString() ?? null;
    if (fresh) await inboxRepo.setCustomerProfile(convId, null, fresh);
    return fresh;
  }
  if (row.channel_kind !== 'meta' || row.platform === 'whatsapp' || !row.account || !row.customer_id) return null;
  const p = await metaProfile(row.platform, row.account, row.customer_id, deps);
  if (!p) return null;
  await inboxRepo.setCustomerProfile(convId, p.name, p.avatarUrl);
  return p.avatarUrl;
}

export function customerAvatarHandler(deps: Partial<MetaSendDeps> = {}) {
  const metaDeps: MetaSendDeps = { credentialFor: deps.credentialFor ?? metaCredentialFor, fetchFn: deps.fetchFn };
  return async (c: Context<AppEnv>): Promise<Response> => {
    const id = idParam(c);
    const scope = pageScopeSql(c.get('user'), 'p', { param: 2 });
    const row = await one<Row>(
      `SELECT c.customer_avatar_url AS url, c.customer_avatar_at AS at, p.platform, p.channel_kind, p.external_id AS account, c.customer_external_id AS customer_id, c.external_id AS conversation, c.source
       FROM conversations c JOIN pages p ON p.id = c.page_id WHERE c.id=$1 AND ${scope.sql}`,
      [id, ...scope.params],
    );
    if (!row?.url) throw new HttpError(404, 'Không có ảnh');
    let r = await fetchMedia(row.url, deps.fetchFn);
    // Địa chỉ ảnh có hạn: lỗi thì hỏi nền tảng một lần để lấy địa chỉ mới rồi tải lại
    if (!r.ok && (!row.at || Date.now() - new Date(row.at).getTime() > REFRESH_MIN_AGE_MS)) {
      const fresh = await refresh(id, row, metaDeps).catch((e: unknown) => {
        log.warn({ err: (e as Error).message, conversation: id }, 'Làm mới ảnh khách khi hết hạn lỗi');
        return null;
      });
      if (fresh) r = await fetchMedia(fresh, deps.fetchFn);
    }
    if (!r.ok) throw new HttpError(404, 'Không tải được ảnh');
    return new Response(new Uint8Array(r.body), {
      headers: {
        'Content-Type': r.contentType,
        'Content-Length': String(r.body.length),
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  };
}
