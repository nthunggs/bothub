// Hộp thư nhân viên: danh sách hội thoại, xem tin, duyệt nháp, trả lời, chia việc (nhận, nhả, giao, đóng), ảnh khách.
import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getSetting, one, query } from '../../db/index.js';
import { checkAction, heldBy, type Holder, type InboxAction } from '../../inbox/assign-rules.js';
import { MAX_FILE_BYTES, MAX_FILES, MAX_IMAGE_BYTES, MAX_UPLOAD_BODY_BYTES, removeStored, sniffFile, storeFile, type OutgoingFile, type Sniffed } from '../../inbox/attachments.js';
import { allowedMediaUrl, fetchMedia } from '../../inbox/media.js';
import { refreshMetaImageUrl, resolveFileRedirect } from '../../inbox/media-refresh.js';
import { PROFILE_LINK_ERROR, resolveCustomerProfileLink } from '../../inbox/customer-profile-link.js';
import { credentialFor } from '../../channels/meta/send.js';
import { fetchWhatsappMedia } from '../../channels/whatsapp/media.js';
import { adoptSentMedia } from '../../inbox/qr-sent-media.js';
import { translateOutgoingForStaff, type TranslatorOutResult } from '../../lib/translate/translator.js';
import { translateStaffDirect, type StaffDirectResult } from '../../inbox/lark-forward/staff-direct.js';
import { log } from '../logger.js';
import { recordAskIfLink } from '../../inbox/google-review-ask.js';
import { inboxRepo, setAttachmentUrls } from '../../inbox/repo.js';
import { autoLikeAfterReply } from '../../inbox/comment-auto-like.js';
import { humanAgentChoiceFor } from '../../inbox/human-agent.js';
import { dueSql, unansweredSql } from '../../inbox/reply-window.js';
import { fetchQrFile, fetchQrMedia } from '../../channels/whatsapp-qr/client.js';
import { PRODUCT_CARD_SOURCES, PRODUCT_ID_RE, attachmentsRefusal, bridgeSourceOf, replyTextLimit, sendErrorNote, sendToChannel } from '../../inbox/send.js';
import { isStickerImageUrl, listPackStickers, listStickerPacks, searchStickers, STICKER_ID_RE, StickerError } from '../../channels/meta/stickers.js';
import { isZaloStickerImageUrl, listZaloPackStickers, searchZaloStickerPacks, ZALO_STICKER_ID_RE } from '../../channels/bridge/zalo-stickers.js';
import { isShopeeStickerImageUrl, listShopeePackStickers, listShopeeStickerPacks, SHOPEE_STICKER_ID_RE } from '../../channels/bridge/shopee-stickers.js';
import { classifyStaffAction } from '../../worker/staff-action.js';
import { audit } from '../audit.js';
import { customerAvatarHandler, customerAvatarUrlSql } from '../customer-avatar.js';
import { applySignature } from '../pk-settings/registry.js';
import { fixTypedForPage } from '../staff-text-fix.js';
import { pageScopeSql, requireRole, roleForPage, type Role, type UserScope } from '../access.js';
import type { AppEnv, AuthUser } from '../auth-middleware.js';
import { HttpError, idParam, parseBody } from '../util.js';
import { notTagOnlySql } from '../../inbox/comment-tags.js';
import { LAST_REPLY_JOIN, SEEN_SQL } from '../unread-sql.js';
import { notIgnoredPostSql } from '../../inbox/ignored-posts.js';

/** Số đếm, âm báo của hộp thư không tính bình luận của bài đã đặt "Bỏ qua bình luận" */
const NOT_IGNORED = notIgnoredPostSql('c');
import { outgoingFileRoutes } from './outgoing-files.js';

export const inboxRoutes = new Hono<AppEnv>();
inboxRoutes.route('/', outgoingFileRoutes);

const STATUSES = ['bot', 'draft', 'staff', 'closed'] as const;
export const DEFAULT_WAIT_MINUTES = 15;

/** Số phút chờ nhân viên trước khi báo đỏ và báo Lark (cài đặt inbox_wait_minutes). */
async function waitMinutes(): Promise<number> {
  const v = await getSetting<unknown>('inbox_wait_minutes', DEFAULT_WAIT_MINUTES);
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? v : DEFAULT_WAIT_MINUTES;
}

/**
 * Chưa đọc của riêng một người (me = số thứ tự tham số chứa id người đó): tin khách đến sau mốc người đó đọc lần cuối.
 * Chưa mở lần nào thì tính từ tin bot hoặc nhân viên gần nhất, để người mới không thấy cả lịch sử là chưa đọc.
 * Chỉ tính cho hội thoại đang nhân viên giữ hoặc có tin khách trong 7 ngày (các hội thoại cũ hơn không cần đếm).
 * Mốc so với created_at (giờ máy chủ nhận) chứ không phải giờ của sàn, tránh lệch đồng hồ.
 */
/** Nhãn của một hội thoại (bí danh c) thành mảng JSON [{id, name, tone}], xếp theo tên. */
const LABELS_SQL = `COALESCE((SELECT json_agg(json_build_object('id', l.id, 'name', l.name, 'tone', l.tone) ORDER BY l.name_key)
  FROM conversation_labels cl JOIN labels l ON l.id = cl.label_id WHERE cl.conversation_id = c.id), '[]'::json)`;

const unreadJoin = (me: number): string => `
  LEFT JOIN conversation_reads rd ON rd.conversation_id = c.id AND rd.user_id = $${me}${LAST_REPLY_JOIN}
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS n FROM messages m
    WHERE m.conversation_id = c.id AND m.sender = 'customer'
      AND (m.meta->>'backfill') IS DISTINCT FROM 'true' AND ${notTagOnlySql('m')}
      AND (c.status IN ('staff','draft') OR c.last_customer_at > now() - interval '7 days')
      AND m.created_at > ${SEEN_SQL}
  ) un ON true`;

