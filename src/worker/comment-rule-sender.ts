// Gửi việc Auto inbox (tự nhắn riêng khi khách bình luận; bảng comment_rule_actions): nhắn riêng qua Meta, trả lời công khai, ẩn bình luận.
// - Giãn theo gian: chỉ nhận việc của gian chưa chạy việc nào trong gap_seconds gần nhất (mặc định 1 giây), làm trong một câu SQL.
// - Trần theo ngày (giờ Việt Nam): quá trần thì KHÔNG bỏ qua: giữ trong hàng chờ, gửi tiếp từ 00:00 hôm sau, cũ trước (miễn còn trong hạn 7 ngày
//   của Meta); hội thoại được đưa vào "Chờ nhân viên" một lần khi bị dồn để nhân viên nhắn tay sớm hơn nếu muốn.
// - Kiểm lại lúc gửi: gian còn bật, bot không tạm dừng, Auto inbox của bài còn bật, bình luận chưa quá 7 ngày.
// - Việc của Auto inbox (auto_inbox_id): mẫu tin nhắn riêng ngẫu nhiên (cố định theo bình luận để gửi lại ra đúng câu cũ), ảnh (thẻ generic, xem
//   splitCardText), rồi thích bình luận, trả lời công khai, ẩn: mỗi việc phụ độc lập, lỗi không làm hỏng tin nhắn riêng đã gửi.
// - Lỗi tạm (mạng, Meta giới hạn tốc độ) hẹn lại 1, 2 phút, tối đa 3 lần; lỗi khác ghi lý do rồi thôi.
// - Mỗi thao tác hiện trong khung chat của hội thoại bình luận như tin của bot; tin dội về của nhắn riêng được nhận ra qua outgoing_message_ids.
// - Việc kết thúc 'failed'/'skipped' (trừ khi nút tạm dừng khẩn đang bật) đưa hội thoại vào "Chờ nhân viên", vì bot AI đã nhường bình luận cho Auto inbox.
// - Không bao giờ gửi lại mù quáng: lỗi giữa chừng hay việc kẹt thì ghi không rõ, gắn cờ kiểm.
import { credentialFor } from '../channels/meta/send.js';
import { metaHideComment, metaLikeComment, metaPrivateReply, metaPublicReply, splitCardText } from '../channels/meta/comment-actions.js';
import { listPackStickers } from '../channels/meta/stickers.js';
import { loadReplySet, loadShared, nextVnMidnight, type SharedTemplates } from '../inbox/auto-inbox.js';
import { signedFileUrl, FILE_ID_RE } from '../inbox/attachments.js';
import { genderOf } from '../inbox/private-reply-comment-send.js';
import { renderCommentReply, type PrivateReplyCommentValue } from '../inbox/private-reply-comment.js';
import { buildText, pick, seededRandom } from '../inbox/text-template.js';
import { linkPrivateReplyInbox } from '../inbox/private-reply-inbox.js';
import type { ReplyResult } from '../channels/bridge/client.js';
import { env } from '../config.js';
import { one, query } from '../db/index.js';
import { DEFAULT_LIMITS, LIMITS_KEY, parseLimits, PRIVATE_REPLY_WINDOW_MS } from '../inbox/comment-rules.js';
import { inboxRepo } from '../inbox/repo.js';
import { sendErrorNote } from '../inbox/send.js';
import { audit } from '../server/audit.js';
import { startJobLoop } from './job-loop.js';
import { logger } from './log.js';
import { recordRuleHide } from '../inbox/comment-hide.js';
import { loadSettings, type WorkerSettings } from './repo.js';

export const MAX_ATTEMPTS = 3;
const POLL_MS = 1_000;
const VN_TZ = 'Asia/Ho_Chi_Minh';

export interface CommentActionApi {
  privateReply: (account: string, commentId: string, text: string, imageUrl?: string) => Promise<ReplyResult>;
  publicReply: (platform: string, account: string, commentId: string, threadId: string | null, text: string, imageUrl?: string) => Promise<ReplyResult>;
  hide: (platform: string, account: string, commentId: string) => Promise<ReplyResult>;
  like: (account: string, commentId: string) => Promise<ReplyResult>;
}

