-- Gửi tin một lần duy nhất, lưu id tin đã gửi (nhận lại tin bot), hẹn giờ thử lại sự kiện.
ALTER TABLE turns ADD COLUMN sent_message_id TEXT;
ALTER TABLE events ADD COLUMN next_attempt_at TIMESTAMPTZ;

-- Mỗi tin khách chỉ có một lượt đang gửi hoặc đã gửi
CREATE UNIQUE INDEX turns_page_message_send_uq ON turns(page_id, message_id) WHERE outcome IN ('sending','sent') AND message_id IS NOT NULL;
CREATE INDEX turns_sent_message_idx ON turns (page_id, sent_message_id) WHERE sent_message_id IS NOT NULL;

-- Nút tạm dừng khẩn: chặn mọi page, kể cả page không theo công tắc tổng
INSERT INTO settings (key, value) VALUES ('global_kill', 'false') ON CONFLICT DO NOTHING;
