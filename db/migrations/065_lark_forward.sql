-- Chuyển tin WhatsApp của khách về Lark và trả lời từ Lark (Cài đặt gian WhatsApp → "Chuyển tin về Lark và tự dịch", mặc định tắt).
-- lark_forward_links: tin Lark botHub đã gửi ↔ hội thoại, để biết người nhận reply tin nào thì gửi cho khách nào. Tự xoá sau 30 ngày (worker/retention.ts).
-- lark_event_seen: mã sự kiện, mã tin Lark đã xử lý, chống gửi trùng khi Lark gửi lại sự kiện. Tự xoá sau 30 ngày.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới. Chỉ thêm bảng; mã cũ không đụng tới.
CREATE TABLE IF NOT EXISTS lark_forward_links (
  lark_message_id TEXT PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lark_forward_links_created_idx ON lark_forward_links (created_at);
CREATE INDEX IF NOT EXISTS lark_forward_links_conv_idx ON lark_forward_links (conversation_id);

CREATE TABLE IF NOT EXISTS lark_event_seen (
  dedupe_key TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lark_event_seen_created_idx ON lark_event_seen (created_at);