export interface CommentSenderDeps {
  api: CommentActionApi;
  inbox: Pick<typeof inboxRepo, 'insertOutgoing' | 'markOutgoing' | 'outgoingByKey' | 'flagCheck' | 'setMessageKind' | 'handoffToStaff'>;
  loadSettings: () => Promise<WorkerSettings>;
  now: () => Date;
  /** Số ngẫu nhiên cho mẫu câu (kiểm thử); mặc định lặp lại được theo từng bình luận */
  rand?: () => number;
  /** Địa chỉ hình hiện tại của một nhãn dán trong kho Messenger; null = không còn */
  stickerUrl?: (stickerId: string, packId: string) => Promise<string | null>;
  /** Địa chỉ ký ngắn hạn cho Meta tải ảnh của mẫu */
  imageUrl?: (fileId: string) => string;
}

const demoOk = async (): Promise<ReplyResult> => ({ ok: true, messageId: `demo-${Date.now()}` });
const metaDeps = { credentialFor };
export const defaultCommentSenderDeps: CommentSenderDeps = {
  // Bản demo: không gọi Meta, coi như đã gửi
  api: {
    privateReply: (a, c, t, img) => (env().DEMO_MODE ? demoOk() : metaPrivateReply(a, c, t, metaDeps, img)),
    publicReply: (p, a, c, th, t, img) => (env().DEMO_MODE ? demoOk() : metaPublicReply(p, a, c, th, t, metaDeps, img)),
    hide: (p, a, c) => (env().DEMO_MODE ? demoOk() : metaHideComment(p, a, c, metaDeps)),
    like: (a, c) => (env().DEMO_MODE ? demoOk() : metaLikeComment(a, c, true, metaDeps)),
  },
  inbox: inboxRepo,
  loadSettings,
  now: () => new Date(),
};

export interface ClaimedAction {
  id: number;
  page_id: number;
  rule_id: number | null;
  auto_inbox_id: number | null;
  conversation_id: number | null;
  comment_id: string;
  comment_at: string;
  thread_id: string | null;
  customer_name: string | null;
  attempts: number;
  platform: string;
  account: string | null;
  page_name: string;
  page_enabled: boolean;
  channel_kind: string;
}

export interface ActionOutcome {
  status: 'sent' | 'failed' | 'skipped' | 'retry' | 'defer';
  /** false = không chuyển nhân viên khi bỏ qua (nút tạm dừng khẩn: cả hệ thống đang dừng có chủ ý) */
  handoff?: boolean;
  private_status: 'sent' | 'failed' | 'unknown' | null;
  public_status: 'sent' | 'failed' | 'unknown' | 'skipped' | null;
  hide_status: 'sent' | 'failed' | 'skipped' | null;
  like_status?: 'sent' | 'failed' | 'skipped' | null;
  error: string | null;
}

const outcome = (status: ActionOutcome['status'], error: string | null, extra: Partial<ActionOutcome> = {}): ActionOutcome => ({
  status, private_status: null, public_status: null, hide_status: null, error, ...extra,
});

/** Lý do không chạy (null = chạy được): chỉ nút tạm dừng khẩn. Bot của gian tắt thì Auto inbox của bài vẫn chạy, vì bật riêng theo bài. */
export function pausedReason(s: Pick<WorkerSettings, 'global_kill'>): string | null {
  return s.global_kill ? 'nút tạm dừng khẩn đang bật' : null;
}

/** Bỏ qua do cả hệ thống đang dừng có chủ ý (nút tạm dừng khẩn): không chuyển nhân viên. */
const systemPaused = (s: Pick<WorkerSettings, 'global_kill'>): boolean => s.global_kill;

