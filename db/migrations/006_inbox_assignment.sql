-- Chia việc hộp thư: ai giữ hội thoại từ lúc nào, hội thoại chờ nhân viên từ lúc nào, đã báo Lark chưa,
-- và chưa đọc tính riêng từng người.
ALTER TABLE conversations ADD COLUMN assigned_at TIMESTAMPTZ;    -- lúc người hiện tại nhận xử lý
ALTER TABLE conversations ADD COLUMN waiting_since TIMESTAMPTZ;  -- lúc hội thoại vào "Chờ nhân viên" (status staff, chưa ai nhận)
ALTER TABLE conversations ADD COLUMN alerted_at TIMESTAMPTZ;     -- lúc đã báo nhóm Lark vì chờ quá lâu (một lần cho mỗi lượt chờ)
-- Đóng từ trạng thái nào: 'staff' thì khách nhắn lại sẽ về "Chờ nhân viên", còn lại về bot
ALTER TABLE conversations ADD COLUMN closed_from TEXT CHECK (closed_from IN ('bot','staff'));

-- Dữ liệu đang có: người đang giữ coi như nhận từ lần cập nhật cuối; hội thoại đang chờ coi như đã báo
-- (không bắn loạt tin báo cho hội thoại cũ ngay khi chạy migration)
UPDATE conversations SET assigned_at = updated_at WHERE assignee_user_id IS NOT NULL AND status IN ('staff','draft');
UPDATE conversations SET waiting_since = updated_at, alerted_at = now() WHERE status = 'staff' AND assignee_user_id IS NULL;
UPDATE conversations SET closed_from = 'staff' WHERE status = 'closed' AND assignee_user_id IS NOT NULL;

-- Mỗi người một mốc đọc cho từng hội thoại: chưa đọc = tin khách về sau mốc này
CREATE TABLE conversation_reads (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  last_read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, conversation_id)
);
CREATE INDEX conversation_reads_conv_idx ON conversation_reads (conversation_id);

CREATE INDEX conversations_assignee_idx ON conversations (assignee_user_id) WHERE assignee_user_id IS NOT NULL;
CREATE INDEX conversations_waiting_idx ON conversations (waiting_since) WHERE status = 'staff' AND assignee_user_id IS NULL AND alerted_at IS NULL;
CREATE INDEX messages_conv_created_idx ON messages (conversation_id, created_at) WHERE sender = 'customer';

-- Từ nay tài khoản thường chỉ vào qua hub: kết thúc các phiên đăng nhập mật khẩu cũ của tài khoản không phải cứu hộ và không gắn hub
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE allow_password = false AND hub_user_id IS NULL);
