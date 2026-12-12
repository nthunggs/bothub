-- Chỉ mục cho thống kê "khách mới": tra nhanh hội thoại của cùng một khách trên một gian.
CREATE INDEX IF NOT EXISTS conversations_page_customer_idx ON conversations (page_id, customer_external_id) WHERE customer_external_id IS NOT NULL;
