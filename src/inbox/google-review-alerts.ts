// Cảnh báo Lark cho đánh giá Google ở mức "báo gấp": ai nhận tin, báo khi khách hạ sao, nhắc khi chưa ai nhận,
// báo quá hạn khi chưa có câu trả lời công khai, và báo khi botHub không đọc được đánh giá của một gian.
// Chạy ở worker sau mỗi vòng đồng bộ. Không gọi AI. Mỗi đánh giá tối đa ba tin (báo, nhắc, quá hạn).
import { env } from '../config.js';
import { one, query } from '../db/index.js';
import { integ } from '../lib/integration-config.js';
import { larkAlertConfigured, sendLarkAlert, type LarkAlertConfig } from '../lib/lark-alert.js';
import { loadLarkAlertState } from '../lib/lark-alert-settings.js';
import { cleanName } from '../worker/wait-alert.js';
import { actionFor, pageGoogleReviewSettings, parseGoogleReviewSettings } from './google-review-settings.js';

/** Số đánh giá xem mỗi lượt */
export const REVIEW_ALERT_BATCH = 30;
/** Quá chừng này ngày thì thôi theo dõi: bật lại sau thời gian dài không dồn tin của phần tồn */
export const TRACK_DAYS = 7;
/** Tin nhắc và tin quá hạn chỉ gửi trong khung giờ này (giờ Việt Nam); ngoài giờ thì chờ tới sáng */
export const REMIND_FROM_HOUR = 8;
export const REMIND_TO_HOUR = 21;
/** Gian không đọc được đánh giá quá chừng này phút thì báo */
export const SYNC_LOST_MINUTES = 60;

export type ReviewAlertKind = 'new' | 'lowered' | 'remind' | 'escalate';

export interface ReviewAlertTargets {
  /** Mỗi người nhận một tin riêng qua app Lark */
  users: LarkAlertConfig[];
  /** Nhóm quản lý nhận cảnh báo đánh giá: qua bot của app Lark và/hoặc qua webhook bot riêng của nhóm; rỗng = chưa đặt */
  groups: LarkAlertConfig[];
  /** Nơi nhận cảnh báo chung của botHub: dùng khi gian chưa có người nhận và chưa đặt nhóm, và nhận thêm tin quá hạn */
  general: LarkAlertConfig;
}

/** Nơi nhận cảnh báo đánh giá của một gian: người nhận của gian (đang hoạt động, đã đăng nhập bằng Lark), nhóm quản lý, và nơi nhận chung. */
export async function reviewAlertTargets(userIds: number[]): Promise<ReviewAlertTargets> {
  const st = await loadLarkAlertState();
  const e = integ();
  const rows = userIds.length && e.LARK_APP_ID && e.LARK_APP_SECRET
    ? await query<{ lark_open_id: string }>('SELECT lark_open_id FROM users WHERE id = ANY($1::bigint[]) AND active AND lark_open_id IS NOT NULL ORDER BY id', [userIds])
    : [];
  return {
    users: rows.map((r) => ({ appId: e.LARK_APP_ID, appSecret: e.LARK_APP_SECRET, openId: r.lark_open_id, webhook: '' })),
    groups: reviewGroupConfigs(st, e),
    general: st.config,
  };
}

/** Các đường gửi vào nhóm quản lý đang đặt (bot của app vào nhóm đã chọn, webhook bot riêng của nhóm). */
export function reviewGroupConfigs(st: { reviewChatId: string; reviewWebhook: string }, app: { LARK_APP_ID: string; LARK_APP_SECRET: string }): LarkAlertConfig[] {
  const out: LarkAlertConfig[] = [];
  if (st.reviewChatId && app.LARK_APP_ID && app.LARK_APP_SECRET) out.push({ appId: app.LARK_APP_ID, appSecret: app.LARK_APP_SECRET, openId: '', webhook: '', chatId: st.reviewChatId });
  if (st.reviewWebhook) out.push({ appId: '', appSecret: '', openId: '', webhook: st.reviewWebhook });
  return out;
}

