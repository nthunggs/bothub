// Danh mục tuỳ chọn theo gian của màn Cài đặt: khoá, kiểu giá trị, mặc định, vai tối thiểu để sửa, nhãn cho lịch sử.
// Giá trị lưu ở page_settings (JSONB); khoá chưa lưu thì dùng mặc định ở đây.
import { z } from 'zod';
import { DEFAULT_PRIVATE_REPLY_COMMENT, privateReplyCommentSchema } from '../../inbox/private-reply-comment.js';
import { DEFAULT_GOOGLE_REVIEW, googleReviewSchema } from '../../inbox/google-review-settings.js';
import { SPAM_DOMAINS_MAX, SPAM_DOMAIN_MAX_LENGTH, SPAM_KEYWORDS_MAX, SPAM_KEYWORD_MAX_LENGTH, normalizeDomain } from '../../inbox/comment-classify.js';
import { DEFAULT_LARK_FORWARD, FORWARD_LANGS, larkForwardSchema } from '../../inbox/lark-forward/settings.js';
import { PERSONAL_SETTINGS_ROLE, SYSTEM_SETTINGS_ROLE, type Role } from '../access.js';

export type SettingGroup = 'general' | 'tag' | 'reply' | 'display' | 'tools';

export interface SettingDef {
  group: SettingGroup;
  label: string;
  schema: z.ZodTypeAny;
  default: unknown;
  /**
   * personal: chỉ đổi cách màn hình hiện hoặc báo cho người dùng (thông báo, âm, hiển thị, cách gõ trả lời nhanh);
   * system: ảnh hưởng khách, dữ liệu chung hoặc cả đội (giờ làm việc, bình luận, chữ ký, thẻ, công cụ…).
   */
  scope: 'personal' | 'system';
  /** Vai tối thiểu trên gian để sửa: suy từ scope (hệ thống chỉ Quản trị) */
  minRole: Role;
  /** false = lưu giá trị nhưng hệ thống chưa có tính năng đi kèm */
  supported: boolean;
}

/** Một dải giờ làm việc trong ngày, tính bằng phút từ 0 giờ; null = nghỉ. */
export interface WorkDay {
  start: number;
  end: number;
}
export type WorkHours = (WorkDay | null)[];

const bool = z.boolean();
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Màu phải dạng #rrggbb');
const labelId = z.number().int().positive().nullable();

export const SOUNDS = ['default', 'off', 'bell', 'pop'] as const;
export const IMAGE_SEND = ['group', 'single'] as const;
export const HIDE_MODES = ['off', 'with_phone', 'without_phone', 'all'] as const;
export const UNHIDE_AFTER = ['never', '1d', '3d', '7d'] as const;
export const LABEL_FILTER = ['off', 'or', 'and'] as const;

/** Lịch làm việc: đúng 7 ngày (Thứ Hai … Chủ nhật), mỗi ngày một dải hoặc nghỉ. */
export const workHoursSchema = z
  .array(z.object({ start: z.number().int().min(0).max(1439), end: z.number().int().min(1).max(1440) }).refine((d) => d.end > d.start, 'Giờ kết thúc phải sau giờ bắt đầu').nullable())
  .length(7, 'Lịch làm việc phải đủ 7 ngày');

export const DEFAULT_WORK_HOURS: WorkHours = Array.from({ length: 7 }, () => ({ start: 8 * 60, end: 22 * 60 }));

/** Phút → "HH:MM" (1440 → "24:00"). */
export function fmtMinutes(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

const tz = z.string().refine((s) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: s });
    return true;
  } catch {
    return false;
  }
}, 'Múi giờ không hợp lệ');

