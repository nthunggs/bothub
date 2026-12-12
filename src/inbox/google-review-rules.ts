// Luật số sao cho đánh giá Google mới (Cài đặt gian → "Xử lý đánh giá Google"): AI soạn nháp, tự gửi (khi được bật), hoặc báo gấp người phụ trách.
// Chạy ở worker sau mỗi vòng đồng bộ. Công tắc tổng tắt thì không gọi AI, không gửi gì.
import { env } from '../config.js';
import { one, query } from '../db/index.js';
import { sendLarkAlert, larkAlertConfigured } from '../lib/lark-alert.js';
import { loadLarkAlertState } from '../lib/lark-alert-settings.js';
import { googleReviewReply } from '../channels/google/reply.js';
import { cleanName } from '../worker/wait-alert.js';
import { autoSendRefusal, draftGoogleReply, type DraftAi } from './google-review-draft.js';
import { actionFor, pageGoogleReviewSettings, type ReviewAction } from './google-review-settings.js';
import { inboxRepo } from './repo.js';
import { sendErrorNote } from './send.js';

/** Số đánh giá xử lý mỗi lượt (mỗi đánh giá một lần gọi AI) */
export const RULE_BATCH = 10;

export interface RuleDeps {
  draftAi?: DraftAi;
  reply?: typeof googleReviewReply;
  alert?: (text: string) => Promise<boolean>;
}