/**
 * Danh sách nơi sẽ nhận một tin: người nhận của gian và nhóm quản lý; chưa đặt cả hai thì gửi nơi nhận chung.
 * Tin quá hạn gửi thêm nơi nhận chung. Một người không nhận hai tin giống nhau.
 */
export function pickTargets(t: ReviewAlertTargets, escalate: boolean): LarkAlertConfig[] {
  const list: LarkAlertConfig[] = [...t.users, ...t.groups];
  const general = larkAlertConfigured(t.general) ? t.general : null;
  if (general && (!list.length || escalate)) {
    const dup = list.some((c) => (c.openId && c.openId === general.openId) || (c.webhook && c.webhook === general.webhook && !general.openId));
    if (!dup) list.push(general);
  }
  return list;
}

/** Gửi một tin tới mọi nơi nhận. Trả true khi ít nhất một nơi nhận được; không ném lỗi. */
export async function sendReviewAlert(t: ReviewAlertTargets, text: string, escalate = false, fetchFn: typeof fetch = fetch): Promise<boolean> {
  const list = pickTargets(t, escalate);
  if (!list.length) return false;
  const res = await Promise.allSettled(list.map((c) => sendLarkAlert(c, text, fetchFn)));
  return res.some((r) => r.status === 'fulfilled' && r.value);
}

export interface ReviewAlertInfo {
  page_id: number;
  conversation_id: number;
  stars: number;
  lowered_from: number | null;
  page_name: string;
  page_code: string | null;
  customer_name: string | null;
  /** Lời khách (đã bỏ hàng sao) */
  comment: string;
  /** Số giờ đã trôi qua, cho tin nhắc và tin quá hạn */
  hours?: number;
  /** Đã có câu trả lời công khai từ trước khi khách hạ sao */
  old_reply?: boolean;
}

const HEAD: Record<ReviewAlertKind, (i: ReviewAlertInfo) => string> = {
  new: (i) => `[botHub] Đánh giá Google ${i.stars || '?'} sao mới, cần xử lý`,
  lowered: (i) => `[botHub] Khách hạ đánh giá Google từ ${i.lowered_from ?? '?'} sao xuống ${i.stars || '?'} sao`,
  remind: (i) => `[botHub] Nhắc: đánh giá Google ${i.stars || '?'} sao đã ${i.hours ?? '?'} giờ chưa ai nhận`,
  escalate: (i) => `[botHub] Quá hạn: đánh giá Google ${i.stars || '?'} sao đã ${i.hours ?? '?'} giờ chưa có câu trả lời công khai`,
};

