// Gửi từng khách của đợt gửi hàng loạt (bảng broadcast_recipients) qua đúng đường gửi của hộp thư (Meta, cầu nối sàn), nên tin hiện trong hội thoại.
// - Giãn theo gian: chỉ nhận khách của gian chưa gửi tin nào trong BROADCAST_GAP_SECONDS gần nhất (một câu SQL).
// - Kiểm lại khung nền tảng ngay lúc gửi (đợt dài có khách vừa quá khung thì bỏ qua kèm lý do).
// - Nút tạm dừng khẩn đang bật thì không gửi, khách vẫn chờ; gian tắt thì giữ khách
//   của gian đó trong hàng chờ; bấm Dừng thì khách còn chờ thành 'cancelled'.
// - Tin hàng loạt không đẩy hội thoại lên đầu danh sách, không đổi dòng xem trước (markOutgoing quiet); Messenger gửi loại UPDATE.
// - Không bao giờ gửi lại mù quáng: dòng kẹt 'sending' thành 'unknown' kèm cờ kiểm.
// - Mỗi khách một khoá idempotency (bc:<đợt>:<dòng>): bấm đúp, worker khởi động lại cũng không gửi hai lần cho một khách.
import { one, query } from '../db/index.js';
import type { ReplyResult } from '../channels/bridge/client.js';
import { BROADCAST_GAP_SECONDS, broadcastEligibility, finishIfDone, recipientFile, type UploadRow } from '../inbox/broadcast.js';
import { inboxRepo } from '../inbox/repo.js';
import { sendErrorNote, sendToChannel, type SendRequest } from '../inbox/send.js';
import type { OutgoingFile } from '../inbox/attachments.js';
import { applySignature } from '../server/pk-settings/registry.js';
import { startJobLoop } from './job-loop.js';
import { logger } from './log.js';
import { loadSettings, type WorkerSettings } from './repo.js';

export const MAX_ATTEMPTS = 3;
const POLL_MS = 1_000;

export interface BroadcastSenderDeps {
  send: (r: SendRequest) => Promise<ReplyResult>;
  inbox: Pick<typeof inboxRepo, 'insertOutgoing' | 'markOutgoing' | 'outgoingByKey' | 'flagCheck' | 'setMessageKind'>;
  loadSettings: () => Promise<Pick<WorkerSettings, 'global_kill'>>;
  now: () => Date;
}

export const defaultBroadcastDeps: BroadcastSenderDeps = { send: sendToChannel, inbox: inboxRepo, loadSettings, now: () => new Date() };

interface Claimed {
  id: number;
  broadcast_id: number;
  page_id: number;
  conversation_id: number;
  attempts: number;
  text: string;
  created_by: number | null;
  conv_external_id: string;
  source: string;
  last_customer_at: string | null;
  platform: string;
  channel_kind: string;
  account: string | null;
  signature: unknown;
  img_id: string | null;
  img_kind: 'image' | null;
  img_name: string | null;
  img_mime: string | null;
  img_size: number | null;
  img_sha: string | null;
  img_path: string | null;
}

async function claimRecipient(): Promise<Claimed | null> {
  const r = await one<Claimed>(
    `WITH r AS (
       UPDATE broadcast_recipients SET status='sending', started_at=now(), attempts=attempts+1
       WHERE id = (
         SELECT q.id FROM broadcast_recipients q JOIN broadcasts b ON b.id = q.broadcast_id JOIN pages pg ON pg.id = q.page_id
         WHERE q.status='queued' AND b.status='running' AND q.not_before <= now()
           AND pg.enabled
           AND NOT EXISTS (SELECT 1 FROM broadcast_recipients x WHERE x.page_id = q.page_id AND x.id <> q.id AND x.started_at > now() - make_interval(secs => $1))
         ORDER BY q.not_before, q.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED)
       RETURNING *)
     SELECT r.id, r.broadcast_id, r.page_id, r.conversation_id, r.attempts, b.text, b.created_by,
            c.external_id AS conv_external_id, c.source, c.last_customer_at::text AS last_customer_at,
            p.platform, p.channel_kind, p.external_id AS account,
            (SELECT value FROM page_settings s WHERE s.page_id = r.page_id AND s.key = 'signature') AS signature,
            u.id AS img_id, u.kind AS img_kind, u.file_name AS img_name, u.mime AS img_mime, u.size_bytes AS img_size, u.sha256 AS img_sha, u.storage_path AS img_path
     FROM r JOIN broadcasts b ON b.id = r.broadcast_id JOIN conversations c ON c.id = r.conversation_id JOIN pages p ON p.id = r.page_id
     LEFT JOIN broadcast_uploads u ON u.id = b.image_id`,
    [BROADCAST_GAP_SECONDS],
  );
  return r ? { ...r, id: Number(r.id), broadcast_id: Number(r.broadcast_id), page_id: Number(r.page_id), conversation_id: Number(r.conversation_id), created_by: r.created_by === null ? null : Number(r.created_by) } : null;
}

