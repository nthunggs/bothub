// Bộ lọc danh sách hội thoại kiểu Pancake: đọc tham số, dựng mệnh đề WHERE và thứ tự. Không đụng DB nên kiểm được từng nút.
import { z } from 'zod';
import { notIgnoredPostSql } from '../../inbox/ignored-posts.js';
import { dueSql, unansweredSql } from '../../inbox/reply-window.js';

const ids = z.string().regex(/^\d+(,\d+)*$/).transform((s) => s.split(',').map(Number));
const flag = z.enum(['1']).optional();
const mode = z.enum(['and', 'or']).default('or');

export const listQuery = z.object({
  page_ids: ids.optional(),
  q: z.string().trim().max(80).optional(),
  unread: flag,
  kind: z.enum(['comment', 'message']).optional(),
  comment: z.enum(['all', 'no_dm', 'order_marked', 'livestream', 'not_livestream']).optional(),
  rated: flag,
  phone: z.enum(['has', 'none']).optional(),
  star: flag,
  unanswered: z.enum(['newest', 'longest', 'read', 'near_due']).optional(),
  time_field: z.enum(['created', 'updated']).default('updated'),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  source: z.enum(['post', 'ads', 'website']).optional(),
  source_ids: z.string().max(400).optional(),
  source_mode: mode,
  staff: ids.optional(),
  staff_mode: mode,
  staff_none: flag,
  staff_me: flag,
  staff_bot: flag,
  done: z.enum(['open', 'done', 'all']).default('open'),
  tag_in: ids.optional(),
  tag_out: ids.optional(),
  tag_mode: mode,
  no_tag: flag,
  sys_in: z.string().regex(/^(draft|check)(,(draft|check))*$/).transform((s) => s.split(',')).optional(),
  sys_out: z.string().regex(/^(draft|check)(,(draft|check))*$/).transform((s) => s.split(',')).optional(),
  unread_first: z.enum(['0', '1']).default('1'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type ListQuery = z.infer<typeof listQuery>;

/** Quảng cáo của hội thoại: source_ref (type ad) hoặc meta.ad_id. */
export const AD_ID_SQL = "CASE WHEN c.source_ref->>'type' = 'ad' THEN c.source_ref->>'id' ELSE c.meta->>'ad_id' END";
export const IS_AD_SQL = "(c.source_ref->>'type' = 'ad' OR c.meta ? 'ad_id')";

export interface Built {
  where: string;
  order: string;
  params: unknown[];
}

const SYS_SQL: Record<string, string> = { draft: "c.status = 'draft'", check: 'c.needs_check' };

/** Trích chữ số để tìm theo số điện thoại (bỏ dấu cách, chấm, gạch). */
const phoneDigits = (q: string): string | null => {
  const d = q.replace(/[\s.\-+]/g, '');
  return /^\d{6,}$/.test(d) ? (d.startsWith('84') ? `0${d.slice(2)}` : d) : null;
};

/**
 * Dựng WHERE và ORDER BY. `me` là số thứ tự tham số chứa id người đang xem; `unreadExpr` là biểu thức số tin chưa đọc của riêng họ.
 * `params` đã có sẵn các tham số đầu (me, phạm vi gian...) nên các tham số mới nối tiếp sau đó.
 */
export function buildFilters(q: ListQuery, base: { params: unknown[]; me: number; scopeSql: string; unreadExpr: string; starredExpr: string }): Built {
  const params = [...base.params];
  const p = (v: unknown): string => {
    params.push(v);
    return `$${params.length}`;
  };
  const w: string[] = [base.scopeSql];

  if (q.page_ids) w.push(`c.page_id = ANY(${p(q.page_ids)}::bigint[])`);
  // Bài đã đặt "Bỏ qua bình luận": bình luận của bài không hiện ở danh sách, trừ khi đang lọc đích danh theo bài viết
  if (!(q.source === 'post' && (q.source_ids ?? '').trim())) w.push(notIgnoredPostSql('c'));
  if (q.done === 'open') w.push("c.status <> 'closed'");
  else if (q.done === 'done') w.push("c.status = 'closed'");

  if (q.q) {
    // Tìm tên, nội dung, số điện thoại, email; không dùng cùng lúc với bộ lọc (giao diện tự tắt bộ lọc khi đang tìm)
    const like = p(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
    const digits = phoneDigits(q.q);
    const parts = [`c.customer_name ILIKE ${like}`, `c.last_preview ILIKE ${like}`, `c.customer_email ILIKE ${like}`,
      `EXISTS (SELECT 1 FROM messages sm WHERE sm.conversation_id = c.id AND sm.text ILIKE ${like})`];
    if (digits) parts.push(`c.customer_phone LIKE ${p(`%${digits}%`)}`);
    w.push(`(${parts.join(' OR ')})`);
  }

  if (q.unread) w.push(`${base.unreadExpr} > 0`);
  if (q.kind === 'comment') w.push("c.source = 'comment'");
  if (q.kind === 'message') w.push("c.source = 'inbox'");
  if (q.comment && q.comment !== 'all') {
    w.push("c.source = 'comment'");
    // Chưa bình luận nào của khách trong luồng được nhắn riêng (bấm tay hay theo luật); trả lời công khai dưới bình luận không tính
    if (q.comment === 'no_dm') w.push("NOT EXISTS (SELECT 1 FROM messages om JOIN private_replies pr ON pr.comment_id = om.external_id AND pr.page_id = c.page_id WHERE om.conversation_id = c.id AND om.sender = 'customer')");
    else if (q.comment === 'livestream') w.push("c.meta ? 'video_id'");
    else if (q.comment === 'not_livestream') w.push("NOT (c.meta ? 'video_id')");
    else w.push('FALSE'); // đánh dấu tạo đơn: hệ thống chưa có đơn hàng nên không có hội thoại nào
  }
  if (q.rated) w.push('FALSE'); // chưa có dữ liệu đánh giá
  if (q.phone === 'has') w.push('c.has_phone');
  if (q.phone === 'none') w.push('NOT c.has_phone');
  if (q.star) w.push(base.starredExpr);

  if (q.unanswered) {
    w.push(unansweredSql('c'));
    // "Đã đọc nhưng chưa trả lời": đã có người trong đội mở xem sau tin khách cuối. Không dựa vào số chưa đọc, vì tin nhắn chưa trả lời
    // thì luôn còn chưa đọc với cả đội
    if (q.unanswered === 'read') w.push('EXISTS (SELECT 1 FROM conversation_reads sr WHERE sr.conversation_id = c.id AND sr.last_read_at >= c.last_customer_at)');
    if (q.unanswered === 'near_due') w.push(dueSql('c', 'p'));
  }

  const timeCol = q.time_field === 'created' ? 'c.created_at' : 'COALESCE(c.last_message_at, c.created_at)';
  if (q.from) w.push(`${timeCol} >= ${p(q.from)}::timestamptz`);
  if (q.to) w.push(`${timeCol} <= ${p(q.to)}::timestamptz`);

  if (q.source) {
    const refs = (q.source_ids ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
    if (q.source === 'post') {
      // Mã quảng cáo nằm ở danh sách riêng (tab "Nguồn quảng cáo"), không lẫn vào bài viết
      const col = "(CASE WHEN c.source_ref->>'type' = 'ad' THEN NULL ELSE COALESCE(c.source_ref->>'id', c.meta->>'post_id', c.meta->>'video_id') END)";
      if (!refs.length) w.push(`${col} IS NOT NULL`);
      // Mỗi hội thoại chỉ có một nguồn: "có tất cả" với nhiều bài thì không khớp hội thoại nào
      else if (q.source_mode === 'and' && refs.length > 1) w.push('FALSE');
      else w.push(`${col} = ANY(${p(refs)}::text[])`);
    } else if (q.source === 'ads') {
      if (!refs.length) w.push(IS_AD_SQL);
      else if (q.source_mode === 'and' && refs.length > 1) w.push('FALSE');
      else w.push(`${AD_ID_SQL} = ANY(${p(refs)}::text[])`);
    }
    else w.push("c.source_ref->>'type' = 'website'");
  }

  // Một hội thoại một người phụ trách chính: "A và B" chỉ khớp được khi chọn đúng một điều kiện.
  // Đếm trước khi thêm tham số: câu SQL không được có tham số thừa.
  const staffCount = (q.staff?.length ?? 0) + [q.staff_none, q.staff_me, q.staff_bot].filter(Boolean).length;
  if (staffCount > 1 && q.staff_mode === 'and') w.push('FALSE');
  else if (staffCount > 0) {
    const staff: string[] = [];
    if (q.staff) for (const id of q.staff) staff.push(`c.assignee_user_id = ${p(id)}`);
    if (q.staff_none) staff.push('c.assignee_user_id IS NULL');
    if (q.staff_me) staff.push(`c.assignee_user_id = $${base.me}`);
    if (q.staff_bot) staff.push("(c.status IN ('bot','draft') AND c.assignee_user_id IS NULL)");
    w.push(`(${staff.join(' OR ')})`);
  }

  const tagIn: string[] = [];
  if (q.tag_in) for (const id of q.tag_in) tagIn.push(`EXISTS (SELECT 1 FROM conversation_labels fl WHERE fl.conversation_id = c.id AND fl.label_id = ${p(id)})`);
  if (q.sys_in) for (const s of q.sys_in) tagIn.push(`(${SYS_SQL[s]})`);
  if (tagIn.length) w.push(`(${tagIn.join(q.tag_mode === 'and' ? ' AND ' : ' OR ')})`);
  if (q.tag_out?.length) w.push(`NOT EXISTS (SELECT 1 FROM conversation_labels xl WHERE xl.conversation_id = c.id AND xl.label_id = ANY(${p(q.tag_out)}::bigint[]))`);
  if (q.sys_out) for (const s of q.sys_out) w.push(`NOT (${SYS_SQL[s]})`);
  if (q.no_tag) w.push('NOT EXISTS (SELECT 1 FROM conversation_labels nl WHERE nl.conversation_id = c.id)');

  const order: string[] = ['c.needs_check DESC'];
  if (q.unread_first === '1' && !q.unanswered) order.push(`(${base.unreadExpr} > 0) DESC`);
  if (q.unanswered === 'longest') order.push('c.last_customer_at ASC');
  else if (q.unanswered === 'newest') order.push('c.last_customer_at DESC');
  // Bot vừa chuyển cho nhân viên (attention_at) thì hội thoại nổi lên như có tin mới
  order.push('GREATEST(c.last_message_at, c.attention_at) DESC NULLS LAST', 'c.id DESC');
  return { where: w.join('\n AND '), order: order.join(', '), params };
}