const spamKeywords = z.array(z.string().trim().min(1).max(SPAM_KEYWORD_MAX_LENGTH, `Mỗi từ khoá tối đa ${SPAM_KEYWORD_MAX_LENGTH} ký tự`)).max(SPAM_KEYWORDS_MAX, `Tối đa ${SPAM_KEYWORDS_MAX} từ khoá`);
const spamDomains = z.array(z.string().trim().max(SPAM_DOMAIN_MAX_LENGTH, `Mỗi tên miền tối đa ${SPAM_DOMAIN_MAX_LENGTH} ký tự`).refine((d) => normalizeDomain(d) === d, 'Tên miền không hợp lệ (ví dụ: tencuahang.vn)')).max(SPAM_DOMAINS_MAX, `Tối đa ${SPAM_DOMAINS_MAX} tên miền`);
const signature = z.object({ enabled: bool, newline: bool, text: z.string().trim().max(150, 'Chữ ký tối đa 150 ký tự') });
const printTemplate = z.object({ text: z.string().max(1000, 'Mẫu in tối đa 1.000 ký tự') });

// Mặc định là cài đặt hệ thống (chỉ Quản trị sửa); tuỳ chọn cá nhân phải ghi rõ P.
const D = (group: SettingGroup, label: string, schema: z.ZodTypeAny, def: unknown, extra: Partial<Pick<SettingDef, 'scope' | 'supported'>> = {}): SettingDef => {
  const scope = extra.scope ?? 'system';
  return { group, label, schema, default: def, scope, minRole: scope === 'personal' ? PERSONAL_SETTINGS_ROLE : SYSTEM_SETTINGS_ROLE, supported: extra.supported ?? true };
};
const P = { scope: 'personal' } as const;
const U = { supported: false } as const;