type Final = { status: 'sent' | 'failed' | 'unknown' | 'skipped' | 'retry'; reason: string | null; messageId?: number | null };

/** Gửi một khách đã nhận. Không ghi trạng thái cuối (finish làm). */
export async function sendRecipient(r: Claimed, deps: BroadcastSenderDeps): Promise<Final> {
  const image: UploadRow | null = r.img_id
    ? { id: r.img_id, kind: 'image', file_name: r.img_name ?? 'anh', mime: r.img_mime ?? 'image/jpeg', size_bytes: Number(r.img_size ?? 0), sha256: r.img_sha ?? '', storage_path: r.img_path ?? '' }
    : null;
  const text = applySignature(r.text, r.signature);
  const e = broadcastEligibility(
    { platform: r.platform, channel_kind: r.channel_kind, external_id: r.conv_external_id, source: r.source, last_customer_at: r.last_customer_at },
    deps.now(), { withImage: image !== null, textLength: text.length },
  );
  if (!e.ok) return { status: 'skipped', reason: `lúc gửi: ${e.reason}` };
  if (!r.account) return { status: 'skipped', reason: 'gian không còn tài khoản kênh' };

  const idem = `bc:${r.broadcast_id}:${r.id}`;
  const prior = await deps.inbox.outgoingByKey(idem);
  if (prior?.send_status === 'sent') return { status: 'sent', reason: null, messageId: prior.id };
  if (prior?.send_status === 'unknown' || prior?.send_status === 'sending') {
    await deps.inbox.flagCheck(r.conversation_id, sendErrorNote('outcome_unknown'));
    return { status: 'unknown', reason: sendErrorNote('outcome_unknown'), messageId: prior.id };
  }

  // Lần trước lỗi tạm (dòng 'failed' cùng khoá): dùng lại đúng dòng, khoá và tệp đã ghi. Cầu nối sàn nhận lại cùng khoá thì không gửi trùng.
  let msgId: number | null = prior?.id ?? null;
  let files: OutgoingFile[];
  if (msgId !== null) {
    files = (await query<{ id: string; kind: 'image' | 'file'; file_name: string; mime: string; size_bytes: number; sha256: string; storage_path: string }>(
      'SELECT id, kind, file_name, mime, size_bytes, sha256, storage_path FROM outgoing_attachments WHERE message_id=$1 ORDER BY position', [msgId],
    )).map((f) => ({ id: f.id, kind: f.kind, name: f.file_name, mime: f.mime, size: Number(f.size_bytes), sha256: f.sha256, path: f.storage_path }));
  } else {
    files = image ? [recipientFile(image)] : [];
    msgId = await deps.inbox.insertOutgoing(r.conversation_id, 'staff', text, idem, r.created_by, files);
    if (msgId === null) return { status: 'unknown', reason: 'đã có tin cùng khoá, kiểm hội thoại' };
    await deps.inbox.setMessageKind(msgId, 'broadcast');
  }
  const last = await one<{ external_id: string | null }>("SELECT external_id FROM messages WHERE conversation_id=$1 AND sender='customer' ORDER BY at DESC LIMIT 1", [r.conversation_id]);
  const res = await deps.send({
    channel: r.channel_kind, platform: r.platform, account: r.account, conversationExternalId: r.conv_external_id, replyToMessageId: last?.external_id ?? null,
    text, idempotencyKey: idem, sentBy: 'staff', attachments: files, messagingType: 'UPDATE',
  });
  if (res.ok) {
    await deps.inbox.markOutgoing(msgId, 'sent', res.messageId, null, res.extraIds ?? [], true);
    return { status: 'sent', reason: null, messageId: msgId };
  }
  await deps.inbox.markOutgoing(msgId, res.unknownOutcome ? 'unknown' : 'failed', null, res.error, [], true);
  if (res.unknownOutcome) {
    await deps.inbox.flagCheck(r.conversation_id, sendErrorNote(res.error));
    return { status: 'unknown', reason: sendErrorNote(res.error), messageId: msgId };
  }
  if (res.retryable && r.attempts < MAX_ATTEMPTS) return { status: 'retry', reason: `lỗi tạm: ${sendErrorNote(res.error)}`, messageId: msgId };
  return { status: 'failed', reason: sendErrorNote(res.error), messageId: msgId };
}

