// Kiểu dữ liệu API hộp thư (khớp src/server/api/inbox.ts).
export type ConvStatus = 'bot' | 'draft' | 'staff' | 'closed';

export interface Label {
  id: number;
  name: string;
  /** Màu chip, 0–5 */
  tone: number;
}

export interface Conv {
  id: number;
  page_id: number;
  page_name: string;
  /** Ký hiệu gian cố định (trùng hub); null khi chưa đặt */
  page_code?: string | null;
  platform: string;
  channel_kind: string;
  source: string;
  customer_name: string | null;
  status: ConvStatus;
  last_preview: string | null;
  last_message_at: string | null;
  last_customer_at: string | null;
  unread: number;
  needs_check: boolean;
  needs_check_note: string | null;
  handoff_note: string | null;
  /** Tên người đang giữ; null khi chưa ai nhận */
  assignee: string | null;
  assignee_user_id: number | null;
  /** Lúc người hiện tại nhận xử lý */
  assigned_at: string | null;
  /** Lúc vào "Chờ nhân viên" (chỉ có khi status staff và chưa ai nhận) */
  waiting_since: string | null;
  labels: Label[];
}

export interface Summary {
  by_status: Partial<Record<'bot' | 'draft' | 'staff', number>>;
  by_page: { page_id: number; unread: number; open: number }[];
  needs_check: number;
  /** Hội thoại của riêng tôi (chưa xong) */
  mine: number;
  /** Chờ nhân viên, chưa ai nhận */
  unassigned: number;
  /** Chưa đóng và tin cuối là của khách */
  unanswered: number;
  /** Chưa trả lời và đã sát hoặc quá hạn của sàn */
  due: number;
  /** Tin khách mới nhất là của ai, gian nào (cho thông báo máy tính) */
  latest: { conversation_id: number; customer_name: string | null; page_code: string | null; page_name: string; platform: string; preview: string } | null;
  /** Tổng chưa đọc của riêng tôi trong phạm vi */
  unread_total: number;
  /** Id tin khách mới nhất trong phạm vi; tăng lên = có tin mới */
  last_customer_message_id: number | null;
  /** Chờ quá số phút này thì báo đỏ */
  wait_minutes: number;
}

export interface Msg {
  id: number;
  sender: 'customer' | 'bot' | 'staff';
  text: string | null;
  attachments: { type: string; url?: string }[] | null;
  at: string;
  send_status: string | null;
  send_error: string | null;
  staff_name: string | null;
}

export interface Draft {
  id: number;
  draft_text: string | null;
  /** Độ chắc của bot: high | medium | low */
  confidence: 'high' | 'medium' | 'low' | null;
  outcome_reason: string | null;
  platform_rule_note: string | null;
}

export interface ConvDetail {
  conversation: Conv & {
    meta: Record<string, unknown> | null;
    customer_external_id?: string | null;
    /** Ghi chú của nhân viên về khách */
    note: string | null;
    note_at: string | null;
    note_by_name: string | null;
  };
  messages: Msg[];
  draft: Draft | null;
  /** Vai của tôi trên gian của hội thoại này */
  role: 'agent' | 'lead' | 'manager' | 'admin';
}

export const SOURCE_LABEL: Record<string, string> = { inbox: 'Tin nhắn', comment: 'Bình luận' };