export const SETTINGS = {
  // Cài đặt chung: dùng được
  notify_browser: D('general', 'Thông báo qua trình duyệt khi có tin nhắn mới hoặc bình luận mới', bool, true, P),
  notify_sound: D('general', 'Phát âm thanh khi có hội thoại mới', z.enum(SOUNDS), 'default', P),
  push_unread_top: D('general', 'Đẩy những hội thoại chưa đọc lên đầu danh sách hội thoại', bool, false, P),
  enter_twice_next_unread: D('general', 'Chuyển nhanh sang tin nhắn chưa đọc kế tiếp trong danh sách', z.enum(['off', 'enter_twice']), 'off', P),
  skip_sticker: D('general', 'Tự động bỏ qua tin nhắn mới là sticker', bool, true),
  human_agent_reply: D('general', 'Nhân viên trả lời trong 7 ngày (thẻ Human Agent của Meta)', bool, false),
  timezone: D('general', 'Múi giờ của trang', tz, 'Asia/Ho_Chi_Minh'),
  work_hours: D('general', 'Thời gian làm việc trong ngày', workHoursSchema, DEFAULT_WORK_HOURS),
  // Cài đặt chung: lưu giá trị, chưa có tác dụng
  image_group_send: D('general', 'Gộp các ảnh thành một nhóm rồi gửi tới người nhận', z.enum(IMAGE_SEND), 'single'),
  auto_hide_comments: D('general', 'Ẩn bình luận các bài viết', z.enum(HIDE_MODES), 'off'),
  auto_unhide_after: D('general', 'Bình luận đã ẩn sẽ được hiển thị lại ở tất cả bài viết sau', z.enum(UNHIDE_AFTER), 'never'),
  hide_spam_comments: D('general', 'Ẩn tất cả các bình luận Spam', bool, false),
  spam_keywords: D('general', 'Từ khoá bình luận spam', spamKeywords, []),
  spam_allowed_domains: D('general', 'Tên miền không tính là spam', spamDomains, []),
  skip_tag_friend_comment: D('general', 'Tự động bỏ qua bình luận tag bạn bè', bool, false),
  auto_save_birthday: D('general', 'Tự động lưu ngày sinh', bool, false),
  auto_like_comment: D('general', 'Tự động thích bình luận khi trả lời', bool, false),
  private_reply_comment: D('general', 'Trả lời bình luận khi nhắn riêng', privateReplyCommentSchema, DEFAULT_PRIVATE_REPLY_COMMENT),
  // Gian Google: luật số sao, giọng văn AI cho đánh giá mới. Bật tự gửi lên Google là việc của Quản trị
  google_review: D('general', 'Xử lý đánh giá Google', googleReviewSchema, DEFAULT_GOOGLE_REVIEW),
  // Gian WhatsApp: chuyển tin khách về Lark kèm bản dịch, trả lời từ Lark tự dịch và gửi lại. Mặc định tắt
  lark_forward: D('general', 'Chuyển tin về Lark và tự dịch', larkForwardSchema, DEFAULT_LARK_FORWARD),
  // Gian Google: cho phép tự động đăng bài lên Google (botHub chưa có tính năng đăng bài; cờ chặn sẵn, đổi ở trang Connect)
  google_auto_post: D('general', 'Tự động đăng bài Google', bool, false, U),
  meta_event_lead: D('general', 'Gửi sự kiện Lead cho Meta', bool, false, U),
  meta_event_purchase: D('general', 'Gửi sự kiện Mua hàng cho Meta', bool, false, U),
  cross_zalo_page: D('general', 'Trang Zalo dùng để liên hệ khách qua số điện thoại', z.number().int().positive().nullable(), null, U),
  cross_whatsapp_page: D('general', 'Trang WhatsApp dùng để liên hệ khách qua số điện thoại', z.number().int().positive().nullable(), null, U),
  cross_email_box: D('general', 'Hộp thư email dùng để liên hệ khách', z.string().trim().max(120).nullable(), null, U),

  // Thẻ hội thoại
  multi_label: D('tag', 'Gắn nhiều thẻ cho mỗi hội thoại', bool, true),
  full_label_name: D('tag', 'Hiển thị đầy đủ tên thẻ', bool, false, P),
  label_filter_mode: D('tag', 'Chế độ lọc đồng thời nhiều thẻ', z.enum(LABEL_FILTER), 'off', P),
  sync_label_by_customer: D('tag', 'Đồng bộ thẻ theo khách hàng', bool, false),
  call_label_success: D('tag', 'Thẻ gắn khi gọi thành công', labelId, null, U),
  call_label_missed: D('tag', 'Thẻ gắn khi gọi không nghe máy', labelId, null, U),

  // Hỗ trợ trả lời
  suggest_on_slash: D('reply', 'Gợi ý mẫu trả lời nhanh', bool, true, P),
  send_on_pick: D('reply', 'Gửi ngay mẫu trả lời nhanh khi chọn từ mục gợi ý', bool, false, P),
  topics_enabled: D('reply', 'Chủ đề câu trả lời nhanh', bool, false),

  // Giao diện
  show_assignee: D('display', 'Hiển thị tài khoản được phân công chính', bool, true, P),
  show_viewer: D('display', 'Hiển thị tài khoản đang xem tin nhắn', bool, true, P),
  show_page_name: D('display', 'Hiển thị tên trang', bool, true, P),
  show_page_code: D('display', 'Hiển thị mã trang', bool, true, P),
  page_color: D('display', 'Màu trang', hex.nullable(), null),

  // Công cụ
  conversation_tasks: D('tools', 'Tác vụ trong hội thoại', bool, true),
  signature: D('tools', 'Chữ ký', signature, { enabled: false, newline: true, text: '' }),
  text_fix: D('tools', 'Tự sửa câu chữ khi nhân viên gửi tin (viết hoa đầu câu, dấu chấm cuối tin, từ gõ tắt)', bool, false),
  print_template: D('tools', 'Mẫu in tin nhắn', printTemplate, {
    text: '[PAGE_NAME]\n[CUSTOMER_NAME] - [PHONE_NUMBER]\n[ADDRESS]\n[TIME]\n[MESSAGE]\n[PAGE_LINK]',
  }),
} satisfies Record<string, SettingDef>;

export type SettingKey = keyof typeof SETTINGS;
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

export const isSettingKey = (k: string): k is SettingKey => Object.hasOwn(SETTINGS, k);

/** Giá trị đầy đủ: mặc định, đè bằng giá trị đã lưu (bỏ qua giá trị đã lưu không còn hợp lệ). */
export function mergeValues(stored: Record<string, unknown>): Record<SettingKey, unknown> {
  const out = {} as Record<SettingKey, unknown>;
  for (const k of SETTING_KEYS) {
    const def = SETTINGS[k];
    const has = Object.hasOwn(stored, k);
    const parsed = has ? def.schema.safeParse(stored[k]) : null;
    out[k] = parsed?.success ? parsed.data : def.default;
  }
  return out;
}

