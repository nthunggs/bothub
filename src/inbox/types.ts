// Tin chuẩn hoá từ mọi kênh trước khi vào hộp thư.
import type { Platform } from '../shared/types.js';

export type BridgeSource = 'shopee' | 'tiktok_shop' | 'tiktok_comment' | 'zalo_oa' | 'zalo_personal' | 'whatsapp_qr';
export const BRIDGE_SOURCES: BridgeSource[] = ['shopee', 'tiktok_shop', 'tiktok_comment', 'zalo_oa', 'zalo_personal', 'whatsapp_qr'];

export interface Attachment {
  type: string;
  url?: string;
  /** WhatsApp: mã tệp trên Meta; ảnh tải về bằng token khi nhân viên xem, không lưu địa chỉ có token */
  mediaId?: string;
  name?: string;
  /** WhatsApp quét mã: tệp khách gửi (tài liệu, video, tin thoại) tải qua cầu nối khi bấm, giữ 7 ngày */
  mime?: string;
  size?: number;
}

/**
 * Quảng cáo (hoặc bài viết) khách bấm vào trước khi nhắn; hộp thư ghi vào conversations.source_ref.
 * type 'link': khách vào từ đường dẫn m.me có nguồn truy cập (id = giá trị ref); chỉ ghi vào meta.link_ref, không đụng nguồn quảng cáo.
 */
export interface AdRef {
  type?: 'ad' | 'post' | 'link';
  id: string;
  title?: string;
  /** Ảnh quảng cáo (https; xem qua máy chủ bot, không nạp thẳng từ CDN) */
  photo?: string;
  url?: string;
  /** Mã bài viết của quảng cáo (ads_context_data.post_id), để hiện bài khách đã bấm */
  post?: string;
  platform: Platform;
  /** ISO */
  at: string;
}

export interface InboundMessage {
  /** Kênh nhận (pages.channel_kind): shopee | tiktok | meta … */
  channel: string;
  /** Tài khoản/gian trên kênh (pages.external_id) */
  account: string;
  platform: Platform;
  source: 'inbox' | 'comment';
  conversationId: string;
  messageId: string;
  sender: 'customer' | 'staff' | 'bot';
  text: string;
  attachments: Attachment[];
  customerId: string | null;
  customerName: string | null;
  /** Ảnh đại diện khách (https, CDN nền tảng; có hạn). Cầu nối gửi kèm, Meta tự tra theo mã khách. */
  customerAvatar?: string;
  /** Logo gian do app nguồn gửi kèm (https). Bot dùng khi gian chưa có logo tải tay. */
  accountLogo?: string;
  /** ISO */
  at: string;
  meta: Record<string, unknown>;
  dedupeKey: string;
  /** Tin cũ do chế độ dùng song song đồng bộ về: chỉ lưu, không kích bot, không tính chưa đọc */
  history?: boolean;
  /** Khách đến từ quảng cáo: ghi nguồn vào hội thoại */
  ad?: AdRef;
  /** Sự kiện chỉ báo nguồn quảng cáo, không kèm tin: cập nhật hội thoại, không tạo tin, không kích bot */
  adOnly?: boolean;
}
