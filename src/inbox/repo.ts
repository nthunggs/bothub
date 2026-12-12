// Truy vấn hộp thư: gian theo kênh, ghi tin vào hội thoại (chống trùng), lịch sử cho AI, trạng thái hội thoại, tin gửi đi.
import { one, query, withTx } from '../db/index.js';
import { CONTACT_CARD_KIND, contactCardText } from './contact-card.js';
import { attachmentJson, type OutgoingFile } from './attachments.js';
import type { ChatMessage } from '../shared/types.js';
import { adSourceRef } from './ad-ref.js';
import { cardRefOf } from './platform-cards.js';
import { sharedCardsLine, sharedCardsPreview, storedSharedCards } from './shared-cards.js';
import type { InboundMessage } from './types.js';

export type ConvStatus = 'bot' | 'draft' | 'staff' | 'closed';

export interface ConversationRow {
  id: number;
  page_id: number;
  external_id: string;
  source: 'inbox' | 'comment';
  customer_name: string | null;
  status: ConvStatus;
  draft_turn_id: number | null;
  /** Đóng từ trạng thái nào (chỉ có khi status = closed) */
  closed_from?: 'bot' | 'staff' | null;
  /** Gian vừa bật bot: hội thoại nhân viên đang giữ về bot khi khách nhắn tin tiếp theo */
  bot_takes_next?: boolean;
  /** Địa chỉ ảnh đại diện gốc của khách và giờ lấy (null = chưa có / chưa từng tra) */
  customer_avatar_url?: string | null;
  customer_avatar_at?: Date | string | null;
}

export interface IngestResult {
  conv: ConversationRow;
  /** false = tin trùng (đã có), không xử lý lại */
  inserted: boolean;
  messageId: number | null;
}

/** pancake_page_id của gian theo kênh + tài khoản (null nếu chưa thêm gian, hoặc gian đang nhận qua kênh khác). */
export async function pageKeyFor(channel: string, account: string): Promise<string | null> {
  const r = await one<{ pancake_page_id: string }>('SELECT pancake_page_id FROM pages WHERE channel_kind=$1 AND external_id=$2', [channel, account]);
  return r?.pancake_page_id ?? null;
}

/** Tin do việc kéo lịch sử nhập về (meta.backfill): chỉ lưu, không kích bot, không tính chưa đọc. */
export const isBackfill = (m: InboundMessage): boolean => m.meta.backfill === true;

/** Tin có thẻ (thẻ sản phẩm, thẻ generic) mà không có chữ: dòng xem trước là tên thẻ, không phải nhãn chung "[template]" */
const preview = (m: InboundMessage) => (m.text || sharedCardsPreview(storedSharedCards(m.meta?.shared_cards)) || (m.attachments.length ? `[${m.attachments[0]!.type}]` : '')).slice(0, 140);