interface Pending {
  page_id: number;
  review_id: string;
  conversation_id: number;
  stars: number;
  page_name: string;
  page_code: string | null;
  account: string;
  customer_name: string | null;
  text: string | null;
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

async function defaultAlert(text: string): Promise<boolean> {
  const st = await loadLarkAlertState();
  return larkAlertConfigured(st.config) ? sendLarkAlert(st.config, text) : false;
}

async function finish(p: Pending, state: 'done' | 'skipped' | 'failed', action: ReviewAction, note: string | null, draft?: string): Promise<void> {
  await query(
    `UPDATE google_reviews SET rule_state=$3, rule_action=$4, rule_note=$5, ai_draft=COALESCE($6, ai_draft), ai_draft_at=CASE WHEN $6::text IS NOT NULL THEN now() ELSE ai_draft_at END, updated_at=now()
     WHERE page_id=$1 AND review_id=$2`,
    [p.page_id, p.review_id, state, action, note?.slice(0, 300) ?? null, draft ?? null],
  );
}

/** Sau lúc này mà tin tự gửi vẫn 'sending' thì coi như tiến trình đã chết giữa chừng: không rõ Google đã nhận chưa */
export const STUCK_SENDING_MS = 10 * 60_000;
/** Dòng 'running' quá lâu (worker chết giữa lượt) được trả về 'pending' để lượt sau làm tiếp */
export const STUCK_RUNNING_MS = 15 * 60_000;

/** Giành đánh giá cho lượt này (pending → running). Trả mốc giành (giờ DB) và đã có câu trả lời chưa; null = lượt khác đã giành. */
async function claim(p: Pending): Promise<{ at: string; hasReply: boolean } | null> {
  const r = await one<{ at: string; has_reply: boolean }>(
    `UPDATE google_reviews SET rule_state='running', updated_at=now() WHERE page_id=$1 AND review_id=$2 AND rule_state='pending'
     RETURNING now()::text AS at, has_reply`,
    [p.page_id, p.review_id],
  );
  return r ? { at: r.at, hasReply: r.has_reply } : null;
}

/**
 * Lý do không tự đăng lúc này (null = đăng được): đã có câu trả lời (trên Google hay từ botHub), nhân viên đã gửi tin sau lúc giành,
 * hoặc hội thoại đã có người nhận. Kiểm ngay trước khi gọi Google để AI không thay mất câu của người thật.
 */
async function humanTookOver(p: Pending, claimedAt: string): Promise<string | null> {
  const r = await one<{ has_reply: boolean; assigned: boolean; staff_after: boolean }>(
    `SELECT g.has_reply, c.assignee_user_id IS NOT NULL AS assigned,
            EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = g.conversation_id AND m.sender='staff' AND m.created_at >= $3::timestamptz) AS staff_after
     FROM google_reviews g JOIN conversations c ON c.id = g.conversation_id WHERE g.page_id=$1 AND g.review_id=$2`,
    [p.page_id, p.review_id, claimedAt],
  );
  if (!r) return 'đánh giá đã bị xoá';
  if (r.has_reply) return 'đã có câu trả lời';
  if (r.staff_after) return 'nhân viên vừa trả lời';
  if (r.assigned) return 'hội thoại đã có người nhận';
  return null;
}

/** Tự gửi lên Google. Khoá idempotency chặn đăng hai lần; lần trước dở dang thì xử lý theo trạng thái tin cũ. */
async function autoSend(p: Pending, draft: string, deps: RuleDeps): Promise<'done' | 'skipped' | 'failed'> {
  const idem = `google-auto:${p.page_id}:${p.review_id}`;
  const msgId = await inboxRepo.insertOutgoing(p.conversation_id, 'bot', draft, idem, null);
  if (msgId === null) {
    const prev = await one<{ id: number; send_status: string | null; age_ms: number }>(
      'SELECT id, send_status, (extract(epoch FROM now() - created_at) * 1000)::bigint AS age_ms FROM messages WHERE idempotency_key=$1', [idem],
    );
    if (prev?.send_status === 'sent') {
      await finish(p, 'done', 'auto', 'đã gửi ở lượt trước', draft);
      return 'done';
    }
    if (prev?.send_status === 'sending' && Number(prev.age_ms) < STUCK_SENDING_MS) {
      // Lượt khác đang gửi: trả về chờ, lượt sau xem lại
      await query("UPDATE google_reviews SET rule_state='pending', updated_at=now() WHERE page_id=$1 AND review_id=$2", [p.page_id, p.review_id]);
      return 'skipped';
    }
    if (prev?.send_status === 'sending') await inboxRepo.markOutgoing(Number(prev.id), 'unknown', null, 'google_temporary');
    await inboxRepo.flagCheck(p.conversation_id, sendErrorNote('google_temporary'));
    await inboxRepo.botHandoff(p.conversation_id, 'Tự trả lời đánh giá bị gián đoạn, nhân viên kiểm trên Google');
    await finish(p, 'failed', 'auto', 'lượt gửi trước bị gián đoạn, không rõ đã đăng chưa', draft);
    return 'failed';
  }
  let r: Awaited<ReturnType<typeof googleReviewReply>>;
  try {
    r = await (deps.reply ?? googleReviewReply)({ account: p.account, reviewId: p.review_id, text: draft });
  } catch {
    // Lỗi lạ khi đang gửi: không rõ Google đã nhận chưa
    r = { ok: false, error: 'google_temporary', retryable: false, unknownOutcome: true };
  }
  if (r.ok) {
    await inboxRepo.markOutgoing(msgId, 'sent', r.messageId, null);
    await inboxRepo.setStatus(p.conversation_id, 'closed');
    await finish(p, 'done', 'auto', 'AI đã tự trả lời trên Google', draft);
    return 'done';
  }
  await inboxRepo.markOutgoing(msgId, r.unknownOutcome ? 'unknown' : 'failed', null, r.error);
  if (r.unknownOutcome) await inboxRepo.flagCheck(p.conversation_id, sendErrorNote(r.error));
  await inboxRepo.botHandoff(p.conversation_id, `Tự trả lời đánh giá lỗi: ${sendErrorNote(r.error)}`);
  await finish(p, 'failed', 'auto', r.error, draft);
  return 'failed';
}

async function handleOne(p: Pending, deps: RuleDeps): Promise<'done' | 'skipped' | 'failed'> {
  const settings = await pageGoogleReviewSettings(p.page_id);
  const action = actionFor(settings, p.stars);
  const got = await claim(p);
  if (!got) return 'skipped';
  // Đã có người trả lời trong lúc chờ (trên Google hay trong botHub): không làm gì thêm
  if (action === 'none' || got.hasReply) {
    await finish(p, 'skipped', action, got.hasReply ? 'đã có câu trả lời' : null);
    return 'skipped';
  }
  const comment = commentOfReviewText(p.text);
  const anonymous = !p.customer_name || p.customer_name === 'Người dùng Google';
  let draft: string;
  try {
    draft = (await draftGoogleReply({ locationName: p.page_name, reviewer: p.customer_name ?? '', anonymous, stars: p.stars, comment, tone: settings.tone }, deps.draftAi)).text;
  } catch (e) {
    await finish(p, 'failed', action, `AI chưa soạn được: ${(e as Error).name}`);
    await inboxRepo.botHandoff(p.conversation_id, 'AI chưa soạn được câu trả lời đánh giá, nhân viên trả lời tay');
    return 'failed';
  }
  if (action === 'auto') {
    const taken = await humanTookOver(p, got.at);
    if (taken) {
      await finish(p, 'skipped', action, `không tự gửi: ${taken}`, draft);
      return 'skipped';
    }
    const refused = autoSendRefusal(draft);
    if (!refused) return autoSend(p, draft, deps);
    // Câu AI soạn không đạt kiểm đầu ra: giữ làm nháp cho nhân viên duyệt
    await inboxRepo.botHandoff(p.conversation_id, `AI đã soạn nháp nhưng không tự gửi (${refused}), chờ nhân viên duyệt`);
    await finish(p, 'done', 'draft', `không tự gửi: ${refused}`, draft);
    return 'done';
  }
  if (action === 'alert') {
    await inboxRepo.botHandoff(p.conversation_id, `Đánh giá ${p.stars || '?'} sao: cần người phụ trách xử lý, AI đã soạn nháp`);
    const link = `${env().APP_ORIGIN.replace(/\/+$/, '')}/admin/p/${p.page_id}?c=${p.conversation_id}`;
    const excerpt = comment.replace(/[<>\r\n\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').slice(0, 160);
    const text = [
      `[botHub] Đánh giá Google ${p.stars || '?'} sao mới, cần xử lý`,
      `Gian: ${cleanName(p.page_code ?? p.page_name)}${p.page_code ? ` · ${cleanName(p.page_name)}` : ''}`,
      `Khách: ${cleanName(p.customer_name)}`,
      ...(excerpt ? [`Lời: ${excerpt}`] : []),
      `Mở: ${link}`,
    ].join('\n');
    const sent = await (deps.alert ?? defaultAlert)(text).catch(() => false);
    await finish(p, 'done', action, sent ? 'đã báo Lark' : 'chưa cài Lark cảnh báo hoặc gửi lỗi', draft);
    return 'done';
  }
  await inboxRepo.botHandoff(p.conversation_id, 'AI đã soạn nháp trả lời đánh giá, chờ nhân viên duyệt');
  await finish(p, 'done', action, null, draft);
  return 'done';
}

let running = false;

/** Một lượt: xử lý tối đa RULE_BATCH đánh giá đang chờ luật. */
export async function runGoogleReviewRules(deps: RuleDeps = {}): Promise<{ done: number; skipped: number; failed: number }> {
  const out = { done: 0, skipped: 0, failed: 0 };
  if (running) return out;
  running = true;
  try {
    // Lượt trước chết giữa chừng: trả các đánh giá đã giành mà chưa xong về hàng chờ (tin tự gửi dở được xử lý theo khoá idempotency)
    await query("UPDATE google_reviews SET rule_state='pending', updated_at=now() WHERE rule_state='running' AND updated_at < now() - make_interval(secs => $1::double precision)", [STUCK_RUNNING_MS / 1000]);
    const rows = await query<Pending>(
      `SELECT g.page_id, g.review_id, g.conversation_id, g.stars, p.name AS page_name, p.code AS page_code, p.external_id AS account, c.customer_name,
              (SELECT m.text FROM messages m WHERE m.conversation_id = g.conversation_id AND m.sender='customer' ORDER BY m.at DESC, m.id DESC LIMIT 1) AS text
       FROM google_reviews g JOIN pages p ON p.id = g.page_id JOIN conversations c ON c.id = g.conversation_id
       WHERE g.rule_state='pending' AND p.channel_kind='google'
       ORDER BY g.created_at LIMIT $1`,
      [RULE_BATCH],
    );
    for (const r of rows) {
      const p = { ...r, page_id: Number(r.page_id), conversation_id: Number(r.conversation_id), stars: Number(r.stars) };
      try {
        out[await handleOne(p, deps)]++;
      } catch {
        // Lỗi ngoài bước gửi (bước gửi tự bắt lỗi và đánh dấu không rõ): ghi lỗi để không kẹt ở 'running'
        await finish(p, 'failed', 'none', 'lỗi nội bộ').catch(() => undefined);
        out.failed++;
      }
    }
    return out;
  } finally {
    running = false;
  }
}
