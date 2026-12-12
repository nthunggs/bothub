// Câu SQL nạp dữ liệu cho thống kê. Mọi câu lọc theo danh sách gian đã qua kiểm quyền; chỉ dùng chỉ mục có sẵn (messages.at, messages.conversation_id).
import { getSetting, one, query } from '../../db/index.js';
import { META_INBOX_APP_IDS } from '../../inbox/meta-auto.js';
import { dueSoonSql } from '../../inbox/reply-window.js';
import { AUTO_MESSAGE_TYPES, AUTO_REPLY_MS, type ClosedOrder, type Inputs, type LabelEvent, type LabelMeta, lastHumanStaff, markAuto, type Msg, type NewConv, type PhoneHit } from './metrics.js';
import { parseWorkHours, previousRange, type Range, type WorkHours } from './time.js';

/** Khoá khách: gian + mã khách trên nền tảng; không có mã thì dùng chính hội thoại. */
const KEY_SQL = "c.page_id::text || ':' || COALESCE(c.customer_external_id, 'c' || c.id::text)";
/** Tên thẻ hệ thống (máy gắn, không tính vào thống kê thẻ) ở dạng name_key. */
export const SYSTEM_LABEL_KEYS = ['nháp bot', 'cần kiểm'];

const at = (col: string): string => `(extract(epoch from ${col}) * 1000)::bigint`;

/** Tin có cờ tự động của Meta do hộp thư gắn. `m` là bí danh bảng messages; chỉ ghép hằng của code. */
const FLAGGED_SQL = "((m.meta->>'auto') IS NOT NULL)";
/** Tin gửi từ công cụ khác (Pancake, Sapo Chat…): webhook ghi mã app không phải app hộp thư của Meta. Cùng nghĩa với sentByOtherTool của hộp thư. */
const TOOL_SQL = `(COALESCE(m.meta->>'app_id', '') <> '' AND (m.meta->>'app_id') NOT IN (${META_INBOX_APP_IDS.map((id) => `'${id}'`).join(', ')}))`;
/** Cột dấu hiệu cho markAuto (flagged, tool), dùng chung cho mọi nơi nạp tin để nhận tin tự động theo một quy tắc. */
export const AUTO_HINT_COLS = `${FLAGGED_SQL} AS flagged, ${TOOL_SQL} AS tool`;

/** Nhìn lại tối đa chừng này ngày trước cửa sổ tải để tìm tin khách còn chờ trả lời (thời gian phản hồi cũng chỉ tính tối đa 400 ngày). */
export const PENDING_LOOKBACK_DAYS = 400;

const NOT_FAILED = "(m.sender <> 'staff' OR COALESCE(m.send_status, 'sent') <> 'failed')";

/**
 * Tin trong cửa sổ tải, kèm tin khách còn đang chờ trả lời từ trước cửa sổ của những hội thoại có nhân viên nhắn trong cửa sổ.
 * Thiếu tin chờ đó thì phiên trả lời bị mất hoặc bị tính như khách vừa nhắn, và cùng một ngày ra số phiên, thời gian phản hồi khác nhau
 * tuỳ kỳ đang xem. Tin chờ nằm trước mọi kỳ được đếm nên không làm đổi số tin, khách mới hay lượt tương tác.
 * "Đang chờ" = tin khách đầu tiên sau câu trả lời thật cuối cùng trước cửa sổ; tin bot và tin tự động không phải câu trả lời (cùng quy tắc markAuto).
 * Lời chào gửi trước khi khách nhắn (cột greeting) chỉ tính được ở đây vì phải nhìn cả lịch sử hội thoại, không riêng phần đã nạp.
 */
