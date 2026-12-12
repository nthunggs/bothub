// Tin tự động của Meta trong hội thoại Messenger/Instagram: lời chào và câu trả lời soạn sẵn của quảng cáo nhắn tin, câu hỏi thường gặp
// và tin trả lời tự động của Page. Các tin này do Meta gửi thay Page, không phải nhân viên trả lời:
// - không làm hội thoại thành "nhân viên đã trả lời trên sàn", không tính là đã trả lời, không làm hết chưa đọc;
// - khung chat ghi rõ "Tin tự động của Meta" để nhân viên biết khách đã được báo gì.
// Meta không đánh dấu tin tự động, nên nhận diện theo mẫu câu của Meta và theo thời điểm (người không trả lời kịp trong 3 giây).
import { createHash } from 'node:crypto';
import { one, query } from '../db/index.js';
import { log } from '../server/logger.js';

/** Hàm chạy SQL: mặc định dùng pool chung; script sửa dữ liệu truyền kết nối trong giao dịch để xem trước rồi huỷ. */
export type Exec = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
const pooled: Exec = (text, params) => query(text, params) as never;

/** Khoảng cách tối đa (ms) giữa tin tự động và tin khách / dòng báo của Meta đi kèm nó. */
export const AUTO_WINDOW_MS = 3000;
/**
 * Tin của Page mà webhook không hề đẩy về (chỉ thấy khi đọc lại từ Meta): câu trả lời soạn sẵn của nút bấm có khi về sau tin khách 4 giây
 * (đo 06/12/2026), nên cho khoảng rộng hơn. Tin người gõ hay tin gửi từ Pancake luôn có webhook nên không rơi vào luật này.
 */
export const AUTO_UNPUSHED_WINDOW_MS = 10_000;
export const AUTO_FLAG = 'meta';
/** App hộp thư của chính Meta (Meta Business Suite): tin tự động của Page như trả lời nhanh, tin vắng mặt cũng mang mã app này. */
export const META_INBOX_APP_IDS: readonly string[] = ['263902037430900'];
/**
 * Tin của Page gửi qua công cụ bên ngoài (Sapo Chat, Pancake…): webhook ghi mã app của công cụ đó. Đây là nhân viên trả lời,
 * kể cả khi bấm câu soạn sẵn chỉ vài giây sau tin khách, không phải Meta tự gửi; nên không xét "tự động" theo thời điểm.
 */
/** Tin mang mã app là app hộp thư của chính Meta (không phải công cụ khác, không phải botHub). */
export const isInboxApp = (appId: unknown): boolean => typeof appId === 'string' && META_INBOX_APP_IDS.includes(appId);
/** Ghi chú hội thoại khi một tin của Page (về sau mới biết là tin tự động) bị tính nhầm là nhân viên trả lời. */
export const STAFF_REPLIED_NOTE = 'nhân viên đã trả lời trên sàn';
const AUTO_ONLY_NOTE = 'khách nhắn chưa ai trả lời (chỉ có tin tự động của Meta)';

/** Mẫu câu đã học: cùng một mẫu (bỏ tên khách) tự động ở ít nhất chừng này hội thoại khác của Trang trong LEARNED_WINDOW_DAYS ngày. */
export const LEARNED_MIN_CONVERSATIONS = 5;
export const LEARNED_WINDOW_DAYS = 30;
/** Tin đầu tiên của Page sau tin khách mở đầu một lượt hội thoại, về trong chừng này (ms): người không đọc và gõ kịp, nên là tin tự động. */
export const OPENING_GREETING_MS = 10_000;
/** Lượt hội thoại "mở đầu": trước tin khách không có tin nào của Page, nhân viên, bot trong chừng này giờ. */
export const OPENING_QUIET_HOURS = 12;
/** Câu ngắn hơn chừng này ký tự (sau chuẩn hoá) quá chung chung để làm mẫu. */
const MIN_PATTERN_CHARS = 12;
export const sentByOtherTool = (appId: unknown): boolean => typeof appId === 'string' && appId !== '' && !META_INBOX_APP_IDS.includes(appId);

const NOTICE = /đã trả lời tin nhắn chào mừng tự động của bạn/i;
const FOLLOW_UP = /^Xin chào .{1,80}! Bạn có thắc mắc nào cần trao đổi thêm với chúng tôi không\?$/;
const COMMENT_REPLY_NOTE = /^Bạn đang phản hồi bình luận của người dùng/;

