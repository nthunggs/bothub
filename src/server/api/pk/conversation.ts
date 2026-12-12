// API màn hội thoại kiểu Pancake, gắn ở /api/pk/conversation. Chia việc (nhận, giao, nhả, giao bot, xong, mở lại, duyệt nháp)
// và gửi tin dùng thẳng API cũ /api/inbox/conversations/:id/*; ở đây chỉ có danh sách lọc, chi tiết, ghi chú, sao, chưa đọc,
// người đang xem, lịch sử thẻ, thông tin khách, spam và chặn. Mọi route kiểm phạm vi gian: người ngoài gian nhận 404.
import { humanAgentEnabled } from '../../../inbox/human-agent.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query, withTx } from '../../../db/index.js';
import { isMetaComment } from '../../../inbox/comment-staff.js';
import { genderOf, pageCommentReplyConfig } from '../../../inbox/private-reply-comment-send.js';
import { inboxRepo } from '../../../inbox/repo.js';
import { hasRole, pageScopeSql, roleForPage, roleRank, type Role, type UserScope } from '../../access.js';
import { audit } from '../../audit.js';
import { requireAdmin, type AppEnv } from '../../auth-middleware.js';
import { eraseCustomerData } from '../../../inbox/customer-erase.js';
import { HttpError, idParam, parseBody } from '../../util.js';
import { notTagOnlySql } from '../../../inbox/comment-tags.js';
import { LAST_REPLY_JOIN, SEEN_SQL } from '../../unread-sql.js';
import { loadConv } from '../inbox.js';
import { translateDraftFor, translateRecentInbound, translatorState } from '../../../lib/translate/translator.js';
import { mergeValues } from '../../pk-settings/registry.js';
import { syncContacts, syncContactsIfNew } from '../../pk-conversation/contacts-sync.js';
import { fetchMedia } from '../../../inbox/media.js';
import { linkPreview, linkPreviewImage, publicHttpsUrl } from '../../../inbox/link-preview.js';
import { normalizeVnPhone } from '../../../lib/sapo/client.js';
import { customerAvatarUrlSql } from '../../customer-avatar.js';
import { cardHandler, cardImageHandler, platformOrdersHandler } from '../../bridge-card.js';
import { productImageHandler, productsHandler } from '../../bridge-products.js';
import { PRODUCT_CARD_SOURCES, bridgeSourceOf } from '../../../inbox/send.js';
import { sapoOrderUrl, storeOfConfig } from '../../sapo-links.js';
import { withSharedCardUrls } from '../../shared-card-urls.js';
import { productCardsRoutes, productLinksHandler, sendProductsHandler } from '../send-products.js';
import { canOrder, draftOrderRoutes, pageOf } from '../draft-orders.js';
import { staffOrderRoutes } from '../staff-orders.js';
import { upsellRoutes } from '../upsell.js';
import { commentPostRoutes } from '../comment-post.js';
import { loadOlderRoutes } from '../load-older.js';
import { waQrConversationRoutes } from '../wa-qr-sync.js';
import { syncOnOpen } from '../../../worker/bridge-history-sync.js';
import { AD_ID_SQL, IS_AD_SQL, buildFilters, listQuery } from '../../pk-conversation/list-filters.js';

export const pkConversationRoutes = new Hono<AppEnv>();

export const VIEW_TTL_SECONDS = 60;
export const MAX_NOTES_PER_CONVERSATION = 200;
const MAX_LABELS_PER_CONVERSATION = 8;

/** Nhãn của một hội thoại (bí danh c) thành mảng JSON [{id, name, tone}], xếp theo tên. */
const LABELS_SQL = `COALESCE((SELECT json_agg(json_build_object('id', l.id, 'name', l.name, 'tone', l.tone, 'color', l.color) ORDER BY l.name_key)
  FROM conversation_labels cl JOIN labels l ON l.id = cl.label_id WHERE cl.conversation_id = c.id AND l.archived_at IS NULL), '[]'::json)`;

/**
 * Chưa đọc tính chung cho cả đội (me = số thứ tự tham số chứa id người đang xem, còn dùng cho mốc đọc riêng): tin khách đến sau mốc
 * đã xử lý chung (bình luận: có người đọc hoặc trả lời; tin nhắn: có người trả lời), cùng luật với hộp thư cũ, xem server/unread-sql.ts.
 * Có dấu "đánh dấu chưa đọc" của bất kỳ ai thì tính tối thiểu là 1.
 */
const unreadJoin = (me: number): string => `
  LEFT JOIN conversation_reads rd ON rd.conversation_id = c.id AND rd.user_id = $${me}
  LEFT JOIN LATERAL (SELECT um.user_id FROM conversation_unread_marks um WHERE um.conversation_id = c.id LIMIT 1) mk ON true${LAST_REPLY_JOIN}
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS n FROM messages m
    WHERE m.conversation_id = c.id AND m.sender = 'customer'
      AND (m.meta->>'backfill') IS DISTINCT FROM 'true' AND ${notTagOnlySql('m')}
      AND (c.status IN ('staff','draft') OR c.last_customer_at > now() - interval '7 days')
      AND m.created_at > ${SEEN_SQL}
  ) un ON true`;
// Chưa đọc: tin khách mới, có người đánh dấu chưa đọc, hoặc bot vừa chuyển cho nhân viên mà chưa ai trong đội mở lại hội thoại
const UNREAD_EXPR = `GREATEST(COALESCE(un.n, 0), CASE WHEN mk.user_id IS NOT NULL THEN 1 ELSE 0 END, CASE WHEN c.status = 'staff' AND c.attention_at > ${SEEN_SQL} THEN 1 ELSE 0 END)`;
const starredSql = (me: number): string => `EXISTS (SELECT 1 FROM conversation_stars st WHERE st.conversation_id = c.id AND st.user_id = $${me})`;
const VIEWERS_SQL = (me: number): string => `COALESCE((SELECT json_agg(vu.display_name ORDER BY v.seen_at DESC) FROM conversation_views v JOIN users vu ON vu.id = v.user_id
  WHERE v.conversation_id = c.id AND v.user_id <> $${me} AND v.seen_at > now() - interval '${VIEW_TTL_SECONDS} seconds'), '[]'::json)`;

