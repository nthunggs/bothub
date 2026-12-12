// Hạn trả lời của từng sàn, tính từ tin khách cuối (giờ). Sàn không có trong bảng thì không giới hạn.
// Web giữ một bản để hiện đồng hồ (web/src/pages/inbox/platform.tsx); test/reply-window.test.ts kiểm hai bên khớp nhau.
export const REPLY_WINDOW_HOURS: Readonly<Record<string, number>> = {
  shopee: 12, // GIẢ ĐỊNH CHƯA XÁC NHẬN, chờ Vận hành sàn xác nhận hạn thật của Shopee
  tiktok_shop: 12,
  facebook: 24,
  instagram: 24,
  zalo_oa: 48,
  whatsapp: 24,
};

/**
 * Thẻ Human Agent của Meta: nhân viên trả lời tin nhắn Messenger/Instagram tới 7 ngày từ tin khách cuối (khi gian bật cài đặt `human_agent_reply`).
 * Web giữ một bản ở web/src/pages/inbox/platform.tsx.
 */
export const HUMAN_AGENT_WINDOW_HOURS = 168;
export const HUMAN_AGENT_PLATFORMS: readonly string[] = ['facebook', 'instagram'];

/** Còn dưới số giờ này thì coi là "sắp quá hạn". */
export const DUE_SOON_HOURS = 4;

/** Hội thoại chưa được trả lời: tin cuối cùng là của khách. `c` là bí danh bảng conversations. */
export const unansweredSql = (c: string): string => `(${c}.last_customer_at IS NOT NULL AND (${c}.last_message_at IS NULL OR ${c}.last_message_at <= ${c}.last_customer_at))`;

/**
 * Biểu thức SQL số giờ hạn trả lời của sàn (NULL = không giới hạn). Gian bật `human_agent_reply` thì tin nhắn Messenger/Instagram (mã hội thoại m:) tính 7 ngày.
 * Chỉ ghép tên sàn và số lấy từ bảng hằng, không nhận chuỗi từ người dùng.
 */
function windowHoursSql(c: string, p: string): string {
  const cases = Object.entries(REPLY_WINDOW_HOURS)
    .map(([platform, hours]) => `WHEN '${platform}' THEN ${hours}`)
    .join(' ');
  const humanAgentOn = `EXISTS (SELECT 1 FROM page_settings hs WHERE hs.page_id = ${c}.page_id AND hs.key = 'human_agent_reply' AND hs.value = 'true'::jsonb)`;
  const platforms = HUMAN_AGENT_PLATFORMS.map((x) => `'${x}'`).join(',');
  return `(CASE WHEN ${p}.platform IN (${platforms}) AND ${c}.external_id LIKE 'm:%' AND ${humanAgentOn} THEN ${HUMAN_AGENT_WINDOW_HOURS} ELSE CASE ${p}.platform ${cases} END END)`;
}

/** Chưa trả lời và đã sát hoặc quá hạn của sàn. `c` là bí danh conversations, `p` là bí danh pages. */
export function dueSql(c: string, p: string): string {
  const windowHours = windowHoursSql(c, p);
  return `(${unansweredSql(c)} AND ${windowHours} IS NOT NULL AND ${c}.last_customer_at < now() - make_interval(hours => ${windowHours} - ${DUE_SOON_HOURS}))`;
}

/**
 * Chưa trả lời và còn dưới DUE_SOON_HOURS là hết hạn của sàn, tức là vẫn kịp trả lời. Khác dueSql ở chỗ không gom hội thoại đã quá hạn:
 * dùng cho số đếm cần hành động ngay (Thống kê), còn dueSql dùng cho bộ lọc "sát hoặc quá hạn" của danh sách hội thoại.
 */
export function dueSoonSql(c: string, p: string): string {
  const windowHours = windowHoursSql(c, p);
  return `(${unansweredSql(c)} AND ${windowHours} IS NOT NULL AND ${c}.last_customer_at < now() - make_interval(hours => ${windowHours} - ${DUE_SOON_HOURS}) AND ${c}.last_customer_at >= now() - make_interval(hours => ${windowHours}))`;
}

export const WHATSAPP_OUTSIDE_WINDOW_NOTE = 'Quá 24 giờ, WhatsApp chỉ cho gửi tin mẫu (chưa hỗ trợ)';

/** WhatsApp: chỉ nhắn tự do trong cửa sổ tính từ tin khách cuối. Chưa có tin khách thì coi như ngoài cửa sổ (mở đầu hội thoại cần tin mẫu). */
export function whatsappWindowOpen(lastCustomerAt: Date | string | null, now: Date = new Date()): boolean {
  if (!lastCustomerAt) return false;
  const t = new Date(lastCustomerAt).getTime();
  return Number.isFinite(t) && now.getTime() - t <= REPLY_WINDOW_HOURS.whatsapp! * 3_600_000;
}