async function loadMsgs(pageIds: number[], from: number, to: number): Promise<Msg[]> {
  // ext, cust, meta_ch chỉ dùng trong câu SQL (tìm bản trùng của tin nhắn riêng, nhận lời chào), không trả về
  const cols = `m.id, m.at AS ts, m.conversation_id AS conv, c.page_id AS page, ${KEY_SQL} AS key, c.source AS src, m.sender, m.staff_user_id AS staff, ${at('m.at')} AS at, ${at('m.created_at')} AS known,
       m.meta->>'message_type' AS type, ${AUTO_HINT_COLS}, m.external_id AS ext, c.customer_external_id AS cust, (p.channel_kind = 'meta') AS meta_ch`;
  const tables = 'messages m JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id';
  const rows = await query<{ conv: number; page: number; key: string; src: 'inbox' | 'comment'; sender: Msg['sender']; staff: number | null; at: number; known: number; type: string | null; flagged: boolean; tool: boolean; greeting: boolean; dup: boolean }>(
    `WITH win AS (
       SELECT ${cols} FROM ${tables}
       WHERE c.page_id = ANY($1::bigint[]) AND m.at >= $2::timestamptz AND m.at < $3::timestamptz AND ${NOT_FAILED}
     ),
     -- Tin khách đầu tiên (mọi thời gian) của hội thoại kênh Meta có tin trang không gắn tài khoản trong cửa sổ: tin trang gửi trước mốc này là lời chào.
     -- Chỉ kênh Meta (Facebook, Instagram) có lời chào tự động của quảng cáo; ở sàn và Zalo, nhân viên chủ động nhắn trước từ app là người nhắn.
     first_cust AS (
       SELECT k.conversation_id AS conv, min(k.at) AS ts
       FROM messages k
       WHERE k.sender = 'customer' AND k.conversation_id IN (SELECT DISTINCT conv FROM win WHERE meta_ch AND sender = 'staff' AND staff IS NULL)
       GROUP BY k.conversation_id
     ),
     -- Tin nhắn riêng gửi từ bình luận mà hội thoại hộp thư của cùng khách đã có chính tin đó (cùng mã tin)
     dups AS (
       SELECT w.id
       FROM win w
       JOIN conversations dc ON dc.page_id = w.page AND dc.source = 'inbox' AND dc.customer_external_id = w.cust
       JOIN messages d ON d.conversation_id = dc.id AND d.external_id = w.ext
       WHERE w.src = 'comment' AND w.type = 'private_reply' AND w.ext IS NOT NULL AND w.cust IS NOT NULL
     ),
     pre AS (
       SELECT m.id, m.conversation_id, m.sender, m.staff_user_id, m.at, m.meta->>'message_type' AS type, ${AUTO_HINT_COLS},
              lag(m.sender) OVER w AS prev_sender, lag(m.at) OVER w AS prev_at
       FROM messages m
       WHERE m.conversation_id IN (SELECT DISTINCT conv FROM win WHERE sender = 'staff')
         AND m.at < $2::timestamptz AND m.at >= $2::timestamptz - make_interval(days => $4::int) AND m.sender <> 'bot' AND ${NOT_FAILED}
       WINDOW w AS (PARTITION BY m.conversation_id ORDER BY m.at, m.id)
     ),
     answered AS (
       SELECT DISTINCT ON (conversation_id) conversation_id, at, id FROM pre
       WHERE sender = 'staff'
         AND NOT (staff_user_id IS NULL AND (COALESCE(type = ANY($5::text[]), false) OR flagged
                                             OR (NOT tool AND COALESCE(prev_sender = 'customer' AND at - prev_at < make_interval(secs => $6::double precision), false))))
       ORDER BY conversation_id, at DESC, id DESC
     ),
     waiting AS (
       SELECT DISTINCT ON (p.conversation_id) p.id
       FROM pre p LEFT JOIN answered a ON a.conversation_id = p.conversation_id
       WHERE p.sender = 'customer' AND (a.id IS NULL OR (p.at, p.id) > (a.at, a.id))
       ORDER BY p.conversation_id, p.at, p.id
     )
     SELECT x.conv, x.page, x.key, x.src, x.sender, x.staff, x.at, x.known, x.type, x.flagged, x.tool,
            (x.meta_ch AND x.sender = 'staff' AND x.staff IS NULL AND (f.ts IS NULL OR f.ts >= x.ts)) AS greeting,
            (x.id IN (SELECT id FROM dups)) AS dup
     FROM (
       SELECT * FROM win
       UNION ALL
       SELECT ${cols} FROM ${tables} WHERE m.id IN (SELECT id FROM waiting)
     ) x
     LEFT JOIN first_cust f ON f.conv = x.conv
     ORDER BY x.conv, x.ts, x.id`,
    [pageIds, new Date(from), new Date(to), PENDING_LOOKBACK_DAYS, [...AUTO_MESSAGE_TYPES], AUTO_REPLY_MS / 1000],
  );
  return markAuto(rows.map((r) => ({ ...r, conv: Number(r.conv), at: Number(r.at), known: Number(r.known), staff: r.staff === null ? null : Number(r.staff) })));
}

