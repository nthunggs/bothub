// Công cụ hàng loạt của màn Cài đặt: đánh dấu đã đọc toàn bộ (cho cả đội, mốc đọc dùng chung), gắn thẻ hàng loạt.
import { z } from 'zod';
import { env } from '../../config.js';
import { one } from '../../db/index.js';
import { credentialFor, type MetaCredential } from '../../channels/meta/send.js';
import { publicHttpsUrl, refreshLinkPreview, type LinkPreview, type PreviewDeps } from '../../inbox/link-preview.js';
import { RateLimiter } from '../rate-limit.js';
import { HttpError } from '../util.js';
import { MAX_LABELS_PER_CONVERSATION } from '../api/inbox-tools.js';

export const markReadBody = z.object({ kind: z.enum(['message', 'comment', 'all']) });
const SOURCE: Record<'message' | 'comment', string> = { message: 'inbox', comment: 'comment' };

/** Đặt mốc đọc chung của cả đội tới bây giờ cho mọi hội thoại của gian (lọc theo loại), gỡ luôn các dấu "chưa đọc". Không hoàn tác được. */
export async function markAllRead(userId: number, pageId: number, kind: 'message' | 'comment' | 'all'): Promise<number> {
  const row = await one<{ n: number }>(
    `WITH team AS (
       UPDATE conversations c SET team_read_at = now() WHERE c.page_id = $2 AND ($3::text IS NULL OR c.source = $3) RETURNING c.id
     ), ins AS (
       INSERT INTO conversation_reads (user_id, conversation_id, last_read_at)
       SELECT $1, id, now() FROM team
       ON CONFLICT (user_id, conversation_id) DO UPDATE SET last_read_at = now()
     ), marks AS (
       DELETE FROM conversation_unread_marks WHERE conversation_id IN (SELECT id FROM team)
     ) SELECT count(*)::int AS n FROM team`,
    [userId, pageId, kind === 'all' ? null : SOURCE[kind]],
  );
  return row?.n ?? 0;
}

