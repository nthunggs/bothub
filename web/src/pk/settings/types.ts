import type { QuickReplyFile } from './quick-reply-files';
import type { QuickReplyProduct } from './quick-reply-products';
// Kiểu dữ liệu màn Cài đặt (khớp src/server/api/pk/settings.ts).
export interface WorkDay {
  start: number;
  end: number;
}

export interface SignatureValue {
  enabled: boolean;
  newline: boolean;
  text: string;
}

/** Trả lời bình luận khi nhắn riêng (khớp src/inbox/private-reply-comment.ts) */
export interface CommentReplySticker {
  /** Mã nhãn dán và mã bộ trong kho Messenger; hình tra lại theo bộ vì địa chỉ hình có hạn */
  id: string;
  pack: string;
  name: string;
}
export interface PrivateReplyCommentValue {
  enabled: boolean;
  templates: string[];
  closings: string[];
  male: string;
  female: string;
  unknown: string;
  stickers: CommentReplySticker[];
}

export type GoogleReviewAction = 'auto' | 'draft' | 'alert' | 'none';
/** Cài đặt "Xử lý đánh giá Google" (khớp src/inbox/google-review-settings.ts) */
export interface GoogleReviewValue {
  enabled: boolean;
  auto_send: boolean;
  actions: { s1: GoogleReviewAction; s2: GoogleReviewAction; s3: GoogleReviewAction; s4: GoogleReviewAction; s5: GoogleReviewAction };
  tone: string;
  /** Người dùng botHub nhận tin Lark khi gian có đánh giá ở mức "báo gấp" */
  alert_user_ids: number[];
  /** Giờ chưa ai nhận thì nhắc; 0 = không nhắc */
  remind_hours: number;
  /** Giờ chưa có câu trả lời công khai thì báo quá hạn; 0 = không báo */
  escalate_hours: number;
}

/** Cài đặt "Chuyển tin về Lark và tự dịch" (khớp src/inbox/lark-forward/settings.ts) */
export interface LarkForwardValue {
  enabled: boolean;
  recipient_open_id: string;
  default_lang: 'en' | 'zh' | 'ja' | 'ko' | 'th' | 'id' | 'ms' | 'fr' | 'de' | 'es' | 'ru' | 'ar';
  /** fast = mô hình nền, high = mô hình dịch chất lượng cao; thiếu = fast */
  translate_quality?: 'fast' | 'high';
  /** Văn phong câu gửi đi cho khách, tối đa 200 ký tự; trống = trung tính */
  tone?: string;
}

/** Giá trị đã gộp mặc định; khoá và kiểu khớp src/server/pk-settings/registry.ts */
export interface SettingValues {
  notify_browser: boolean;
  notify_sound: 'default' | 'off' | 'bell' | 'pop';
  push_unread_top: boolean;
  enter_twice_next_unread: 'off' | 'enter_twice';
  skip_sticker: boolean;
  human_agent_reply: boolean;
  timezone: string;
  work_hours: (WorkDay | null)[];
  image_group_send: 'group' | 'single';
  auto_hide_comments: 'off' | 'with_phone' | 'without_phone' | 'all';
  auto_unhide_after: 'never' | '1d' | '3d' | '7d';
  hide_spam_comments: boolean;
  spam_keywords: string[];
  spam_allowed_domains: string[];
  skip_tag_friend_comment: boolean;
  auto_save_birthday: boolean;
  auto_like_comment: boolean;
  private_reply_comment: PrivateReplyCommentValue;
  google_review: GoogleReviewValue;
  lark_forward: LarkForwardValue;
  google_auto_post: boolean;
  meta_event_lead: boolean;
  meta_event_purchase: boolean;
  cross_zalo_page: number | null;
  cross_whatsapp_page: number | null;
  cross_email_box: string | null;
  multi_label: boolean;
  full_label_name: boolean;
  label_filter_mode: 'off' | 'or' | 'and';
  sync_label_by_customer: boolean;
  call_label_success: number | null;
  call_label_missed: number | null;
  suggest_on_slash: boolean;
  send_on_pick: boolean;
  topics_enabled: boolean;
  show_assignee: boolean;
  show_viewer: boolean;
  show_page_name: boolean;
  show_page_code: boolean;
  page_color: string | null;
  conversation_tasks: boolean;
  signature: SignatureValue;
  /** Tự sửa câu chữ khi nhân viên gửi tin (bật theo gian) */
  text_fix: boolean;
  print_template: { text: string };
}
export type SettingKey = keyof SettingValues;

export interface IpEntry {
  ip: string;
  note: string;
  by: string | null;
  at: string;
}

export interface SettingsBundle {
  page: { id: number; name: string; code: string | null; platform: string };
  /** Mã trang Facebook để dựng đường dẫn m.me; null với gian không phải Facebook */
  m_me_page_id: string | null;
  role: 'agent' | 'lead' | 'manager' | 'admin';
  role_label: string;
  /** Sửa được tuỳ chọn cá nhân (thông báo, hiển thị…) */
  can_edit: boolean;
  /** Sửa được cài đặt hệ thống của gian (chỉ Quản trị) */
  can_system: boolean;
  locked_keys: string[];
  values: SettingValues;
  supported: Record<string, boolean>;
  updated: Record<string, { by: string | null; at: string }>;
  ip_allowlist: IpEntry[];
}

