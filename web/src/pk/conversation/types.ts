// Kiểu dữ liệu màn hội thoại kiểu Pancake (khớp src/server/api/pk/conversation.ts).
import type { ConvNotice } from './notices';
import type { OrderCardData } from './order-card-view';
import type { ProductCardData } from './product-cards-view';
import type { SharedCardData } from './shared-cards-view';
export type ConvStatus = 'bot' | 'draft' | 'staff' | 'closed';

export interface PkLabel {
  id: number;
  name: string;
  /** Màu cũ 0–5, dùng khi thẻ chưa có màu tự chọn */
  tone: number;
  color: string | null;
  /** Ghi chú khi nào dùng thẻ (Cài đặt > Thẻ hội thoại); danh sách thẻ gắn sẵn trên hội thoại không kèm */
  description?: string | null;
}

export interface ConvRow {
  id: number;
  page_id: number;
  page_name: string;
  page_code: string | null;
  platform: string;
  channel_kind: string;
  source: 'inbox' | 'comment';
  customer_name: string | null;
  /** Địa chỉ nội bộ của ảnh đại diện khách (máy chủ tải hộ), null khi chưa có */
  customer_avatar_url: string | null;
  status: ConvStatus;
  last_preview: string | null;
  last_message_at: string | null;
  last_customer_at: string | null;
  /** Tin cuối là của trang (bot hoặc nhân viên) */
  last_from_page: boolean;
  unread: number;
  starred: boolean;
  has_phone: boolean;
  /** Hội thoại đã có đơn: đơn botHub đã tạo trên Sapo hoặc thẻ đơn hàng của sàn */
  has_order: boolean;
  /** Số đơn Sapo chưa huỷ đã đồng bộ cho hội thoại (0 khi biểu tượng giỏ chỉ do đơn botHub hoặc thẻ đơn sàn) và đơn gần nhất */
  order_count: number;
  last_order_at: string | null;
  customer_phone: string | null;
  needs_check: boolean;
  needs_check_note: string | null;
  handoff_note: string | null;
  assignee_user_id: number | null;
  assignee: string | null;
  assigned_at: string | null;
  waiting_since: string | null;
  spam_reported_at: string | null;
  blocked_at: string | null;
  viewers: string[];
  labels: PkLabel[];
  /** Khách đến từ quảng cáo; tiêu đề (hoặc null) */
  from_ad: boolean;
  ad_title: string | null;
  /** Hội thoại là một đánh giá Google: số sao 1–5; null với hội thoại khác hoặc đánh giá không có sao */
  review_stars: number | null;
  /** Đánh giá còn chờ câu trả lời công khai (thẻ 1–3 sao được tô nền tới khi trả lời xong) */
  review_open: boolean;
}

export interface ConvDetailRow extends ConvRow {
  external_id: string;
  customer_external_id: string | null;
  draft_turn_id: number | null;
  /** Gian vừa bật bot: bot trả lời tin tiếp theo của khách dù nhân viên đang giữ */
  bot_takes_next?: boolean;
  meta: Record<string, unknown> | null;
  source_ref: { type?: string; id?: string; title?: string; photo?: string; url?: string; platform?: string; at?: string } | null;
  customer_email: string | null;
  customer_birthday: string | null;
  customer_address: string | null;
  /** Gian bật thẻ Human Agent: nhân viên trả lời tin nhắn Messenger/Instagram tới 7 ngày */
  human_agent_reply?: boolean;
  /** Gian tích "Trả lời bình luận khi nhắn riêng": chữ xưng hô của gian và giới tính đã lưu hoặc đoán theo tên (null = chưa rõ); null = gian chưa bật */
  private_reply_comment?: { male: string; female: string; unknown: string; gender: 'male' | 'female' | null } | null;
  block_reason: string | null;
  last_viewer: string | null;
  last_viewed_at: string | null;
  /** Gian bật bot tư vấn và tạo đơn (hiện tab Đơn nháp) */
  order_bot?: boolean;
  /** Tổng số tin của hội thoại (khách, bot, nhân viên); chỉ có ở chi tiết hội thoại */
  message_count?: number;
  /** Gian tạo được đơn Sapo từ chat (Meta, Zalo; bot có cấu hình Sapo): hiện tab đơn cho nhân viên có quyền */
  can_order?: boolean;
}

