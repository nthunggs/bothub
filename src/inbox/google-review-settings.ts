// Cài đặt "Xử lý đánh giá Google" của từng gian Google (page_settings.google_review): luật theo số sao cho đánh giá mới và giọng văn AI.
// Mặc định tắt hết: không gọi AI, không tự gửi lên Google khi Quản trị chưa bật.
import { z } from 'zod';
import { one } from '../db/index.js';

export const SETTING_KEY = 'google_review';
/** auto = AI soạn rồi tự gửi (chỉ khi bật "Cho tự gửi"); draft = AI soạn nháp chờ nhân viên duyệt; alert = soạn nháp và báo gấp; none = không làm gì */
export const REVIEW_ACTIONS = ['auto', 'draft', 'alert', 'none'] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];
export const TONE_MAX = 600;

const action = z.enum(REVIEW_ACTIONS);
export const googleReviewSchema = z.object({
  /** Công tắc tổng: đánh giá mới có chạy luật số sao (gọi AI) không */
  enabled: z.boolean(),
  /** Cho phép mức "Tự gửi" đăng thẳng lên Google; tắt thì mức đó chỉ soạn nháp */
  auto_send: z.boolean(),
  actions: z.object({ s1: action, s2: action, s3: action, s4: action, s5: action }),
  /** Giọng văn, cách xưng hô, kênh mời liên hệ… AI dùng khi soạn */
  tone: z.string().trim().max(TONE_MAX, `Giọng văn tối đa ${TONE_MAX} ký tự`),
}).strict();
export type GoogleReviewSettings = z.infer<typeof googleReviewSchema>;

export const DEFAULT_GOOGLE_REVIEW: GoogleReviewSettings = {
  enabled: false,
  auto_send: false,
  actions: { s1: 'alert', s2: 'alert', s3: 'draft', s4: 'auto', s5: 'auto' },
  tone: '',
};

export function parseGoogleReviewSettings(v: unknown): GoogleReviewSettings {
  const p = googleReviewSchema.safeParse(v);
  return p.success ? p.data : DEFAULT_GOOGLE_REVIEW;
}

export async function pageGoogleReviewSettings(pageId: number): Promise<GoogleReviewSettings> {
  const r = await one<{ value: unknown }>('SELECT value FROM page_settings WHERE page_id=$1 AND key=$2', [pageId, SETTING_KEY]);
  return parseGoogleReviewSettings(r?.value);
}

/** Việc cho một đánh giá theo số sao. Đánh giá không có số sao (0) xử lý như 3 sao. "Tự gửi" mà chưa bật tự gửi thì thành nháp. */
export function actionFor(s: GoogleReviewSettings, stars: number): ReviewAction {
  if (!s.enabled) return 'none';
  const key = (stars >= 1 && stars <= 5 ? `s${stars}` : 's3') as keyof GoogleReviewSettings['actions'];
  const a = s.actions[key];
  return a === 'auto' && !s.auto_send ? 'draft' : a;
}