/** Nhận một việc đến lượt: gian chưa chạy việc nào trong khoảng giãn của gian đó. */
async function claimAction(): Promise<ClaimedAction | null> {
  const r = await one<ClaimedAction>(
    `WITH a AS (
       UPDATE comment_rule_actions SET status='running', started_at=now(), attempts=attempts+1
       WHERE id = (
         SELECT q.id FROM comment_rule_actions q
         WHERE q.status='queued' AND q.not_before <= now()
           AND NOT EXISTS (
             SELECT 1 FROM comment_rule_actions b
             WHERE b.page_id = q.page_id AND b.id <> q.id
               AND b.started_at > now() - make_interval(secs => COALESCE(
                 (SELECT LEAST(60, GREATEST(1, (s.value->>'gap_seconds')::numeric)) FROM page_settings s WHERE s.page_id = q.page_id AND s.key = $1), $2)))
         ORDER BY q.not_before, q.id LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING *)
     SELECT a.id, a.page_id, a.rule_id, a.auto_inbox_id, a.conversation_id, a.comment_id, a.comment_at::text AS comment_at, a.thread_id, a.customer_name, a.attempts,
            p.platform, p.external_id AS account, p.name AS page_name, p.enabled AS page_enabled, p.channel_kind
     FROM a JOIN pages p ON p.id = a.page_id`,
    [LIMITS_KEY, DEFAULT_LIMITS.gap_seconds],
  );
  return r ? { ...r, id: Number(r.id), page_id: Number(r.page_id), rule_id: r.rule_id === null ? null : Number(r.rule_id), auto_inbox_id: r.auto_inbox_id === null ? null : Number(r.auto_inbox_id), conversation_id: r.conversation_id === null ? null : Number(r.conversation_id) } : null;
}

/** Số việc đã chạm tới Meta hôm nay (giờ Việt Nam) của gian, không tính việc đang làm. */
async function usedToday(pageId: number, exceptId: number): Promise<number> {
  const r = await one<{ n: number }>(
    `SELECT count(*)::int AS n FROM comment_rule_actions
     WHERE page_id=$1 AND id<>$2 AND status IN ('sent','failed') AND started_at >= (date_trunc('day', now() AT TIME ZONE '${VN_TZ}') AT TIME ZONE '${VN_TZ}')`,
    [pageId, exceptId],
  );
  return r?.n ?? 0;
}

async function limitsOf(pageId: number) {
  return parseLimits((await one<{ value: unknown }>('SELECT value FROM page_settings WHERE page_id=$1 AND key=$2', [pageId, LIMITS_KEY]))?.value);
}

type Step = { kind: 'private_reply' | 'comment_reply'; idem: string; text: string; attachments?: Record<string, unknown>[] };

/**
 * Ghi tin vào khung chat rồi gọi Meta, đánh dấu kết quả. Dòng cũ cùng khoá (worker tắt giữa chừng): đã gửi hay không rõ thì không gửi lại;
 * còn 'sending' thì chỉ nhắn riêng được gửi lại (Meta chỉ nhận một tin nhắn riêng mỗi bình luận nên không thể trùng), trả lời công khai thì không.
 */
async function runStep(a: ClaimedAction, step: Step, call: () => Promise<ReplyResult>, deps: CommentSenderDeps): Promise<ReplyResult> {
  const prior = await deps.inbox.outgoingByKey(step.idem);
  if (prior?.send_status === 'sent') return { ok: true, messageId: prior.external_id ?? '' };
  if (prior?.send_status === 'unknown' || (prior?.send_status === 'sending' && step.kind === 'comment_reply')) {
    return { ok: false, error: 'outcome_unknown', retryable: false, unknownOutcome: true };
  }
  let msgId: number | null = prior?.id ?? null;
  if (msgId === null && a.conversation_id !== null) {
    msgId = await deps.inbox.insertOutgoing(a.conversation_id, 'bot', step.text, step.idem, null, [], null, step.attachments ?? null);
    if (msgId !== null) await deps.inbox.setMessageKind(msgId, step.kind);
  }
  const r = await call();
  if (msgId !== null) {
    if (r.ok) await deps.inbox.markOutgoing(msgId, 'sent', r.messageId, null, step.kind === 'private_reply' && r.messageId ? [r.messageId] : []);
    // Lỗi tạm cũng ghi 'failed': lần hẹn lại dùng lại đúng dòng này (khoá cũ) và ghi đè thành 'sent' nếu gửi được
    else await deps.inbox.markOutgoing(msgId, r.unknownOutcome ? 'unknown' : 'failed', null, r.error);
  }
  if (!r.ok && r.unknownOutcome && a.conversation_id !== null) await deps.inbox.flagCheck(a.conversation_id, sendErrorNote(r.error));
  return r;
}

