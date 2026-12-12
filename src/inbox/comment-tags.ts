// Bình luận chỉ tag bạn bè (Cài đặt chung > "Tự động bỏ qua bình luận tag bạn bè"): vẫn lưu và xem được, nhưng không tính chưa đọc,
// không chuyển nhân viên, bot và luật "bình luận → nhắn riêng" không xử lý. Chỉ có ở Facebook (Instagram không trả danh sách tag).
// Gian tắt công tắc thì không hỏi Meta lần nào.
import { metaCommentTags } from '../channels/meta/comment-actions.js';
import { credentialFor } from '../channels/meta/send.js';
import { one, query } from '../db/index.js';
import { TAG_ONLY_MAX_LENGTH, isTagOnly, type CommentTag } from './comment-classify.js';

export interface TagCheckInput {
  pageId: number;
  account: string;
  commentId: string;
  /** id dòng messages của bình luận vừa lưu */
  messageRowId: number;
  text: string;
}

export type TagsApi = (account: string, commentId: string) => Promise<{ message: string; tags: CommentTag[] } | null>;

const defaultTagsApi: TagsApi = (account, commentId) => metaCommentTags(account, commentId, { credentialFor });

/** Điều kiện SQL: tin (bí danh `m`) không phải bình luận chỉ tag bạn bè. Dùng ở các phép đếm chưa đọc. */
export const notTagOnlySql = (m = 'm'): string => `(${m}.meta->>'tag_only') IS DISTINCT FROM 'true'`;

/**
 * Bình luận vừa lưu có phải chỉ tag bạn bè không. Đúng thì gắn cờ `tag_only` vào tin để các phép đếm bỏ qua.
 * Không biết (Meta lỗi, chưa nối app) thì trả false: bình luận được xử lý như thường.
 */
export async function tagOnlyComment(c: TagCheckInput, api: TagsApi = defaultTagsApi): Promise<boolean> {
  if (c.text.length > TAG_ONLY_MAX_LENGTH) return false;
  const on = await one("SELECT 1 FROM page_settings WHERE page_id=$1 AND key='skip_tag_friend_comment' AND value = 'true'::jsonb", [c.pageId]);
  if (!on) return false;
  const got = await api(c.account, c.commentId);
  if (!got || !isTagOnly(got.message, got.tags)) return false;
  await query(`UPDATE messages SET meta = COALESCE(meta, '{}'::jsonb) || '{"tag_only": true}'::jsonb WHERE id=$1`, [c.messageRowId]);
  return true;
}