/** Các dòng do chính Meta viết: báo khách đã trả lời lời chào tự động, câu hỏi thêm sau khi khách bấm nút, dòng báo "đang phản hồi bình luận" khi nhắn riêng. */
export const isMetaAutoText = (text: string): boolean => NOTICE.test(text) || FOLLOW_UP.test(text.trim()) || COMMENT_REPLY_NOTE.test(text.trim());

export interface AutoCandidate {
  id: string;
  at: string;
  fromPage: boolean;
  text: string;
  /** Tin do botHub gửi (bot hoặc nhân viên bấm gửi trong botHub): không bao giờ là tin tự động của Meta */
  own?: boolean;
  /** Webhook không đẩy tin này về (hộp thư chưa có dù tin đã đủ cũ): dấu hiệu tin do Meta tự gửi */
  unpushed?: boolean;
  /** Nội dung khớp mẫu câu tự động đã học của Trang (tin do app hộp thư Meta gửi) */
  learned?: boolean;
}

const words = (s: string): string[] => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);

/**
 * Dấu vân tay của mẫu câu: chữ thường, bỏ dấu câu và khoảng trắng thừa, bỏ các từ trùng tên khách của hội thoại.
 * Câu quá ngắn thì không làm mẫu (null).
 */
export function patternHash(text: string, customerName: string | null): string | null {
  const nameWords = new Set(words(customerName ?? '').filter((w) => w.length >= 2));
  const norm = words(text).filter((w) => !nameWords.has(w)).join(' ');
  return norm.length < MIN_PATTERN_CHARS ? null : createHash('sha1').update(norm).digest('hex');
}

/** Ghi nhận Trang của hội thoại này đã thấy mẫu câu tự động `text` (mỗi hội thoại tính một lần). Lỗi chỉ ghi nhật ký: học là phần phụ. */
let learnCalls = 0;
export async function learnPattern(conversationId: number, text: string, exec: Exec = pooled): Promise<void> {
  try {
    const c = (await exec<{ page_id: number; customer_name: string | null }>('SELECT page_id, customer_name FROM conversations WHERE id=$1', [conversationId]))[0];
    const hash = c ? patternHash(text, c.customer_name) : null;
    if (!c || !hash) return;
    await exec(
      `INSERT INTO meta_auto_patterns (page_id, pattern_hash, conversation_id, seen_at) VALUES ($1,$2,$3,now())
       ON CONFLICT (page_id, pattern_hash, conversation_id) DO UPDATE SET seen_at = now()`,
      [c.page_id, hash, conversationId],
    );
    // Dọn mẫu quá hạn thi thoảng (chỉ mục seen_at), không cần việc định kỳ riêng
    if (++learnCalls % 200 === 0) await exec(`DELETE FROM meta_auto_patterns WHERE seen_at < now() - interval '${LEARNED_WINDOW_DAYS + 1} days'`);
  } catch (e) {
    log.warn({ conv: conversationId, err: (e as Error).message.slice(0, 200) }, 'meta-auto-learn-error');
  }
}

/** Trong các dấu vân tay, những mẫu đã đủ ngưỡng ở hội thoại KHÁC của Trang. */
export async function learnedHashes(pageId: number, hashes: readonly string[], exceptConversationId: number): Promise<Set<string>> {
  if (!hashes.length) return new Set();
  const rows = await query<{ pattern_hash: string }>(
    `SELECT pattern_hash FROM meta_auto_patterns
     WHERE page_id=$1 AND pattern_hash = ANY($2::text[]) AND conversation_id <> $3 AND seen_at > now() - interval '${LEARNED_WINDOW_DAYS} days'
     GROUP BY pattern_hash HAVING count(*) >= ${LEARNED_MIN_CONVERSATIONS}`,
    [pageId, [...hashes], exceptConversationId],
  );
  return new Set(rows.map((r) => r.pattern_hash));
}

/**
 * Luật mồi: tin của Page là tin ĐẦU TIÊN sau tin khách mở đầu một lượt hội thoại (trước đó không có tin nào của Page, nhân viên, bot trong
 * OPENING_QUIET_HOURS giờ) và về không quá OPENING_GREETING_MS sau tin khách đó. Cho Trang mới học được lời chào của mình.
 */