/** Chữ hiển thị một giá trị trong lịch sử ("Bật", "Tắt", giờ làm việc…). */
export function describeValue(key: string, v: unknown): string {
  if (v === null || v === undefined) return 'Trống';
  if (typeof v === 'boolean') return v ? 'Bật' : 'Tắt';
  if (key === 'work_hours' && Array.isArray(v)) {
    const days = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
    return (v as (WorkDay | null)[]).map((d, i) => `${days[i]} ${d ? `${fmtMinutes(d.start)}-${fmtMinutes(d.end)}` : 'nghỉ'}`).join(', ');
  }
  if (key === 'signature' && typeof v === 'object') {
    const s = v as { enabled: boolean; text: string };
    return s.enabled ? `Bật: ${s.text}` : 'Tắt';
  }
  if (key === 'private_reply_comment' && typeof v === 'object') {
    const p = v as { enabled: boolean; templates: string[]; closings: string[]; male: string; female: string; unknown: string; stickers?: unknown[] };
    return `${p.enabled ? 'Bật' : 'Tắt'}: ${p.templates.length} mẫu câu, ${p.closings.length} lời kết, ${p.stickers?.length ?? 0} nhãn dán, xưng hô ${p.male}/${p.female}/${p.unknown}`;
  }
  if (key === 'google_review' && typeof v === 'object') {
    const g = v as { enabled: boolean; auto_send: boolean; actions: Record<string, string>; tone: string; alert_user_ids?: number[]; remind_hours?: number; escalate_hours?: number };
    const name: Record<string, string> = { auto: 'tự gửi', draft: 'nháp', alert: 'báo gấp', none: 'bỏ qua' };
    const follow = `${g.alert_user_ids?.length ?? 0} người nhận cảnh báo, nhắc sau ${g.remind_hours ?? 2} giờ, báo quá hạn sau ${g.escalate_hours ?? 24} giờ`;
    return `${g.enabled ? 'Bật' : 'Tắt'}${g.auto_send ? ', cho tự gửi' : ''}: ${[1, 2, 3, 4, 5].map((n) => `${n} sao ${name[g.actions[`s${n}`] ?? ''] ?? '?'}`).join(', ')}; giọng văn ${g.tone.length} ký tự; ${follow}`;
  }
  if (key === 'lark_forward' && typeof v === 'object') {
    const f = v as { enabled: boolean; recipient_open_id: string; default_lang: keyof typeof FORWARD_LANGS; translate_quality?: string; tone?: string };
    return `${f.enabled ? 'Bật' : 'Tắt'}: ${f.recipient_open_id ? 'đã chọn người nhận Lark' : 'chưa chọn người nhận'}, gửi mặc định ${FORWARD_LANGS[f.default_lang]?.label ?? f.default_lang}, dịch ${f.translate_quality === 'high' ? 'chất lượng cao' : 'nhanh'}, văn phong ${f.tone?.length ?? 0} ký tự`;
  }
  if (key === 'print_template' && typeof v === 'object') return `${(v as { text: string }).text.length} ký tự`;
  if ((key === 'spam_keywords' || key === 'spam_allowed_domains') && Array.isArray(v)) return v.length ? v.join(', ') : 'Trống';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** Thêm chữ ký của gian vào cuối tin nhân viên gửi (Cài đặt > Công cụ > Chữ ký). Tắt hoặc trống thì giữ nguyên tin. */
export function applySignature(text: string, sig: unknown, maxLen = 2000): string {
  const parsed = signature.safeParse(sig);
  if (!parsed.success || !parsed.data.enabled || !parsed.data.text) return text;
  const tail = (parsed.data.newline ? '\n' : ' ') + parsed.data.text;
  if (text.endsWith(parsed.data.text)) return text;
  return (text + tail).length <= maxLen ? text + tail : text;
}