/** Chữ của một tin cảnh báo. Lời khách bị cắt 160 ký tự và bỏ ký tự xuống dòng, < >, để tin gọn và không bị chèn nội dung. */
export function reviewAlertText(kind: ReviewAlertKind, i: ReviewAlertInfo, baseUrl: string): string {
  const link = `${baseUrl.replace(/\/+$/, '')}/admin/p/${i.page_id}?c=${i.conversation_id}`;
  const excerpt = i.comment.replace(/[<>\r\n\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  return [
    HEAD[kind](i),
    `Gian: ${cleanName(i.page_code ?? i.page_name)}${i.page_code ? ` · ${cleanName(i.page_name)}` : ''}`,
    `Khách: ${cleanName(i.customer_name)}`,
    ...(excerpt ? [`Lời: ${excerpt}`] : []),
    ...(kind === 'lowered' && i.old_reply ? ['Câu trả lời cũ trên Google có thể không còn hợp, cần sửa lại.'] : []),
    `Mở: ${link}`,
  ].join('\n');
}

/** Lời khách từ tin đánh giá (bỏ hàng sao ở đầu). */
export function commentOfReviewText(t: string | null): string {
  if (!t) return '';
  const lines = t.split('\n');
  if (/^[★☆]+/.test(lines[0] ?? '')) {
    const first = lines[0]!.replace(/^[★☆]+\s*/, '').replace(/^\(không viết lời\)$/, '');
    return [first, ...lines.slice(1)].join('\n').trim();
  }
  return t === '(đánh giá không có lời)' ? '' : t.trim();
}

/** Bắt đầu theo dõi một đánh giá mới ở mức báo gấp. `alerted` = tin báo đầu đã tới Lark; chưa tới thì vòng cảnh báo gửi lại. */
export async function trackNewBadReview(pageId: number, reviewId: string, alerted: boolean): Promise<void> {
  await query(
    `UPDATE google_reviews SET bad_since=now(), lowered_from=NULL, bad_alerted_at=CASE WHEN $3 THEN now() END, remind_at=NULL, escalated_at=NULL, updated_at=now()
     WHERE page_id=$1 AND review_id=$2`,
    [pageId, reviewId, alerted],
  );
}

/**
 * Khách sửa số sao của một đánh giá đã có. Hạ xuống mức báo gấp: theo dõi lại từ đầu và chờ vòng cảnh báo gửi tin "khách hạ sao".
 * Sửa lên mức không báo gấp: thôi theo dõi. Trả true khi vừa bắt đầu theo dõi.
 */
export async function trackStarChange(pageId: number, reviewId: string, oldStars: number, newStars: number): Promise<boolean> {
  if (oldStars < 1 || newStars < 1 || oldStars === newStars) return false;
  const settings = await pageGoogleReviewSettings(pageId);
  const urgent = actionFor(settings, newStars) === 'alert';
  if (urgent && newStars < oldStars) {
    await query(
      `UPDATE google_reviews SET bad_since=now(), lowered_from=$3, bad_alerted_at=NULL, remind_at=NULL, escalated_at=NULL, updated_at=now() WHERE page_id=$1 AND review_id=$2`,
      [pageId, reviewId, oldStars],
    );
    return true;
  }
  if (!urgent) {
    await query(
      'UPDATE google_reviews SET bad_since=NULL, lowered_from=NULL, bad_alerted_at=NULL, remind_at=NULL, escalated_at=NULL, updated_at=now() WHERE page_id=$1 AND review_id=$2 AND bad_since IS NOT NULL',
      [pageId, reviewId],
    );
  }
  return false;
}

/** Giờ hiện tại ở Việt Nam có nằm trong khung được nhắc không */
export function inRemindWindow(now: Date = new Date()): boolean {
  const h = (now.getUTCHours() + 7) % 24;
  return h >= REMIND_FROM_HOUR && h < REMIND_TO_HOUR;
}

type StampCol = 'bad_alerted_at' | 'remind_at' | 'escalated_at';

/** Giành quyền gửi một tin (đặt mốc trong cùng câu lệnh, nên hai tiến trình không gửi trùng). */
async function claim(pageId: number, reviewId: string, cols: StampCol[]): Promise<boolean> {
  const first = cols[0]!;
  const r = await one<{ ok: number }>(
    `UPDATE google_reviews SET ${cols.map((c) => `${c}=now()`).join(', ')} WHERE page_id=$1 AND review_id=$2 AND bad_since IS NOT NULL AND ${first} IS NULL RETURNING 1 AS ok`,
    [pageId, reviewId],
  );
  return !!r;
}

/** Gửi lỗi: bỏ mốc để lượt sau thử lại. */
async function unclaim(pageId: number, reviewId: string, cols: StampCol[]): Promise<void> {
  await query(`UPDATE google_reviews SET ${cols.map((c) => `${c}=NULL`).join(', ')} WHERE page_id=$1 AND review_id=$2`, [pageId, reviewId]);
}

export interface AlertDeps {
  /** Gửi tin thay cho Lark thật (test) */
  send?: (text: string, kind: ReviewAlertKind | 'sync_lost' | 'sync_back', pageId: number) => Promise<boolean>;
  now?: Date;
}

interface TrackedRow extends ReviewAlertInfo {
  review_id: string;
  minutes: number;
  bad_alerted_at: string | null;
  remind_at: string | null;
  escalated_at: string | null;
  assigned: boolean;
  staff_after: boolean;
  has_reply: boolean;
  settings: unknown;
  text: string | null;
}

/** Một lượt: tin "khách hạ sao" (và tin báo đầu gửi lỗi ở lượt trước), tin nhắc, tin quá hạn. */
export async function runGoogleReviewAlerts(deps: AlertDeps = {}): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  const rows = await query<TrackedRow>(
    `SELECT g.page_id, g.review_id, g.conversation_id, g.stars, g.lowered_from, g.bad_alerted_at, g.remind_at, g.escalated_at, g.has_reply,
            floor(extract(epoch FROM now() - g.bad_since) / 60)::int AS minutes,
            p.name AS page_name, p.code AS page_code, c.customer_name, c.assignee_user_id IS NOT NULL AS assigned,
            EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = g.conversation_id AND m.sender='staff' AND m.created_at >= g.bad_since) AS staff_after,
            s.value AS settings,
            (SELECT m.text FROM messages m WHERE m.conversation_id = g.conversation_id AND m.sender='customer' ORDER BY m.at DESC, m.id DESC LIMIT 1) AS text
     FROM google_reviews g JOIN pages p ON p.id = g.page_id JOIN conversations c ON c.id = g.conversation_id
     LEFT JOIN page_settings s ON s.page_id = g.page_id AND s.key = 'google_review'
     WHERE g.bad_since IS NOT NULL AND g.bad_since > now() - make_interval(days => $1::int) AND p.channel_kind='google'
       AND (g.bad_alerted_at IS NULL
            OR (NOT (g.has_reply AND g.reply_at >= g.bad_since) AND (g.remind_at IS NULL OR g.escalated_at IS NULL)))
     ORDER BY g.bad_since LIMIT $2`,
    [TRACK_DAYS, REVIEW_ALERT_BATCH],
  );
  const baseUrl = env().APP_ORIGIN;
  const inWindow = inRemindWindow(deps.now);
  for (const r of rows) {
    const settings = parseGoogleReviewSettings(r.settings);
    if (!settings.enabled) continue;
    const pageId = Number(r.page_id);
    const info: ReviewAlertInfo = {
      page_id: pageId, conversation_id: Number(r.conversation_id), stars: Number(r.stars), lowered_from: r.lowered_from === null ? null : Number(r.lowered_from),
      page_name: r.page_name, page_code: r.page_code, customer_name: r.customer_name, comment: commentOfReviewText(r.text),
      hours: Math.floor(Number(r.minutes) / 60), old_reply: r.has_reply,
    };
    let kind: ReviewAlertKind | null = null;
    let cols: StampCol[] = [];
    if (r.bad_alerted_at === null) {
      kind = info.lowered_from === null ? 'new' : 'lowered';
      cols = ['bad_alerted_at'];
    } else if (inWindow && r.escalated_at === null && settings.escalate_hours > 0 && Number(r.minutes) >= settings.escalate_hours * 60) {
      // Đã tới hạn báo quá hạn thì không nhắc riêng nữa
      kind = 'escalate';
      cols = ['escalated_at', 'remind_at'];
    } else if (inWindow && r.remind_at === null && settings.remind_hours > 0 && Number(r.minutes) >= settings.remind_hours * 60 && !r.assigned && !r.staff_after) {
      kind = 'remind';
      cols = ['remind_at'];
    }
    if (!kind) continue;
    if (!(await claim(pageId, r.review_id, cols))) continue;
    const text = reviewAlertText(kind, info, baseUrl);
    let ok = false;
    try {
      ok = deps.send ? await deps.send(text, kind, pageId) : await sendReviewAlert(await reviewAlertTargets(settings.alert_user_ids), text, kind === 'escalate');
    } catch {
      ok = false;
    }
    if (ok) out.sent++;
    else {
      // Mốc phụ (remind_at đặt kèm tin quá hạn) giữ nguyên giá trị cũ nếu đã có: chỉ bỏ mốc chính
      await unclaim(pageId, r.review_id, kind === 'escalate' && r.remind_at !== null ? ['escalated_at'] : cols);
      out.failed++;
    }
  }
  return out;
}

const LOST_LABEL: Record<string, string> = {
  no_token: 'gian mất quyền Google, Quản trị cần nối lại Google Business',
  no_permission: 'Google từ chối quyền đọc đánh giá của địa điểm này',
  error: 'lỗi khi đọc đánh giá từ Google',
};

/**
 * Gian Google đang bật xử lý đánh giá mà quá SYNC_LOST_MINUTES không đọc được: báo một tin tới nơi nhận cảnh báo chung
 * (mất đồng bộ là mất luôn cảnh báo đánh giá xấu). Đọc lại được thì báo một tin. Gian chưa từng đọc được thì không báo.
 */
export async function runGoogleSyncWatch(deps: AlertDeps = {}): Promise<{ lost: number; back: number }> {
  const out = { lost: 0, back: 0 };
  const rows = await query<{ page_id: number; name: string; code: string | null; status: string; lost_alerted_at: string | null; minutes: number }>(
    `SELECT s.page_id, p.name, p.code, s.status, s.lost_alerted_at, floor(extract(epoch FROM now() - s.succeeded_at) / 60)::int AS minutes
     FROM page_review_sync s JOIN pages p ON p.id = s.page_id
     JOIN page_settings ps ON ps.page_id = s.page_id AND ps.key = 'google_review'
     WHERE p.channel_kind='google' AND s.succeeded_at IS NOT NULL AND (ps.value->>'enabled') = 'true'
       AND ((s.status <> 'ok' AND s.lost_alerted_at IS NULL AND s.succeeded_at < now() - make_interval(mins => $1::int))
            OR (s.status = 'ok' AND s.lost_alerted_at IS NOT NULL))`,
    [SYNC_LOST_MINUTES],
  );
  if (!rows.length) return out;
  const send = deps.send ?? (async (text: string): Promise<boolean> => {
    const st = await loadLarkAlertState();
    return larkAlertConfigured(st.config) ? sendLarkAlert(st.config, text) : false;
  });
  for (const r of rows) {
    const pageId = Number(r.page_id);
    const gian = `${cleanName(r.code ?? r.name)}${r.code ? ` · ${cleanName(r.name)}` : ''}`;
    if (r.status === 'ok') {
      const got = await one('UPDATE page_review_sync SET lost_alerted_at=NULL WHERE page_id=$1 AND lost_alerted_at IS NOT NULL RETURNING 1 AS ok', [pageId]);
      if (!got) continue;
      await send(`[botHub] Đã đọc lại được đánh giá Google\nGian: ${gian}`, 'sync_back', pageId).catch(() => false);
      out.back++;
      continue;
    }
    const got = await one('UPDATE page_review_sync SET lost_alerted_at=now() WHERE page_id=$1 AND lost_alerted_at IS NULL RETURNING 1 AS ok', [pageId]);
    if (!got) continue;
    const text = [
      `[botHub] Không đọc được đánh giá Google đã ${Math.floor(Number(r.minutes) / 60)} giờ ${Number(r.minutes) % 60} phút`,
      `Gian: ${gian}`,
      `Lý do: ${LOST_LABEL[r.status] ?? LOST_LABEL.error}`,
      'Trong lúc này đánh giá mới không về hộp thư và không có cảnh báo.',
      `Mở: ${env().APP_ORIGIN.replace(/\/+$/, '')}/admin/connect?kenh=google`,
    ].join('\n');
    const ok = await send(text, 'sync_lost', pageId).catch(() => false);
    if (ok) out.lost++;
    else await query('UPDATE page_review_sync SET lost_alerted_at=NULL WHERE page_id=$1', [pageId]);
  }
  return out;
}
