// Mốc "đã xử lý" dùng chung cho số chưa đọc của hộp thư (bí danh: c = conversations).
// Chưa đọc tính chung cho cả đội (chốt 07/12/2026), mọi tài khoản thấy cùng một số:
// - Bình luận: một người trong đội mở đọc là coi như đã xử lý cho cả đội, không cần trả lời (conversations.team_read_at).
// - Tin nhắn: phải có câu trả lời (nhân viên hoặc bot) mới hết chưa đọc. Chỉ mở xem thì vẫn sáng ở mọi tài khoản, kể cả người vừa xem.
// Vì vậy mở hội thoại chỉ ghi team_read_at cho bình luận (inbox/repo.ts markRead). Với tin nhắn, team_read_at chỉ đổi khi có người
// bấm "Đánh dấu đã đọc toàn bộ" ở Cài đặt (thao tác có chủ ý, có ghi nhật ký).

/** Lần trả lời thật gần nhất của Page (bí danh rp): không tính tin tự động của Meta, tin lịch sử kéo về, tin gửi lỗi. */
export const LAST_REPLY_JOIN = `
  LEFT JOIN LATERAL (
    SELECT max(o.created_at) AS at FROM messages o
    WHERE o.conversation_id = c.id AND o.sender <> 'customer' AND (o.meta->>'auto') IS NULL
      AND (o.meta->>'backfill') IS DISTINCT FROM 'true' AND o.send_status IS DISTINCT FROM 'failed'
  ) rp ON true`;

/** Mốc muộn hơn giữa lần gần nhất có người trong đội đọc và lần trả lời thật gần nhất. */
export const SEEN_SQL = "GREATEST(COALESCE(c.team_read_at, '-infinity'::timestamptz), COALESCE(rp.at, '-infinity'::timestamptz))";
