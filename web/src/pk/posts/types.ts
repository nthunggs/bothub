// Kiểu dữ liệu của màn Bài viết (khớp src/server/api/pk/posts.ts).
export type HiddenMode = 'none' | 'all' | 'phone';
export type PostSort = 'latest' | 'most_comments' | 'least_comments' | 'most_phones' | 'least_phones';

export interface PostItem {
  page_id: number;
  page_name: string;
  platform: string;
  post_ref: string;
  is_video: boolean;
  kind: 'post' | 'video';
  url: string | null;
  comment_count: number;
  phone_count: number;
  conversation_count: number;
  /** Một hội thoại bình luận của bài, để hỏi nội dung và ảnh bài */
  sample_conversation_id: number;
  first_at: string;
  last_at: string;
  topic: string | null;
  ignored: boolean;
  hidden_comments: HiddenMode;
  can_write: boolean;
  can_export_comments: boolean;
  can_export_phones: boolean;
  /** Auto inbox của bài (chỉ gian Facebook, Instagram dùng): bản ghi, đang bật, số bình luận đang chờ nhắn */
  auto_inbox_id: number | null;
  auto_inbox_enabled: boolean;
  auto_inbox_pending: number;
}

export interface PostsResponse {
  items: PostItem[];
  total: number;
  topics: { topic: string; posts: number }[];
  /** Số bài đang bật Auto inbox ở các gian đang xem */
  auto_inbox_on: number;
}

export interface PostComment {
  id: number;
  conversation_id: number;
  customer_name: string | null;
  text: string;
  at: string;
  phones: string[];
}

export interface CommentsResponse {
  items: PostComment[];
  total: number;
}

export interface PostFilters {
  q: string;
  type: 'all' | 'video';
  /** Một lựa chọn trong nhóm "Lọc bài viết" */
  flag: 'hide' | 'nohide' | 'ignore' | 'noignore' | null;
  sort: PostSort;
  topics: string[];
  from: string | null;
  to: string | null;
  /** Chỉ hiện bài đang bật Auto inbox */
  autoInbox: boolean;
}
