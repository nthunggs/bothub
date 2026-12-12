// Kéo câu trả lời Threads về hộp thư bằng thăm dò định kỳ (webhook Threads chỉ chạy khi app đã qua xét duyệt).
// Mỗi gian Threads là một tài khoản. Mỗi vòng đọc các bài của tài khoản đăng trong THREADS_WINDOW_DAYS ngày, mọi câu trả lời dưới từng bài,
// và các lần người khác nhắc tên tài khoản. Hội thoại bình luận:
//  - 'c:<mã>': mỗi câu trả lời gốc của khách dưới bài (cấp cao nhất không phải của chính tài khoản) cùng mọi câu trả lời con của nó;
//  - 'n:<mã>': mỗi lần nhắc tên.
// Câu trả lời của chính tài khoản (nhân viên trả trên Threads, công cụ khác trả) vào hộp thư như tin nhân viên.
// botHub không bao giờ tự trả lời Threads: hội thoại có câu khách mới thì về "Chờ nhân viên", không qua bot.
// Lần nhập đầu: về như lịch sử (không tính chưa đọc, không nhắc Lark).
import { db, query, one } from '../db/index.js';
import { listConversation, listMentions, listMyThreads, ThreadsError, type ThreadsDeps, type ThreadsReply } from '../channels/threads/api.js';
import { freshThreadsToken, patchThreadsInfo, threadsLogin } from '../channels/threads/logins.js';
import { inboxRepo } from './repo.js';
import type { InboundMessage } from './types.js';

export const THREADS_WINDOW_DAYS = 7;
/** Một gian được hỏi Threads lại sau chừng này (tiêu chí: câu trả lời mới hiện trong botHub chậm nhất 15 phút) */
export const THREADS_SYNC_EVERY_MS = 10 * 60_000;
/** Bấm "Đồng bộ ngay" liên tục: một gian chỉ gọi Threads lại sau chừng này */
export const THREADS_MANUAL_GAP_MS = 60_000;
/** Không gian khoá advisory của Postgres cho đồng bộ Threads (khoá thứ hai là id gian) */
const SYNC_LOCK_NS = 1_735_550_327;

export type ThreadsSyncStatus = 'ok' | 'no_token' | 'no_permission' | 'error';

export interface ThreadsSyncResult {
  pageId: number;
  status: ThreadsSyncStatus;
  /** Số câu trả lời và nhắc tên đã đọc */
  fetched: number;
  /** Câu mới của khách (ngoài lần nhập đầu) */
  fresh: number;
  /** Nhắc tên không đọc được vì thiếu quyền (không chặn phần còn lại) */
  mentionsSkipped: boolean;
}

interface Target {
  id: number;
  account: string;
}

/** Một câu trong hộp thư: thuộc hội thoại nào, của ai. */
export interface PlacedReply {
  reply: ThreadsReply;
  conversationId: string;
  /** Câu gốc của hội thoại (câu khách cấp cao nhất) */
  rootId: string;
  rootAuthor: string | null;
  postId: string | null;
}

/**
 * Xếp các câu trả lời dưới một bài vào hội thoại. Hội thoại = câu trả lời cao nhất trong chuỗi không phải của chính tài khoản
 * (bài dài có thể được đăng thành chuỗi câu trả lời của chính mình; khách trả lời dưới câu đó vẫn thành hội thoại riêng).
 * Câu của chính tài khoản không có câu khách nào phía trên thì bỏ (đó là phần nối của bài).
 */
export function placeReplies(postId: string, replies: ThreadsReply[]): PlacedReply[] {
  const byId = new Map(replies.map((r) => [r.id, r]));
  const out: PlacedReply[] = [];
  for (const r of replies) {
    let root: ThreadsReply | null = r.ownedByMe ? null : r;
    let cur: ThreadsReply = r;
    const seen = new Set<string>([r.id]);
    while (cur.repliedTo && cur.repliedTo !== postId) {
      const parent = byId.get(cur.repliedTo);
      if (!parent || seen.has(parent.id)) break;
      seen.add(parent.id);
      if (!parent.ownedByMe) root = parent;
      cur = parent;
    }
    if (!root) continue;
    out.push({ reply: r, conversationId: `c:${root.id}`, rootId: root.id, rootAuthor: root.username, postId });
  }
  return out;
}

const textOf = (r: ThreadsReply): string => r.text || (r.mediaType && r.mediaType !== 'TEXT_POST' ? '[Ảnh hoặc video trên Threads]' : '');

async function withPageLock<T>(pageId: number, fn: () => Promise<T>): Promise<T | null> {
  const client = await db().connect();
  let locked = false;
  try {
    const r = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1::int, $2::int) AS ok', [SYNC_LOCK_NS, pageId]);
    locked = r.rows[0]?.ok === true;
    return locked ? await fn() : null;
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1::int, $2::int)', [SYNC_LOCK_NS, pageId]).catch(() => undefined);
    client.release();
  }
}