inboxRoutes.get('/summary', async (c) => {
  // Mỗi người chỉ đếm hội thoại của gian trong phạm vi được giao
  const user = c.get('user');
  const scope = pageScopeSql(user, 'p');
  const scopeMe = pageScopeSql(user, 'p', { param: 2 });
  const byStatus = await query<{ status: string; n: number }>(
    `SELECT c.status, count(*)::int AS n FROM conversations c JOIN pages p ON p.id = c.page_id WHERE c.status <> 'closed' AND ${NOT_IGNORED} AND ${scope.sql} GROUP BY c.status`,
    scope.params,
  );
  const byPage = await query<{ page_id: number; unread: number; open: number }>(
    `SELECT c.page_id, COALESCE(sum(un.n),0)::int AS unread, count(*)::int AS open
     FROM conversations c JOIN pages p ON p.id = c.page_id ${unreadJoin(1)}
     WHERE c.status <> 'closed' AND ${NOT_IGNORED} AND ${scopeMe.sql} GROUP BY c.page_id`,
    [user.id, ...scopeMe.params],
  );
  const counts = await one<{ mine: number; unassigned: number; needs_check: number; unanswered: number; due: number }>(
    `SELECT count(*) FILTER (WHERE c.assignee_user_id = $1 AND c.status <> 'closed')::int AS mine,
            count(*) FILTER (WHERE c.status = 'staff' AND c.assignee_user_id IS NULL)::int AS unassigned,
            count(*) FILTER (WHERE c.needs_check AND c.status <> 'closed')::int AS needs_check,
            count(*) FILTER (WHERE c.status <> 'closed' AND ${unansweredSql('c')})::int AS unanswered,
            count(*) FILTER (WHERE c.status <> 'closed' AND ${dueSql('c', 'p')})::int AS due
     FROM conversations c JOIN pages p ON p.id = c.page_id WHERE ${NOT_IGNORED} AND ${scopeMe.sql}`,
    [user.id, ...scopeMe.params],
  );
  // Tin khách mới nhất trong phạm vi: giao diện thấy số này tăng thì phát âm báo
  const latest = await one<{ id: number | null }>(
    `SELECT max(m.id) AS id FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id
     WHERE m.sender = 'customer' AND (m.meta->>'backfill') IS DISTINCT FROM 'true' AND m.created_at > now() - interval '1 day' AND c.status <> 'closed' AND ${NOT_IGNORED} AND ${scope.sql}`,
    scope.params,
  );
  // Tin đó của ai, gian nào: giao diện dùng cho thông báo máy tính (tra theo khoá chính, id đã nằm trong phạm vi)
  const latestInfo = latest?.id
    ? await one<{ conversation_id: number; customer_name: string | null; page_code: string | null; page_name: string; platform: string; preview: string }>(
        `SELECT c.id AS conversation_id, c.customer_name, p.code AS page_code, p.name AS page_name, p.platform, left(m.text, 120) AS preview
         FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id WHERE m.id=$1`,
        [latest.id],
      )
    : null;
  return c.json({
    by_status: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
    by_page: byPage,
    needs_check: counts?.needs_check ?? 0,
    mine: counts?.mine ?? 0,
    unassigned: counts?.unassigned ?? 0,
    unanswered: counts?.unanswered ?? 0,
    due: counts?.due ?? 0,
    latest: latestInfo ? { ...latestInfo, conversation_id: Number(latestInfo.conversation_id) } : null,
    unread_total: byPage.reduce((a, r) => a + r.unread, 0),
    last_customer_message_id: latest?.id ?? null,
    wait_minutes: await waitMinutes(),
  });
});

inboxRoutes.get('/conversations', async (c) => {
  const q = z.object({
    status: z.enum(STATUSES).optional(),
    page_ids: z.string().regex(/^\d+(,\d+)*$/).optional(),
    q: z.string().trim().max(80).optional(),
    needs_check: z.enum(['1']).optional(),
    mine: z.enum(['1']).optional(),
    unassigned: z.enum(['1']).optional(),
    assignee: z.coerce.number().int().positive().optional(),
    unanswered: z.enum(['1']).optional(),
    due: z.enum(['1']).optional(),
    label: z.coerce.number().int().positive().optional(),
    since_days: z.coerce.number().int().min(1).max(365).optional(),
    before: z.string().datetime().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  }).safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, 'Tham số không hợp lệ');
  const { status, page_ids, q: text, needs_check, mine, unassigned, assignee, unanswered, due, label, since_days, before, limit } = q.data;
  const user = c.get('user');
  const scope = pageScopeSql(user, 'p', { param: 15 });
  const rows = await query(
    `SELECT c.id, c.page_id, p.name AS page_name, p.code AS page_code, p.platform, p.channel_kind, c.source, c.customer_name, ${customerAvatarUrlSql('c')} AS customer_avatar_url, c.status, c.last_preview,
            c.last_message_at, c.last_customer_at, COALESCE(un.n, 0) AS unread, c.needs_check, c.needs_check_note, c.handoff_note,
            c.assignee_user_id, c.assigned_at, c.waiting_since, u.display_name AS assignee, ${LABELS_SQL} AS labels
     FROM conversations c JOIN pages p ON p.id = c.page_id LEFT JOIN users u ON u.id = c.assignee_user_id ${unreadJoin(7)}
     WHERE ($1::text IS NULL OR c.status = $1) AND ($1::text IS NOT NULL OR c.status <> 'closed')
       AND ($2::bigint[] IS NULL OR c.page_id = ANY($2::bigint[]))
       AND ($3::text IS NULL OR c.customer_name ILIKE '%' || $3 || '%' OR c.last_preview ILIKE '%' || $3 || '%')
       AND (NOT $4::boolean OR c.needs_check)
       AND ($5::timestamptz IS NULL OR c.last_message_at < $5)
       AND (NOT $8::boolean OR c.assignee_user_id = $7)
       AND (NOT $9::boolean OR (c.status = 'staff' AND c.assignee_user_id IS NULL))
       AND ($10::bigint IS NULL OR c.assignee_user_id = $10)
       AND (NOT $11::boolean OR ${unansweredSql('c')})
       AND (NOT $12::boolean OR ${dueSql('c', 'p')})
       AND ($13::bigint IS NULL OR EXISTS (SELECT 1 FROM conversation_labels cl WHERE cl.conversation_id = c.id AND cl.label_id = $13))
       AND ($14::int IS NULL OR c.last_customer_at > now() - make_interval(days => $14::int))
       AND ${scope.sql}
     ORDER BY c.last_message_at DESC NULLS LAST LIMIT $6`,
    [status ?? null, page_ids ? page_ids.split(',').map(Number) : null, text ?? null, needs_check === '1', before ?? null, limit, user.id, mine === '1', unassigned === '1', assignee ?? null, unanswered === '1', due === '1', label ?? null, since_days ?? null, ...scope.params],
  );
  return c.json({ conversations: rows });
});

/** Người đang giữ hội thoại và lúc nhận, đúng dạng checkAction cần. */
export interface LoadedConv {
  code: string | null;
  id: number;
  page_id: number;
  external_id: string;
  status: string;
  draft_turn_id: number | null;
  channel_kind: string;
  platform: string;
  account: string;
  page_name: string;
  assignee_user_id: number | null;
  assignee_name: string | null;
  assigned_at: string | null;
  /** Vai của người gọi trên gian này */
  role: Role;
}

const holderOf = (conv: LoadedConv): Holder => ({ id: conv.assignee_user_id, name: conv.assignee_name, since: conv.assigned_at });

/** Nạp hội thoại; người ngoài phạm vi gian của hội thoại này nhận 404 như thể nó không tồn tại. */
export async function loadConv(id: number, user: AuthUser): Promise<LoadedConv> {
  const conv = await one<Omit<LoadedConv, 'role'>>(
    `SELECT p.code, c.id, c.page_id, c.external_id, c.status, c.draft_turn_id, p.channel_kind, p.platform, p.external_id AS account, p.name AS page_name,
            c.assignee_user_id, u.display_name AS assignee_name, c.assigned_at
     FROM conversations c JOIN pages p ON p.id = c.page_id LEFT JOIN users u ON u.id = c.assignee_user_id WHERE c.id=$1`,
    [id],
  );
  const role = conv ? roleForPage(user, conv.code) : null;
  if (!conv || role === null) throw new HttpError(404, 'Không thấy hội thoại');
  return {
    ...conv, role, id: Number(conv.id), draft_turn_id: conv.draft_turn_id === null ? null : Number(conv.draft_turn_id),
    assignee_user_id: conv.assignee_user_id === null ? null : Number(conv.assignee_user_id),
  };
}

/** Kiểm quyền thao tác theo vai và người đang giữ; không được thì ném 403/409 kèm lời nhắn. */
export function guard(conv: LoadedConv, user: AuthUser, action: InboxAction): { takeover: boolean } {
  const v = checkAction(conv.role, action, holderOf(conv), user.id);
  if (!v.ok) throw new HttpError(v.status, v.message, v.status === 409 ? { code: 'held' } : undefined);
  return { takeover: v.takeover };
}

