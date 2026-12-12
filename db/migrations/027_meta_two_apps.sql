-- botHub nhận cả hai app Meta: app chính (META_APP_ID) và app thứ hai (META_APP2_ID).
-- Page token gắn với app đã cấp nó, nên ghi app của từng dòng token và của từng gian. NULL = app cũ: mọi dòng đang có giữ nguyên
-- nghĩa, gian đang chạy không đổi gì. Một page có thể có token của cả hai app (hai dòng); gian chọn dòng nào bằng pages.meta_app_id.
ALTER TABLE channel_credentials ADD COLUMN IF NOT EXISTS meta_app_id TEXT;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS meta_app_id TEXT;

-- Mỗi (kênh, tài khoản, app) một dòng; NULL (app cũ) tính là một giá trị nên vẫn chỉ một dòng app cũ cho mỗi tài khoản
ALTER TABLE channel_credentials DROP CONSTRAINT IF EXISTS channel_credentials_kind_account_id_key;
ALTER TABLE channel_credentials ADD CONSTRAINT channel_credentials_kind_account_app_key UNIQUE NULLS NOT DISTINCT (kind, account_id, meta_app_id);