export interface LabelItem {
  id: number;
  name: string;
  tone: number;
  color: string;
  position: number;
  archived_at: string | null;
  usage: number;
  /** Ghi chú khi nào dùng thẻ */
  description: string | null;
}

export interface TopicItem {
  id: number;
  name: string;
  color: string;
  position: number;
  usage: number;
}

export interface ReplyItem {
  id: number;
  shortcut: string;
  body: string;
  blocks: string[];
  topic_id: number | null;
  page_groups: string[];
  /** Ảnh, tệp gắn sẵn, gửi kèm khi chọn mẫu */
  files: QuickReplyFile[];
  /** Sản phẩm gắn kèm theo thứ tự gửi (tối đa 3) */
  products: QuickReplyProduct[];
}

export type Mode = 'off' | 'self' | 'group' | 'custom';
export type SplitMode = 'even' | 'online_only' | 'prefer_online';
export type StaffStatus = 'available' | 'away' | 'lock';

export interface RotationConfig {
  view_own_only: boolean;
  view_include_unassigned: boolean;
  view_outside_all: boolean;
  auto_assign_first_replier: boolean;
  group_transfer: boolean;
  fixed_group_index: number | null;
  split_mode: SplitMode;
  shuffle: boolean;
  primary_count: number;
  extra_assign: { enabled: boolean; after_minutes: number; retries: number };
  max_waiting: { enabled: boolean; limit: number };
  assign_time: 'full' | 'work_hours';
  auto_shift: boolean;
}

export interface RotStaff {
  user_id: number;
  weight: number;
  for_messages: boolean;
  for_comments: boolean;
}
export interface RotGroup {
  id?: number;
  name: string;
  weight: number;
  user_ids: number[];
}
export interface RotShift {
  id?: number;
  name: string;
  weekdays: number[];
  start_min: number;
  end_min: number;
  split_mode: SplitMode;
  members: { user_id: number; weight: number; status: StaffStatus }[];
}

export interface Candidate {
  id: number;
  display_name: string;
  username: string;
  role: 'agent' | 'lead' | 'manager' | 'admin';
}

export interface RotationData {
  mode: Mode;
  config: RotationConfig;
  saved: boolean;
  staff: RotStaff[];
  groups: (RotGroup & { id: number })[];
  shifts: (RotShift & { id: number })[];
  statuses: Record<string, StaffStatus>;
  candidates: Candidate[];
  can: { edit_lists: boolean; change_mode: boolean; change_view: boolean };
}

export type Grant = 'yes' | 'part' | 'no' | 'soon';
export interface PermissionData {
  columns: { key: string; group: string; label: string; partNote?: string }[];
  rows: {
    role: 'admin' | 'manager' | 'lead' | 'agent' | 'none';
    label: string;
    locked: boolean;
    grants: Record<string, Grant>;
    people: { id: number; display_name: string }[];
  }[];
  /** null khi bản cài này không dùng hub */
  hub_url: string | null;
}

/** GET /api/users/access (chỉ Quản trị) */
export interface AccessUser {
  id: number;
  display_name: string;
  lark_email: string | null;
  last_login_at: string | null;
  role: 'admin' | 'manager' | 'lead' | 'agent' | null;
  scopes: { role: string; all: boolean; codes: string[] }[];
  editable: boolean;
}

export interface HistoryChange {
  label: string;
  before: string | null;
  after: string | null;
}
export interface HistoryEntry {
  id: number;
  user_name: string | null;
  at: string;
  code: string;
  changes: HistoryChange[];
  restorable: boolean;
  restored_from: number | null;
}
/** Kết quả POST /history/:id/restore (dry_run: chỉ xem trước) */
export interface RestoreResult {
  dry_run: boolean;
  changed: string[];
  plan: { key: string; label: string; current: string; restore: string }[];
  skipped: string[];
  nothing_to_restore: boolean;
}
export type HistoryTab = 'general' | 'tag' | 'reply' | 'rotation' | 'tools';

/** Tài khoản Sapo và kho được tạo đơn của một người (GET /users) */
export interface StaffSapo {
  id: number;
  sapo_user_id: string | null;
  sapo_user_name: string | null;
  sapo_can_create_orders: boolean;
  sapo_can_discount: boolean;
  location_ids: string[];
  /** Kho chính khi được phân nhiều kho (null = kho mã nhỏ nhất) */
  default_location_id?: string | null;
}

/** Tài khoản và kho đang có trên Sapo (GET /users/sapo-accounts) */
export interface SapoAccounts {
  users: { id: string; name: string; active: boolean; can_create_orders: boolean; can_discount: boolean }[];
  locations: { id: string; name: string }[];
}

/** Kết quả "Đồng bộ Sapo" (POST /users/sapo-sync) */
export interface SapoSyncResult {
  linked: number;
  already_linked: number;
  ambiguous: number;
  no_match: number;
  results: { user_id: number; display_name: string; status: 'linked' | 'already_linked' | 'ambiguous' | 'no_match'; sapo?: { id: string; name: string }; candidates?: { id: string; name: string }[] }[];
}