export async function isOpeningGreeting(conversationId: number, messageRowId: number, at: string, exec: Exec = pooled): Promise<boolean> {
  const r = (await exec<{ hit: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM (
         SELECT min(c.at) AS oat FROM messages c
         WHERE c.conversation_id=$1 AND c.sender='customer' AND c.at <= $3::timestamptz
           AND c.at > COALESCE((SELECT max(p.at) FROM messages p WHERE p.conversation_id=$1 AND p.sender <> 'customer' AND p.id <> $2 AND p.at < $3::timestamptz AND p.send_status IS DISTINCT FROM 'failed'), '-infinity'::timestamptz)
       ) o
       WHERE o.oat IS NOT NULL AND $3::timestamptz - o.oat <= interval '${OPENING_GREETING_MS} milliseconds'
         AND NOT EXISTS (SELECT 1 FROM messages p WHERE p.conversation_id=$1 AND p.sender <> 'customer' AND p.id <> $2 AND p.at < $3::timestamptz
                           AND p.at >= o.oat - interval '${OPENING_QUIET_HOURS} hours' AND p.send_status IS DISTINCT FROM 'failed')
     ) AS hit`,
    [conversationId, messageRowId, at],
  ))[0];
  return r?.hit === true;
}

/**
 * Tin của Page từ app hộp thư Meta vừa về có phải tin tự động theo cái đã học: đúng mẫu câu đã học của Trang, hoặc luật mồi lời chào mở đầu.
 * Người gọi đã chắc đó là tin của Page, không phải tin botHub gửi.
 */
export async function isAutoByLearning(a: { pageId: number; conversationId: number; messageRowId: number; at: string; text: string; customerName: string | null }): Promise<boolean> {
  const hash = patternHash(a.text, a.customerName);
  if (hash && (await learnedHashes(a.pageId, [hash], a.conversationId)).has(hash)) return true;
  return isOpeningGreeting(a.conversationId, a.messageRowId, a.at);
}

/**
 * Tin nào trong danh sách là tin tự động: (1) đúng mẫu câu của Meta; (2) tin của Page trong 3 giây ngay sau một tin khách
 * (câu trả lời soạn sẵn của nút bấm, tin trả lời tự động), hoặc trong 10 giây nếu webhook không hề đẩy tin đó về;
 * (3) tin của Page cách một dòng mẫu của Meta không quá 3 giây (lời chào quảng cáo); (4) mẫu câu đã học của Trang (cờ learned).
 */
export function classifyAuto(list: readonly AutoCandidate[]): Set<string> {
  const ms = (s: string): number => new Date(s).getTime();
  const page = list.filter((m) => m.fromPage && !m.own);
  const patternAt = page.filter((m) => isMetaAutoText(m.text)).map((m) => ms(m.at));
  const customerAt = list.filter((m) => !m.fromPage).map((m) => ms(m.at));
  const out = new Set<string>();
  for (const m of page) {
    const t = ms(m.at);
    const after = m.unpushed ? AUTO_UNPUSHED_WINDOW_MS : AUTO_WINDOW_MS;
    if (m.learned || isMetaAutoText(m.text) || customerAt.some((c) => t >= c && t - c <= after) || patternAt.some((p) => Math.abs(t - p) <= AUTO_WINDOW_MS)) out.add(m.id);
  }
  return out;
}

const FLAG_JSON = JSON.stringify({ auto: AUTO_FLAG });
const WINDOW_SQL = `interval '${AUTO_WINDOW_MS} milliseconds'`;
/** Tin của Page không do botHub gửi, không gửi qua công cụ bên ngoài, và chưa gắn cờ tự động (bí danh x). */
const FOREIGN_PAGE_MSG = `x.sender = 'staff' AND x.staff_user_id IS NULL AND (x.meta->>'auto') IS NULL
  AND ((x.meta->>'app_id') IS NULL OR (x.meta->>'app_id') IN (${META_INBOX_APP_IDS.map((id) => `'${id}'`).join(', ')}))`;

/** Gắn cờ tự động cho một tin (theo id dòng). */
export async function flagAuto(messageRowId: number): Promise<void> {
  const rows = await query<{ conversation_id: number; sender: string; text: string; app_id: string | null }>(
    `UPDATE messages SET meta = COALESCE(meta, '{}'::jsonb) || $2::jsonb WHERE id=$1 RETURNING conversation_id, sender, text, meta->>'app_id' AS app_id`,
    [messageRowId, FLAG_JSON],
  );
  const r = rows?.[0];
  if (r && r.sender === 'staff' && isInboxApp(r.app_id) && r.text) await learnPattern(Number(r.conversation_id), r.text);
}

/** Tin của Page vừa về có phải tin tự động theo thời điểm: ngay sau một tin khách, hoặc sát một tin đã gắn cờ tự động. */
export async function isAutoByTiming(conversationId: number, messageRowId: number, at: string): Promise<boolean> {
  const r = await one<{ hit: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM messages o WHERE o.conversation_id=$1 AND o.id <> $2 AND (
         (o.sender = 'customer' AND o.at <= $3::timestamptz AND o.at >= $3::timestamptz - ${WINDOW_SQL})
         OR ((o.meta->>'auto') IS NOT NULL AND o.at BETWEEN $3::timestamptz - ${WINDOW_SQL} AND $3::timestamptz + ${WINDOW_SQL}))
     ) AS hit`,
    [conversationId, messageRowId, at],
  );
  return r?.hit === true;
}

