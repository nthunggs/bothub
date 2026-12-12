// Quyền tự động theo từng gian Google (bảng gian Google ở trang Connect):
// - Tự động trả lời đánh giá: chính là "Cho tự gửi" của cài đặt "Xử lý đánh giá Google" (google_review), không có cờ thứ hai.
// - Tự động đăng bài: cờ google_auto_post, mặc định tắt. botHub chưa có tính năng đăng bài Google; đường đăng bài nào thêm sau
//   phải gọi pageGoogleAutoPost() và dừng khi cờ tắt.
import { one } from '../db/index.js';
import type { GoogleReviewSettings } from './google-review-settings.js';

export const AUTO_POST_KEY = 'google_auto_post';

/** Đang tự trả lời: bật xử lý đánh giá và cho tự gửi (mức sao nào tự gửi thì theo luật số sao). */
export const autoReplyOn = (s: GoogleReviewSettings): boolean => s.enabled && s.auto_send;

/**
 * Bật: bật xử lý đánh giá và cho tự gửi, giữ nguyên luật số sao và giọng văn.
 * Tắt: chỉ bỏ "Cho tự gửi"; nếu xử lý đánh giá đang bật thì AI vẫn soạn nháp chờ nhân viên duyệt theo luật.
 */
export const withAutoReply = (s: GoogleReviewSettings, on: boolean): GoogleReviewSettings =>
  on ? { ...s, enabled: true, auto_send: true } : { ...s, auto_send: false };

/** Các mức sao đang chọn "Tự gửi" trong luật số sao (để giao diện nói rõ bật thì sao nào được đăng thẳng). */
export const autoStars = (s: GoogleReviewSettings): number[] => [1, 2, 3, 4, 5].filter((n) => s.actions[`s${n}` as keyof GoogleReviewSettings['actions']] === 'auto');

/** Gian này có được tự động đăng bài lên Google không. Chưa lưu = không. */
export async function pageGoogleAutoPost(pageId: number): Promise<boolean> {
  const r = await one<{ value: unknown }>('SELECT value FROM page_settings WHERE page_id=$1 AND key=$2', [pageId, AUTO_POST_KEY]);
  return r?.value === true;
}