/** Nội dung một việc Auto inbox (dựng từ Mẫu chung hoặc mẫu riêng của bài). */
interface Plan {
  dm: string;
  /** Ảnh kèm tin nhắn riêng (Auto inbox): mã tệp; null = không ảnh */
  imageId: string | null;
  hide: boolean;
  like: boolean;
  /** Trả lời công khai: dựng lúc cần; null = không trả lời */
  reply: (() => { text: string; stickerId: string | null; packId: string | null }) | null;
}

const skip = (reason: string) => ({ skip: reason }) as const;

/** Dựng nội dung cho một việc Auto inbox. Cùng một bình luận luôn ra cùng một câu (số ngẫu nhiên lấy theo mã bình luận). */
async function autoInboxPlan(a: ClaimedAction, deps: CommentSenderDeps): Promise<Plan | { skip: string }> {
  const p = await one<{
    post_ref: string; enabled: boolean; use_shared_dm: boolean; dm_templates: string[]; hide_comment: boolean; auto_like: boolean; auto_reply: boolean; reply_templates: string[];
  }>('SELECT post_ref, enabled, use_shared_dm, dm_templates, hide_comment, auto_like, auto_reply, reply_templates FROM post_auto_inbox WHERE id=$1', [a.auto_inbox_id]);
  if (!p || !p.enabled) return skip('Auto inbox của bài đã tắt');
  const shared = (await loadShared(a.page_id)).value;
  const replySet = (await loadReplySet(a.page_id)).value;
  const templates = p.use_shared_dm ? shared.dm_templates : p.dm_templates;
  if (!templates.length) return skip('Auto inbox của bài chưa có mẫu tin nhắn riêng');
  const conv = a.conversation_id === null ? null : await one<{ customer_gender: string | null }>('SELECT customer_gender FROM conversations WHERE id=$1', [a.conversation_id]);
  const gender = genderOf(conv?.customer_gender ?? null, a.customer_name);
  const now = deps.now();
  const rand = deps.rand ?? seededRandom(`${a.page_id}:${a.comment_id}`);
  const base = { male: replySet.male, female: replySet.female, unknown: replySet.unknown, greetings: shared.greetings, emojis: shared.emojis, name: a.customer_name, page: a.page_name, gender, now };
  const closing = pick(replySet.closings, rand) ?? '';
  const dm = buildText(pick(templates, rand) ?? '', { ...base, closings: replySet.closings }, rand, closing);
  const img = await one<{ id: string }>('SELECT id FROM auto_inbox_files WHERE page_id=$1 AND post_ref IS NOT DISTINCT FROM $2::text', [a.page_id, p.use_shared_dm ? null : p.post_ref]);
  const replyCfg: PrivateReplyCommentValue = { ...replySet, templates: p.reply_templates.length ? p.reply_templates : replySet.templates };
  return {
    dm,
    imageId: img?.id ?? null,
    hide: p.hide_comment,
    like: p.auto_like,
    reply: p.auto_reply ? () => {
      const r = renderCommentReply(replyCfg, { name: a.customer_name, page: a.page_name, gender, greetings: shared.greetings, emojis: shared.emojis, now }, rand);
      return { text: r.text, stickerId: r.sticker?.id ?? null, packId: r.sticker?.pack ?? null };
    } : null,
  };
}

/** Nhãn dán: địa chỉ hình hiện tại (chỉ Facebook; Instagram chỉ nhận chữ). Không tra được thì null, chỉ gửi chữ. */
async function stickerImage(a: ClaimedAction, stickerId: string | null, packId: string | null, deps: CommentSenderDeps): Promise<string | null> {
  if (!stickerId || !packId || a.platform !== 'facebook') return null;
  const find = deps.stickerUrl ?? (async (sid: string, pid: string) => (await listPackStickers(pid)).find((s) => s.id === sid)?.image_url ?? null);
  return find(stickerId, packId).catch(() => null);
}

