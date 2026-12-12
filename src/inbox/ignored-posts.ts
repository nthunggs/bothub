// Bài viết đã đặt "Bỏ qua bình luận" ở trang Bài viết (post_prefs.ignored): bình luận của bài vẫn được lưu, nhưng không hiện ở danh sách
// hội thoại, không tính chưa đọc, không báo chờ, bot và luật bình luận không xử lý. Dùng cho bài lấy tương tác có rất nhiều bình luận
// không cần chăm sóc. Bỏ tích thì các hội thoại hiện lại.
import { one } from '../db/index.js';

/** Mã bài của một hội thoại bình luận (cùng cách tính với trang Bài viết). `c` là bí danh bảng conversations. */
export const postRefSql = (c = 'c'): string => `COALESCE(NULLIF(${c}.meta->>'post_id',''), NULLIF(${c}.meta->>'video_id',''), NULLIF(${c}.meta->>'media_id',''))`;

/** Điều kiện WHERE: hội thoại không thuộc bài đang bỏ qua bình luận. Chỉ ghép tên bí danh do mã nguồn đặt, không nhận chuỗi từ người dùng. */
export const notIgnoredPostSql = (c = 'c'): string =>
  `NOT (${c}.source = 'comment' AND EXISTS (SELECT 1 FROM post_prefs ig WHERE ig.page_id = ${c}.page_id AND ig.ignored AND ig.post_ref = ${postRefSql(c)}))`;

/** Bài này của gian có đang đặt bỏ qua bình luận không. */
export async function postIgnored(pageId: number, postRef: string): Promise<boolean> {
  return (await one('SELECT 1 FROM post_prefs WHERE page_id=$1 AND post_ref=$2 AND ignored', [pageId, postRef])) !== null;
}
