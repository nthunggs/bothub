-- Gửi chữ kèm nhiều tệp qua Messenger là nhiều lời gọi, mỗi lời một mã tin của Meta. messages.external_id giữ mã đầu;
-- bảng này giữ mọi mã để tin dội về (echo) của các phần còn lại được nhận ra và bỏ qua, không hiện thành bong bóng thứ hai.
CREATE TABLE outgoing_message_ids (
  external_id TEXT PRIMARY KEY,
  message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX outgoing_message_ids_msg_idx ON outgoing_message_ids (message_id);