const changedMeanwhile = (): HttpError => new HttpError(409, 'Hội thoại vừa đổi người xử lý, tải lại rồi thử tiếp', { code: 'held' });

/** Ảnh đại diện khách (ngoài phạm vi gian hoặc hết hạn/lỗi thì 404 để giao diện giữ chữ cái). */
inboxRoutes.get('/conversations/:id/avatar', customerAvatarHandler());

inboxRoutes.get('/conversations/:id', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const scope = pageScopeSql(user, 'p', { param: 3 });
  const conv = await one(
    `SELECT c.id, c.page_id, c.external_id, c.source, c.customer_external_id, c.customer_name, c.status, c.assignee_user_id, c.assigned_at, c.waiting_since,
            c.draft_turn_id, c.needs_check, c.needs_check_note, c.handoff_note, c.last_message_at, c.last_customer_at, c.last_preview, c.meta,
            COALESCE(un.n, 0) AS unread, p.name AS page_name, p.code AS page_code, p.platform, p.channel_kind, u.display_name AS assignee,
            c.note, c.note_at, nu.display_name AS note_by_name, ${LABELS_SQL} AS labels
     FROM conversations c JOIN pages p ON p.id = c.page_id LEFT JOIN users u ON u.id = c.assignee_user_id LEFT JOIN users nu ON nu.id = c.note_by ${unreadJoin(2)}
     WHERE c.id=$1 AND ${scope.sql}`,
    [id, user.id, ...scope.params],
  );
  if (!conv) throw new HttpError(404, 'Không thấy hội thoại');
  const messages = await query(
    `SELECT m.id, m.sender, m.text, m.attachments, m.at, m.send_status, m.send_error, u.display_name AS staff_name
     FROM messages m LEFT JOIN users u ON u.id = m.staff_user_id WHERE m.conversation_id=$1 ORDER BY m.at DESC, m.id DESC LIMIT 100`,
    [id],
  );
  const draft = (conv as { draft_turn_id: number | null }).draft_turn_id
    ? await one('SELECT id, draft_text, confidence, outcome_reason, platform_rule_note, route, created_at FROM turns WHERE id=$1', [(conv as { draft_turn_id: number }).draft_turn_id])
    : null;
  return c.json({ conversation: conv, messages: messages.reverse(), draft, role: roleForPage(user, (conv as { page_code: string | null }).page_code) });
});

inboxRoutes.post('/conversations/:id/read', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  await loadConv(id, user);
  await inboxRepo.markRead(id, user.id);
  return c.json({ ok: true });
});

const clientKeySchema = z.string().regex(/^[A-Za-z0-9._:-]{8,64}$/);

interface Upload {
  name: string;
  /** Phần tệp của multipart (đã nằm trong bộ nhớ); đọc từng tệp một khi cần, không nhân bản cả lô */
  blob: Blob;
}

interface ReplyInput {
  typed: string;
  approve_draft: boolean;
  client_key?: string;
  uploads: Upload[];
  /** Thẻ sản phẩm của gian (Shopee, TikTok Seller): gửi thẻ thay chữ, `typed` rỗng */
  productId?: string;
  /** Nhãn dán Messenger (mã và ảnh trong kho của Meta): gửi thay chữ, `typed` rỗng */
  sticker?: { id: string; url: string };
  /** Mẫu trả lời nhanh (chèn nguyên, hoặc sửa mà nội dung trùng mẫu): Translate không dịch */
  isTemplate?: boolean;
}

/** App nguồn cũ chưa biết `product_id` (từ chối thân tin rỗng hoặc trả 400): báo nhân viên dùng Chèn link, không thử lại. */
const PRODUCT_UNSUPPORTED_RE = /^(http_400|unsupported|not_supported|bad_request|invalid_[a-z_]*|empty_text|text_required)$/;

/** Dựng chữ + tệp của lần gửi; mọi tệp đã được nhận dạng theo nội dung, sai thì dừng trước khi đụng vào hội thoại. */
async function checkUploads(uploads: Upload[]): Promise<{ upload: Upload; sniffed: Sniffed }[]> {
  const out: { upload: Upload; sniffed: Sniffed }[] = [];
  // Lần lượt từng tệp: bộ đệm của tệp trước được thả trước khi đọc tệp sau
  for (const upload of uploads) {
    const sniffed = sniffFile(Buffer.from(await upload.blob.arrayBuffer()), upload.name);
    if (!sniffed.ok) throw new HttpError(400, sniffed.error);
    out.push({ upload, sniffed });
  }
  return out;
}