/** Khách lần đầu nhắn trong kỳ: chỉ xét khách có tin trong kỳ, rồi kiểm không có tin nào trước kỳ (không quét cả lịch sử). */
async function loadFirstSeen(pageIds: number[], from: number, to: number): Promise<Map<string, number>> {
  // Chỉ xét khách có tin trong kỳ; mốc đầu của mỗi hội thoại lấy bằng chỉ mục (conversation_id, at), dừng ở tin khách đầu tiên
  const rows = await query<{ key: string; first_at: number }>(
    `WITH active AS (
       SELECT DISTINCT c.page_id, c.customer_external_id AS cust, CASE WHEN c.customer_external_id IS NULL THEN c.id END AS conv
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE c.page_id = ANY($1::bigint[]) AND m.sender = 'customer' AND m.at >= $2 AND m.at < $3
     ),
     convs AS (
       SELECT c.* FROM conversations c JOIN active a ON a.cust IS NOT NULL AND c.page_id = a.page_id AND c.customer_external_id = a.cust
       UNION ALL
       SELECT c.* FROM conversations c JOIN active a ON a.cust IS NULL AND c.id = a.conv
     )
     SELECT ${KEY_SQL.replaceAll('c.', 'v.')} AS key, ${at('min(f.at)')} AS first_at
     FROM convs v, LATERAL (SELECT m.at FROM messages m WHERE m.conversation_id = v.id AND m.sender = 'customer' ORDER BY m.at LIMIT 1) f
     GROUP BY 1 HAVING min(f.at) >= $2`,
    [pageIds, new Date(from), new Date(to)],
  );
  return new Map(rows.map((r) => [r.key, Number(r.first_at)]));
}

/**
 * Hội thoại mới trong kỳ: hội thoại có tin đầu tiên của khách rơi vào kỳ (chỉ xét hội thoại có tin khách trong kỳ, rồi kiểm khách chưa nhắn trước kỳ).
 * Hội thoại chỉ có tin của trang, khách chưa nhắn câu nào (lời chào quảng cáo chưa được đáp), thì chưa phải hội thoại mới.
 */
async function loadNewConvs(pageIds: number[], from: number, to: number): Promise<NewConv[]> {
  const rows = await query<{ conv: number; page: number; src: 'inbox' | 'comment'; first_at: number }>(
    `SELECT c.id AS conv, c.page_id AS page, c.source AS src, ${at('min(m.at)')} AS first_at
     FROM conversations c JOIN messages m ON m.conversation_id = c.id
     WHERE c.page_id = ANY($1::bigint[]) AND m.sender = 'customer' AND m.at >= $2 AND m.at < $3
     GROUP BY c.id
     HAVING NOT EXISTS (SELECT 1 FROM messages m2 WHERE m2.conversation_id = c.id AND m2.sender = 'customer' AND m2.at < $2)`,
    [pageIds, new Date(from), new Date(to)],
  );
  return rows.map((r) => ({ conv: Number(r.conv), page: Number(r.page), src: r.src, firstAt: Number(r.first_at) }));
}

/** Số đã gặp trước kỳ chỉ cần để biết "số mới": nhìn lại tối đa chừng này ngày, không quét cả lịch sử. */
export const PHONE_LOOKBACK_DAYS = 365;