/**
 * Gắn cờ cho tin của Page nằm sát một tin tự động đã biết (lời chào quảng cáo về trước dòng báo của Meta), rồi tính lại mốc hội thoại
 * theo tin không tự động. Trả số tin vừa gắn cờ.
 */
export async function flagNeighbours(conversationId: number): Promise<number> {
  const rows = await query<{ text: string; app_id: string | null }>(
    `UPDATE messages x SET meta = COALESCE(x.meta, '{}'::jsonb) || $2::jsonb
     WHERE x.conversation_id=$1 AND ${FOREIGN_PAGE_MSG} AND x.at > now() - interval '10 minutes'
       AND EXISTS (SELECT 1 FROM messages a WHERE a.conversation_id=$1 AND (a.meta->>'auto') IS NOT NULL AND a.at BETWEEN x.at - ${WINDOW_SQL} AND x.at + ${WINDOW_SQL})
     RETURNING x.text, x.meta->>'app_id' AS app_id`,
    [conversationId, FLAG_JSON],
  );
  for (const r of rows ?? []) if (isInboxApp(r.app_id) && r.text) await learnPattern(conversationId, r.text);
  if (rows?.length) {
    await recomputeMarks(conversationId);
    await reconcileLateAuto(conversationId);
  }
  return rows?.length ?? 0;
}

/** Mốc tin cuối và dòng xem trước của hội thoại lấy theo tin mới nhất không phải tin tự động (chưa có tin nào như vậy thì giữ nguyên). */
export async function recomputeMarks(conversationId: number, exec: Exec = pooled): Promise<void> {
  await exec(
    `UPDATE conversations c SET last_message_at = l.at, last_preview = l.preview
     FROM (SELECT at, left(COALESCE(NULLIF(text, ''), CASE WHEN meta->'shared_cards'->0->>'title' IS NOT NULL THEN CASE WHEN meta->'shared_cards'->0->>'kind' = 'generic' THEN 'Thẻ: ' ELSE 'Thẻ sản phẩm: ' END || (meta->'shared_cards'->0->>'title') WHEN attachments IS NOT NULL THEN '[' || COALESCE(attachments->0->>'type', 'tệp') || ']' ELSE '' END), 140) AS preview
           FROM messages WHERE conversation_id=$1 AND (meta->>'auto') IS NULL AND (send_status IS NULL OR send_status <> 'failed')
           ORDER BY at DESC, id DESC LIMIT 1) l
     WHERE c.id=$1 AND (c.last_message_at IS DISTINCT FROM l.at OR c.last_preview IS DISTINCT FROM l.preview)`,
    [conversationId],
  );
}

/**
 * Tin của Page được gắn cờ tự động MUỘN (đã lưu như tin nhân viên và làm hội thoại thành "nhân viên đã trả lời trên sàn"): tính lại trạng thái.
 * Chỉ khi hội thoại còn đúng trạng thái do tin đó gây ra (nhân viên chưa ai nhận, ghi chú "đã trả lời trên sàn") và sau tin khách cuối cùng
 * không có câu trả lời thật nào của nhân viên hay bot: khách đang chờ, giờ chờ tính từ tin khách đó (chưa đọc tính theo tin nên tự đúng lại).
 * `alerted` = true đánh dấu đã báo, để hội thoại cũ không bắn lại cảnh báo Lark hàng loạt; tin vừa về thì để báo như thường.
 * Trả true khi đã đổi.
 */