/** Nhân viên trả lời (chữ, kèm hoặc không kèm ảnh, tệp). approve_draft = gửi (có thể đã sửa) nháp của bot: bot tiếp tục; không thì nhân viên nhận hội thoại. */
async function staffReply(c: Context<AppEnv>, id: number, conv: LoadedConv, input: ReplyInput): Promise<Response> {
  const { typed, approve_draft, client_key, uploads, productId, sticker, isTemplate } = input;
  const user = c.get('user');
  // Tệp sai loại, quá lớn, hay kênh chưa nhận tệp: báo trước khi nhận hội thoại hay ghi tin nào
  const checked = await checkUploads(uploads);
  if (checked.length) {
    const refusal = attachmentsRefusal(conv.channel_kind, conv.platform, conv.external_id);
    if (refusal) throw new HttpError(400, refusal);
  }
  // Kênh có giới hạn ký tự riêng (bình luận TikTok 150): báo trước khi nhận hội thoại hay ghi tin, khỏi để lại dòng gửi hỏng
  const limit = replyTextLimit(conv.channel_kind, conv.platform);
  const typedLen = [...typed].length;
  if (typedLen > limit) throw new HttpError(400, `${conv.channel_kind === 'threads' ? 'Câu trả lời Threads' : 'Bình luận TikTok'} tối đa ${limit} ký tự, tin đang ${typedLen} ký tự. Rút gọn rồi gửi lại.`, { code: 'text_too_long' });
  // Nhân viên bấm gửi trên tin nhắn Messenger/Instagram quá 24 giờ: gian bật thẻ Human Agent thì gửi bằng thẻ (tới 7 ngày); quá 7 ngày thì dừng trước khi nhận hội thoại
  const humanAgent = await humanAgentChoiceFor(conv);
  if (humanAgent === 'outside') throw new HttpError(409, sendErrorNote('meta_outside_human_window'), { code: 'meta_outside_human_window' });
  // Anh (người nhận đã cài) nhắn khách ở gian WhatsApp bật "Chuyển tin về Lark và tự dịch": khách viết tiếng Anh thì dịch sang tiếng Anh rồi gửi.
  // Dịch hỏng thì không gửi gì, chữ đã gõ giữ nguyên trong khung soạn. Nhân viên khác, gian khác: gửi đúng chữ đã gõ.
  let direct: StaffDirectResult = { applies: false };
  if (typed && !approve_draft && !productId && !sticker) {
    try {
      direct = await translateStaffDirect({ pageId: conv.page_id, platform: conv.platform, conversationId: id, userId: user.id, text: typed });
    } catch (e) {
      log.warn({ err: (e as Error).name, conversation: id }, 'Dịch tin gửi khách lỗi');
      throw new HttpError(409, 'Chưa gửi: chưa dịch được sang tiếng Anh lúc này. Chữ bạn gõ vẫn ở khung soạn, thử lại sau ít phút.', { code: 'translate_failed' });
    }
  }
  // Translate (công tắc theo tài khoản): các gian không thuộc luồng nhắn thẳng ở trên; khách viết tiếng nước ngoài thì dịch rồi gửi luôn.
  // Dịch hỏng thì không gửi gì, chữ vẫn ở khung soạn. Tin bot, tin hàng loạt, tin theo luật bình luận không đi qua đây.
  let viaTranslator: TranslatorOutResult = { applies: false };
  if (typed && !direct.applies && !approve_draft && !productId && !sticker) {
    try {
      viaTranslator = await translateOutgoingForStaff({ conversationId: id, pageId: conv.page_id, userId: user.id, text: typed, isTemplate });
    } catch (e) {
      log.warn({ err: (e as Error).name, conversation: id }, 'Translate: dịch tin gửi khách lỗi');
      throw new HttpError(409, 'Chưa gửi: Translate chưa dịch được lúc này. Chữ bạn gõ vẫn ở khung soạn, thử lại sau ít phút hoặc tắt Translate để gửi nguyên văn.', { code: 'translate_failed' });
    }
  }
  const translatedOut = direct.applies && direct.translated ? direct : viaTranslator.applies && viaTranslator.translated ? viaTranslator : null;
  if (!(await inboxRepo.claimForReply(id, user.id, !approve_draft))) {
    const now = await loadConv(id, user);
    throw new HttpError(409, heldBy(holderOf(now)), { code: 'held' });
  }
  const lastCustomer = await one<{ external_id: string | null }>("SELECT external_id FROM messages WHERE conversation_id=$1 AND sender='customer' ORDER BY at DESC LIMIT 1", [id]);
  // Một khoá cho mỗi lần soạn (giao diện gửi kèm): bấm đúp hay gửi lại cũng không ra hai tin
  if (!client_key && (await one("SELECT 1 FROM messages WHERE conversation_id=$1 AND sender='staff' AND send_status='sending' AND created_at > now() - interval '30 seconds'", [id]))) {
    throw new HttpError(409, 'Đang gửi tin trước, đợi một chút');
  }
  // Chữ ký của gian (Cài đặt > Công cụ), thêm ở máy chủ để mọi màn gửi tin đều giống nhau; tin chỉ có tệp thì không ký
  const sig = await one<{ value: unknown }>("SELECT value FROM page_settings WHERE page_id=$1 AND key='signature'", [conv.page_id]);
  // Tự sửa câu chữ (gian có bật) cho chữ nhân viên tự gõ, trước khi ký; nháp của bot được duyệt thì giữ nguyên chữ của bot
  const written = translatedOut ? translatedOut.text : typed && !approve_draft ? await fixTypedForPage(conv.page_id, typed, limit) : typed;
  const text = written ? applySignature(written, sig?.value, limit) : '';
  if (translatedOut && [...text].length > limit) throw new HttpError(400, `Bản dịch dài quá giới hạn của kênh (${limit} ký tự), rút ngắn tin rồi gửi lại.`);
  const idem = `staff:${client_key ?? randomUUID()}`;
  // Khoá đã dùng: dừng trước khi ghi tệp lên đĩa
  if (client_key && checked.length && (await inboxRepo.outgoingByKey(idem))) throw new HttpError(409, 'Tin này đã gửi');
  const stored: OutgoingFile[] = [];
  let msgId: number | null;
  try {
    for (const { upload, sniffed } of checked) stored.push(await storeFile(Buffer.from(await upload.blob.arrayBuffer()), sniffed, upload.name));
    msgId = await inboxRepo.insertOutgoing(
      id, 'staff', text, idem, user.id, stored,
      productId || humanAgent === 'human_agent' || translatedOut
        ? { ...(productId ? { message_type: 'item', product_id: productId } : {}), ...(humanAgent === 'human_agent' ? { human_agent: true } : {}), ...(translatedOut ? { original_vi: translatedOut.original } : {}) }
        : null,
      // Nhãn dán: lưu hình để khung chat hiện lại đúng nhãn dán đã gửi
      sticker ? [{ type: 'sticker', url: sticker.url, sticker_id: sticker.id }] : null,
    );
  } catch (e) {
    await removeStored(stored);
    throw e;
  }
  if (msgId === null) {
    await removeStored(stored);
    throw new HttpError(409, 'Tin này đã gửi');
  }
  const r = await sendToChannel({
    channel: conv.channel_kind, platform: conv.platform, account: conv.account, conversationExternalId: conv.external_id,
    replyToMessageId: lastCustomer?.external_id ?? null, text, idempotencyKey: idem, sentBy: 'staff', attachments: stored,
    ...(humanAgent === 'human_agent' ? { humanAgent: true } : {}),
    ...(productId ? { productId } : {}),
    ...(sticker ? { stickerId: sticker.id } : {}),
  });
  const cardUnsupported = !r.ok && productId !== undefined && PRODUCT_UNSUPPORTED_RE.test(r.error);
  if (r.ok) {
    await inboxRepo.markOutgoing(msgId, 'sent', r.messageId, null, r.extraIds ?? []);
    // Địa chỉ ảnh trên máy chủ sàn (Shopee, TikTok Shop): ghi cạnh tệp để việc dọn hằng đêm thay tệp trên máy chủ bằng địa chỉ này; lỗi ghi không ảnh hưởng tin đã gửi
    if (r.attachmentUrls) await setAttachmentUrls(msgId, r.attachmentUrls).catch(() => undefined);
    // WhatsApp quét mã: ảnh đã gửi xem lại bằng ảnh của WhatsApp, xoá bản trên máy chủ ngay; lỗi ghi thì giữ bản trên máy chủ (việc dọn retention xử lý sau)
    if (r.attachmentMediaIds) await adoptSentMedia(msgId, stored, r.attachmentMediaIds).catch((e: Error) => log.warn({ err: e.name, conversation: id }, 'Chưa chuyển ảnh đã gửi sang ảnh WhatsApp'));
  } else if (cardUnsupported) await inboxRepo.markOutgoing(msgId, 'failed', null, 'product_card_not_supported');
  else {
    await inboxRepo.markOutgoing(msgId, r.unknownOutcome ? 'unknown' : 'failed', null, r.error);
    if (r.unknownOutcome) await inboxRepo.flagCheck(id, sendErrorNote(r.error));
    // Duyệt nháp mà gửi lỗi: người duyệt giữ hội thoại ở trạng thái nhân viên, bot không tự gửi hay ghi đè nháp
    if (approve_draft) await inboxRepo.setStatus(id, 'staff', { assignee: user.id, handoffNote: 'gửi nháp lỗi, nhân viên xử lý' });
  }
  if (r.ok) await inboxRepo.markRead(id, user.id);
  // Tin có link đánh giá Google của cửa hàng: ghi một lượt xin đánh giá cho người gửi (lỗi ghi không ảnh hưởng tin đã gửi)
  if (r.ok && text.includes('http')) {
    const who = await one<{ customer_name: string | null }>('SELECT customer_name FROM conversations WHERE id=$1', [id]).catch(() => null);
    await recordAskIfLink({ id, customerName: who?.customer_name ?? null }, user.id, text);
  }
  // Cài đặt "Tự động thích bình luận khi trả lời": chạy nền, không làm chậm hay làm hỏng tin vừa gửi
  if (r.ok) {
    void autoLikeAfterReply(conv, user.id)
      .then((commentId) => (commentId ? audit(user.id, 'COMMENT_LIKE', 'conversation', id, undefined, { comment_id: commentId, ok: true, auto: true }) : undefined))
      .catch(() => undefined);
  }
  if (r.ok && approve_draft && conv.draft_turn_id) {
    const draft = await one<{ draft_text: string | null }>('SELECT draft_text FROM turns WHERE id=$1', [conv.draft_turn_id]);
    if (draft?.draft_text) await query('UPDATE turns SET staff_action=$2, staff_final_text=$3 WHERE id=$1 AND staff_action IS NULL', [conv.draft_turn_id, classifyStaffAction(draft.draft_text, typed), typed]); // so với chữ nhân viên gõ, chưa có chữ ký
    await inboxRepo.setStatus(id, 'bot');
  } else if (r.ok) {
    if (conv.draft_turn_id) await query("UPDATE turns SET staff_action='discarded', staff_final_text=$2 WHERE id=$1 AND staff_action IS NULL", [conv.draft_turn_id, typed]);
    await inboxRepo.setStatus(id, 'staff', { assignee: user.id });
  }
  // Nhật ký: số tệp, loại, dung lượng; không ghi tên hay nội dung tệp
  await audit(user.id, approve_draft ? 'INBOX_APPROVE' : 'INBOX_REPLY', 'conversation', id, undefined, {
    ok: r.ok, error: r.ok ? undefined : r.error,
    ...(stored.length ? { files: stored.map((f) => ({ kind: f.kind, mime: f.mime, size: f.size })) } : {}),
    ...(productId ? { product_id: productId } : {}),
    ...(sticker ? { sticker_id: sticker.id } : {}),
  });
  if (cardUnsupported) throw new HttpError(400, 'App nguồn chưa hỗ trợ gửi thẻ, dùng Chèn link', { code: 'product_unsupported' });
  if (!r.ok) throw new HttpError(r.unknownOutcome ? 409 : 502, sendErrorNote(r.error));
  // Trả chữ đã gửi thật (sau tự sửa câu chữ và chữ ký) để giao diện ghép bong bóng tạm với tin thật, không hiện hai bong bóng
  return c.json({ ok: true, text });
}