/** Số di động Việt Nam trong tin của khách (bỏ dấu cách, chấm, gạch giữa các số trước khi tìm), từ `since` tới `to`. */
async function loadPhones(pageIds: number[], since: number, to: number): Promise<PhoneHit[]> {
  const rows = await query<{ conv: number; page: number; phone: string; at: number }>(
    `SELECT m.conversation_id AS conv, c.page_id AS page, '0' || p.g[1] AS phone, ${at('m.at')} AS at
     FROM messages m JOIN conversations c ON c.id = m.conversation_id,
     LATERAL regexp_matches(regexp_replace(m.text, '[ .-]', '', 'g'), '(?<![0-9])(?:\\+?84|0)([35789][0-9]{8})(?![0-9])', 'g') AS p(g)
     WHERE c.page_id = ANY($1::bigint[]) AND m.sender = 'customer' AND m.at >= $2 AND m.at < $3 AND m.text ~ '[0-9]{3}'`,
    [pageIds, new Date(since), new Date(to)],
  );
  return rows.map((r) => ({ conv: Number(r.conv), page: Number(r.page), phone: r.phone, at: Number(r.at) }));
}

/**
 * Tin của người (nhân viên) gần nhất trước khoảng tải, cho những hội thoại có tin khách chứa dãy số trong kỳ xem (ứng viên gửi số điện thoại).
 * "Số điện thoại mang về" tính cho người nhắn gần nhất trước khi khách gửi số; người đó có thể đã nhắn từ trước phần đã nạp
 * (xem một ngày mà nhân viên nhắn từ ba hôm trước), nên phải nhìn lại thêm. Nhìn lại tối đa PENDING_LOOKBACK_DAYS ngày.
 * Lời chào ở đây xét trong phần nhìn lại: tin trang kênh Meta gửi khi chưa có tin khách nào trước nó.
 */
async function loadPriorStaff(pageIds: number[], loadFrom: number, r: Range): Promise<Map<number, { staff: number; at: number }>> {
  const rows = await query<{ conv: number; sender: Msg['sender']; staff: number | null; at: number; type: string | null; flagged: boolean; tool: boolean; greeting: boolean }>(
    `WITH hit AS (
       SELECT DISTINCT m.conversation_id AS conv
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE c.page_id = ANY($1::bigint[]) AND m.sender = 'customer' AND m.at >= $3::timestamptz AND m.at < $4::timestamptz AND m.text ~ '[0-9]{3}'
     )
     SELECT m.conversation_id AS conv, m.sender, m.staff_user_id AS staff, ${at('m.at')} AS at, m.meta->>'message_type' AS type, ${AUTO_HINT_COLS},
            (p.channel_kind = 'meta' AND m.sender = 'staff' AND m.staff_user_id IS NULL
               AND count(*) FILTER (WHERE m.sender = 'customer') OVER (PARTITION BY m.conversation_id ORDER BY m.at, m.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) = 0) AS greeting
     FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id
     WHERE m.conversation_id IN (SELECT conv FROM hit)
       AND m.at < $2::timestamptz AND m.at >= $2::timestamptz - make_interval(days => $5::int) AND m.sender <> 'bot' AND ${NOT_FAILED}
     ORDER BY m.conversation_id, m.at, m.id`,
    [pageIds, new Date(loadFrom), new Date(r.from), new Date(r.to), PENDING_LOOKBACK_DAYS],
  );
  return lastHumanStaff(rows.map((x) => ({ ...x, conv: Number(x.conv), at: Number(x.at), staff: x.staff === null ? null : Number(x.staff) })));
}

/**
 * Đơn chốt: đơn nháp đã được nhân viên bấm duyệt tạo lên Sapo (status = 'approved'), theo lúc duyệt (approved_at).
 * Tính cho người duyệt, không phân biệt bot hay người dựng nháp; đơn nháp, đơn huỷ hay lỗi không có ở đây.
 */