/** Ghi tin vào hội thoại (chống trùng). Có quảng cáo mới thì ghi đè nguồn quảng cáo, không có thì giữ nguồn cũ. */
export async function ingest(pageId: number, m: InboundMessage): Promise<IngestResult> {
  const fromCustomer = m.sender === 'customer';
  // Mốc backfill chỉ ghi trên tin (để loại khỏi chưa đọc), không ghi đè meta của hội thoại
  const { backfill: _backfill, ...convMeta } = m.meta;
  // Khách vào từ đường dẫn m.me có nguồn: nguồn nằm ở meta.link_ref, không ghi đè nguồn quảng cáo và không tính là lượt bấm quảng cáo
  const fromLink = m.ad?.type === 'link';
  const conv = await one<ConversationRow>(
    `INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, last_message_at, last_customer_at, last_preview, unread, meta, source_ref, customer_avatar_url, customer_avatar_at)
     VALUES ($1,$2,$3,$4,$5, NULL, NULL, NULL, 0, $6::jsonb, $7::jsonb, $8::text, CASE WHEN $8::text IS NOT NULL THEN now() END)
     ON CONFLICT (page_id, external_id) DO UPDATE SET
       customer_external_id = COALESCE(EXCLUDED.customer_external_id, conversations.customer_external_id),
       -- Tên nhân viên đã sửa tay (customer_name_locked) không bị tên của nền tảng ghi đè
       customer_name = CASE WHEN conversations.customer_name_locked THEN conversations.customer_name ELSE COALESCE(EXCLUDED.customer_name, conversations.customer_name) END,
       meta = CASE WHEN EXCLUDED.meta IS NULL THEN conversations.meta
                   ELSE EXCLUDED.meta
                     || CASE WHEN conversations.meta ? 'ad_id' AND NOT EXCLUDED.meta ? 'ad_id' THEN jsonb_build_object('ad_id', conversations.meta->'ad_id') ELSE '{}'::jsonb END
                     || CASE WHEN conversations.meta ? 'link_ref' AND NOT EXCLUDED.meta ? 'link_ref' THEN jsonb_build_object('link_ref', conversations.meta->'link_ref') ELSE '{}'::jsonb END
                   END,
       source_ref = COALESCE(EXCLUDED.source_ref, conversations.source_ref),
       customer_avatar_url = COALESCE(EXCLUDED.customer_avatar_url, conversations.customer_avatar_url),
       customer_avatar_at = CASE WHEN EXCLUDED.customer_avatar_url IS NOT NULL THEN now() ELSE conversations.customer_avatar_at END,
       updated_at = now()
     RETURNING id, page_id, external_id, source, customer_name, status, draft_turn_id, closed_from, bot_takes_next, customer_avatar_url, customer_avatar_at`,
    [pageId, m.conversationId, m.source, m.customerId, m.customerName, Object.keys(convMeta).length ? JSON.stringify(convMeta) : null, m.ad && !fromLink ? JSON.stringify(adSourceRef(m.ad)) : null, fromCustomer ? (m.customerAvatar ?? null) : null],
  );
  // Ghi mỗi lần khách bấm quảng cáo (đủ các lần, để tính quảng cáo đầu tiên lẫn gần nhất); tin kéo lịch sử không có sự kiện bấm
  if (m.ad && !fromLink && !isBackfill(m)) {
    const at = Number.isFinite(Date.parse(m.ad.at ?? '')) ? m.ad.at : m.at;
    await query('INSERT INTO conversation_ad_touches (conversation_id, ad_id, kind, at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [conv!.id, m.ad.id, m.ad.type ?? 'ad', at]);
  }
  // Sự kiện referral không kèm tin: chỉ cập nhật hội thoại, không tạo tin rỗng
  if (m.adOnly) return { conv: norm(conv!), inserted: false, messageId: null };
  // Tin bot/nhân viên do chính hộp thư gửi mà không rõ kết quả (unknown) hoặc chưa kịp ghi id: app sàn đẩy về với id mới
  // → gắn id vào dòng cũ cùng nội dung thay vì tạo tin trùng
  if (m.sender !== 'customer') {
    // Tin dội về của một phần (tệp) trong lần gửi nhiều phần: mã đã biết, không tạo bong bóng mới
    if (await one('SELECT 1 FROM outgoing_message_ids WHERE external_id=$1', [m.messageId])) return { conv: norm(conv!), inserted: false, messageId: null };
    // Chỉ ghép với tin gửi trong 30 phút gần đây (tránh trúng một câu giống hệt gửi từ lâu); trùng id thì bỏ ghép.
    // Thẻ sản phẩm nhân viên gửi (không có chữ) ghép theo mã sản phẩm
    const cardId = typeof m.meta.product_id === 'string' || typeof m.meta.product_id === 'number' ? String(m.meta.product_id) : null;
    const merged = await one<{ id: number }>(
      `UPDATE messages SET external_id=$2, send_status='sent', send_error=NULL
       WHERE id = (SELECT id FROM messages WHERE conversation_id=$1 AND external_id IS NULL AND send_status IN ('sending','unknown')
                   AND sender IN ('bot','staff') AND (($3 <> '' AND text=$3) OR ($4::text IS NOT NULL AND text = '' AND meta->>'product_id' = $4::text))
                   AND at > now() - interval '30 minutes' ORDER BY at DESC LIMIT 1)
       RETURNING id`,
      [conv!.id, m.messageId, m.text, cardId],
    ).catch((e: { code?: string }) => {
      if (e.code === '23505') return null;
      throw e;
    });
    if (merged) {
      await query("UPDATE conversations SET needs_check=false, needs_check_note=NULL WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM messages WHERE conversation_id=$1 AND send_status='unknown')", [conv!.id]);
      return { conv: norm(conv!), inserted: false, messageId: null };
    }
  }
  // Tin bot do chính bot gửi đã có dòng (external_id = message_id app trả về): chỉ xác nhận đã gửi
  const msg = await one<{ id: number }>(
    `INSERT INTO messages (conversation_id, external_id, sender, text, attachments, meta, at, send_status)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7, CASE WHEN $3 <> 'customer' THEN 'sent' END)
     ON CONFLICT (conversation_id, external_id) WHERE external_id IS NOT NULL DO NOTHING RETURNING id`,
    [conv!.id, m.messageId, m.sender, m.text, m.attachments.length ? JSON.stringify(m.attachments) : null, Object.keys(m.meta).length ? JSON.stringify(m.meta) : null, m.at],
  );
  if (!msg) {
    if (m.sender === 'bot') await query("UPDATE messages SET send_status='sent' WHERE conversation_id=$1 AND external_id=$2 AND send_status <> 'sent'", [conv!.id, m.messageId]);
    return { conv: norm(conv!), inserted: false, messageId: null };
  }
  // Cập nhật mốc hội thoại khi tin mới hơn mốc hiện có (tin có thể về lệch thứ tự)
  await query(
    `UPDATE conversations SET last_message_at = GREATEST(COALESCE(last_message_at, $2::timestamptz), $2::timestamptz),
       last_preview = CASE WHEN last_message_at IS NULL OR $2::timestamptz >= last_message_at THEN $3 ELSE last_preview END,
       last_customer_at = CASE WHEN $4 THEN GREATEST(COALESCE(last_customer_at, $2::timestamptz), $2::timestamptz) ELSE last_customer_at END,
       unread = CASE WHEN $4 AND NOT $5 THEN unread + 1 ELSE unread END
     WHERE id=$1`,
    [conv!.id, m.at, preview(m), fromCustomer, m.history === true || isBackfill(m)],
  );
  return { conv: norm(conv!), inserted: true, messageId: Number(msg.id) };
}

const norm = (c: ConversationRow): ConversationRow => ({ ...c, id: Number(c.id), page_id: Number(c.page_id), draft_turn_id: c.draft_turn_id === null ? null : Number(c.draft_turn_id) });

/** n tin gần nhất (cũ → mới) cho AI. Tin bot coi như tin page; tin nhân viên là staff. */
/** Số ký tự tối đa của tin được trích đưa cho bot */
const QUOTE_MAX = 300;

export interface ContextOpts {
  /** Gắn `card` vào tin thẻ của sàn không có chữ (sản phẩm, đơn…) để đổi thành câu mô tả (platform-cards.ts); mặc định không */
  cards?: boolean;
}

/** Tin có thẻ Messenger/Instagram: thêm dòng chữ diễn giải thẻ để bot và trợ lý biết khách hỏi sản phẩm nào (chỉ trong ngữ cảnh AI, không đổi messages.text) */
const withSharedCards = (text: string, stored: unknown, fromCustomer: boolean): string => {
  const line = sharedCardsLine(storedSharedCards(stored), fromCustomer);
  return line ? (text ? `${text}\n${line}` : line) : text;
};

export async function context(conversationId: number, n: number, opts: ContextOpts = {}): Promise<ChatMessage[]> {
  // Tin trả lời một tin cũ (meta.quote_msg_id do kênh gửi): lấy kèm tin cũ đó, kể cả khi nó nằm ngoài n tin gần nhất
  const rows = await query<{ id: number; sender: string; text: string; at: string; attachments: unknown[] | null; kind: string | null; card_phone: string | null; product_id: string | null; order_id: string | null; q_sender: string | null; q_text: string | null; shared_cards: unknown }>(
    `SELECT x.id, x.sender, x.text, x.at, x.attachments, x.kind, x.card_phone, x.product_id, x.order_id, x.shared_cards, q.sender AS q_sender, left(q.text, ${QUOTE_MAX}) AS q_text FROM (
       SELECT id, sender, text, at, attachments, meta->>'quote_msg_id' AS quote_ext, meta->>'message_type' AS kind, meta->>'card_phone' AS card_phone, meta->>'product_id' AS product_id, meta->>'order_id' AS order_id, meta->'shared_cards' AS shared_cards FROM messages WHERE conversation_id=$1 AND (send_status IS NULL OR send_status='sent') ORDER BY at DESC, id DESC LIMIT $2
     ) x LEFT JOIN messages q ON q.conversation_id=$1 AND q.external_id = x.quote_ext AND q.id <> x.id
     ORDER BY x.at, x.id`,
    [conversationId, n],
  );
  const from = (sender: string): ChatMessage['from'] => (sender === 'customer' ? 'customer' : sender === 'staff' ? 'staff' : 'page');
  return rows.map((r) => {
    const card = opts.cards ? (r.kind === 'bundle_message' && r.product_id ? { kind: r.kind, product_id: r.product_id } : cardRefOf({ message_type: r.kind, product_id: r.product_id, order_id: r.order_id }, r.text)) : null;
    return {
      // Danh thiếp Zalo: phần chữ chỉ là tên trên danh thiếp, đổi thành câu mô tả có số điện thoại để bot hiểu khách vừa gửi gì
      id: String(r.id), from: from(r.sender), text: r.kind === CONTACT_CARD_KIND && r.sender === 'customer' ? contactCardText(r.text, r.card_phone) : withSharedCards(r.text, r.shared_cards, r.sender === 'customer'),
      at: new Date(r.at).toISOString(), ...(r.attachments?.length ? { attachments: r.attachments.length } : {}),
      ...(r.q_sender ? { quote: { from: from(r.q_sender), text: r.q_text ?? '' } } : {}),
      ...(card ? { card: { kind: card.kind, ...(card.product_id ? { product_id: card.product_id } : {}), ...(card.order_id ? { order_id: card.order_id } : {}) } } : {}),
    };
  });
}

export interface StatusOpts {
  handoffNote?: string | null;
  /** Số = giao cho người này; null = bỏ người giữ (chờ nhân viên); bỏ trống = giữ nguyên */
  assignee?: number | null;
  /** Chỉ đổi khi người giữ hiện tại đúng giá trị này (chống hai người đổi cùng lúc) */
  expectAssignee?: number | null;
  /** Nhân viên đã tự trả lời ngoài hộp thư: không tính là đang chờ nhân viên */
  noWait?: boolean;
}

/**
 * Đổi trạng thái hội thoại và các mốc đi kèm trong một câu lệnh:
 * bot/nháp thì không còn người giữ; staff chưa ai nhận thì bắt đầu tính giờ chờ; có người nhận hoặc đóng thì xoá mốc báo.
 * Trả false khi expectAssignee không còn đúng (hoặc không có hội thoại).
 */
export async function setStatus(conversationId: number, status: ConvStatus, opts: StatusOpts = {}): Promise<boolean> {
  const rows = await query(
    `UPDATE conversations SET status=$2, draft_turn_id = CASE WHEN $2 = 'draft' THEN draft_turn_id ELSE NULL END,
       handoff_note = $3,
       closed_from = CASE WHEN $2 = 'closed' THEN CASE WHEN status = 'staff' THEN 'staff' ELSE 'bot' END ELSE NULL END,
       assigned_at = CASE WHEN $2 IN ('bot','draft') THEN NULL
                          WHEN $4::boolean THEN CASE WHEN $5::bigint IS NULL THEN NULL WHEN assignee_user_id IS DISTINCT FROM $5::bigint THEN now() ELSE assigned_at END
                          ELSE assigned_at END,
       waiting_since = CASE WHEN $2 = 'staff' AND NOT $8::boolean AND (CASE WHEN $4::boolean THEN $5::bigint ELSE assignee_user_id END) IS NULL THEN COALESCE(waiting_since, now()) ELSE NULL END,
       alerted_at = CASE WHEN $2 = 'staff' AND NOT $8::boolean AND (CASE WHEN $4::boolean THEN $5::bigint ELSE assignee_user_id END) IS NULL THEN alerted_at ELSE NULL END,
       assignee_user_id = CASE WHEN $2 IN ('bot','draft') THEN NULL WHEN $4::boolean THEN $5::bigint ELSE assignee_user_id END,
       bot_takes_next = false, updated_at = now()
     WHERE id = $1 AND (NOT $6::boolean OR assignee_user_id IS NOT DISTINCT FROM $7::bigint) RETURNING id`,
    [conversationId, status, opts.handoffNote ?? null, opts.assignee !== undefined, opts.assignee ?? null, opts.expectAssignee !== undefined, opts.expectAssignee ?? null, opts.noWait === true],
  );
  return rows.length > 0;
}

/**
 * Sau khi nhập tin lịch sử (backfill): đặt trạng thái hội thoại theo tin mới nhất, nhưng CHỈ khi hội thoại chưa có tin thật nào
 * (mọi tin đều do backfill nhập) và chưa ai nhận. Hội thoại đã có tin trực tiếp thì chỉ bù tin còn thiếu, không đổi trạng thái.
 * Tin mới nhất là của khách và dưới 24 giờ → "Chờ nhân viên" (giờ chờ tính từ tin đó, đã đánh dấu báo để không nhắn Lark về tin cũ);
 * còn lại → đã đóng như nhân viên xử lý xong, khách nhắn lại thì mở lại theo đường thường.
 */
export async function applyBackfillState(conversationId: number): Promise<boolean> {
  const rows = await query(
    `UPDATE conversations c SET
       status = CASE WHEN l.pending THEN 'staff' ELSE 'closed' END,
       closed_from = CASE WHEN l.pending THEN NULL ELSE 'staff' END,
       waiting_since = CASE WHEN l.pending THEN l.at ELSE NULL END,
       alerted_at = CASE WHEN l.pending THEN now() ELSE NULL END,
       handoff_note = CASE WHEN l.pending THEN 'Tin cũ kéo về từ sàn: khách nhắn chưa ai trả lời' ELSE NULL END,
       draft_turn_id = NULL, assigned_at = NULL, updated_at = now()
     FROM (SELECT at, (sender = 'customer' AND at > now() - interval '24 hours') AS pending
           FROM messages WHERE conversation_id = $1 ORDER BY at DESC, id DESC LIMIT 1) l
     WHERE c.id = $1 AND c.assignee_user_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND (m.meta->>'backfill') IS DISTINCT FROM 'true')
     RETURNING c.id`,
    [conversationId],
  );
  return rows.length > 0;
}

/** Việc tự động (luật bình luận) không xong: đưa hội thoại vào "Chờ nhân viên" như bot chuyển người. Đang ở nhân viên thì giữ nguyên. */
export async function handoffToStaff(conversationId: number, note: string): Promise<boolean> {
  const cur = await one<{ status: ConvStatus }>('SELECT status FROM conversations WHERE id=$1', [conversationId]);
  if (!cur || cur.status === 'staff') return false;
  return botHandoff(conversationId, note);
}

/** Dòng báo mờ trong khung chat và mốc nổi lên đầu danh sách, ghi cùng một câu lệnh. */
async function noticeHandoff(conversationId: number, note: string): Promise<void> {
  await query(
    `WITH n AS (INSERT INTO conversation_notices (conversation_id, kind, note) VALUES ($1, 'bot_handoff', $2))
     UPDATE conversations SET attention_at = now() WHERE id = $1`,
    [conversationId, note],
  );
}

/**
 * Bot không trả lời được hoặc tự chuyển cho người: hội thoại sang "Chờ nhân viên", nổi lên đầu danh sách như có tin mới
 * và để lại một dòng báo trong khung chat. Chỉ dùng khi bot đã chạy; bot đang tắt theo cấu hình thì dùng setStatus (không báo).
 */
export async function botHandoff(conversationId: number, note: string): Promise<boolean> {
  const n = note.slice(0, 200) || 'bot chuyển nhân viên';
  if (!(await setStatus(conversationId, 'staff', { handoffNote: n }))) return false;
  await noticeHandoff(conversationId, n);
  return true;
}

/**
 * Gian vừa bật bot cho một kênh (tin nhắn hoặc bình luận): hội thoại nhân viên đang giữ và hội thoại nhân viên đã xong được đánh dấu
 * để bot trả lời từ tin tiếp theo của khách. Không đổi trạng thái ngay nên khách đang chờ vẫn nằm trong "Chờ nhân viên". Trả số hội thoại đang giữ.
 */
export async function releaseToBotOnNext(pageId: number, source: 'inbox' | 'comment'): Promise<number> {
  const rows = await query<{ status: ConvStatus }>(
    `UPDATE conversations SET bot_takes_next = true
     WHERE page_id = $1 AND source = $2 AND NOT bot_takes_next AND (status = 'staff' OR (status = 'closed' AND closed_from = 'staff'))
     RETURNING status`,
    [pageId, source],
  );
  return rows.filter((r) => r.status === 'staff').length;
}

/**
 * Qua 0:00: ở mọi gian đang chạy bot (gian bật, đã gắn bot, chế độ của kênh không tắt), hội thoại nhân viên còn giữ mà chưa ai bấm
 * "Giao lại bot" và hội thoại nhân viên đã xong được đánh dấu để bot trả lời từ tin tiếp theo của khách. Zalo cá nhân không có bot nên bỏ qua.
 * Trả số hội thoại đang giữ vừa được đánh dấu.
 */
export async function releaseHeldToBot(): Promise<number> {
  const rows = await query<{ status: ConvStatus }>(
    `UPDATE conversations c SET bot_takes_next = true
     FROM pages p
     WHERE p.id = c.page_id AND p.enabled AND p.bot_id IS NOT NULL AND p.platform <> 'zalo_personal'
       AND ((c.source = 'inbox' AND p.mode_inbox <> 'off') OR (c.source = 'comment' AND p.mode_comment <> 'off'))
       AND NOT c.bot_takes_next AND (c.status = 'staff' OR (c.status = 'closed' AND c.closed_from = 'staff'))
     RETURNING c.status`,
  );
  return rows.filter((r) => r.status === 'staff').length;
}

/** Khách nhắn vào hội thoại đang "Chờ nhân viên" hoặc nhân viên tự trả lời ngoài hộp thư: bắt đầu tính giờ chờ nếu chưa tính. */
export async function startWaiting(conversationId: number): Promise<void> {
  await query("UPDATE conversations SET waiting_since = now(), alerted_at = NULL WHERE id=$1 AND status='staff' AND assignee_user_id IS NULL AND waiting_since IS NULL", [conversationId]);
}

/**
 * Khách nhắn lại vào hội thoại đã đóng. Đóng từ lúc nhân viên xử lý thì về "Chờ nhân viên" (chưa ai nhận), bot không trả lời;
 * không thì về bot, trừ khi bot đang không chạy được (forceStaff) thì cũng về "Chờ nhân viên". Trả trạng thái mới.
 */
export async function reopenByCustomer(conversationId: number, forceStaff = false): Promise<'staff' | 'bot'> {
  const r = await one<{ status: 'staff' | 'bot' }>(
    `UPDATE conversations SET status = CASE WHEN (closed_from = 'staff' AND NOT bot_takes_next) OR $2::boolean THEN 'staff' ELSE 'bot' END,
       assignee_user_id = NULL, assigned_at = NULL, alerted_at = NULL, closed_from = NULL, draft_turn_id = NULL, bot_takes_next = false, updated_at = now(),
       waiting_since = CASE WHEN (closed_from = 'staff' AND NOT bot_takes_next) OR $2::boolean THEN now() ELSE NULL END,
       handoff_note = CASE WHEN closed_from = 'staff' AND NOT bot_takes_next THEN 'khách nhắn lại sau khi đã xong' WHEN $2::boolean THEN 'khách nhắn lại, bot đang không trả lời' ELSE NULL END
     WHERE id=$1 AND status='closed' RETURNING status`,
    [conversationId, forceStaff],
  );
  return r?.status ?? 'bot';
}

/**
 * Người gửi tin tự nhận hội thoại chưa ai giữ (hoặc đang giữ chính mình). Một câu UPDATE có điều kiện nên hai người cùng lúc
 * thì chỉ một người thắng. `toStaff`: gửi tin thường thì hội thoại sang nhân viên ngay; duyệt nháp thì giữ trạng thái chờ gửi xong.
 */
export async function claimForReply(conversationId: number, userId: number, toStaff: boolean): Promise<boolean> {
  const rows = await query(
    `UPDATE conversations SET
       assigned_at = CASE WHEN assignee_user_id IS NULL THEN now() ELSE assigned_at END,
       assignee_user_id = $2, waiting_since = NULL, alerted_at = NULL, closed_from = NULL, bot_takes_next = false,
       status = CASE WHEN $3::boolean THEN 'staff' ELSE status END, updated_at = now()
     WHERE id = $1 AND (assignee_user_id IS NULL OR assignee_user_id = $2) RETURNING id`,
    [conversationId, userId, toStaff],
  );
  return rows.length > 0;
}

/**
 * Người này đã mở đọc hội thoại: ghi mốc đọc riêng của người đó (để biết ai đã xem). Với bình luận còn ghi mốc đọc chung của cả đội,
 * vì bình luận một người đọc là coi như đã xử lý; tin nhắn thì không, phải có câu trả lời mới hết chưa đọc (xem server/unread-sql.ts).
 */
export async function markRead(conversationId: number, userId: number): Promise<void> {
  await query(
    `WITH mine AS (
       INSERT INTO conversation_reads (user_id, conversation_id, last_read_at) VALUES ($1,$2, now())
       ON CONFLICT (user_id, conversation_id) DO UPDATE SET last_read_at = now()
     ) UPDATE conversations SET team_read_at = now() WHERE id = $2 AND source = 'comment'`,
    [userId, conversationId],
  );
}

export async function setDraft(conversationId: number, turnId: number): Promise<void> {
  await query("UPDATE conversations SET status='draft', draft_turn_id=$2, handoff_note=NULL, updated_at=now() WHERE id=$1 AND status <> 'staff' AND assignee_user_id IS NULL", [conversationId, turnId]);
}

/**
 * Hội thoại có đơn nháp của bot đang chờ duyệt, được dựng hoặc cập nhật từ thời điểm `since` (giờ tin của khách, trừ hao 2 phút lệch đồng hồ).
 * Đọc từ DB chứ không tin kết quả công cụ của lượt: lần thử AI đầu có thể đã ghi đơn rồi hỏng, lần gửi lại không còn kết quả công cụ.
 * Đơn nháp cũ hơn (lượt trước, nhân viên đã trả hội thoại cho bot) không tính.
 */
export async function draftOrderTouchedSince(conversationId: number, since: Date): Promise<boolean> {
  return (await one("SELECT 1 FROM draft_orders WHERE conversation_id=$1 AND status='draft' AND updated_at >= $2::timestamptz - interval '2 minutes'", [conversationId, since.toISOString()])) !== null;
}

export async function flagCheck(conversationId: number, note: string): Promise<void> {
  await query('UPDATE conversations SET needs_check=true, needs_check_note=$2, updated_at=now() WHERE id=$1', [conversationId, note.slice(0, 200)]);
}

/** Tin gửi đi: ghi TRƯỚC khi gọi app nguồn; khoá idempotency duy nhất chặn gửi hai lần. Trả null nếu khoá đã có. */
export async function insertOutgoing(
  conversationId: number, sender: 'bot' | 'staff', text: string, idempotencyKey: string, staffUserId: number | null, files: OutgoingFile[] = [],
  /** Loại tin gửi đi, vd. thẻ sản phẩm { message_type: 'item', product_id } để khung chat vẽ thẻ */
  meta: Record<string, unknown> | null = null,
  /** Tệp đính kèm không lưu ở máy chủ (vd. nhãn dán của nền tảng: { type: 'sticker', url }); chỉ dùng khi không có `files` */
  attachments: Record<string, unknown>[] | null = null,
): Promise<number | null> {
  const insert = `INSERT INTO messages (conversation_id, sender, staff_user_id, text, attachments, meta, send_status, idempotency_key, at) VALUES ($1,$2,$3,$4,$6::jsonb,$7::jsonb,'sending',$5, now())
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`;
  const params = [conversationId, sender, staffUserId, text, idempotencyKey, files.length ? JSON.stringify(files.map(attachmentJson)) : attachments?.length ? JSON.stringify(attachments) : null, meta ? JSON.stringify(meta) : null];
  if (!files.length) return (await one<{ id: number }>(insert, params))?.id ?? null;
  // Tin và các dòng tệp ghi cùng một giao dịch: không có tin treo thiếu tệp
  return withTx(async (client) => {
    const r = await client.query<{ id: number }>(insert, params);
    const id = r.rows[0]?.id;
    if (id === undefined) return null;
    for (const [i, f] of files.entries()) {
      await client.query(
        'INSERT INTO outgoing_attachments (id, message_id, position, kind, file_name, mime, size_bytes, sha256, storage_path) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [f.id, id, i, f.kind, f.name, f.mime, f.size, f.sha256, f.path],
      );
    }
    return Number(id);
  });
}

/**
 * quiet: tin gửi hàng loạt không đụng tới hội thoại (giữ thứ tự danh sách, dòng xem trước và số tin chưa đọc), để khách đang chờ thật
 * không bị đẩy xuống; tin vẫn hiện trong khung chat.
 */
export async function markOutgoing(messageId: number, status: 'sent' | 'failed' | 'unknown', externalIdIn: string | null, error: string | null, extraIds: string[] = [], quiet = false): Promise<void> {
  const externalId = externalIdIn || null; // kênh không trả id: để trống, tin dội về ghép theo nội dung
  const upd = () => query(`UPDATE messages SET send_status=$2, external_id=COALESCE($3, external_id), send_error=$4 WHERE id=$1`, [messageId, status, externalId, error]);
  try {
    await upd();
  } catch (e) {
    if ((e as { code?: string }).code !== '23505' || !externalId) throw e;
    // App sàn đẩy tin dội về trước khi kịp ghi id: bỏ dòng dội về trùng rồi ghi lại
    await query('DELETE FROM messages WHERE external_id=$2 AND id <> $1 AND conversation_id = (SELECT conversation_id FROM messages WHERE id=$1)', [messageId, externalId]);
    await upd();
  }
  if (extraIds.length) {
    // Mã tin của các phần sau (mỗi tệp một mã): ghi lại để tin dội về được nhận ra; dội về trước thì bỏ dòng đó đi
    await query('DELETE FROM messages WHERE external_id = ANY($2::text[]) AND id <> $1 AND conversation_id = (SELECT conversation_id FROM messages WHERE id=$1)', [messageId, extraIds]);
    await query('INSERT INTO outgoing_message_ids (external_id, message_id) SELECT unnest($2::text[]), $1 ON CONFLICT DO NOTHING', [messageId, extraIds]);
  }
  if (status === 'sent' && !quiet) {
    await query(
      `UPDATE conversations c SET last_message_at = now(), last_preview = left(COALESCE(NULLIF(m.text, ''), CASE WHEN m.meta->>'product_id' IS NOT NULL THEN 'Đã gửi thẻ sản phẩm' WHEN m.meta ? 'order_card' THEN 'Đã gửi thẻ đơn hàng' WHEN m.meta ? 'product_cards' THEN 'Đã gửi thẻ sản phẩm' WHEN m.attachments->0->>'type' = 'image' THEN 'Đã gửi ảnh' WHEN m.attachments IS NOT NULL THEN 'Đã gửi tệp' ELSE '' END), 140), unread = 0, updated_at = now()
       FROM messages m WHERE m.id=$1 AND c.id = m.conversation_id`,
      [messageId],
    );
  }
}

/**
 * Ghi địa chỉ ảnh trên máy chủ nền tảng vào các tệp của tin vừa gửi (urls cùng thứ tự với tệp; null = chưa có). Giữ nguyên file_id:
 * tệp trên máy chủ vẫn dùng tới khi việc dọn hằng đêm thay bằng địa chỉ này.
 */
export async function setAttachmentUrls(messageId: number, urls: (string | null)[]): Promise<void> {
  await query(
    `UPDATE messages SET attachments = (
       SELECT jsonb_agg(CASE WHEN u.url IS NOT NULL AND t.e ? 'file_id' THEN t.e || jsonb_build_object('url', u.url) ELSE t.e END ORDER BY t.ord)
       FROM jsonb_array_elements(messages.attachments) WITH ORDINALITY AS t(e, ord) LEFT JOIN unnest($2::text[]) WITH ORDINALITY AS u(url, ord) ON u.ord = t.ord)
     WHERE id=$1 AND jsonb_typeof(attachments) = 'array'`,
    [messageId, urls],
  );
}

/** Đánh dấu loại tin gửi đi do việc tự động tạo (private_reply, comment_reply, broadcast) để khung chat ghi rõ. */
export async function setMessageKind(messageId: number, kind: string): Promise<void> {
  await query(`UPDATE messages SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('message_type', $2::text) WHERE id=$1`, [messageId, kind]);
}

export async function outgoingByKey(idempotencyKey: string): Promise<{ id: number; send_status: string; external_id: string | null; text: string } | null> {
  const r = await one<{ id: number; send_status: string; external_id: string | null; text: string }>('SELECT id, send_status, external_id, text FROM messages WHERE idempotency_key=$1', [idempotencyKey]);
  return r ? { ...r, id: Number(r.id) } : null;
}

/** Tin khách này đã có kết quả cuối chưa (nháp, đã gửi, chuyển người, bị chặn, bỏ qua theo luật). Lượt 'error'/'sending' chưa tính. */
export async function customerMessageHandled(pageId: number, messageId: string): Promise<boolean> {
  return (await one("SELECT 1 FROM turns WHERE page_id=$1 AND message_id=$2 AND outcome IN ('drafted','sent','handoff','blocked','skipped') LIMIT 1", [pageId, messageId])) !== null;
}

/** Các tin khách nhắn sau tin `messageId` trong cùng hội thoại (khách nhắn tiếp trong lúc bot soạn câu trả lời cho tin đó). */
export async function newerCustomerMessages(conversationId: number, messageId: string): Promise<{ text: string; attachments: { type: string; url?: string }[]; meta: Record<string, unknown> | null }[]> {
  return query(
    `SELECT n.text, COALESCE(n.attachments, '[]'::jsonb) AS attachments, n.meta FROM messages n
      WHERE n.conversation_id = $1 AND n.sender = 'customer'
        AND n.id > (SELECT id FROM messages WHERE conversation_id = $1 AND external_id = $2 ORDER BY id LIMIT 1)
      ORDER BY n.id`,
    [conversationId, messageId],
  );
}

/** Ngay trước khi gửi: hội thoại vẫn do bot giữ (nhân viên chưa nhận trong lúc AI soạn). */
export async function stillBotOwned(conversationId: number): Promise<boolean> {
  return (await one("SELECT 1 FROM conversations WHERE id=$1 AND status IN ('bot','draft') AND assignee_user_id IS NULL", [conversationId])) !== null;
}

/** Ghi tên khách lấy từ nền tảng khi hội thoại chưa có tên. */
export async function setCustomerName(conversationId: number, name: string): Promise<void> {
  await query('UPDATE conversations SET customer_name=$2 WHERE id=$1 AND customer_name IS NULL', [conversationId, name]);
}

/** Hồ sơ khách tra từ nền tảng: tên chỉ điền khi còn trống; ảnh ghi đè (địa chỉ cũ có thể đã hết hạn). Luôn ghi giờ tra để không tra lại mỗi tin. */
export async function setCustomerProfile(conversationId: number, name: string | null, avatarUrl: string | null): Promise<void> {
  await query(
    'UPDATE conversations SET customer_name=COALESCE(customer_name,$2), customer_avatar_url=COALESCE($3::text,customer_avatar_url), customer_avatar_at=now() WHERE id=$1',
    [conversationId, name, avatarUrl],
  );
}

/** Logo gian do app nguồn gửi kèm sự kiện. Chỉ điền khi gian chưa có logo hoặc đang dùng địa chỉ ngoài đã đổi; logo tải tay (đã lưu tệp) và gian Meta thì giữ nguyên. */
export async function setAccountLogo(pageId: number, url: string): Promise<void> {
  await query(
    `UPDATE pages SET avatar_url=$2, avatar_updated_at=now()
     WHERE id=$1 AND channel_kind <> 'meta' AND (avatar_url IS NULL OR (avatar_url NOT LIKE 'local:%' AND avatar_url <> $2))`,
    [pageId, url],
  );
}

/** Sự kiện hỏng hết lượt thử: chuyển hội thoại cho nhân viên để khách không bị bỏ rơi. */
export async function handoffByExternal(pageKey: string, externalConvId: string, note: string): Promise<boolean> {
  const rows = await query(
    `UPDATE conversations c SET status='staff', handoff_note=$3, draft_turn_id=NULL, waiting_since=COALESCE(c.waiting_since, now()), updated_at=now()
     FROM pages p WHERE p.pancake_page_id=$1 AND c.page_id=p.id AND c.external_id=$2 AND c.status IN ('bot','draft') RETURNING c.id`,
    [pageKey, externalConvId, note],
  );
  for (const r of rows as { id: number }[]) await noticeHandoff(Number(r.id), note.slice(0, 200));
  return rows.length > 0;
}

export const inboxRepo = { pageKeyFor, ingest, applyBackfillState, context, setStatus, startWaiting, reopenByCustomer, claimForReply, markRead, setDraft, flagCheck, draftOrderTouchedSince, insertOutgoing, markOutgoing, setMessageKind, handoffToStaff, botHandoff, releaseToBotOnNext, releaseHeldToBot, outgoingByKey, customerMessageHandled, stillBotOwned, newerCustomerMessages, handoffByExternal, setCustomerName, setCustomerProfile, setAccountLogo };
export type InboxRepo = typeof inboxRepo;