interface ConvTally {
  convId: number;
  customerNew: boolean;
  staffNew: boolean;
  lastSender: 'customer' | 'staff';
  lastAt: number;
  rootMessage: { externalId: string; hidden: boolean } | null;
  mention: boolean;
}

/** Ghi một câu vào hội thoại; cộng dồn vào bảng tóm tắt theo hội thoại. */
async function store(page: Target, p: PlacedReply, initial: boolean, mention: boolean, permalink: string | null, tally: Map<string, ConvTally>): Promise<void> {
  const r = p.reply;
  const sender = r.ownedByMe ? 'staff' : 'customer';
  const text = textOf(r);
  if (!text) return;
  const m: InboundMessage = {
    channel: 'threads', account: page.account, platform: 'threads', source: 'comment', conversationId: p.conversationId,
    messageId: r.id, sender, text, attachments: [],
    customerId: p.rootAuthor, customerName: p.rootAuthor ? `@${p.rootAuthor}` : null,
    at: r.timestamp, dedupeKey: `threads:${page.id}:${r.id}`, history: initial,
    meta: { ...(p.postId ? { post_id: p.postId } : {}), ...(mention ? { threads_mention: true } : {}), ...(permalink ? { threads_url: permalink } : {}) },
  };
  const got = await inboxRepo.ingest(page.id, m);
  const at = Date.parse(r.timestamp);
  const t = tally.get(p.conversationId) ?? { convId: got.conv.id, customerNew: false, staffNew: false, lastSender: sender, lastAt: -Infinity, rootMessage: null, mention };
  if (got.inserted) {
    if (sender === 'customer') t.customerNew = true;
    else t.staffNew = true;
  }
  if (at >= t.lastAt) {
    t.lastAt = at;
    t.lastSender = sender;
  }
  if (r.id === p.rootId && !mention) t.rootMessage = { externalId: r.id, hidden: r.hidden };
  tally.set(p.conversationId, t);
}

/** Trạng thái hội thoại sau khi ghi; đồng bộ dấu "đã ẩn" của câu gốc với Threads. */
async function settle(t: ConvTally, initial: boolean): Promise<void> {
  if (t.rootMessage) {
    const msg = await one<{ id: number }>("SELECT id FROM messages WHERE conversation_id=$1 AND external_id=$2 AND sender='customer'", [t.convId, t.rootMessage.externalId]);
    if (msg) {
      if (t.rootMessage.hidden) {
        await query(
          "INSERT INTO comment_hides (message_id, page_id, comment_id, reason, unhide_at) SELECT $1, page_id, $2, 'manual', NULL FROM conversations WHERE id=$3 ON CONFLICT (message_id) DO NOTHING",
          [msg.id, t.rootMessage.externalId, t.convId],
        );
      } else await query('DELETE FROM comment_hides WHERE message_id=$1', [msg.id]);
    }
  }
  const answered = t.lastSender === 'staff';
  if (initial) {
    // Nhập lần đầu: câu cuối là của mình thì đóng; còn câu khách chưa trả lời thì "Chờ nhân viên" nhưng không nhắc Lark
    await query(
      `UPDATE conversations SET status = CASE WHEN $2 THEN 'closed' ELSE 'staff' END, closed_from = CASE WHEN $2 THEN 'staff' END,
         waiting_since = CASE WHEN $2 THEN NULL ELSE now() END, alerted_at = CASE WHEN $2 THEN NULL ELSE now() END,
         handoff_note = CASE WHEN $2 THEN NULL ELSE 'Threads chưa trả lời' END, updated_at = now()
       WHERE id=$1 AND status='bot' AND assignee_user_id IS NULL`,
      [t.convId, answered],
    );
    return;
  }
  const conv = await one<{ status: string }>('SELECT status FROM conversations WHERE id=$1', [t.convId]);
  if (!conv) return;
  if (t.customerNew && !answered) {
    if (conv.status === 'closed') await inboxRepo.reopenByCustomer(t.convId, true);
    else if (conv.status === 'bot' || conv.status === 'draft') await inboxRepo.setStatus(t.convId, 'staff', { handoffNote: t.mention ? 'Có người nhắc tên trên Threads' : 'Trả lời Threads mới' });
    else await inboxRepo.startWaiting(t.convId);
  } else if (answered && (t.staffNew || t.customerNew)) {
    // Đã có người trả lời thẳng trên Threads (hoặc công cụ khác): hội thoại chưa ai nhận thì coi như xong
    await query("UPDATE conversations SET status='closed', closed_from='staff', waiting_since=NULL, alerted_at=NULL, updated_at=now() WHERE id=$1 AND status IN ('bot','staff','draft') AND assignee_user_id IS NULL", [t.convId]);
  }
}

/** Đồng bộ một gian. Lỗi quyền hay mạng ghi vào info của tài khoản, không ném. Gian đang được tiến trình khác đồng bộ thì null. */
export function syncThreadsPage(page: Target, deps: ThreadsDeps = {}, now = Date.now()): Promise<ThreadsSyncResult | null> {
  return withPageLock(page.id, () => syncLocked(page, deps, now));
}

