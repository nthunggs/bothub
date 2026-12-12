-- Chưa đọc tính chung cho cả đội (chốt 07/12/2026), để một việc đã có người làm không còn sáng ở máy người khác.
-- Trước đây mốc đọc tính riêng từng người (conversation_reads), nên bình luận không cần trả lời vẫn sáng ở máy từng nhân viên.
-- Luật mới: bình luận một người trong đội mở đọc là hết chưa đọc ở mọi tài khoản; tin nhắn phải có câu trả lời mới hết, chỉ mở xem
-- thì vẫn sáng ở mọi tài khoản.
-- - conversations.team_read_at: mốc đã xử lý chung của đội. Mở bình luận thì ghi; tin nhắn chỉ ghi khi bấm "Đánh dấu đã đọc toàn bộ".
--   Số chưa đọc tính theo mốc này và lần trả lời gần nhất.
-- - conversation_reads vẫn được ghi (ai đọc lúc nào) nhưng không còn quyết định số chưa đọc.
-- - Dấu "đánh dấu chưa đọc" (conversation_unread_marks) cũng dùng chung: ai đánh dấu thì cả đội thấy, ai mở ra thì gỡ cho cả đội.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới. Chỉ thêm cột và chỉ mục; mã cũ không đụng tới cột mới.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS team_read_at TIMESTAMPTZ;

-- Mốc ban đầu cho cả bình luận và tin nhắn: lần đọc muộn nhất của bất kỳ ai trong đội, để ngày đầu không sáng lại hàng loạt tin nhắn cũ
-- đã có người xem. Từ đây trở đi tin nhắn mới chỉ hết chưa đọc khi được trả lời.
UPDATE conversations c SET team_read_at = r.at
FROM (SELECT conversation_id, max(last_read_at) AS at FROM conversation_reads GROUP BY conversation_id) r
WHERE r.conversation_id = c.id AND (c.team_read_at IS NULL OR c.team_read_at < r.at);

-- Tra dấu chưa đọc theo hội thoại (khoá chính bắt đầu bằng user_id nên cần chỉ mục riêng)
CREATE INDEX IF NOT EXISTS conversation_unread_marks_conv_idx ON conversation_unread_marks (conversation_id);
