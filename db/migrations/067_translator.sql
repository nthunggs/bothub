-- Translator: công tắc dịch theo tài khoản nhân viên (mặc định tắt) và chi phí AI của việc dịch ghi riêng theo ngày.
-- usage_translate_daily chỉ để tách dòng "Translator" khi xem chi phí; tiền vẫn cộng vào usage_daily như mọi lượt AI khác (hạn mức tháng tính chung).
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới. Chỉ thêm cột và bảng; mã cũ không đụng tới.
ALTER TABLE users ADD COLUMN IF NOT EXISTS translator_on BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS usage_translate_daily (
  day DATE NOT NULL,
  ai_provider_id BIGINT NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
  calls INT NOT NULL DEFAULT 0,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cost_vnd NUMERIC(14,4) NOT NULL DEFAULT 0,
  PRIMARY KEY (day, ai_provider_id)
);

-- Bản dịch tiếng Việt của nháp bot viết bằng tiếng nước ngoài (dịch một lần khi người bật Translate mở nháp; '' = đã kiểm, không cần dịch)
ALTER TABLE turns ADD COLUMN IF NOT EXISTS draft_vi TEXT;
