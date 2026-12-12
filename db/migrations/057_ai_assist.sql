-- Trợ lý soạn trả lời cho nhân viên (nút "AI soạn trả lời" trong khung chat mọi kênh). Khác bot: chỉ soạn chữ vào ô soạn,
-- không gửi, không đổi trạng thái hội thoại, không ghi lượt bot.
--  - ai_assist_drafts: nháp mới nhất của mỗi hội thoại (mở lại hội thoại vẫn bấm "Dùng nháp AI" được). Xoá theo hội thoại.
--  - ai_assist_daily: đếm lượt soạn mỗi ngày toàn hệ thống để giữ giới hạn lượt/ngày trong Cài đặt (mỗi ngày một dòng).
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới. Chỉ thêm bảng.
CREATE TABLE IF NOT EXISTS ai_assist_drafts (
  conversation_id BIGINT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  note TEXT,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ai_provider_id BIGINT REFERENCES ai_providers(id) ON DELETE SET NULL,
  cost_vnd NUMERIC(14,2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_assist_daily (
  day DATE PRIMARY KEY,
  n INT NOT NULL DEFAULT 0
);