async function finish(r: Claimed, f: Final): Promise<void> {
  const reason = f.reason ? f.reason.slice(0, 300) : null;
  if (f.status === 'retry') {
    await query("UPDATE broadcast_recipients SET status='queued', reason=$2, message_id=COALESCE($3, message_id), not_before = now() + make_interval(mins => $4) WHERE id=$1", [r.id, reason, f.messageId ?? null, r.attempts]);
    return;
  }
  await query('UPDATE broadcast_recipients SET status=$2, reason=$3, message_id=COALESCE($4, message_id), finished_at=now() WHERE id=$1', [r.id, f.status, reason, f.messageId ?? null]);
  await finishIfDone(r.broadcast_id);
}

/** Gửi một khách nếu đến lượt. Trả true khi đã nhận một khách. */
export async function processNextBroadcast(deps: BroadcastSenderDeps = defaultBroadcastDeps): Promise<boolean> {
  // Nút tạm dừng khẩn: giữ nguyên hàng chờ, gửi tiếp khi tắt nút
  const settings = await deps.loadSettings();
  if (settings.global_kill) return false;
  const r = await claimRecipient();
  if (!r) return false;
  let f: Final;
  try {
    f = await sendRecipient(r, deps);
  } catch (e) {
    logger.warn({ recipient: r.id, err: (e as Error).name }, 'gửi hàng loạt lỗi');
    f = { status: 'unknown', reason: 'lỗi không lường trước khi gửi, kiểm hội thoại' };
    await deps.inbox.flagCheck(r.conversation_id, 'gửi hàng loạt lỗi giữa chừng, kiểm khách đã nhận tin chưa').catch(() => undefined);
  }
  await finish(r, f);
  return true;
}

export const STUCK_MINUTES = 10;
const STUCK_NOTE = 'worker dừng giữa lúc gửi hàng loạt, kiểm khách đã nhận tin chưa';

/**
 * Thu hồi khách kẹt ở 'sending'. Lúc khởi động (requeueUnsent): chưa ghi tin nào thì chưa có gì tới kênh, xếp lại.
 * Còn lại (và mọi dòng kẹt quá 10 phút khi đang chạy) thành 'unknown' kèm cờ kiểm trên hội thoại, không gửi lại.
 * Đợt đang chạy mà hết khách chờ thì đánh dấu xong. Trả số khách đã thu hồi.
 */
export async function reclaimStuckRecipients(requeueUnsent: boolean, deps: Pick<BroadcastSenderDeps, 'inbox'> = defaultBroadcastDeps): Promise<number> {
  let n = 0;
  if (requeueUnsent) {
    n += (await query(
      `UPDATE broadcast_recipients r SET status='queued' WHERE r.status='sending'
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.idempotency_key = 'bc:' || r.broadcast_id || ':' || r.id) RETURNING r.id`,
    )).length;
  }
  const rows = await query<{ conversation_id: number }>(
    `UPDATE broadcast_recipients SET status='unknown', reason=$2, finished_at=now()
     WHERE status='sending' AND started_at < now() - make_interval(mins => $1) RETURNING conversation_id`,
    [requeueUnsent ? 0 : STUCK_MINUTES, STUCK_NOTE],
  );
  for (const r of rows) await deps.inbox.flagCheck(Number(r.conversation_id), STUCK_NOTE);
  await query(
    `UPDATE broadcasts b SET status='done', finished_at=now() WHERE b.status='running'
       AND NOT EXISTS (SELECT 1 FROM broadcast_recipients r WHERE r.broadcast_id = b.id AND r.status IN ('queued','sending'))`,
  );
  return n + rows.length;
}

/** Bật vòng gửi: lúc khởi động thu hồi khách dở của lần trước, mỗi 5 phút thu hồi dòng kẹt quá 10 phút. Hàm dừng chờ lần gửi đang dở xong. */
export function startBroadcastLoop(deps: BroadcastSenderDeps = defaultBroadcastDeps): () => Promise<void> {
  return startJobLoop('broadcasts', () => processNextBroadcast(deps), {
    pollMs: POLL_MS,
    onStart: () => reclaimStuckRecipients(true, deps),
    periodic: () => reclaimStuckRecipients(false, deps),
    periodicMs: 5 * 60_000,
  });
}
