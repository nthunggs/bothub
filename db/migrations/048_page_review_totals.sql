-- Số đếm mọi thời gian của đánh giá page, lưu ở lần đồng bộ thành công gần nhất: tổng, đề xuất, không đề xuất, số đánh giá chấm sao và tổng số sao.
-- Chỉ là số đếm (không tên người viết, không nội dung), để tab Đánh giá hiện được toàn cảnh của page lâu năm
-- trong khi từng đánh giá vẫn chỉ giữ theo retention_days như Chính sách quyền riêng tư đã ghi.
-- NULL = chưa có số (page chưa đồng bộ thành công lần nào kể từ khi có các cột này).
ALTER TABLE page_review_sync
  ADD COLUMN all_total INT,
  ADD COLUMN all_positive INT,
  ADD COLUMN all_negative INT,
  ADD COLUMN all_rated INT,
  ADD COLUMN all_rating_sum INT,
  -- Meta còn trang sau nhưng đã chạm mức lấy tối đa: các số trên là "ít nhất"
  ADD COLUMN all_capped BOOLEAN NOT NULL DEFAULT false;