export async function loadClosedOrders(pageIds: number[], from: number, to: number): Promise<ClosedOrder[]> {
  const rows = await query<{ page: number; staff: number | null; at: number }>(
    `SELECT d.page_id AS page, d.approved_by AS staff, ${at('d.approved_at')} AS at
     FROM draft_orders d
     WHERE d.page_id = ANY($1::bigint[]) AND d.status = 'approved' AND d.approved_at >= $2 AND d.approved_at < $3`,
    [pageIds, new Date(from), new Date(to)],
  );
  return rows.map((r) => ({ page: Number(r.page), staff: r.staff === null ? null : Number(r.staff), at: Number(r.at) }));
}

/** Thẻ (trừ thẻ hệ thống) và lần gắn, gỡ lấy từ label_events của khu hội thoại; lịch sử bắt đầu từ lúc bảng này có dữ liệu. */
async function loadLabels(pageIds: number[], from: number, to: number): Promise<{ labels: LabelMeta[]; events: LabelEvent[] }> {
  const labels = (
    await query<LabelMeta>('SELECT id, name, tone FROM labels WHERE name_key <> ALL($1::text[]) ORDER BY name_key', [SYSTEM_LABEL_KEYS])
  ).map((l) => ({ id: Number(l.id), name: l.name, tone: Number(l.tone) }));
  const ids = new Set(labels.map((l) => l.id));
  const rows = await query<{ label: number; at: number; action: 'add' | 'remove' }>(
    `SELECT e.label_id AS label, ${at('e.at')} AS at, e.action
     FROM label_events e JOIN conversations c ON c.id = e.conversation_id
     WHERE c.page_id = ANY($1::bigint[]) AND e.label_id IS NOT NULL AND e.at >= $2 AND e.at < $3`,
    [pageIds, new Date(from), new Date(to)],
  );
  const events = rows.filter((r) => ids.has(Number(r.label))).map((r): LabelEvent => ({ label: Number(r.label), at: Number(r.at), delta: r.action === 'remove' ? -1 : 1 }));
  return { labels, events };
}

/** Giờ làm việc theo gian (page_settings, khoá work_hours của khu cài đặt); gian chưa lưu hoặc lưu sai dạng thì dùng mặc định. */
export async function loadWorkHours(pageIds: number[]): Promise<Map<number, WorkHours>> {
  const out = new Map<number, WorkHours>();
  const rows = await query<{ page_id: number; value: unknown }>("SELECT page_id, value FROM page_settings WHERE key = 'work_hours' AND page_id = ANY($1::bigint[])", [pageIds]);
  for (const r of rows) {
    const wh = parseWorkHours(r.value);
    if (wh) out.set(Number(r.page_id), wh);
  }
  return out;
}

/** Nạp mọi thứ cho kỳ xem và kỳ liền trước (để so sánh %). */
export async function loadInputs(pageIds: number[], r: Range): Promise<Inputs> {
  const from = previousRange(r).from;
  const [msgs, firstSeen, newConvs, phones, lab, workHours, priorStaff, orders] = await Promise.all([
    loadMsgs(pageIds, from, r.to),
    loadFirstSeen(pageIds, from, r.to),
    loadNewConvs(pageIds, from, r.to),
    loadPhones(pageIds, from - PHONE_LOOKBACK_DAYS * 86_400_000, r.to),
    loadLabels(pageIds, r.from, r.to),
    loadWorkHours(pageIds),
    loadPriorStaff(pageIds, from, r),
    loadClosedOrders(pageIds, from, r.to),
  ]);
  return { msgs, firstSeen, newConvs, phones, workHours, labels: lab.labels, labelEvents: lab.events, priorStaff, orders };
}

export async function staffNames(ids: number[]): Promise<Map<number, string>> {
  const rows = ids.length ? await query<{ id: number; display_name: string }>('SELECT id, display_name FROM users WHERE id = ANY($1::bigint[])', [ids]) : [];
  return new Map(rows.map((u) => [Number(u.id), u.display_name]));
}