inboxRoutes.post('/conversations/:id/reply', async (c) => {
  const id = idParam(c);
  // Tin chữ, hoặc thẻ sản phẩm (product_id, không kèm chữ, không dùng để duyệt nháp)
  const { text, approve_draft, client_key, product_id, is_template } = await parseBody(c, z.object({
    text: z.string().trim().max(2000).default(''),
    approve_draft: z.boolean().default(false),
    client_key: clientKeySchema.optional(),
    product_id: z.string().regex(PRODUCT_ID_RE, 'Mã sản phẩm không hợp lệ').optional(),
    is_template: z.boolean().default(false),
  }).refine((b) => (b.product_id ? b.text === '' && !b.approve_draft : b.text !== ''), { message: 'Nội dung trả lời đang trống' }));
  const user = c.get('user');
  const conv = await loadConv(id, user);
  // Không trả lời đè: người khác đang giữ thì từ chối; chưa ai giữ thì người gửi tự nhận (một câu UPDATE có điều kiện, chỉ một người thắng)
  guard(conv, user, 'reply');
  if (product_id) {
    const source = bridgeSourceOf(conv.channel_kind, conv.platform);
    if (!source || !PRODUCT_CARD_SOURCES.includes(source)) throw new HttpError(400, 'Chỉ gian Shopee, TikTok Seller gửi được thẻ sản phẩm');
  }
  return staffReply(c, id, conv, { typed: text, approve_draft, client_key, uploads: [], isTemplate: is_template, ...(product_id ? { productId: product_id } : {}) });
});

const TOO_LARGE_MSG = `Ảnh, tệp gửi lên quá lớn (tổng tối đa ${MAX_UPLOAD_BODY_BYTES / 1024 / 1024} MB)`;
const uploadTooLarge = (c: Context): Response => c.json({ error: TOO_LARGE_MSG }, 413);

/**
 * Đọc multipart có giới hạn, chỉ bắt đầu đọc khi được gọi (sau khi đã kiểm gian và quyền): đếm byte qua luồng, quá ngưỡng thì cắt ngay.
 * Không dùng middleware bodyLimit vì khi thiếu Content-Length nó đọc trước cả thân, kể cả của người không có quyền.
 */
export async function limitedFormData(c: Context, maxBytes = MAX_UPLOAD_BODY_BYTES, tooLarge: (c: Context) => Response = uploadTooLarge): Promise<FormData | Response> {
  const body = c.req.raw.body;
  if (!body) throw new HttpError(400, 'Nội dung gửi lên không đọc được');
  let seen = 0;
  let exceeded = false;
  const limited = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      seen += chunk.byteLength;
      if (seen > maxBytes) {
        exceeded = true;
        ctl.error(new Error('body_too_large'));
      } else ctl.enqueue(chunk);
    },
  }));
  try {
    return await new Response(limited, { headers: { 'content-type': c.req.header('content-type') ?? '' } }).formData();
  } catch {
    return exceeded ? tooLarge(c) : c.json({ error: 'Nội dung gửi lên không đọc được' }, 400);
  }
}
/** Mỗi người một lần tải tệp lên cùng lúc: một người gửi dồn không làm cạn bộ nhớ máy chủ. */
const uploadingNow = new Set<number>();

/**
 * Như /reply nhưng nhận multipart: text (có thể trống), approve_draft, client_key và các phần `files`.
 * Kiểm phạm vi gian và quyền trả lời trước khi đọc thân; thân bị cắt ở 30 MB (theo Content-Length, hoặc đếm byte khi đọc luồng).
 */