async function syncLocked(page: Target, deps: ThreadsDeps, now: number): Promise<ThreadsSyncResult> {
  const base = { pageId: page.id, fetched: 0, fresh: 0, mentionsSkipped: false };
  const login = await threadsLogin(page.account);
  if (!login) return { ...base, status: 'no_token' };
  const token = await freshThreadsToken(login, now, deps);
  const initial = !login.info.initial_done_at;
  const since = Math.floor((now - THREADS_WINDOW_DAYS * 86_400_000) / 1000);
  try {
    const tally = new Map<string, ConvTally>();
    let fetched = 0;
    const posts = await listMyThreads(token, since, deps);
    for (const post of posts) {
      const replies = await listConversation(token, post.id, deps);
      fetched += replies.length;
      // Cũ trước, mới sau: mốc "tin cuối" đúng thứ tự
      const placed = placeReplies(post.id, replies).sort((a, b) => Date.parse(a.reply.timestamp) - Date.parse(b.reply.timestamp));
      for (const p of placed) await store(page, p, initial, false, p.reply.id === p.rootId ? p.reply.permalink ?? post.permalink : null, tally);
    }
    let mentionsSkipped = false;
    try {
      const mentions = await listMentions(token, since, deps);
      fetched += mentions.length;
      for (const n of [...mentions].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))) {
        if (n.ownedByMe) continue;
        await store(page, { reply: n, conversationId: `n:${n.id}`, rootId: n.id, rootAuthor: n.username, postId: n.rootPost }, initial, true, n.permalink, tally);
      }
    } catch (e) {
      // Thiếu quyền nhắc tên: phần trả lời dưới bài vẫn chạy
      if (!(e instanceof ThreadsError && e.code === 'permission')) throw e;
      mentionsSkipped = true;
    }
    let fresh = 0;
    for (const t of tally.values()) {
      await settle(t, initial);
      if (!initial && t.customerNew) fresh++;
    }
    await patchThreadsInfo(page.account, { synced_at: new Date(now).toISOString(), sync_error: mentionsSkipped ? 'Chưa đọc được nhắc tên: tài khoản chưa cấp quyền threads_manage_mentions' : null, ...(initial ? { initial_done_at: new Date(now).toISOString() } : {}) });
    await query("UPDATE pages SET last_event_at=now(), connect_status='connected' WHERE id=$1 AND ($2 OR connect_status IS DISTINCT FROM 'connected')", [page.id, fresh > 0]);
    return { ...base, status: 'ok', fetched, fresh, mentionsSkipped };
  } catch (e) {
    if (!(e instanceof ThreadsError)) throw e;
    const status: ThreadsSyncStatus = e.code === 'auth' || e.code === 'permission' ? 'no_permission' : 'error';
    await patchThreadsInfo(page.account, { synced_at: new Date(now).toISOString(), sync_error: e.message }).catch(() => undefined);
    if (e.code === 'auth') await query("UPDATE pages SET connect_status='disconnected' WHERE id=$1", [page.id]).catch(() => undefined);
    return { ...base, status };
  }
}

/** Gian đang đồng bộ trong tiến trình này: gọi chồng thì bỏ qua gian đó. */
const running = new Set<number>();

/** Đồng bộ các gian Threads quá `minGapMs` chưa hỏi. `pageIds` trống = mọi gian. Lỗi một gian không chặn gian khác. */
export async function syncThreadsPages(opts: { pageIds?: number[]; minGapMs: number; deps?: ThreadsDeps; onError?: (pageId: number, e: unknown) => void }): Promise<ThreadsSyncResult[]> {
  const targets = await query<{ id: number; account: string }>(
    `SELECT p.id, p.external_id AS account FROM pages p
     LEFT JOIN channel_credentials cc ON cc.kind='threads' AND cc.account_id = p.external_id AND cc.meta_app_id IS NULL
     WHERE p.channel_kind='threads' AND p.external_id IS NOT NULL
       AND ($1::bigint[] IS NULL OR p.id = ANY($1::bigint[]))
       AND (cc.info->>'synced_at' IS NULL OR (cc.info->>'synced_at')::timestamptz < now() - make_interval(secs => $2::double precision))
     ORDER BY p.id`,
    [opts.pageIds ?? null, opts.minGapMs / 1000],
  );
  const out: ThreadsSyncResult[] = [];
  for (const t of targets) {
    const id = Number(t.id);
    if (running.has(id)) continue;
    running.add(id);
    try {
      const r = await syncThreadsPage({ id, account: t.account }, opts.deps);
      if (r) out.push(r);
    } catch (e) {
      opts.onError?.(id, e);
      out.push({ pageId: id, status: 'error', fetched: 0, fresh: 0, mentionsSkipped: false });
    } finally {
      running.delete(id);
    }
  }
  return out;
}