export const bulkLabelBody = z.object({
  label_id: z.number().int().positive(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  /** id nhân viên, hoặc 0 = chưa ai phụ trách */
  assignee_user_id: z.number().int().min(0).optional(),
  /** Chỉ hội thoại đang có thẻ này */
  has_label_id: z.number().int().positive().optional(),
  dry_run: z.boolean().default(false),
});
export type BulkLabelBody = z.infer<typeof bulkLabelBody>;

export interface BulkLabelResult {
  matched: number;
  tagged: number;
  skipped: number;
}

/**
 * Gắn một thẻ cho các hội thoại của gian khớp bộ lọc. Bỏ qua hội thoại đã có thẻ này, đã đủ số thẻ tối đa,
 * hoặc (khi tắt "Gắn nhiều thẻ") đã có thẻ khác. dry_run chỉ đếm.
 */
export async function bulkLabel(userId: number, pageId: number, b: BulkLabelBody, multiLabel: boolean): Promise<BulkLabelResult> {
  if (b.from && b.to && Date.parse(b.to) <= Date.parse(b.from)) throw new HttpError(400, 'Khoảng thời gian không hợp lệ');
  const label = await one<{ archived_at: string | null }>('SELECT archived_at FROM labels WHERE id=$1', [b.label_id]);
  if (!label) throw new HttpError(404, 'Không thấy thẻ này');
  if (label.archived_at) throw new HttpError(409, 'Thẻ đã ngưng sử dụng, dùng lại thẻ trước khi gắn');
  const params = [pageId, b.from ?? null, b.to ?? null, b.assignee_user_id ?? null, b.has_label_id ?? null, b.label_id, MAX_LABELS_PER_CONVERSATION, multiLabel, userId];
  const cte = `
    cand AS (
      SELECT c.id, (SELECT count(*)::int FROM conversation_labels x WHERE x.conversation_id = c.id) AS n
      FROM conversations c
      WHERE c.page_id = $1
        AND ($2::timestamptz IS NULL OR c.last_message_at >= $2)
        AND ($3::timestamptz IS NULL OR c.last_message_at < $3)
        AND ($4::bigint IS NULL OR ($4 = 0 AND c.assignee_user_id IS NULL) OR c.assignee_user_id = $4)
        AND ($5::bigint IS NULL OR EXISTS (SELECT 1 FROM conversation_labels y WHERE y.conversation_id = c.id AND y.label_id = $5))
        AND NOT EXISTS (SELECT 1 FROM conversation_labels z WHERE z.conversation_id = c.id AND z.label_id = $6)
    ),
    ok AS (SELECT id FROM cand WHERE n < $7 AND ($8::boolean OR n = 0))`;
  if (b.dry_run) {
    const r = await one<{ matched: number; eligible: number }>(`WITH ${cte} SELECT (SELECT count(*)::int FROM cand) AS matched, (SELECT count(*)::int FROM ok) AS eligible`, params.slice(0, 8));
    return { matched: r?.matched ?? 0, tagged: r?.eligible ?? 0, skipped: (r?.matched ?? 0) - (r?.eligible ?? 0) };
  }
  const r = await one<{ matched: number; tagged: number }>(
    `WITH ${cte},
     ins AS (INSERT INTO conversation_labels (conversation_id, label_id, added_by) SELECT id, $6, $9 FROM ok ON CONFLICT DO NOTHING RETURNING conversation_id),
     ev AS (INSERT INTO label_events (conversation_id, label_id, label_name, action, user_id)
            SELECT ins.conversation_id, l.id, l.name, 'add', $9 FROM ins JOIN labels l ON l.id = $6 RETURNING 1)
     SELECT (SELECT count(*)::int FROM cand) AS matched, (SELECT count(*)::int FROM ins) AS tagged, (SELECT count(*)::int FROM ev) AS logged`,
    params,
  );
  const matched = r?.matched ?? 0;
  const tagged = r?.tagged ?? 0;
  return { matched, tagged, skipped: matched - tagged };
}

// ---- Làm mới xem trước link ----

export const refreshPreviewBody = z.object({ url: z.string().trim().min(1).max(2000) });
/** Mỗi người tối đa 10 lần mỗi phút */
export const refreshPreviewLimiter = new RateLimiter(10, 60_000);

/** ok: Facebook đã quét lại; denied: token trang thiếu quyền; failed: Facebook lỗi hoặc không trả lời; skipped: gian không phải Facebook nối Meta */
export type FacebookScrape = 'ok' | 'denied' | 'failed' | 'skipped';
export interface RefreshPreviewResult {
  preview: LinkPreview;
  facebook: FacebookScrape;
}
export interface RefreshPreviewDeps extends PreviewDeps {
  credential?: (account: string) => Promise<MetaCredential | null>;
}

// Mã lỗi Graph về quyền: 10 (thiếu quyền), 200–299 (quyền của người dùng/trang), 190 (token hết hạn hoặc bị thu hồi)
const isPermissionError = (code: number | undefined): boolean => code === 10 || code === 190 || (code !== undefined && code >= 200 && code <= 299);

/** Nhờ Facebook quét lại link: POST /?id=<link>&scrape=true bằng token của trang. */
async function facebookRescrape(url: string, account: string, deps: RefreshPreviewDeps): Promise<FacebookScrape> {
  const cred = await (deps.credential ?? credentialFor)(account);
  if (!cred) return 'skipped';
  try {
    const res = await (deps.fetchFn ?? fetch)(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id: url, scrape: 'true', access_token: cred.token }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return 'ok';
    const j = (await res.json().catch(() => null)) as { error?: { code?: number } } | null;
    return isPermissionError(j?.error?.code) ? 'denied' : 'failed';
  } catch {
    return 'failed';
  }
}

/**
 * Làm mới bản xem trước của một link: xoá bản nhớ của botHub, đọc lại trang, và với gian Facebook nối Meta thì nhờ Facebook quét lại.
 * Chỉ nhận link http(s); link nội bộ hoặc không phải https công khai bị từ chối trước khi gọi đi đâu.
 */
export async function refreshPreviewUrl(userId: number, page: { platform: string; account: string | null }, raw: string, deps: RefreshPreviewDeps = {}): Promise<RefreshPreviewResult> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new HttpError(400, 'Link không hợp lệ');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new HttpError(400, 'Chỉ nhận link bắt đầu bằng http hoặc https');
  const safe = publicHttpsUrl(u.toString());
  if (!safe) throw new HttpError(400, u.protocol === 'http:' ? 'botHub chỉ xem trước link https, link http không dùng được' : 'Link không dùng được: chỉ nhận trang công khai, không nhận địa chỉ nội bộ hay địa chỉ IP');
  if (!refreshPreviewLimiter.take(`u${userId}`)) throw new HttpError(429, 'Làm mới quá nhiều lần, thử lại sau một phút');
  const preview = await refreshLinkPreview(safe.toString(), deps);
  if (!preview) throw new HttpError(400, 'Không đọc được trang này (trang lỗi, không phải HTML hoặc không có tiêu đề)');
  const facebook = page.platform === 'facebook' && page.account ? await facebookRescrape(safe.toString(), page.account, deps) : 'skipped';
  return { preview, facebook };
}

// ---- Tình trạng quảng cáo TikTok ----

export interface TiktokAdsStatus {
  connected: boolean;
  /** Lần kiểm gần nhất báo ổn; null nếu chưa kiểm */
  ok: boolean | null;
}

/** Chỉ đọc bảng kết nối quảng cáo: có ít nhất một kết nối TikTok chưa báo hỏng thì coi là đã kết nối. */
export async function tiktokAdsStatus(): Promise<TiktokAdsStatus> {
  const r = await one<{ n: number; bad: number; good: number }>(
    `SELECT count(*)::int AS n, count(*) FILTER (WHERE last_check_ok IS FALSE)::int AS bad, count(*) FILTER (WHERE last_check_ok IS TRUE)::int AS good FROM ads_connections WHERE platform='tiktok'`,
  );
  const n = r?.n ?? 0;
  return { connected: n > 0 && (r?.bad ?? 0) < n, ok: n === 0 ? null : (r?.good ?? 0) > 0 ? true : (r?.bad ?? 0) === n ? false : null };
}