export async function reconcileLateAuto(conversationId: number, opts: { alerted?: boolean } = {}, exec: Exec = pooled): Promise<boolean> {
  const rows = await exec(
    `UPDATE conversations c SET waiting_since = lc.at, alerted_at = CASE WHEN $2::boolean THEN now() ELSE NULL END,
       handoff_note = '${AUTO_ONLY_NOTE}', updated_at = now()
     FROM (SELECT max(at) AS at FROM messages WHERE conversation_id=$1 AND sender='customer') lc
     WHERE c.id=$1 AND lc.at IS NOT NULL AND c.status='staff' AND c.assignee_user_id IS NULL AND c.handoff_note = '${STAFF_REPLIED_NOTE}'
       AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.sender IN ('staff','bot') AND (m.meta->>'auto') IS NULL
                         AND m.send_status IS DISTINCT FROM 'failed' AND m.at >= lc.at)
     RETURNING c.id`,
    [conversationId, opts.alerted === true],
  );
  return rows.length > 0;
}

/**
 * Khách vừa nhắn mà hội thoại đang "nhân viên đã trả lời trên sàn" chỉ vì tin tự động của Meta (chưa ai nhận, 7 ngày qua không có
 * tin thật nào của nhân viên hay bot): trả hội thoại về bot để tin khách đi đường thường (bot trả lời, hoặc vào Chờ nhân viên khi bot tắt).
 */
export async function releaseAutoTakeover(conversationId: number): Promise<boolean> {
  await flagNeighbours(conversationId);
  const rows = await query(
    `UPDATE conversations c SET status='bot', handoff_note=NULL, waiting_since=NULL, alerted_at=NULL, updated_at=now()
     WHERE c.id=$1 AND c.status='staff' AND c.assignee_user_id IS NULL AND c.handoff_note IN ('${STAFF_REPLIED_NOTE}', '${AUTO_ONLY_NOTE}')
       AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.sender IN ('staff','bot') AND (m.meta->>'auto') IS NULL AND m.at > now() - interval '7 days')
     RETURNING c.id`,
    [conversationId],
  );
  return rows.length > 0;
}

/** Hội thoại có đáng đọc lại từ Meta sau tin khách này không: khách bấm quảng cáo trong 24 giờ qua, hoặc hội thoại mới (dưới 6 tin). */
export async function autoSyncWanted(conversationId: number): Promise<boolean> {
  const r = await one<{ hit: boolean }>(
    `SELECT (EXISTS (SELECT 1 FROM conversation_ad_touches t WHERE t.conversation_id=$1 AND t.at > now() - interval '24 hours')
             OR (SELECT count(*) FROM messages m WHERE m.conversation_id=$1) < 6) AS hit`,
    [conversationId],
  );
  return r?.hit === true;
}

export interface SyncedMessage { externalId: string; text: string; at: string; attachments: unknown[] }

/**
 * Ghi một tin tự động đọc lại từ Meta (webhook không đẩy tin này). Không đụng mốc hội thoại, không tính chưa đọc.
 * Bỏ qua khi tin đã có, khi là tin botHub đang gửi dở (cùng nội dung, chưa có mã) hoặc là một phần của lần gửi nhiều phần.
 */
export async function insertAutoMessage(conversationId: number, m: SyncedMessage): Promise<boolean> {
  const rows = await query(
    `INSERT INTO messages (conversation_id, external_id, sender, text, attachments, meta, at, send_status)
     SELECT $1, $2, 'staff', $3, $4::jsonb, $5::jsonb, $6, 'sent'
     WHERE NOT EXISTS (SELECT 1 FROM outgoing_message_ids WHERE external_id=$2)
       AND NOT EXISTS (SELECT 1 FROM messages o WHERE o.conversation_id=$1 AND o.external_id IS NULL AND o.sender IN ('bot','staff') AND o.text=$3 AND o.at > now() - interval '30 minutes')
     ON CONFLICT (conversation_id, external_id) WHERE external_id IS NOT NULL DO NOTHING RETURNING id`,
    [conversationId, m.externalId, m.text, m.attachments.length ? JSON.stringify(m.attachments) : null, JSON.stringify({ auto: AUTO_FLAG, synced: true }), m.at],
  );
  if (rows.length > 0) await learnPattern(conversationId, m.text);
  return rows.length > 0;
}

export const metaAutoRepo = { flagAuto, isAutoByTiming, isAutoByLearning, flagNeighbours, recomputeMarks, releaseAutoTakeover, autoSyncWanted, insertAutoMessage };