/**
 * Hội thoại đã có đơn: đơn botHub đã tạo trên Sapo, tin thẻ đơn hàng của sàn (meta.order_id), hoặc đơn Sapo chưa huỷ đã đồng bộ về
 * conversation_sapo_orders (khớp theo PSID của Sapo Social hoặc số điện thoại; worker đồng bộ mỗi 15 phút).
 */
const SYNCED_ORDERS_SQL = 'FROM conversation_sapo_orders so WHERE so.conversation_id = c.id AND NOT so.cancelled';
const HAS_ORDER_SQL = `(EXISTS (SELECT 1 FROM draft_orders od WHERE od.conversation_id = c.id AND od.status = 'approved') OR EXISTS (SELECT 1 FROM messages om WHERE om.conversation_id = c.id AND om.meta ? 'order_id') OR EXISTS (SELECT 1 ${SYNCED_ORDERS_SQL}))`;

/**
 * Hội thoại là một đánh giá Google: số sao (null với hội thoại khác) và đánh giá còn chờ câu trả lời công khai không.
 * Khách hạ sao sau khi đã được trả lời thì tính là còn chờ tới khi có câu trả lời mới. Danh sách dùng hai cột này để tô nền thẻ 1–3 sao.
 */
const REVIEW_STARS_SQL = '(SELECT NULLIF(gr.stars, 0) FROM google_reviews gr WHERE gr.conversation_id = c.id LIMIT 1)';
const REVIEW_OPEN_SQL = 'COALESCE((SELECT NOT gr.has_reply OR (gr.bad_since IS NOT NULL AND gr.reply_at < gr.bad_since) FROM google_reviews gr WHERE gr.conversation_id = c.id LIMIT 1), false)';

const ROW_COLS = (me: number): string => `c.id, c.page_id, p.name AS page_name, p.code AS page_code, p.platform, p.channel_kind, c.source, c.customer_name, ${customerAvatarUrlSql('c')} AS customer_avatar_url,
  c.status, c.last_preview, c.last_message_at, c.last_customer_at,
  (c.last_message_at IS NOT NULL AND (c.last_customer_at IS NULL OR c.last_message_at > c.last_customer_at)) AS last_from_page,
  ${UNREAD_EXPR} AS unread, ${starredSql(me)} AS starred, c.has_phone, ${HAS_ORDER_SQL} AS has_order, (SELECT count(*)::int ${SYNCED_ORDERS_SQL}) AS order_count, (SELECT max(so.created_on) ${SYNCED_ORDERS_SQL}) AS last_order_at, c.customer_phone, c.needs_check, c.needs_check_note, c.handoff_note,
  c.assignee_user_id, c.assigned_at, c.waiting_since, u.display_name AS assignee, c.spam_reported_at, c.blocked_at,
  ${IS_AD_SQL} AS from_ad, CASE WHEN ${IS_AD_SQL} THEN COALESCE(c.source_ref->>'title', c.meta->>'ad_title') END AS ad_title,
  ${REVIEW_STARS_SQL} AS review_stars, ${REVIEW_OPEN_SQL} AS review_open,
  ${VIEWERS_SQL(me)} AS viewers, ${LABELS_SQL} AS labels`;

/** Gian trong phạm vi của người gọi (để chặn page_ids lạ: lọc theo phạm vi vẫn đúng, ở đây chỉ để báo 404 sớm khi chọn gian ngoài phạm vi). */
async function assertPagesInScope(user: AppEnv['Variables']['user'], pageIds: number[]): Promise<void> {
  const sc = pageScopeSql(user, 'p', { param: 2 });
  const rows = await query<{ id: number }>(`SELECT p.id FROM pages p WHERE p.id = ANY($1::bigint[]) AND ${sc.sql}`, [pageIds, ...sc.params]);
  if (rows.length !== new Set(pageIds).size) throw new HttpError(404, 'Không thấy gian');
}

