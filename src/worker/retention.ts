// Dọn dữ liệu quá hạn: lượt chat, việc của luật bình luận theo retention_days, nhật ký xử lý tin (bảng events) 60 ngày cố định, nhật ký 365 ngày, nhắn riêng 30 ngày,
// tin trong hộp thư theo retention_days (hội thoại không còn tin nào thì xoá luôn), đợt gửi hàng loạt đã xong và danh sách người nhận
// của đợt đó, đánh giá page theo retention_days, tệp xuất tin nhắn 30 ngày, nguồn gốc mã sản phẩm của bot tạo đơn 7 ngày, giỏ nháp 30 ngày, lần tra đơn không khớp 1 ngày, sự kiện gợi ý bán thêm quá 90 ngày (gộp theo ngày rồi xoá). Không đụng việc còn đang chạy (đợt gửi 'running', việc luật bình luận chưa xong).
import { query } from '../db/index.js';
import { rollupUpsellEvents } from '../lib/upsell/events.js';
import { loadSettings } from './repo.js';

export interface RetentionResult {
  turns: number;
  events: number;
  audit: number;
  privateReplies: number;
  inboxMessages: number;
  commentRuleActions: number;
  broadcastRecipients: number;
  broadcasts: number;
  pageReviews: number;
  statExports: number;
  botSeenProducts: number;
  botCartItems: number;
  botOrderLookupFailures: number;
  sapoOrders: number;
  sapoSocialOrders: number;
  upsellEventsRolledUp: number;
  larkForwardLinks: number;
  larkEventSeen: number;
}

export async function runRetention(): Promise<RetentionResult> {
  const r = await runRetentionInner();
  await query(`DELETE FROM conversations c WHERE c.last_message_at < now() - interval '7 days' AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id)`);
  return r;
}

/** Nhật ký xử lý tin (bảng events) giữ cố định 60 ngày, không theo retention_days. */
export const EVENTS_KEEP_DAYS = 60;

/** Mốc kết thúc của một đợt gửi đã dừng hoặc xong (đợt cũ thiếu mốc thì lấy giờ tạo). */
const BROADCAST_ENDED_AT = 'COALESCE(b.finished_at, b.stopped_at, b.created_at)';

async function runRetentionInner(): Promise<RetentionResult> {
  const days = Math.max(7, (await loadSettings()).retention_days); // không cho đặt dưới 7 ngày
  const del = async (sql: string, params: unknown[] = []) => (await query(sql, params)).length;
  const d = [String(days)];
  // Dòng báo bot chuyển nhân viên trong khung chat: hết hạn cùng tin nhắn
  await query(`DELETE FROM conversation_notices WHERE at < now() - ($1 || ' days')::interval`, d);
  return {
    turns: await del(`DELETE FROM turns WHERE created_at < now() - ($1 || ' days')::interval RETURNING 1`, d),
    events: await del(`DELETE FROM events WHERE received_at < now() - ($1 || ' days')::interval RETURNING 1`, [String(EVENTS_KEEP_DAYS)]),
    audit: await del(`DELETE FROM audit_log WHERE created_at < now() - interval '365 days' RETURNING 1`),
    privateReplies: await del(`DELETE FROM private_replies WHERE sent_at < now() - interval '30 days' RETURNING 1`),
    inboxMessages: await del(`DELETE FROM messages WHERE at < now() - ($1 || ' days')::interval RETURNING 1`, d),
    // Việc của luật bình luận đã xong: giữ theo retention_days để đếm thống kê; bình luận cũ hơn 7 ngày vốn không nhắn riêng được nữa
    commentRuleActions: await del(`DELETE FROM comment_rule_actions WHERE status IN ('sent','failed','skipped') AND created_at < now() - ($1 || ' days')::interval RETURNING 1`, d),
    // Người nhận (tên, mã khách) của đợt gửi hàng loạt đã dừng hoặc xong quá hạn; đợt đang chạy giữ nguyên dù cũ
    broadcastRecipients: await del(
      `DELETE FROM broadcast_recipients r USING broadcasts b WHERE r.broadcast_id = b.id AND b.status <> 'running'
         AND ${BROADCAST_ENDED_AT} < now() - ($1 || ' days')::interval RETURNING 1`,
      d,
    ),
    broadcasts: await del(`DELETE FROM broadcasts b WHERE b.status <> 'running' AND ${BROADCAST_ENDED_AT} < now() - ($1 || ' days')::interval RETURNING 1`, d),
    // Đánh giá page (tên người đánh giá, nội dung) theo giờ đánh giá; lần đồng bộ sau không lưu lại đánh giá cũ hơn hạn này
    pageReviews: await del(`DELETE FROM page_reviews WHERE created_at < now() - ($1 || ' days')::interval RETURNING 1`, d),
    // Tệp xuất tin nhắn (tab Sao lưu) giữ 30 ngày; trước đây chỉ dọn khi có người xuất tệp mới
    statExports: await del(`DELETE FROM pk_stat_exports WHERE created_at < now() - interval '30 days' RETURNING 1`),
    // Bot tạo đơn: mã sản phẩm công cụ đã trả (nguồn gốc) giữ 7 ngày, giỏ nháp 30 ngày; đơn nháp đi theo hội thoại
    botSeenProducts: await del(`DELETE FROM bot_seen_products WHERE seen_at < now() - interval '7 days' RETURNING 1`),
    botCartItems: await del(`DELETE FROM bot_cart_items WHERE added_at < now() - interval '30 days' RETURNING 1`),
    // Lần tra đơn không khớp: chỉ cần trong 1 giờ để chặn dò đoán, giữ 1 ngày
    botOrderLookupFailures: await del(`DELETE FROM bot_order_lookup_failures WHERE failed_at < now() - interval '1 day' RETURNING 1`),
    // Đơn Sapo đồng bộ cho giỏ hàng, lịch sử mua: giữ 12 tháng
    sapoOrders: await del(`DELETE FROM conversation_sapo_orders WHERE created_on < now() - interval '12 months' RETURNING 1`),
    // Chỉ mục đơn Sapo Social (nhận ra khách cũ): cùng hạn 12 tháng
    sapoSocialOrders: await del(`DELETE FROM sapo_social_orders WHERE created_on < now() - interval '12 months' RETURNING 1`),
    // Số liệu gợi ý bán thêm cũ hơn 90 ngày: gộp theo ngày rồi xoá sự kiện gốc
    upsellEventsRolledUp: await rollupUpsellEvents(),
    // Liên kết tin Lark ↔ hội thoại (chuyển tin WhatsApp về Lark) và mã sự kiện Lark đã xử lý: giữ 30 ngày
    larkForwardLinks: await del(`DELETE FROM lark_forward_links WHERE created_at < now() - interval '30 days' RETURNING 1`),
    larkEventSeen: await del(`DELETE FROM lark_event_seen WHERE created_at < now() - interval '30 days' RETURNING 1`),
  };
}