/** Chạy một việc đã nhận. Không ghi trạng thái cuối (finishAction làm). */
export async function runAction(a: ClaimedAction, deps: CommentSenderDeps): Promise<ActionOutcome> {
  if (a.channel_kind !== 'meta' || (a.platform !== 'facebook' && a.platform !== 'instagram') || !a.account) return outcome('skipped', 'gian không còn nhận qua Meta');
  const settings = await deps.loadSettings();
  const paused = pausedReason(settings);
  if (paused) return outcome('skipped', `không chạy: ${paused}`, { handoff: !systemPaused(settings) });
  // Việc không thuộc Auto inbox nào là việc của luật cũ đã gỡ: không gửi
  const plan = a.auto_inbox_id !== null ? await autoInboxPlan(a, deps) : skip('luật cũ đã gỡ, nay dùng Auto inbox của bài');
  if ('skip' in plan) return outcome('skipped', plan.skip);
  if (deps.now().getTime() - new Date(a.comment_at).getTime() > PRIVATE_REPLY_WINDOW_MS) return outcome('skipped', 'bình luận quá 7 ngày, Meta không cho nhắn riêng');
  const limits = await limitsOf(a.page_id);
  if ((await usedToday(a.page_id, a.id)) >= limits.daily_cap) return outcome('defer', `gian đã chạy đủ ${limits.daily_cap} lượt hôm nay, nhắn tiếp từ 00:00 hôm sau`);
  // Một bình luận chỉ nhắn riêng một lần, kể cả với luồng bot cũ và nhân viên nhắn tay (bảng private_replies dùng chung)
  const claimed = await one('INSERT INTO private_replies (comment_id, page_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING comment_id', [a.comment_id, a.page_id]);
  if (!claimed && a.attempts <= 1) return outcome('skipped', 'bình luận này đã được nhắn riêng trước đó');

  const dm = plan.dm;
  // Ảnh: Meta chỉ cho một tin mỗi bình luận, chữ chỉ đi cùng ảnh được khi vừa thẻ ảnh (splitCardText); không vừa thì gửi chữ, ghi rõ ảnh không gửi được
  const notes: string[] = [];
  let imageUrl: string | undefined;
  if (plan.imageId) {
    if (!FILE_ID_RE.test(plan.imageId)) notes.push('ảnh không gửi được: mã tệp ảnh hỏng');
    else if (!splitCardText(dm)) notes.push('ảnh không gửi được: câu dài quá 160 ký tự không vừa thẻ ảnh, đã gửi chữ');
    else imageUrl = (deps.imageUrl ?? signedFileUrl)(plan.imageId);
  }
  const send = (img?: string) => runStep(a, { kind: 'private_reply', idem: `rule:pr:${a.page_id}:${a.comment_id}`, text: dm }, () => deps.api.privateReply(a.account!, a.comment_id, dm, img), deps);
  let pr = await send(imageUrl);
  // Meta từ chối hẳn thẻ ảnh (chắc chắn chưa gửi gì): gửi lại một lần chỉ có chữ để khách vẫn nhận được lời nhắn
  if (!pr.ok && imageUrl && !pr.unknownOutcome && !pr.retryable) {
    notes.push(`ảnh không gửi được (${pr.error}), đã gửi chữ`);
    pr = await send();
  }
  if (!pr.ok) {
    if (!pr.unknownOutcome) await query('DELETE FROM private_replies WHERE comment_id=$1 AND page_id=$2', [a.comment_id, a.page_id]);
    if (pr.retryable && a.attempts < MAX_ATTEMPTS) return outcome('retry', `nhắn riêng lỗi tạm: ${sendErrorNote(pr.error)}`);
    return outcome('failed', `nhắn riêng lỗi: ${sendErrorNote(pr.error)}`, {
      private_status: pr.unknownOutcome ? 'unknown' : 'failed', public_status: plan.reply ? 'skipped' : null, hide_status: plan.hide ? 'skipped' : null, like_status: plan.like ? 'skipped' : null,
    });
  }
  // Meta trả mã khách: ghi lại và cho hội thoại hộp thư của khách có tên cùng tin vừa nhắn riêng (như khi nhân viên bấm Nhắn riêng). Lỗi ở bước phụ này không làm hỏng việc.
  const recipientId = (pr as { recipientId?: string }).recipientId;
  if (recipientId && a.conversation_id !== null) {
    await query('UPDATE private_replies SET recipient_id=$3 WHERE comment_id=$1 AND page_id=$2 AND recipient_id IS NULL', [a.comment_id, a.page_id, recipientId]).catch(() => undefined);
    await linkPrivateReplyInbox({ pageId: a.page_id, commentConversationId: a.conversation_id, recipientId, externalId: pr.messageId || null, text: dm, sender: 'bot', staffUserId: null }).catch(() => undefined);
  }

  // Ba việc phụ độc lập nhau: lỗi việc nào chỉ ghi chú, không ảnh hưởng tin nhắn riêng đã gửi và hai việc còn lại
  let likeStatus: ActionOutcome['like_status'] = null;
  if (plan.like) {
    if (a.platform !== 'facebook') likeStatus = 'skipped';
    else {
      const r = await deps.api.like(a.account, a.comment_id).catch((): ReplyResult => ({ ok: false, error: 'internal', retryable: false, unknownOutcome: false }));
      likeStatus = r.ok ? 'sent' : 'failed';
      if (r.ok) await recordLike(a).catch(() => undefined);
      else notes.push(`thích bình luận lỗi: ${sendErrorNote(r.error)}`);
    }
  }
  let publicStatus: ActionOutcome['public_status'] = null;
  if (plan.reply) {
    const rep = plan.reply();
    const pic = await stickerImage(a, rep.stickerId, rep.packId, deps);
    const idem = `rule:pub:${a.page_id}:${a.comment_id}`;
    const attachments = pic && rep.stickerId ? [{ type: 'sticker', url: pic, sticker_id: rep.stickerId }] : undefined;
    const call = (img?: string) => deps.api.publicReply(a.platform, a.account!, a.comment_id, a.thread_id, rep.text, img).catch((): ReplyResult => ({ ok: false, error: 'outcome_unknown', retryable: false, unknownOutcome: true }));
    let r = await runStep(a, { kind: 'comment_reply', idem, text: rep.text, ...(attachments ? { attachments } : {}) }, () => call(pic ?? undefined), deps);
    // Meta từ chối bản có hình nhãn dán (chắc chắn chưa đăng): thử lại một lần chỉ có chữ
    if (!r.ok && pic && !r.unknownOutcome) {
      r = await runStep(a, { kind: 'comment_reply', idem, text: rep.text }, () => call(), deps);
      if (r.ok) await query('UPDATE messages SET attachments = NULL WHERE idempotency_key=$1', [idem]).catch(() => undefined);
    }
    publicStatus = r.ok ? 'sent' : r.unknownOutcome ? 'unknown' : 'failed';
    if (!r.ok) notes.push(`trả lời công khai lỗi: ${sendErrorNote(r.error)}`);
  }
  let hideStatus: ActionOutcome['hide_status'] = null;
  if (plan.hide) {
    const r = await deps.api.hide(a.platform, a.account, a.comment_id).catch((): ReplyResult => ({ ok: false, error: 'internal', retryable: false, unknownOutcome: false }));
    hideStatus = r.ok ? 'sent' : 'failed';
    if (r.ok) await recordRuleHide(a.page_id, a.conversation_id, a.comment_id).catch(() => undefined); // chỉ để hiện "Đã ẩn" trong khung chat
    if (!r.ok) notes.push(`ẩn bình luận lỗi: ${sendErrorNote(r.error)}`);
  }
  return outcome('sent', notes.length ? notes.join('; ') : null, { private_status: 'sent', public_status: publicStatus, hide_status: hideStatus, like_status: likeStatus });
}