export interface PkMsg {
  id: number;
  sender: 'customer' | 'bot' | 'staff';
  text: string | null;
  /** Tin khách: type + url hoặc mediaId (WhatsApp), ảnh qua /inbox/media. Tin nhân viên gửi: file_id, name, mime, size (tải qua /inbox/files); sau lượt dọn hằng đêm file_id mất, chỉ còn url của nền tảng (ảnh vẽ như ảnh khách). */
  attachments: { type: string; url?: string; mediaId?: string; file_id?: string; expired?: boolean; keep_days?: number; name?: string; mime?: string; size?: number; mid?: string; n?: number }[] | null;
  at: string;
  send_status: string | null;
  send_error: string | null;
  staff_name: string | null;
  staff_user_id?: number | null;
  /** Tin tự động của Meta (lời chào, câu trả lời soạn sẵn của quảng cáo, tin trả lời tự động của Page): không phải nhân viên trả lời */
  auto?: string | null;
  /** Loại tin của sàn: item (thẻ sản phẩm), sticker, order, video… (null = tin thường) */
  kind?: string | null;
  product_id?: string | null;
  order_id?: string | null;
  /** Danh thiếp Zalo (kind = business_card): số điện thoại trên danh thiếp, khi Zalo có gửi kèm */
  card_phone?: string | null;
  /** Tin khách viết tiếng Anh ở gian bật tự dịch: bản dịch tiếng Việt đã có lúc chuyển về Lark */
  vi_translation?: string | null;
  /** Tin đã dịch sang tiếng Anh trước khi gửi: câu tiếng Việt gốc người gửi gõ */
  original_vi?: string | null;
  /** Mô tả đi kèm tin dạng link */
  link_description?: string | null;
  /** Thẻ đơn hàng nhân viên gửi sau khi tạo đơn Sapo (dữ liệu có cấu trúc để vẽ lại thẻ) */
  order_card?: OrderCardData | null;
  /** Thẻ sản phẩm nhân viên gửi thẳng vào chat (hộp chọn sản phẩm gửi khách) */
  product_cards?: ProductCardData[] | null;
  /** Thẻ Messenger/Instagram trong tin (thẻ sản phẩm từ danh mục, thẻ generic); url đã được máy chủ nối khi mã bên bán khớp sản phẩm Sapo */
  shared_cards?: SharedCardData[] | null;
  /** Tin này trả lời (trích) một tin cũ */
  has_quote?: boolean;
  /** Tin cũ được trích; null khi botHub không có tin đó. `files` là loại của từng tệp đính kèm. */
  quote?: { id: number; sender: PkMsg['sender']; text: string | null; kind: string | null; files: string[] } | null;
  /** Bình luận khách trong hội thoại bình luận: mã bình luận trên nền tảng (null với tin khác) */
  comment_id?: string | null;
  /** Page đã thích bình luận này */
  comment_liked?: boolean;
  /** botHub đang ẩn bình luận này trên nền tảng (tự động, theo bài, theo luật hoặc ẩn hàng loạt) */
  comment_hidden?: boolean;
  /** Nhân viên đã xoá bình luận này khỏi bài trên nền tảng (tin vẫn giữ trong hộp thư) */
  comment_deleted?: boolean;
  /** Đã nhắn riêng bình luận này lúc nào (bấm tay hay luật bình luận); null = chưa */
  private_replied_at?: string | null;
  /** Hội thoại Messenger/Instagram của người bình luận trong botHub, nếu đã có */
  private_reply_conversation_id?: number | null;
}

export interface PkDraft {
  id: number;
  draft_text: string | null;
  confidence: 'high' | 'medium' | 'low' | null;
  outcome_reason: string | null;
  platform_rule_note: string | null;
  /** Bản dịch tiếng Việt của nháp bằng tiếng nước ngoài (chỉ khi người xem bật Translate và đã dịch) */
  draft_vi?: string | null;
}

export interface ConvDetailResponse {
  conversation: ConvDetailRow;
  messages: PkMsg[];
  has_more: boolean;
  draft: PkDraft | null;
  /** Dòng báo bot chuyển cho nhân viên (máy chủ bản cũ không trả) */
  notices?: ConvNotice[];
  role: 'agent' | 'lead' | 'manager' | 'admin';
}

export interface PkNote {
  id: number;
  body: string;
  user_id: number | null;
  user_name: string | null;
  created_at: string;
  can_delete: boolean;
}

export type HistoryEvent =
  | { type: 'label_add' | 'label_remove'; at: string; by: string | null; label: string }
  | { type: 'assign'; at: string; by: string | null; action: string; to: string | null; from: string | null };

export interface PkPrefs {
  notify_browser: boolean;
  notify_sound: 'default' | 'off' | 'bell' | 'pop';
  push_unread_top: boolean;
  enter_twice_next_unread: 'off' | 'enter_twice';
  show_assignee: boolean;
  show_viewer: boolean;
  full_label_name: boolean;
  label_filter_mode: 'off' | 'or' | 'and';
  multi_label: boolean;
  conversation_tasks: boolean;
  suggest_on_slash: boolean;
  send_on_pick: boolean;
}

export const DEFAULT_PREFS: PkPrefs = {
  notify_browser: true,
  notify_sound: 'default',
  push_unread_top: true,
  enter_twice_next_unread: 'off',
  show_assignee: true,
  show_viewer: true,
  full_label_name: false,
  label_filter_mode: 'off',
  multi_label: true,
  conversation_tasks: true,
  suggest_on_slash: true,
  send_on_pick: false,
};

export interface StaffItem {
  id: number;
  display_name: string;
}
