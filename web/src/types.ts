// Kiểu dữ liệu từ API (khớp src/server/api/*).
export type Mode = 'off' | 'draft' | 'auto';
/** admin Quản trị | manager Quản lý | lead Trưởng nhóm CS | agent Chăm sóc khách | reviewer Duyệt (cũ, xem như lead) */
export type Role = 'admin' | 'manager' | 'lead' | 'agent' | 'reviewer';
export type KbSection = 'admin' | 'mission' | 'template' | 'policy' | 'product' | 'banned' | 'handoff_rule' | 'tone' | 'comment';

export interface User {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  /** Phạm vi theo gian (chỉ /auth/me trả); không có = chưa biết */
  scopes?: { role: Role; all: boolean; codes: string[] }[];
  /** Hồ sơ Lark: tên và email trên Lark, đã gắn Lark chưa, có ảnh đại diện đã lưu chưa */
  lark_name?: string | null;
  lark_email?: string | null;
  lark_linked?: boolean;
  has_avatar?: boolean;
}

export interface PageItem {
  id: number;
  /** Tên cột cũ: giờ là mã ngoài của gian */
  pancake_page_id: string;
  name: string;
  platform: string;
  bot_id: number | null;
  bot_name: string | null;
  enabled: boolean;
  mode_inbox: Mode;
  mode_comment: Mode;
  mode_private_reply: Mode;
  pilot: boolean;
  /** Bot tư vấn và tạo đơn (thử), chỉ Quản trị bật */
  order_bot: boolean;
  /** Kho Sapo (location_id) cho đơn bot tạo ở gian này; null = chưa chọn */
  sapo_location_id: string | null;
  /** Mẫu tin xác nhận đơn hàng của gian (null = mẫu mặc định) */
  order_confirm_text: string | null;
  last_event_at: string | null;
  connect_status: string | null;
  /** Kênh nhận tin của gian (meta, shopee, tiktok_…) */
  channel_kind: string;
  external_id: string | null;
  /** Ký hiệu gian (vd SP·GVN), trùng ký hiệu ở hub; null khi chưa đặt */
  code: string | null;
  /** Địa chỉ nội bộ của logo gian; null khi chưa có */
  avatar_url: string | null;
  today_total: number;
  today_drafted: number;
  today_sent: number;
  today_handoff: number;
}
/** Việc kéo lịch sử hội thoại của một gian cầu nối (GET /channels/backfills) */
export interface BackfillJob {
  id: number;
  page_id: number;
  days: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  conversations: number;
  messages: number;
  failed_conversations: number;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}
export interface PagesResponse {
  groups: { platform: string; pages: PageItem[] }[];
}

export interface Bot {
  id: number;
  name: string;
  brand: string;
  price_source: 'none' | 'sapo' | 'poscake';
  price_config: { configured: boolean; last4: string | null };
  price_last_check_at: string | null;
  price_last_check_ok: boolean | null;
  price_last_check_note: string | null;
}

export interface Provider {
  id: number;
  name: string;
  kind: 'anthropic' | 'openai_compatible';
  base_url: string | null;
  model: string;
  position: number;
  enabled: boolean;
  eval_score: number | null;
  eval_price_errors: number | null;
  eval_at: string | null;
  monthly_budget_vnd: number | null;
  has_key: boolean;
  last4: string | null;
  can_enable: boolean;
}

export interface KbItem {
  id: number;
  bot_id: number;
  section: KbSection;
  title: string;
  body: string;
  keywords: string[];
  source_note: string | null;
  status: 'active' | 'disabled';
  version: number;
  updated_at: string;
}

export interface Suggestion {
  id: number;
  bot_id: number;
  section: string;
  item_id: number | null;
  title: string;
  body: string;
  rationale: string | null;
  item_title: string | null;
  item_body: string | null;
  created_at: string;
}

export interface TurnListItem {
  id: number;
  page_id: number;
  page_name: string;
  platform: string;
  source: 'inbox' | 'comment' | 'private_reply';
  customer_name: string | null;
  customer_message: string;
  draft_text: string | null;
  staff_final_text: string | null;
  staff_action: 'verbatim' | 'edited' | 'discarded' | null;
  outcome: string;
  outcome_reason: string | null;
  route: string;
  confidence: string | null;
  platform_rule_note: string | null;
  created_at: string;
}

export interface TurnDetail extends TurnListItem {
  conversation_id: string;
  context_messages: { from: string; text: string; at: string }[] | null;
  tools_used: unknown[] | null;
  guard_result: { ok: boolean; reasons: string[] } | null;
  cost_vnd: string | null;
  latency_ms: number | null;
}

export interface TodayStats {
  drafted: number;
  sent: number;
  handoff: number;
  blocked: number;
  customerMessages: number;
  staffVerbatim: number;
  staffEdited: number;
  staffDiscarded: number;
  unanswered: number;
  costMonthVnd: number;
  budgetVnd: number;
  pendingSuggestions: number;
  hourly: { hour: string; total: number; bot: number }[];
}

export interface TryResult {
  draft: string;
  route: string;
  steps: string[];
  guard: { ok: boolean; reasons: string[] };
  confidence: string;
  latencyMs: number;
  costVnd: number;
  tools: unknown[];
  /** Câu mẫu sổ tay đã khớp; null khi không khớp (máy chủ cũ không trả trường này) */
  template?: { id: number; title: string } | null;
  /** Lý do chuyển nhân viên hoặc bị chặn */
  handoff_reason?: string | null;
  /** AI đã soạn: "tên (model)" */
  ai_model?: string | null;
  /** Số dòng sổ tay bot đọc */
  kb_count?: number;
  /** Chỉ có ở chế độ bot tư vấn và tạo đơn */
  mode?: 'order';
  actions?: string[];
  check_notes?: string[];
  /** Câu bot bằng ngôn ngữ khác tiếng Việt và tiếng Anh: bản dịch ngược dùng kiểm cụm cấm, và gian Tự gửi sẽ gửi hay giữ nháp */
  back_translation?: { vi: string | null; verdict: 'send' | 'hold'; cost_vnd: number };
  tokens?: { input: number; output: number; cache_read: number } | null;
  summary?: {
    cart: { title: string; qty: number; price_vnd: number }[];
    cart_total_vnd: number;
    draft: { lines: { title: string; qty: number; price_vnd: number }[]; total_vnd: number; customer: { name: string; phone: string; address: string; note: string | null } } | null;
  };
  /** Trạng thái thử (giỏ, đơn nháp) gửi lại ở câu sau */
  state?: string;
  /** Dòng mô tả thẻ sản phẩm vừa thử (null khi lượt này không gửi thẻ) */
  card_text?: string | null;
}

export interface UserRow {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  lark_email: string | null;
  lark_bound: boolean;
  hub_bound: boolean;
  allow_password: boolean;
  has_password: boolean;
  active: boolean;
  locked_until: string | null;
  last_login_at: string | null;
}

export interface AuditEntry {
  id: number;
  action: string;
  entity: string;
  entity_id: string | null;
  before: unknown;
  after: unknown;
  created_at: string;
  user_name: string | null;
}