/** Ghi dấu "đã thích" cho tin bình luận của khách, để nút Thích trong khung chat hiện đúng. */
async function recordLike(a: ClaimedAction): Promise<void> {
  if (a.conversation_id === null) return;
  await query(
    'INSERT INTO comment_likes (message_id) SELECT id FROM messages WHERE conversation_id=$1 AND external_id=$2 LIMIT 1 ON CONFLICT (message_id) DO NOTHING',
    [a.conversation_id, a.comment_id],
  );
}

/** Ghi chú cho nhân viên khi Auto inbox không gửi được. */
export const handoffNote = (o: Pick<ActionOutcome, 'status' | 'error'>): string => `Auto inbox ${o.status === 'skipped' ? 'bỏ qua' : 'không gửi được'}: ${o.error ?? 'không rõ lý do'}`;

/**
 * Quá trần ngày: việc này và mọi việc đang chờ của gian dồn sang 00:00 hôm sau (nhắn tiếp theo thứ tự cũ trước). Lần đầu một việc bị dồn,
 * hội thoại vào "Chờ nhân viên" để nhân viên nhắn tay sớm hơn nếu muốn. Việc này không tính lượt gửi (attempts trả lại, không chiếm giãn cách).
 */
async function deferActions(a: ClaimedAction, error: string, deps: CommentSenderDeps): Promise<void> {
  const until = nextVnMidnight(deps.now());
  const rows = await query<{ conversation_id: number | null; first: boolean }>(
    `UPDATE comment_rule_actions x SET status='queued', started_at=NULL, not_before=$3, error=$4, deferred_at=COALESCE(x.deferred_at, now()),
       attempts = CASE WHEN x.id=$1 THEN GREATEST(x.attempts-1, 0) ELSE x.attempts END
     FROM (SELECT id, deferred_at IS NULL AS first FROM comment_rule_actions WHERE id=$1 OR (page_id=$2 AND status='queued' AND not_before <= now())) o
     WHERE x.id = o.id RETURNING x.conversation_id, o.first`,
    [a.id, a.page_id, until, error.slice(0, 300)],
  );
  for (const r of rows) if (r.first && r.conversation_id !== null) await deps.inbox.handoffToStaff(Number(r.conversation_id), `Auto inbox chờ gửi hôm sau: ${error}`.slice(0, 200));
}