pkConversationRoutes.get('/list', async (c) => {
  const parsed = listQuery.safeParse(c.req.query());
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Tham số không hợp lệ');
  const q = parsed.data;
  const user = c.get('user');
  if (q.page_ids) await assertPagesInScope(user, q.page_ids);
  const syncScope = pageScopeSql(user, 'p');
  await syncContactsIfNew({ scopeSql: syncScope.sql, scopeParams: syncScope.params });
  const scope = pageScopeSql(user, 'p', { param: 2 });
  const built = buildFilters(q, { params: [user.id, ...scope.params], me: 1, scopeSql: scope.sql, unreadExpr: UNREAD_EXPR, starredExpr: starredSql(1) });
  const from = `FROM conversations c JOIN pages p ON p.id = c.page_id LEFT JOIN users u ON u.id = c.assignee_user_id ${unreadJoin(1)}`;
  const total = await one<{ n: number }>(`SELECT count(*)::int AS n ${from} WHERE ${built.where}`, built.params);
  const params = [...built.params, q.limit, q.offset];
  const rows = await query(
    `SELECT ${ROW_COLS(1)} ${from} WHERE ${built.where} ORDER BY ${built.order} LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return c.json({ conversations: rows, total: total?.n ?? 0, offset: q.offset });
});

/** Nguồn đang có trong phạm vi (cho hộp "Lọc theo nguồn"): bài viết/video ở `sources`, quảng cáo (kèm tiêu đề) ở `ads`. */
pkConversationRoutes.get('/sources', async (c) => {
  const user = c.get('user');
  const scope = pageScopeSql(user, 'p');
  const post = "(CASE WHEN c.source_ref->>'type' = 'ad' THEN NULL ELSE COALESCE(c.source_ref->>'id', c.meta->>'post_id', c.meta->>'video_id') END)";
  const rows = await query<{ id: string; type: string; n: number }>(
    `SELECT ${post} AS id, 'post' AS type, count(*)::int AS n
     FROM conversations c JOIN pages p ON p.id = c.page_id
     WHERE ${scope.sql} AND ${post} IS NOT NULL
     GROUP BY 1 ORDER BY max(c.last_message_at) DESC NULLS LAST LIMIT 100`,
    scope.params,
  );
  const ads = await query<{ id: string; title: string | null; n: number }>(
    `SELECT ${AD_ID_SQL} AS id,
            (array_agg(COALESCE(c.source_ref->>'title', c.meta->>'ad_title') ORDER BY c.last_message_at DESC NULLS LAST)
              FILTER (WHERE COALESCE(c.source_ref->>'title', c.meta->>'ad_title') IS NOT NULL))[1] AS title,
            count(*)::int AS n
     FROM conversations c JOIN pages p ON p.id = c.page_id
     WHERE ${scope.sql} AND ${IS_AD_SQL} AND ${AD_ID_SQL} IS NOT NULL
     GROUP BY 1 ORDER BY max(c.last_message_at) DESC NULLS LAST LIMIT 100`,
    scope.params,
  );
  return c.json({ sources: rows, ads });
});

/** Ảnh quảng cáo của hội thoại, qua máy chủ bot (CSP không cho nạp thẳng từ CDN); kiểm phạm vi gian, chỉ tải từ CDN cho phép. */
pkConversationRoutes.get('/conversations/:id/ad-photo', async (c) => {
  const id = idParam(c);
  await loadConv(id, c.get('user'));
  const row = await one<{ photo: string | null }>("SELECT source_ref->>'photo' AS photo FROM conversations WHERE id=$1 AND source_ref->>'type' = 'ad'", [id]);
  if (!row?.photo) throw new HttpError(404, 'Không thấy ảnh quảng cáo');
  const r = await fetchMedia(row.photo);
  if (!r.ok) throw new HttpError(r.reason === 'not_allowed' ? 404 : 502, 'Không tải được ảnh quảng cáo');
  return new Response(new Uint8Array(r.body), {
    headers: {
      'Content-Type': r.contentType,
      'Content-Length': String(r.body.length),
      'Cache-Control': 'private, max-age=3600',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
});

/** Thẻ sản phẩm, đơn hàng của sàn trong tin khách gửi (chi tiết lấy từ app nguồn qua cầu nối, có đệm). Ngoài phạm vi gian: 404. */
pkConversationRoutes.get('/conversations/:id/card', cardHandler());
pkConversationRoutes.get('/conversations/:id/card-image', cardImageHandler());
pkConversationRoutes.get('/conversations/:id/platform-orders', platformOrdersHandler());

/** Sản phẩm đang bán của gian sàn (Shopee, TikTok Seller) để nhân viên tìm và chèn link gửi khách; đệm 5 phút. Ngoài phạm vi gian: 404. */
// Cùng một đường dẫn: gian sàn (Shopee, TikTok Seller) lấy sản phẩm của sàn qua cầu nối; gian khác lấy sản phẩm Sapo kèm link để chèn vào ô soạn tin
const bridgeProducts = productsHandler();
const sapoProducts = sendProductsHandler();
pkConversationRoutes.get('/conversations/:id/products', async (c) => {
  const conv = await loadConv(idParam(c), c.get('user'));
  const src = bridgeSourceOf(conv.channel_kind, conv.platform);
  return src && PRODUCT_CARD_SOURCES.includes(src) ? bridgeProducts(c) : sapoProducts(c);
});
// Tra nhiều link sản phẩm của cửa hàng một lần để vẽ thẻ xem trước dưới tin có link
pkConversationRoutes.get('/conversations/:id/product-links', productLinksHandler());

// Bản xem trước của link trong tin. Chỉ đọc link thật sự có trong tin của hội thoại này (không cho dùng máy chủ để gọi địa chỉ tuỳ ý).
const previewUrlOf = async (c: Parameters<typeof idParam>[0]): Promise<string> => {
  const id = idParam(c);
  const q = z.object({ url: z.string().min(12).max(2000) }).safeParse(c.req.query());
  if (!q.success || !publicHttpsUrl(q.data.url)) throw new HttpError(400, 'Link không hợp lệ');
  await loadConv(id, c.get('user'));
  const found = await one('SELECT 1 FROM messages WHERE conversation_id=$1 AND (strpos(text, $2) > 0 OR strpos(attachments::text, $2) > 0) LIMIT 1', [id, q.data.url]);
  if (!found) throw new HttpError(404, 'Link không có trong hội thoại');
  return q.data.url;
};
pkConversationRoutes.get('/conversations/:id/link-preview', async (c) => {
  const p = await linkPreview(await previewUrlOf(c));
  return c.json({ preview: p ? { title: p.title, description: p.description, site: p.site, has_image: p.image !== null } : null });
});
pkConversationRoutes.get('/conversations/:id/link-preview/image', async (c) => {
  const img = await linkPreviewImage(await previewUrlOf(c));
  if (!img) throw new HttpError(404, 'Không có ảnh xem trước');
  return new Response(new Uint8Array(img.body), {
    headers: { 'Content-Type': img.contentType, 'Content-Length': String(img.body.length), 'Cache-Control': 'private, max-age=21600', 'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff' },
  });
});
// Gửi thẳng thẻ sản phẩm vào chat (tối đa 10 món)
pkConversationRoutes.route('/', productCardsRoutes());
pkConversationRoutes.get('/conversations/:id/product-image', productImageHandler());
// Đơn nháp của bot tạo đơn (xem, sửa, Duyệt tạo đơn Sapo, Huỷ)
pkConversationRoutes.route('/', draftOrderRoutes());
// Nhân viên tự tạo đơn Sapo, tìm sản phẩm theo kho, lịch sử mua của khách
pkConversationRoutes.route('/', staffOrderRoutes());
pkConversationRoutes.route('/', upsellRoutes());
// Bài viết của hội thoại bình luận (Meta Graph, có đệm) và tải tin cũ hơn của Messenger/Instagram
pkConversationRoutes.route('/', commentPostRoutes());
pkConversationRoutes.route('/', loadOlderRoutes());
pkConversationRoutes.route('/', waQrConversationRoutes());

/** Các tuỳ chọn của màn Cài đặt mà màn hội thoại dùng (khoá page_settings, mặc định lấy ở danh mục của khu settings). */
export const PREF_KEYS = [
  'notify_browser', 'notify_sound', 'push_unread_top', 'enter_twice_next_unread', 'show_assignee', 'show_viewer',
  'full_label_name', 'label_filter_mode', 'multi_label', 'conversation_tasks', 'suggest_on_slash', 'send_on_pick',
  'show_page_name', 'show_page_code', 'page_color',
] as const;

/** Tuỳ chọn theo gian đang mở. Gộp nhiều gian thì lấy giá trị của gian đầu tiên đã có lưu; chưa lưu thì mặc định. */
pkConversationRoutes.get('/prefs', async (c) => {
  const q = z.object({ page_ids: z.string().regex(/^\d+(,\d+)*$/).optional() }).safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, 'Tham số không hợp lệ');
  const user = c.get('user');
  const pageIds = q.data.page_ids ? q.data.page_ids.split(',').map(Number) : [];
  if (pageIds.length) await assertPagesInScope(user, pageIds);
  const rows = pageIds.length
    ? await query<{ page_id: number; key: string; value: unknown }>('SELECT page_id, key, value FROM page_settings WHERE page_id = ANY($1::bigint[]) AND key = ANY($2::text[])', [pageIds, [...PREF_KEYS]])
    : [];
  const stored: Record<string, unknown> = {};
  for (const id of pageIds) {
    for (const r of rows) if (Number(r.page_id) === id && !Object.hasOwn(stored, r.key)) stored[r.key] = r.value;
  }
  const merged = mergeValues(stored);
  // Chưa ai đặt thì "đẩy chưa đọc lên đầu" bật như mặc định của Pancake (danh mục của khu Cài đặt đang để tắt)
  if (!Object.hasOwn(stored, 'push_unread_top')) merged.push_unread_top = true;
  return c.json({ prefs: Object.fromEntries(PREF_KEYS.map((k) => [k, merged[k]])) });
});

/** Thẻ đang dùng (không tính thẻ ngưng sử dụng), theo thứ tự cài đặt. Thẻ dùng chung mọi gian. */
pkConversationRoutes.get('/labels', async (c) => {
  if (!hasRole(c.get('user'), 'agent')) throw new HttpError(403, 'Bạn chưa có quyền làm việc này');
  const labels = await query<{ id: number; name: string; tone: number; color: string | null; description: string | null }>(
    'SELECT id, name, tone, color, description FROM labels WHERE archived_at IS NULL ORDER BY position, name_key',
  );
  return c.json({ labels: labels.map((l) => ({ ...l, id: Number(l.id) })) });
});

/** Nhân viên có quyền với các gian đang mở (cho bộ lọc "Lọc nhân viên/nhóm được phân công"). */
pkConversationRoutes.get('/staff', async (c) => {
  const q = z.object({ page_ids: z.string().regex(/^\d+(,\d+)*$/).optional() }).safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, 'Tham số không hợp lệ');
  const user = c.get('user');
  const pageIds = q.data.page_ids ? q.data.page_ids.split(',').map(Number) : [];
  if (pageIds.length) await assertPagesInScope(user, pageIds);
  const scope = pageScopeSql(user, 'p');
  const pages = await query<{ code: string | null }>(
    `SELECT p.code FROM pages p WHERE ${scope.sql}${pageIds.length ? ` AND p.id = ANY($${scope.params.length + 1}::bigint[])` : ''}`,
    pageIds.length ? [...scope.params, pageIds] : scope.params,
  );
  const users = await query<StaffRow>('SELECT id, display_name, role FROM users WHERE active ORDER BY display_name');
  const scopes = await query<{ user_id: number; role: UserScope['role']; all_pages: boolean; page_codes: string[] }>('SELECT user_id, role, all_pages, page_codes FROM user_scopes');
  const staff = users
    .filter((u) => {
      const subject = { role: u.role, scopes: scopes.filter((s) => Number(s.user_id) === Number(u.id)).map((s) => ({ role: s.role, all: s.all_pages, codes: s.page_codes })) };
      return pages.some((pg) => roleForPage(subject, pg.code) !== null);
    })
    .map((u) => ({ id: Number(u.id), display_name: u.display_name }));
  return c.json({ staff, me: user.id });
});

// ---- Một hội thoại ----

const DETAIL_PAGE = 50;

// Loại tin của sàn (thẻ sản phẩm, nhãn dán, đơn hàng…) nằm ở meta.message_type; chỉ trả trường cần để hiện, không trả cả meta
// Tin trích lại một tin cũ (khách bấm "Trả lời" vào tin đó trên Zalo, Messenger, Instagram): kênh gửi mã tin gốc trong meta.quote_msg_id.
// Trả kèm tin gốc để nhân viên biết "cái này" là cái nào; tin gốc không có trong botHub (gửi trước khi nối kênh) thì quote = null, has_quote = true.
const QUOTE_COLS = `COALESCE(m.meta ? 'quote_msg_id', false) AS has_quote,
  (SELECT jsonb_build_object('id', q.id, 'sender', q.sender, 'text', left(q.text, 300), 'kind', q.meta->>'message_type',
            'files', COALESCE((SELECT jsonb_agg(a->>'type') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(q.attachments) = 'array' THEN q.attachments ELSE '[]'::jsonb END) a), '[]'::jsonb))
     FROM messages q WHERE q.conversation_id = m.conversation_id AND q.external_id = m.meta->>'quote_msg_id' AND q.id <> m.id LIMIT 1) AS quote`;
// Bản dịch tiếng Việt của tin khách và câu tiếng Việt gốc của tin đã dịch khi gửi (gian bật "Chuyển tin về Lark và tự dịch"): chỉ trả khi gian còn bật tính năng
const TRANSLATION_ON = `EXISTS (SELECT 1 FROM conversations tc JOIN page_settings ts ON ts.page_id = tc.page_id AND ts.key = 'lark_forward' WHERE tc.id = m.conversation_id AND ts.value->>'enabled' = 'true')`;
// Người đang bật Translate (và công tắc tổng bật) thấy bản dịch ở mọi gian; người không bật chỉ thấy ở gian đang bật chuyển tin về Lark
const translationCols = (viewerOn: boolean): string => {
  const on = viewerOn ? 'true' : TRANSLATION_ON;
  return `CASE WHEN m.meta ? 'vi_translation' AND ${on} THEN m.meta->>'vi_translation' END AS vi_translation,
  CASE WHEN m.meta ? 'original_vi' AND ${on} THEN m.meta->>'original_vi' END AS original_vi`;
};
// Bình luận khách (hội thoại bình luận): mã bình luận, page đã thích chưa, đã nhắn riêng lúc nào (tay hay luật) và hộp thư Messenger/Instagram
// của khách nếu đã có, cho nút "Thích", "Nhắn riêng" trên bong bóng
const msgCols = (viewerOn: boolean): string => `m.id, m.sender, m.text, m.attachments, m.at, m.send_status, m.send_error, m.staff_user_id, u.display_name AS staff_name, m.meta->>'auto' AS auto,
  m.meta->>'message_type' AS kind, m.meta->>'card_phone' AS card_phone, m.meta->>'link_description' AS link_description, m.meta->>'product_id' AS product_id, m.meta->>'order_id' AS order_id, m.meta->'order_card' AS order_card, m.meta->'product_cards' AS product_cards, m.meta->'shared_cards' AS shared_cards,
  ${QUOTE_COLS}, ${translationCols(viewerOn)},
  cm.comment_id, (cl.message_id IS NOT NULL) AS comment_liked, (ch.message_id IS NOT NULL) AS comment_hidden, (m.meta ? 'comment_deleted_at') AS comment_deleted, cm.private_replied_at, cm.private_reply_conversation_id`;
const MSG_FROM = `messages m LEFT JOIN users u ON u.id = m.staff_user_id
  LEFT JOIN comment_likes cl ON cl.message_id = m.id
  LEFT JOIN comment_hides ch ON ch.message_id = m.id
  LEFT JOIN LATERAL (
    SELECT m.external_id AS comment_id, pr.sent_at AS private_replied_at, ic.id AS private_reply_conversation_id
    FROM conversations cc
    LEFT JOIN private_replies pr ON pr.comment_id = m.external_id AND pr.page_id = cc.page_id
    LEFT JOIN conversations ic ON ic.page_id = cc.page_id AND ic.external_id = 'm:' || pr.recipient_id
    WHERE cc.id = m.conversation_id AND cc.source = 'comment' AND m.sender = 'customer' AND m.external_id IS NOT NULL
  ) cm ON true`;

pkConversationRoutes.get('/conversations/:id', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  const syncScope = pageScopeSql(user, 'p');
  await syncContacts({ scopeSql: syncScope.sql, scopeParams: syncScope.params, conversationId: id });
  const scope = pageScopeSql(user, 'p', { param: 3 });
  const row = await one(
    `SELECT ${ROW_COLS(2)}, c.external_id, c.customer_external_id, c.draft_turn_id, c.meta, c.source_ref, c.customer_email, c.customer_birthday, c.customer_address, c.customer_gender,
            c.blocked_at, c.block_reason, c.spam_reported_at, c.bot_takes_next, p.order_bot,
            (SELECT count(*)::int FROM messages mc WHERE mc.conversation_id = c.id) AS message_count,
            (SELECT vu.display_name FROM conversation_views v JOIN users vu ON vu.id = v.user_id WHERE v.conversation_id = c.id ORDER BY v.seen_at DESC LIMIT 1) AS last_viewer,
            (SELECT v.seen_at FROM conversation_views v WHERE v.conversation_id = c.id ORDER BY v.seen_at DESC LIMIT 1) AS last_viewed_at
     FROM conversations c JOIN pages p ON p.id = c.page_id LEFT JOIN users u ON u.id = c.assignee_user_id ${unreadJoin(2)}
     WHERE c.id=$1 AND ${scope.sql}`,
    [id, user.id, ...scope.params],
  );
  if (!row) throw new HttpError(404, 'Không thấy hội thoại');
  const viewerOn = (await translatorState(user.id)).on;
  const msgs = await query(
    `SELECT ${msgCols(viewerOn)} FROM ${MSG_FROM} WHERE m.conversation_id=$1 ORDER BY m.at DESC, m.id DESC LIMIT ${DETAIL_PAGE + 1}`,
    [id],
  );
  const draftTurn = (row as { draft_turn_id: number | null }).draft_turn_id;
  const draft = draftTurn
    ? await one(`SELECT id, draft_text, confidence, outcome_reason, platform_rule_note, ${viewerOn ? 'NULLIF(draft_vi, \'\')' : 'NULL::text'} AS draft_vi FROM turns WHERE id=$1`, [draftTurn])
    : null;
  // Dòng báo bot chuyển nhân viên, khung chat chèn vào giữa các tin theo giờ
  const notices = await query('SELECT id, kind, note, at FROM (SELECT id, kind, note, at FROM conversation_notices WHERE conversation_id=$1 ORDER BY at DESC, id DESC LIMIT 50) n ORDER BY at, id', [id]);
  // Gian tạo được đơn Sapo từ chat (Meta, Zalo, bot có cấu hình Sapo): hiện tab đơn cho nhân viên kể cả khi gian không bật bot tạo đơn
  // Gian tích "Trả lời bình luận khi nhắn riêng": hộp nhắn riêng hiện ô chọn xưng hô, chọn sẵn theo giới tính đã lưu hoặc đoán theo tên
  const prc = isMetaComment(conv) ? await pageCommentReplyConfig(conv.page_id) : null;
  const who = row as { customer_gender: string | null; customer_name: string | null };
  const privateReplyComment = prc ? { male: prc.male, female: prc.female, unknown: prc.unknown, gender: genderOf(who.customer_gender, who.customer_name) } : null;
  return c.json({ conversation: { ...row, can_order: canOrder(await pageOf(id)), private_reply_comment: privateReplyComment, human_agent_reply: await humanAgentEnabled(conv.page_id) }, messages: await withSharedCardUrls(id, await withOrderUrls(id, msgs.slice(0, DETAIL_PAGE).reverse())), has_more: msgs.length > DETAIL_PAGE, draft, notices, role: conv.role });
});

/** Thẻ đơn hàng trong tin: thêm địa chỉ xem đơn trên Sapo (dựng ở máy chủ từ mã số đơn đã lưu; thẻ cũ không có mã thì không có nút) */
async function withOrderUrls<T extends { order_card?: unknown }>(convId: number, msgs: T[]): Promise<T[]> {
  if (!msgs.some((m) => (m.order_card as { sapo_order_id?: unknown } | null)?.sapo_order_id)) return msgs;
  const enc = (await one<{ e: string | null }>('SELECT b.price_config_enc AS e FROM conversations c JOIN pages p ON p.id = c.page_id LEFT JOIN bots b ON b.id = p.bot_id WHERE c.id=$1', [convId]))?.e ?? null;
  const store = storeOfConfig(enc);
  return msgs.map((m) => {
    const card = m.order_card as { sapo_order_id?: unknown } | null;
    return card?.sapo_order_id ? { ...m, order_card: { ...card, sapo_order_url: sapoOrderUrl(store, card.sapo_order_id as string) } } : m;
  });
}

/** Tin cũ hơn (cuộn lên). */
pkConversationRoutes.get('/conversations/:id/messages', async (c) => {
  const id = idParam(c);
  const q = z.object({ before: z.coerce.number().int().positive() }).safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, 'Tham số không hợp lệ');
  const viewer = c.get('user');
  await loadConv(id, viewer);
  const rows = await query(
    `SELECT ${msgCols((await translatorState(viewer.id)).on)} FROM ${MSG_FROM}
     WHERE m.conversation_id=$1 AND (m.at, m.id) < (SELECT mm.at, mm.id FROM messages mm WHERE mm.id=$2 AND mm.conversation_id=$1)
     ORDER BY m.at DESC, m.id DESC LIMIT ${DETAIL_PAGE + 1}`,
    [id, q.data.before],
  );
  return c.json({ messages: await withSharedCardUrls(id, await withOrderUrls(id, rows.slice(0, DETAIL_PAGE).reverse())), has_more: rows.length > DETAIL_PAGE });
});

const touchView = (id: number, userId: number) =>
  query(
    `INSERT INTO conversation_views (conversation_id, user_id, seen_at) VALUES ($1,$2, now())
     ON CONFLICT (conversation_id, user_id) DO UPDATE SET seen_at = now()`,
    [id, userId],
  );

/** Translate: dịch các tin chữ của khách (20 tin gần nhất, chưa có bản dịch) cho người đang bật Translate; bản dịch lưu vào tin, mọi người dùng chung */
pkConversationRoutes.post('/conversations/:id/translate', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  return c.json(await translateRecentInbound(id, user.id, conv.page_id));
});

/** Translate: bản dịch tiếng Việt của nháp bot viết bằng tiếng nước ngoài (dịch một lần, lưu lại) */
pkConversationRoutes.post('/conversations/:id/translate-draft', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  if (!conv.draft_turn_id) return c.json({ draft_vi: null });
  try {
    return c.json({ draft_vi: await translateDraftFor(conv.draft_turn_id, user.id, conv.page_id) });
  } catch {
    throw new HttpError(502, 'Chưa dịch được nháp lúc này');
  }
});

/** Mở hội thoại: ghi nhận đang xem, gỡ dấu "chưa đọc" của mọi người; bình luận thì coi như cả đội đã đọc, tin nhắn vẫn chờ câu trả lời. */
pkConversationRoutes.post('/conversations/:id/open', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  // Shopee không đẩy tin shop gửi đi: mở hội thoại thì hỏi lịch sử ngay (chạy nền), kể cả hội thoại cũ hơn 24 giờ
  void syncOnOpen(conv)?.catch(() => undefined);
  await touchView(id, user.id);
  await inboxRepo.markRead(id, user.id);
  await query('DELETE FROM conversation_unread_marks WHERE conversation_id=$1', [id]);
  return c.json({ ok: true });
});

/** Giữ dấu "đang xem" (giao diện hỏi lại mỗi 30 giây; quá 60 giây không hỏi thì hết hiệu lực). */
pkConversationRoutes.post('/conversations/:id/view', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  await loadConv(id, user);
  await touchView(id, user.id);
  return c.json({ ok: true });
});

pkConversationRoutes.post('/conversations/:id/unread', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  await loadConv(id, user);
  await query('INSERT INTO conversation_unread_marks (user_id, conversation_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [user.id, id]);
  // Đang mở hội thoại này thì không còn "đang xem"
  await query('DELETE FROM conversation_views WHERE conversation_id=$1 AND user_id=$2', [id, user.id]);
  return c.json({ ok: true });
});

pkConversationRoutes.put('/conversations/:id/star', async (c) => {
  const id = idParam(c);
  const { on } = await parseBody(c, z.object({ on: z.boolean() }));
  const user = c.get('user');
  await loadConv(id, user);
  if (on) await query('INSERT INTO conversation_stars (user_id, conversation_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [user.id, id]);
  else await query('DELETE FROM conversation_stars WHERE user_id=$1 AND conversation_id=$2', [user.id, id]);
  return c.json({ ok: true, starred: on });
});

// ---- Thẻ một chạm ----

/** Gắn hoặc gỡ một thẻ bằng một lần bấm; ghi label_events khi có thay đổi thật (bấm lặp không ghi thêm). */
pkConversationRoutes.put('/conversations/:id/labels/:labelId', async (c) => {
  const id = idParam(c);
  const labelId = idParam(c, 'labelId');
  const { on } = await parseBody(c, z.object({ on: z.boolean() }));
  const user = c.get('user');
  await loadConv(id, user);
  const lab = await one<{ archived: boolean }>('SELECT archived_at IS NOT NULL AS archived FROM labels WHERE id=$1', [labelId]);
  if (!lab) throw new HttpError(404, 'Không thấy thẻ này, tải lại rồi thử tiếp');
  let changed: boolean;
  if (on) {
    if (lab.archived) throw new HttpError(409, 'Thẻ này đã ngưng sử dụng');
    // Khoá dòng hội thoại để hai lần bấm cùng lúc không vượt giới hạn; chỉ đếm thẻ đang dùng (thẻ ngưng dùng bị ẩn)
    try {
      changed = await withTx(async (cl) => {
        await cl.query('SELECT 1 FROM conversations WHERE id=$1 FOR UPDATE', [id]);
        const n = await cl.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM conversation_labels cl JOIN labels l ON l.id = cl.label_id WHERE cl.conversation_id=$1 AND l.archived_at IS NULL AND cl.label_id <> $2',
          [id, labelId],
        );
        if ((n.rows[0]?.n ?? 0) >= MAX_LABELS_PER_CONVERSATION) throw new HttpError(409, `Mỗi hội thoại gắn tối đa ${MAX_LABELS_PER_CONVERSATION} thẻ`);
        const r = await cl.query(
          `WITH ins AS (INSERT INTO conversation_labels (conversation_id, label_id, added_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING label_id)
           INSERT INTO label_events (conversation_id, label_id, label_name, action, user_id)
           SELECT $1, l.id, l.name, 'add', $3 FROM ins JOIN labels l ON l.id = ins.label_id RETURNING id`,
          [id, labelId, user.id],
        );
        return (r.rowCount ?? 0) > 0;
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23503') throw new HttpError(404, 'Thẻ vừa bị xoá, tải lại rồi thử tiếp');
      throw e;
    }
  } else {
    const r = await query(
      `WITH del AS (DELETE FROM conversation_labels WHERE conversation_id=$1 AND label_id=$2 RETURNING label_id)
       INSERT INTO label_events (conversation_id, label_id, label_name, action, user_id)
       SELECT $1, l.id, l.name, 'remove', $3 FROM del JOIN labels l ON l.id = del.label_id RETURNING id`,
      [id, labelId, user.id],
    );
    changed = r.length > 0;
  }
  if (changed) await audit(user.id, on ? 'PK_LABEL_ADD' : 'PK_LABEL_REMOVE', 'conversation', id, undefined, { label_id: labelId });
  return c.json({ ok: true, changed });
});

/** Lịch sử gắn thẻ và phân công của hội thoại, mới nhất trước. */
pkConversationRoutes.get('/conversations/:id/history', async (c) => {
  const id = idParam(c);
  await loadConv(id, c.get('user'));
  const labels = await query<{ at: string; action: string; label_name: string; by: string | null }>(
    `SELECT e.at, e.action, e.label_name, u.display_name AS by FROM label_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.conversation_id=$1 ORDER BY e.at DESC, e.id DESC LIMIT 100`,
    [id],
  );
  const assigns = await query<{ at: string; action: string; by: string | null; to_name: string | null; from_name: string | null }>(
    `SELECT a.created_at AS at, a.action, u.display_name AS by,
            (SELECT x.display_name FROM users x WHERE x.id = NULLIF(a.after->>'assignee','')::bigint) AS to_name,
            (SELECT x.display_name FROM users x WHERE x.id = NULLIF(a.before->>'assignee','')::bigint) AS from_name
     FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
     WHERE a.entity = 'conversation' AND a.entity_id = $1 AND a.action IN ('INBOX_ASSIGN','INBOX_TAKE','INBOX_TAKEOVER','INBOX_RELEASE','INBOX_TO_BOT')
     ORDER BY a.created_at DESC, a.id DESC LIMIT 100`,
    [String(id)],
  );
  const events = [
    ...labels.map((l) => ({ type: l.action === 'add' ? 'label_add' : 'label_remove', at: l.at, by: l.by, label: l.label_name })),
    ...assigns.map((a) => ({ type: 'assign', at: a.at, by: a.by, action: a.action, to: a.to_name, from: a.from_name })),
  ].sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime());
  return c.json({ events });
});

// ---- Ghi chú ----

pkConversationRoutes.get('/conversations/:id/notes', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  const rows = await query<{ id: number; body: string; user_id: number | null; user_name: string | null; created_at: string }>(
    `SELECT n.id, n.body, n.user_id, u.display_name AS user_name, n.created_at FROM conversation_notes n LEFT JOIN users u ON u.id = n.user_id
     WHERE n.conversation_id=$1 ORDER BY n.created_at DESC, n.id DESC`,
    [id],
  );
  const lead = roleRank(conv.role) >= roleRank('lead');
  return c.json({ notes: rows.map((n) => ({ ...n, id: Number(n.id), can_delete: lead || n.user_id === user.id })) });
});

pkConversationRoutes.post('/conversations/:id/notes', async (c) => {
  const id = idParam(c);
  const { body } = await parseBody(c, z.object({ body: z.string().trim().min(1, 'Ghi chú đang trống').max(1000, 'Ghi chú tối đa 1.000 ký tự') }));
  const user = c.get('user');
  await loadConv(id, user);
  const n = await one<{ n: number }>('SELECT count(*)::int AS n FROM conversation_notes WHERE conversation_id=$1', [id]);
  if ((n?.n ?? 0) >= MAX_NOTES_PER_CONVERSATION) throw new HttpError(409, `Đã đủ ${MAX_NOTES_PER_CONVERSATION} ghi chú cho hội thoại này`);
  const row = await one<{ id: number }>('INSERT INTO conversation_notes (conversation_id, user_id, body) VALUES ($1,$2,$3) RETURNING id', [id, user.id, body]);
  // Nhật ký chỉ ghi độ dài, không chép nội dung ghi chú
  await audit(user.id, 'PK_NOTE_ADD', 'conversation', id, undefined, { note_id: Number(row!.id), length: body.length });
  return c.json({ id: Number(row!.id) });
});

pkConversationRoutes.delete('/conversations/:id/notes/:noteId', async (c) => {
  const id = idParam(c);
  const noteId = idParam(c, 'noteId');
  const user = c.get('user');
  const conv = await loadConv(id, user);
  const note = await one<{ user_id: number | null }>('SELECT user_id FROM conversation_notes WHERE id=$1 AND conversation_id=$2', [noteId, id]);
  if (!note) throw new HttpError(404, 'Không thấy ghi chú');
  if (note.user_id !== user.id && roleRank(conv.role) < roleRank('lead')) throw new HttpError(403, 'Chỉ người viết hoặc Trưởng nhóm CS xoá được ghi chú');
  await query('DELETE FROM conversation_notes WHERE id=$1', [noteId]);
  await audit(user.id, 'PK_NOTE_DELETE', 'conversation', id, { note_id: noteId });
  return c.json({ ok: true });
});

// ---- Thông tin khách ----

pkConversationRoutes.put('/conversations/:id/customer', async (c) => {
  const id = idParam(c);
  const body = await parseBody(c, z.object({
    birthday: z.string().trim().max(20).nullable().optional(),
    address: z.string().trim().max(300).nullable().optional(),
    // Tên và số điện thoại nhân viên sửa tay: tên được giữ khi có tin mới; số để trống = bỏ số nhập tay (botHub dò lại số trong tin nhắn)
    name: z.string().trim().min(1, 'Tên đang trống').max(100).optional(),
    phone: z.string().trim().max(20).optional(),
  }));
  const user = c.get('user');
  await loadConv(id, user);
  if (body.name !== undefined) await query('UPDATE conversations SET customer_name=$2, customer_name_locked=true WHERE id=$1', [id, body.name]);
  if (body.phone !== undefined) {
    const phone = body.phone === '' ? null : normalizeVnPhone(body.phone);
    if (body.phone !== '' && !phone) throw new HttpError(400, 'Số điện thoại không hợp lệ (cần số di động Việt Nam 10 chữ số)');
    await query('UPDATE conversations SET customer_phone=$2, has_phone=($2::text IS NOT NULL), customer_phone_source=CASE WHEN $2::text IS NULL THEN NULL ELSE \'staff\' END, contact_scanned_at=CASE WHEN $2::text IS NULL THEN NULL ELSE contact_scanned_at END WHERE id=$1', [id, phone]);
  }
  await query(
    `UPDATE conversations SET customer_birthday = CASE WHEN $1::boolean THEN NULLIF($2,'') ELSE customer_birthday END,
       customer_address = CASE WHEN $3::boolean THEN NULLIF($4,'') ELSE customer_address END WHERE id=$5`,
    [body.birthday !== undefined, body.birthday ?? null, body.address !== undefined, body.address ?? null, id],
  );
  // Nhật ký chỉ ghi trường nào đổi, không chép nội dung (địa chỉ, ngày sinh là dữ liệu cá nhân)
  await audit(user.id, 'PK_CUSTOMER_UPDATE', 'conversation', id, undefined, { fields: Object.keys(body).filter((k) => (body as Record<string, unknown>)[k] !== undefined) });
  return c.json({ ok: true });
});

/**
 * Quản trị xoá dữ liệu của khách theo yêu cầu (khách gửi email theo trang /data-deletion): mọi hội thoại cùng mã khách trên cùng nền tảng
 * ở mọi gian, cùng tin, tệp đính kèm, lượt bot, sự kiện webhook, việc luật bình luận, người nhận tin hàng loạt. Nhật ký chỉ ghi mã và số đếm.
 */
pkConversationRoutes.delete('/conversations/:id/customer-data', requireAdmin, async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  await loadConv(id, user);
  // Nhật ký CUSTOMER_DATA_ERASE ghi trong cùng giao dịch xoá
  const r = await eraseCustomerData(id, user.id);
  if (!r) throw new HttpError(404, 'Không thấy hội thoại');
  return c.json({ ok: true, conversations: r.conversationIds.length, messages: r.messages });
});

/** "Tất cả hội thoại của người dùng này": cùng mã khách trên nền tảng hoặc cùng số điện thoại, trong phạm vi gian của người gọi. */
pkConversationRoutes.get('/conversations/:id/siblings', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  await loadConv(id, user);
  const scope = pageScopeSql(user, 'p', { param: 3 });
  const rows = await query(
    `SELECT ${ROW_COLS(2)}
     FROM conversations c JOIN pages p ON p.id = c.page_id LEFT JOIN users u ON u.id = c.assignee_user_id ${unreadJoin(2)}
     JOIN conversations me ON me.id = $1
     WHERE c.id <> me.id AND ${scope.sql}
       AND ((c.customer_external_id IS NOT NULL AND c.customer_external_id = me.customer_external_id AND c.page_id = me.page_id)
            OR (c.customer_phone IS NOT NULL AND c.customer_phone = me.customer_phone))
     ORDER BY c.last_message_at DESC NULLS LAST LIMIT 50`,
    [id, user.id, ...scope.params],
  );
  return c.json({ conversations: rows });
});

// ---- Phân công: danh sách người có quyền với gian của hội thoại ----

interface StaffRow { id: number; display_name: string; role: Role }

pkConversationRoutes.get('/conversations/:id/staff', async (c) => {
  const id = idParam(c);
  const user = c.get('user');
  const conv = await loadConv(id, user);
  const users = await query<StaffRow>('SELECT id, display_name, role FROM users WHERE active ORDER BY display_name');
  const scopes = await query<{ user_id: number; role: UserScope['role']; all_pages: boolean; page_codes: string[] }>('SELECT user_id, role, all_pages, page_codes FROM user_scopes');
  const staff = users
    .filter((u) => roleForPage({ role: u.role, scopes: scopes.filter((s) => Number(s.user_id) === Number(u.id)).map((s) => ({ role: s.role, all: s.all_pages, codes: s.page_codes })) }, conv.code) !== null)
    .map((u) => ({ id: Number(u.id), display_name: u.display_name }));
  return c.json({ staff, me: user.id, holder: conv.assignee_user_id, can_assign: roleRank(conv.role) >= roleRank('lead') });
});

// ---- Spam và chặn: chỉ lưu cờ, chưa gọi nền tảng ----

pkConversationRoutes.put('/conversations/:id/spam', async (c) => {
  const id = idParam(c);
  const { on } = await parseBody(c, z.object({ on: z.boolean() }));
  const user = c.get('user');
  await loadConv(id, user);
  await query(
    `UPDATE conversations SET spam_reported_at = CASE WHEN $2::boolean THEN COALESCE(spam_reported_at, now()) ELSE NULL END,
       spam_reported_by = CASE WHEN $2::boolean THEN COALESCE(spam_reported_by, $3::bigint) ELSE NULL END WHERE id=$1`,
    [id, on, user.id],
  );
  await audit(user.id, on ? 'PK_SPAM_REPORT' : 'PK_SPAM_CLEAR', 'conversation', id);
  return c.json({ ok: true });
});

pkConversationRoutes.put('/conversations/:id/block', async (c) => {
  const id = idParam(c);
  const { on, reason } = await parseBody(c, z.object({ on: z.boolean(), reason: z.string().trim().max(200).optional() }));
  const user = c.get('user');
  await loadConv(id, user);
  await query(
    `UPDATE conversations SET blocked_at = CASE WHEN $2::boolean THEN COALESCE(blocked_at, now()) ELSE NULL END,
       blocked_by = CASE WHEN $2::boolean THEN COALESCE(blocked_by, $3::bigint) ELSE NULL END,
       block_reason = CASE WHEN $2::boolean THEN NULLIF($4,'') ELSE NULL END WHERE id=$1`,
    [id, on, user.id, reason ?? ''],
  );
  await audit(user.id, on ? 'PK_BLOCK' : 'PK_UNBLOCK', 'conversation', id, undefined, on ? { reason: reason ?? null } : undefined);
  return c.json({ ok: true });
});
