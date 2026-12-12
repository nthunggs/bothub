-- Bot tra trạng thái đơn (duyệt 03/12/2026): đếm lần khách tra đơn bằng mã đơn + số điện thoại mà không khớp, để chặn dò đoán
-- (tối đa 3 lần mỗi hội thoại mỗi giờ). Chỉ thêm bảng mới; mã cũ không đụng tới. Chỉ ghi thời điểm, không ghi mã đơn hay số điện thoại.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới (deploy/DEPLOY.md).
CREATE TABLE IF NOT EXISTS bot_order_lookup_failures (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  failed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_order_lookup_failures_conv_idx ON bot_order_lookup_failures (conversation_id, failed_at);