inboxRoutes.post('/conversations/:id/reply-files', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  if (Number(c.req.header('content-length') ?? 0) > MAX_UPLOAD_BODY_BYTES) return uploadTooLarge(c);
  const conv = await loadConv(id, user);
  guard(conv, user, 'reply');
  if (uploadingNow.has(user.id)) throw new HttpError(409, 'Đang tải ảnh, tệp lên, đợi xong rồi gửi tiếp', { code: 'busy' });
  uploadingNow.add(user.id);
  try {
    const read = await limitedFormData(c);
    if (read instanceof Response) return read;
    const form = read;
    const fields = z.object({
      text: z.string().trim().max(2000).default(''),
      approve_draft: z.enum(['true', 'false']).default('false'),
      client_key: clientKeySchema.optional(),
      is_template: z.enum(['true', 'false']).default('false'),
    }).safeParse({
      text: form.get('text') ?? undefined,
      approve_draft: form.get('approve_draft') ?? undefined,
      client_key: form.get('client_key') ?? undefined,
      is_template: form.get('is_template') ?? undefined,
    });
    if (!fields.success) throw new HttpError(400, 'Dữ liệu gửi lên không hợp lệ');
    const parts = form.getAll('files').filter((v): v is File => typeof v !== 'string');
    if (parts.length === 0) throw new HttpError(400, 'Chưa chọn ảnh hay tệp nào');
    if (parts.length > MAX_FILES) throw new HttpError(400, `Gửi tối đa ${MAX_FILES} ảnh, tệp mỗi lần`);
    if (parts.some((f) => f.size > MAX_FILE_BYTES)) throw new HttpError(400, `Mỗi tệp tối đa ${MAX_FILE_BYTES / 1024 / 1024} MB, ảnh tối đa ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
    return await staffReply(c, id, conv, {
      typed: fields.data.text, approve_draft: fields.data.approve_draft === 'true', client_key: fields.data.client_key,
      uploads: parts.map((f) => ({ name: f.name, blob: f })), isTemplate: fields.data.is_template === 'true',
    });
  } finally {
    uploadingNow.delete(user.id);
  }
});

/** Kênh gửi được nhãn dán từ kho của nền tảng: hộp thư Messenger (kho của Meta), Zalo OA (kho của Zalo), Shopee (kho của Shopee). */
type StickerKind = 'messenger' | 'zalo_oa' | 'shopee';
const stickerKindOf = (conv: Pick<LoadedConv, 'channel_kind' | 'platform' | 'external_id'>): StickerKind | null => {
  if (conv.channel_kind === 'meta') return conv.platform === 'facebook' && conv.external_id.startsWith('m:') ? 'messenger' : null;
  const source = bridgeSourceOf(conv.channel_kind, conv.platform);
  return source === 'zalo_oa' || source === 'shopee' ? source : null;
};

// Kho nhãn dán cho hộp chọn ở ô soạn. Messenger: có q thì tìm nhãn dán theo từ khoá. Zalo: q lọc tên bộ. Không q: các bộ và nhãn dán của bộ đang chọn
inboxRoutes.get('/conversations/:id/stickers', async (c) => {
  const id = idParam(c);
  const q = z.object({ q: z.string().trim().max(60).default(''), pack: z.string().regex(/^[a-z0-9_]{3,60}$/).optional() }).safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, 'Tham số không hợp lệ');
  const kind = stickerKindOf(await loadConv(id, c.get('user')));
  if (!kind) throw new HttpError(400, 'Kênh này chưa gửi được nhãn dán');
  try {
    if (kind === 'messenger') {
      if (q.data.q.length >= 2) return c.json({ kind, packs: [], pack: null, stickers: await searchStickers(q.data.q) });
      const packs = await listStickerPacks();
      // Bộ được nhớ từ lần trước có thể đã bị Meta gỡ: không còn thì về bộ đầu
      const pack = q.data.pack && packs.some((p) => p.id === q.data.pack) ? q.data.pack : packs[0]?.id ?? null;
      return c.json({ kind, packs, pack, stickers: pack ? await listPackStickers(pack) : [] });
    }
    if (kind === 'shopee') {
      // Kho Shopee chỉ có khoảng mười bộ, không có tên tiếng Việt: không lọc theo từ khoá
      const packs = await listShopeeStickerPacks();
      const pack = q.data.pack && packs.some((p) => p.id === q.data.pack) ? q.data.pack : packs[0]?.id ?? null;
      return c.json({ kind, packs, pack, stickers: pack ? await listShopeePackStickers(pack) : [] });
    }
    const packs = await searchZaloStickerPacks(q.data.q);
    const pack = q.data.pack && packs.some((p) => p.id === q.data.pack) ? q.data.pack : packs[0]?.id ?? null;
    return c.json({ kind, packs, pack, stickers: pack ? await listZaloPackStickers(pack) : [] });
  } catch (e) {
    if (e instanceof StickerError) throw new HttpError(502, `Không tải được kho nhãn dán: ${e.message}`);
    throw e;
  }
});

inboxRoutes.post('/conversations/:id/reply-sticker', async (c) => {
  const id = idParam(c);
  const body = await parseBody(c, z.object({ sticker_id: z.string().max(90), sticker_url: z.string().max(1000), client_key: clientKeySchema.optional() }));
  const user = c.get('user');
  const conv = await loadConv(id, user);
  guard(conv, user, 'reply');
  const kind = stickerKindOf(conv);
  if (!kind) throw new HttpError(400, 'Kênh này chưa gửi được nhãn dán');
  // Mã và ảnh phải đúng dạng của kho nền tảng đó (ảnh lưu vào tin để khung chat hiện lại hình đã gửi)
  const valid = kind === 'messenger'
    ? STICKER_ID_RE.test(body.sticker_id) && isStickerImageUrl(body.sticker_url)
    : kind === 'shopee'
      ? SHOPEE_STICKER_ID_RE.test(body.sticker_id) && isShopeeStickerImageUrl(body.sticker_url)
      : ZALO_STICKER_ID_RE.test(body.sticker_id) && isZaloStickerImageUrl(body.sticker_url);
  if (!valid) throw new HttpError(400, 'Nhãn dán không hợp lệ');
  return staffReply(c, id, conv, { typed: '', approve_draft: false, client_key: body.client_key, uploads: [], sticker: { id: body.sticker_id, url: body.sticker_url } });
});

inboxRoutes.post('/conversations/:id/discard-draft', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  guard(conv, user, 'reply');
  if (!(await inboxRepo.claimForReply(id, user.id, true))) throw new HttpError(409, heldBy(holderOf(await loadConv(id, user))), { code: 'held' });
  if (conv.draft_turn_id) await query("UPDATE turns SET staff_action='discarded' WHERE id=$1 AND staff_action IS NULL", [conv.draft_turn_id]);
  await inboxRepo.setStatus(id, 'staff', { assignee: user.id, handoffNote: 'nhân viên bỏ nháp' });
  return c.json({ ok: true });
});

// ---- Chia việc ----

/** Nhận xử lý. Chăm sóc khách chỉ nhận được hội thoại chưa ai giữ; trưởng nhóm trở lên "Nhận lại" được từ bất kỳ ai (có ghi nhật ký). */
inboxRoutes.post('/conversations/:id/take', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  if (conv.status === 'closed') throw new HttpError(409, 'Hội thoại đã xong. Bấm "Mở lại" nếu cần xử lý tiếp.');
  const { takeover } = guard(conv, user, 'take');
  const note = takeover ? `${user.display_name} nhận lại từ ${conv.assignee_name ?? 'nhân viên khác'}` : 'nhân viên nhận xử lý';
  if (!(await inboxRepo.setStatus(id, 'staff', { assignee: user.id, expectAssignee: conv.assignee_user_id, handoffNote: note }))) throw changedMeanwhile();
  // Nháp đang chờ duyệt không còn dùng: ghi như khi bấm "Bỏ"
  if (conv.draft_turn_id) await query("UPDATE turns SET staff_action='discarded' WHERE id=$1 AND staff_action IS NULL", [conv.draft_turn_id]);
  await audit(user.id, takeover ? 'INBOX_TAKEOVER' : 'INBOX_TAKE', 'conversation', id, { assignee: conv.assignee_user_id }, { assignee: user.id });
  return c.json({ ok: true });
});

/** Nhả lại: bỏ người giữ, hội thoại về "Chờ nhân viên" (bot vẫn im). */
inboxRoutes.post('/conversations/:id/release', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  if (conv.status !== 'staff') throw new HttpError(409, 'Chỉ nhả lại được hội thoại đang do nhân viên xử lý');
  guard(conv, user, 'release');
  if (!(await inboxRepo.setStatus(id, 'staff', { assignee: null, expectAssignee: conv.assignee_user_id, handoffNote: 'nhân viên nhả lại, chờ người nhận' }))) throw changedMeanwhile();
  await audit(user.id, 'INBOX_RELEASE', 'conversation', id, { assignee: conv.assignee_user_id }, { assignee: null });
  return c.json({ ok: true });
});

/** Giao lại cho bot. */
inboxRoutes.post('/conversations/:id/to-bot', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  if (conv.status === 'closed') throw new HttpError(409, 'Hội thoại đã xong');
  guard(conv, user, 'to_bot');
  if (!(await inboxRepo.setStatus(id, 'bot', { expectAssignee: conv.assignee_user_id }))) throw changedMeanwhile();
  await audit(user.id, 'INBOX_TO_BOT', 'conversation', id, { assignee: conv.assignee_user_id });
  return c.json({ ok: true });
});

/** "Xong": đóng hội thoại, giữ tên người xử lý để xem lại. Khách nhắn tiếp thì tự mở lại. */
inboxRoutes.post('/conversations/:id/close', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  if (conv.status === 'closed') return c.json({ ok: true });
  guard(conv, user, 'close');
  if (!(await inboxRepo.setStatus(id, 'closed', { expectAssignee: conv.assignee_user_id }))) throw changedMeanwhile();
  await audit(user.id, 'INBOX_CLOSE', 'conversation', id, { status: conv.status, assignee: conv.assignee_user_id });
  return c.json({ ok: true });
});

/** Mở lại hội thoại đã xong: về nhân viên (người giữ cũ nếu có, không thì "Chờ nhân viên"). */
inboxRoutes.post('/conversations/:id/reopen', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  if (conv.status !== 'closed') throw new HttpError(409, 'Hội thoại chưa đóng');
  guard(conv, user, 'reopen');
  if (!(await inboxRepo.setStatus(id, 'staff', { expectAssignee: conv.assignee_user_id, handoffNote: 'mở lại sau khi đã xong' }))) throw changedMeanwhile();
  await audit(user.id, 'INBOX_REOPEN', 'conversation', id, { assignee: conv.assignee_user_id });
  return c.json({ ok: true });
});

/** Người dùng và phạm vi của họ, để biết ai có quyền với một gian. */
async function loadSubject(userId: number): Promise<{ id: number; display_name: string; subject: { role: AuthUser['role']; scopes: UserScope[] } } | null> {
  const u = await one<{ id: number; display_name: string; role: AuthUser['role'] }>('SELECT id, display_name, role FROM users WHERE id=$1 AND active', [userId]);
  if (!u) return null;
  const rows = await query<{ role: UserScope['role']; all_pages: boolean; page_codes: string[] }>('SELECT role, all_pages, page_codes FROM user_scopes WHERE user_id=$1', [userId]);
  return { id: Number(u.id), display_name: u.display_name, subject: { role: u.role, scopes: rows.map((r) => ({ role: r.role, all: r.all_pages, codes: r.page_codes })) } };
}

/** Người giao việc được cho một hội thoại (ai có quyền với gian đó). Trưởng nhóm trở lên. */
inboxRoutes.get('/conversations/:id/assignable', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  guard(conv, user, 'assign');
  const users = await query<{ id: number; display_name: string; role: AuthUser['role'] }>('SELECT id, display_name, role FROM users WHERE active ORDER BY display_name');
  const scopes = await query<{ user_id: number; role: UserScope['role']; all_pages: boolean; page_codes: string[] }>('SELECT user_id, role, all_pages, page_codes FROM user_scopes');
  const out = users.filter((u) => roleForPage({ role: u.role, scopes: scopes.filter((s) => Number(s.user_id) === Number(u.id)).map((s) => ({ role: s.role, all: s.all_pages, codes: s.page_codes })) }, conv.code) !== null);
  return c.json({ users: out.map((u) => ({ id: Number(u.id), display_name: u.display_name })) });
});

/** Giao cho một người khác (người đó phải có quyền với gian của hội thoại). Trưởng nhóm trở lên. */
inboxRoutes.post('/conversations/:id/assign', async (c) => {
  const id = idParam(c);
  const { user_id } = await parseBody(c, z.object({ user_id: z.number().int().positive() }));
  const user = c.get('user');
  const conv = await loadConv(id, user);
  guard(conv, user, 'assign');
  if (conv.status === 'closed') throw new HttpError(409, 'Hội thoại đã xong, mở lại rồi mới giao');
  const target = await loadSubject(user_id);
  if (!target || roleForPage(target.subject, conv.code) === null) throw new HttpError(400, 'Người này không có quyền với gian của hội thoại');
  const note = `${user.display_name} giao cho ${target.display_name}`;
  if (!(await inboxRepo.setStatus(id, 'staff', { assignee: target.id, expectAssignee: conv.assignee_user_id, handoffNote: note }))) throw changedMeanwhile();
  await audit(user.id, 'INBOX_ASSIGN', 'conversation', id, { assignee: conv.assignee_user_id }, { assignee: target.id });
  return c.json({ ok: true });
});

/** Những người đang giữ hội thoại trong phạm vi trưởng nhóm của mình (cho bộ lọc "Người xử lý"). */
inboxRoutes.get('/assignees', requireRole('lead'), async (c) => {
  const scope = pageScopeSql(c.get('user'), 'p', { minRole: 'lead' });
  const rows = await query<{ id: number; display_name: string }>(
    `SELECT DISTINCT u.id, u.display_name FROM conversations c JOIN pages p ON p.id = c.page_id JOIN users u ON u.id = c.assignee_user_id
     WHERE c.status <> 'closed' AND ${scope.sql} ORDER BY u.display_name`,
    scope.params,
  );
  return c.json({ users: rows.map((r) => ({ id: Number(r.id), display_name: r.display_name })) });
});

inboxRoutes.post('/conversations/:id/checked', async (c) => {
  const id = idParam(c);
  await loadConv(id, c.get('user'));
  await query('UPDATE conversations SET needs_check=false, needs_check_note=NULL WHERE id=$1', [id]);
  return c.json({ ok: true });
});

/** Ảnh khách gửi, qua máy chủ bot: có kiểm phiên và phạm vi gian; chỉ tải từ CDN nền tảng trong danh sách cho phép. */
const MEDIA_PER_USER = 4;
const mediaInFlight = new Map<number, number>();

interface MediaRow {
  attachments: { type?: string; url?: string; mediaId?: string; file_id?: string; mid?: string; n?: number; name?: string }[] | null;
  card_thumb: string | null; code: string | null; platform: string; channel_kind: string; external_id: string | null; mid: string | null;
}

/** Tin chứa ảnh/tệp, chỉ khi người dùng có quyền ở gian của hội thoại; không thấy hoặc không có quyền thì cùng một lỗi 404. */
async function mediaRowFor(c: Context<AppEnv>, messageId: number, notFound: string): Promise<MediaRow> {
  const row = await one<MediaRow>(
    `SELECT m.attachments, m.external_id AS mid, CASE WHEN m.meta->>'message_type' = 'business_card' THEN m.meta->>'link_thumbnail' END AS card_thumb, p.code, p.platform, p.channel_kind, p.external_id FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id WHERE m.id=$1`,
    [messageId],
  );
  if (!row || roleForPage(c.get('user'), row.code) === null) throw new HttpError(404, notFound);
  return row;
}

inboxRoutes.get('/media/:messageId/:index', async (c) => {
  const messageId = Number(c.req.param('messageId'));
  const index = Number(c.req.param('index'));
  if (!Number.isInteger(messageId) || messageId < 1 || !Number.isInteger(index) || index < 0 || index > 9) throw new HttpError(404, 'Không thấy ảnh');
  const row = await mediaRowFor(c, messageId, 'Không thấy ảnh');
  const att = Array.isArray(row.attachments) ? row.attachments[index] : undefined;
  // WhatsApp lưu media id (không lưu địa chỉ có token): tải bằng token của gian lúc xem
  const waMedia = row.platform === 'whatsapp' && row.channel_kind === 'meta' && row.external_id && att?.mediaId ? { account: row.external_id, id: att.mediaId } : null;
  // Danh thiếp Zalo: tệp đính kèm chỉ là một đường link chung, ảnh cần tải là ảnh đại diện trên danh thiếp (meta.link_thumbnail)
  // WhatsApp quét mã: ảnh nằm ở kho tạm của cầu nối WhatsApp, tải theo mã ảnh lúc xem
  const qrMedia = row.channel_kind === 'whatsapp_qr' && row.external_id && att?.mediaId ? { account: row.external_id, id: att.mediaId } : null;
  const url = row.card_thumb ?? att?.url;
  if (!url && !waMedia && !qrMedia) throw new HttpError(404, 'Không thấy ảnh');
  // Tối đa 4 ảnh đang tải cùng lúc cho mỗi người: một trang nhiều ảnh không làm nghẽn máy chủ
  const uid = c.get('user').id;
  const busy = mediaInFlight.get(uid) ?? 0;
  if (busy >= MEDIA_PER_USER) throw new HttpError(429, 'Đang tải nhiều ảnh, thử lại sau giây lát');
  mediaInFlight.set(uid, busy + 1);
  let r: Awaited<ReturnType<typeof fetchMedia>>;
  try {
    if (qrMedia) {
      const q = await fetchQrMedia(qrMedia.account, qrMedia.id);
      r = q.ok ? q : { ok: false, reason: q.reason === 'not_found' ? 'not_allowed' : 'upstream' };
    } else r = waMedia ? await fetchWhatsappMedia(waMedia.account, waMedia.id, { credentialFor }) : await fetchMedia(url);
    // Địa chỉ ảnh Messenger hết hạn sau khoảng 30 ngày: hỏi Meta theo mã tin lấy địa chỉ mới, ghi lại rồi tải tiếp
    if (!r.ok && r.reason === 'upstream' && !waMedia && !row.card_thumb && row.platform === 'facebook' && row.channel_kind === 'meta' && row.external_id && Array.isArray(row.attachments)) {
      const fresh = await refreshMetaImageUrl({ messageId, index, attachments: row.attachments, externalId: row.mid, account: row.external_id }).catch(() => null);
      if (fresh) r = await fetchMedia(fresh);
    }
  } finally {
    const left = (mediaInFlight.get(uid) ?? 1) - 1;
    if (left <= 0) mediaInFlight.delete(uid);
    else mediaInFlight.set(uid, left);
  }
  if (!r.ok) throw new HttpError(r.reason === 'not_allowed' ? 404 : 502, r.reason === 'too_large' ? 'Ảnh quá lớn' : 'Không tải được ảnh');
  return new Response(new Uint8Array(r.body), {
    headers: {
      'Content-Type': r.contentType,
      'Content-Length': String(r.body.length),
      'Cache-Control': 'private, max-age=3600',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
});

/** Tải tệp khách gửi qua WhatsApp quét mã: luôn là tệp đính kèm, không bao giờ để trình duyệt chạy nội dung. Chung giới hạn số lượt tải đồng thời với ảnh. */
async function qrFileResponse(c: Context<AppEnv>, account: string, mediaId: string, name: string): Promise<Response> {
  const uid = c.get('user').id;
  const busy = mediaInFlight.get(uid) ?? 0;
  if (busy >= MEDIA_PER_USER) throw new HttpError(429, 'Đang tải nhiều tệp, thử lại sau giây lát');
  mediaInFlight.set(uid, busy + 1);
  let r: Awaited<ReturnType<typeof fetchQrFile>>;
  try {
    r = await fetchQrFile(account, mediaId);
  } finally {
    const left = (mediaInFlight.get(uid) ?? 1) - 1;
    if (left <= 0) mediaInFlight.delete(uid);
    else mediaInFlight.set(uid, left);
  }
  if (!r.ok) throw new HttpError(r.reason === 'not_found' ? 404 : r.reason === 'too_large' ? 400 : 502, r.reason === 'not_found' ? 'Tệp đã hết hạn lưu (7 ngày)' : r.reason === 'too_large' ? 'Tệp quá lớn' : 'Không tải được tệp');
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return new Response(new Uint8Array(r.body), {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(r.body.length),
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}

/**
 * Mở tệp (pdf, docx...) nhân viên đã gửi ở Messenger sau khi tệp trên máy chủ được thay bằng tệp của nền tảng: cùng quyền với ảnh, hỏi Meta địa chỉ mới (link Meta có hạn)
 * rồi chuyển hướng thẳng sang đó. Máy chủ không tải, không giữ nội dung tệp. Meta lỗi thì dùng địa chỉ đã lưu nếu còn hợp lệ.
 */
inboxRoutes.get('/file/:messageId/:index', async (c) => {
  const messageId = Number(c.req.param('messageId'));
  const index = Number(c.req.param('index'));
  if (!Number.isInteger(messageId) || messageId < 1 || !Number.isInteger(index) || index < 0 || index > 9) throw new HttpError(404, 'Không thấy tệp');
  const row = await mediaRowFor(c, messageId, 'Không thấy tệp');
  const att = Array.isArray(row.attachments) ? row.attachments[index] : undefined;
  // WhatsApp quét mã: tệp khách gửi (tài liệu, video, tin thoại) nằm ở WhatsApp, cầu nối tải và giải mã lúc bấm; quá 7 ngày thì cầu nối báo không còn
  if (row.channel_kind === 'whatsapp_qr' && row.external_id && att?.mediaId && (att.type === 'file' || att.type === 'video' || att.type === 'audio')) {
    return qrFileResponse(c, row.external_id, att.mediaId, att.name ?? (att.type === 'video' ? 'Video' : att.type === 'audio' ? 'Tin nhắn thoại' : 'Tệp'));
  }
  if (!att || att.type !== 'file' || att.file_id || !att.url || row.platform !== 'facebook' || row.channel_kind !== 'meta' || !row.external_id) throw new HttpError(404, 'Không thấy tệp');
  const target = await resolveFileRedirect({ messageId, index, attachments: row.attachments!, externalId: row.mid, account: row.external_id });
  const safe = allowedMediaUrl(target);
  if (!safe) throw new HttpError(404, 'Không thấy tệp');
  // Địa chỉ đổi theo thời gian: không để trình duyệt hay máy chủ trung gian nhớ
  return new Response(null, { status: 302, headers: { Location: safe.toString(), 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } });
});

/**
 * Đường dẫn xem trang cá nhân của khách trên nền tảng (Instagram: trang của khách; Facebook: bình luận hoặc hội thoại trong hộp thư Meta, ở đó có nút xem trang cá nhân).
 * Hỏi nền tảng lúc bấm, không lưu. Cùng quyền với việc xem hội thoại.
 */
inboxRoutes.get('/conversations/:id/customer-profile', async (c) => {
  const id = idParam(c);
  const row = await one<{ code: string | null; platform: string; channel_kind: string; account: string | null; source: string; external_id: string; customer_external_id: string | null; customer_name: string | null }>(
    `SELECT p.code, p.platform, p.channel_kind, p.external_id AS account, cv.source, cv.external_id, cv.customer_external_id, cv.customer_name
     FROM conversations cv JOIN pages p ON p.id = cv.page_id WHERE cv.id=$1`,
    [id],
  );
  if (!row || roleForPage(c.get('user'), row.code) === null) throw new HttpError(404, 'Không thấy hội thoại');
  const r = await resolveCustomerProfileLink(
    { platform: row.platform, channelKind: row.channel_kind, source: row.source, account: row.account, externalId: row.external_id, customerExternalId: row.customer_external_id, customerName: row.customer_name },
    { credentialFor },
  );
  if (!r.ok) throw new HttpError(r.reason === 'graph_error' ? 502 : 404, PROFILE_LINK_ERROR[r.reason]);
  c.header('Cache-Control', 'private, no-store');
  return c.json({ url: r.url, kind: r.kind });
});