export interface WaitingNow {
  /** Hội thoại tin nhắn đang chờ quá ngưỡng, khách nhắn trong WAITING_RECENT_HOURS giờ gần nhất */
  waiting: number;
  /** Hội thoại tin nhắn đang chờ nhưng tin khách đã cũ hơn WAITING_RECENT_HOURS giờ: tồn chưa trả lời */
  backlog: number;
  /** Bình luận chưa trả lời, đếm riêng vì hạn trả lời của sàn là hạn của tin nhắn: cùng hai mức như trên */
  commentWaiting: number;
  commentBacklog: number;
  /** Hội thoại tin nhắn chưa trả lời, còn dưới DUE_SOON_HOURS giờ là hết hạn của sàn (đã quá hạn thì nằm ở tồn) */
  due: number;
  waitMinutes: number;
  list: { id: number; customer_name: string | null; page_name: string; waited_minutes: number }[];
}

/** Tin khách cũ hơn chừng này giờ mà chưa ai trả lời thì xếp vào "tồn chưa trả lời", không còn là việc đang chờ. */
export const WAITING_RECENT_HOURS = 24;
/** Mốc khách nhắn gần nhất của hội thoại đang chờ; hội thoại cũ chưa có last_customer_at thì lấy mốc bắt đầu chờ. */
const lastAsked = (alias: string): string => `COALESCE(${alias}.last_customer_at, ${alias}.waiting_since)`;

/** Hội thoại đang chờ nhân viên quá ngưỡng (cài đặt inbox_wait_minutes, mặc định 15), tách tin nhắn và bình luận, và tin nhắn sắp quá hạn của sàn, tại thời điểm xem. */
export async function waitingNow(pageIds: number[]): Promise<WaitingNow> {
  const v = await getSetting<unknown>('inbox_wait_minutes', 15);
  const waitMinutes = typeof v === 'number' && Number.isFinite(v) && v >= 1 ? v : 15;
  const recent = `${lastAsked('c')} >= now() - make_interval(hours => ${WAITING_RECENT_HOURS})`;
  const overWait = "c.status = 'staff' AND c.waiting_since < now() - make_interval(mins => $2)";
  const counts = await one<{ waiting: number; backlog: number; comment_waiting: number; comment_backlog: number; due: number }>(
    `SELECT count(*) FILTER (WHERE c.source = 'inbox' AND ${overWait} AND ${recent})::int AS waiting,
            count(*) FILTER (WHERE c.source = 'inbox' AND ${overWait} AND NOT ${recent})::int AS backlog,
            count(*) FILTER (WHERE c.source = 'comment' AND ${overWait} AND ${recent})::int AS comment_waiting,
            count(*) FILTER (WHERE c.source = 'comment' AND ${overWait} AND NOT ${recent})::int AS comment_backlog,
            count(*) FILTER (WHERE c.source = 'inbox' AND ${dueSoonSql('c', 'p')})::int AS due
     FROM conversations c JOIN pages p ON p.id = c.page_id WHERE c.status <> 'closed' AND c.page_id = ANY($1::bigint[])`,
    [pageIds, waitMinutes],
  );
  const list = await query<{ id: number; customer_name: string | null; page_name: string; waited_minutes: number }>(
    `SELECT c.id, c.customer_name, p.name AS page_name, floor(extract(epoch from now() - c.waiting_since) / 60)::int AS waited_minutes
     FROM conversations c JOIN pages p ON p.id = c.page_id
     WHERE c.source = 'inbox' AND c.status = 'staff' AND c.page_id = ANY($1::bigint[]) AND c.waiting_since < now() - make_interval(mins => $2) AND ${recent}
     ORDER BY c.waiting_since LIMIT 10`,
    [pageIds, waitMinutes],
  );
  return {
    waiting: counts?.waiting ?? 0, backlog: counts?.backlog ?? 0, commentWaiting: counts?.comment_waiting ?? 0, commentBacklog: counts?.comment_backlog ?? 0,
    due: counts?.due ?? 0, waitMinutes, list,
  };
}