async function finishAction(a: ClaimedAction, o: ActionOutcome, deps: CommentSenderDeps): Promise<void> {
  const error = o.error ? o.error.slice(0, 300) : null;
  if (o.status === 'defer') {
    await deferActions(a, error ?? 'quá trần ngày', deps);
    return;
  }
  if (o.status === 'retry') {
    // Hẹn lại 1 phút, 2 phút…: không thử dồn dập khi Meta đang giới hạn
    await query(`UPDATE comment_rule_actions SET status='queued', error=$2, not_before = now() + make_interval(mins => $3) WHERE id=$1`, [a.id, error, a.attempts]);
    return;
  }
  // Việc bỏ qua trước khi chạm tới Meta không chiếm giãn cách của gian (started_at trống): hàng việc bị bỏ qua hàng loạt (tắt Auto inbox) thoát nhanh
  await query(
    `UPDATE comment_rule_actions SET status=$2, private_status=$3, public_status=$4, hide_status=$5, like_status=$7, error=$6, finished_at=now(),
       started_at = CASE WHEN $2='skipped' AND $3::text IS NULL THEN NULL ELSE started_at END WHERE id=$1`,
    [a.id, o.status, o.private_status, o.public_status, o.hide_status, error, o.like_status ?? null],
  );
  // Luật đã nhận bình luận nên bot AI không trả lời: không gửi được thì đưa hội thoại vào "Chờ nhân viên" để khách không bị bỏ rơi
  if ((o.status === 'failed' || o.status === 'skipped') && o.handoff !== false && a.conversation_id !== null) {
    await deps.inbox.handoffToStaff(a.conversation_id, handoffNote(o));
  }
  if (o.status !== 'skipped') {
    await audit(null, 'COMMENT_RULE_FIRE', a.auto_inbox_id !== null ? 'post_auto_inbox' : 'comment_rule', a.auto_inbox_id ?? a.rule_id, undefined, {
      page_id: a.page_id, comment_id: a.comment_id, status: o.status, private: o.private_status, public: o.public_status, hide: o.hide_status, like: o.like_status ?? null, error,
    });
  }
}

/** Có việc đến hạn mà đang chờ giãn cách không: nếu có, đợi ngắn rồi thử lại ngay thay vì chờ nhịp quét 1 giây (giãn 1 giây mới đạt gần 1 tin/giây). */
export async function dueButGapBlocked(): Promise<boolean> {
  return (await one("SELECT 1 FROM comment_rule_actions WHERE status='queued' AND not_before <= now() LIMIT 1")) !== null;
}

/** Nhận và chạy một việc nếu có. Trả true khi đã nhận một việc. */
export async function processNextCommentAction(deps: CommentSenderDeps = defaultCommentSenderDeps): Promise<boolean> {
  const a = await claimAction();
  if (!a) return false;
  let o: ActionOutcome;
  try {
    o = await runAction(a, deps);
  } catch (e) {
    // Có thể Meta đã nhận tin nhắn riêng trước khi lỗi: không gửi lại, nhân viên kiểm
    logger.warn({ action: a.id, err: (e as Error).name }, 'luật bình luận lỗi');
    o = outcome('failed', 'lỗi không lường trước khi chạy luật, kiểm hội thoại', { private_status: 'unknown' });
    if (a.conversation_id !== null) await deps.inbox.flagCheck(a.conversation_id, 'luật bình luận lỗi giữa chừng, kiểm khách đã nhận tin nhắn riêng chưa').catch(() => undefined);
  }
  await finishAction(a, o, deps);
  logger.info({ action: a.id, page: a.page_id, rule: a.rule_id, auto: a.auto_inbox_id, status: o.status }, 'luật bình luận');
  return true;
}

export const STUCK_MINUTES = 10;
const STUCK_NOTE = 'worker dừng giữa lúc chạy luật bình luận, kiểm khách đã nhận tin nhắn riêng chưa';

/**
 * Thu hồi việc kẹt ở 'running'. Lúc khởi động (requeueUnsent): việc chưa ghi tin nhắn riêng nào thì chưa có gì tới Meta, xếp lại.
 * Còn lại (và mọi việc kẹt quá 10 phút khi đang chạy) không bao giờ gửi lại: tin đã gửi thì ghi 'sent', không rõ thì 'failed' +
 * không rõ, gắn cờ kiểm và đưa hội thoại vào "Chờ nhân viên". Trả số việc đã thu hồi.
 */
export async function reclaimStuckActions(requeueUnsent: boolean, deps: Pick<CommentSenderDeps, 'inbox'> = defaultCommentSenderDeps): Promise<number> {
  const age = requeueUnsent ? 0 : STUCK_MINUTES;
  const prKey = "'rule:pr:' || a.page_id || ':' || a.comment_id";
  let n = 0;
  if (requeueUnsent) {
    n += (await query(`UPDATE comment_rule_actions a SET status='queued' WHERE a.status='running' AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.idempotency_key = ${prKey}) RETURNING a.id`)).length;
  }
  const rows = await query<{ conversation_id: number | null; sent: boolean }>(
    `UPDATE comment_rule_actions a SET
       status = CASE WHEN m.send_status = 'sent' THEN 'sent' ELSE 'failed' END,
       private_status = CASE WHEN m.send_status = 'sent' THEN 'sent' ELSE 'unknown' END,
       error = $2, finished_at = now()
     FROM (SELECT x.id, (SELECT mm.send_status FROM messages mm WHERE mm.idempotency_key = 'rule:pr:' || x.page_id || ':' || x.comment_id) AS send_status
           FROM comment_rule_actions x WHERE x.status='running' AND x.started_at < now() - make_interval(mins => $1)) m
     WHERE a.id = m.id RETURNING a.conversation_id, (m.send_status = 'sent') AS sent`,
    [age, STUCK_NOTE],
  );
  for (const r of rows) {
    if (r.conversation_id === null) continue;
    await deps.inbox.flagCheck(Number(r.conversation_id), STUCK_NOTE);
    if (!r.sent) await deps.inbox.handoffToStaff(Number(r.conversation_id), `Luật bình luận: ${STUCK_NOTE}`);
  }
  return n + rows.length;
}

/** Bật vòng gửi: lúc khởi động thu hồi việc dở của lần trước, mỗi 5 phút thu hồi việc kẹt quá 10 phút. Hàm dừng chờ lượt đang gửi xong. */
export function startCommentRuleLoop(deps: CommentSenderDeps = defaultCommentSenderDeps): () => Promise<void> {
  const next = async (): Promise<boolean> => {
    if (await processNextCommentAction(deps)) return true;
    if (!(await dueButGapBlocked())) return false;
    await new Promise((r) => setTimeout(r, 250));
    return true;
  };
  return startJobLoop('comment-rules', next, {
    pollMs: POLL_MS,
    onStart: () => reclaimStuckActions(true, deps),
    periodic: () => reclaimStuckActions(false, deps),
    periodicMs: 5 * 60_000,
  });
}
