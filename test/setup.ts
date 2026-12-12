// Biến môi trường giả cho test (không phải khoá thật). Phải đặt trước khi mã nạp config.
process.env.DATABASE_URL ??= 'postgres://test:test@127.0.0.1:5432/test';
process.env.ENCRYPTION_KEY ??= 'test-encryption-key-0123456789abcdef';
process.env.SESSION_SECRET ??= 'test-session-secret-0123456789abcdef';
// Hub đăng nhập giả: mã không ghi sẵn địa chỉ hub nào, bản cài tự khai báo
process.env.HUB_ORIGIN ??= 'https://hub.example.com';
process.env.META_APP_ID ??= '1677700000000001';
process.env.META_APP_SECRET ??= 'test-meta-app-secret-0123456789';
// App Meta thứ hai chạy song song: test chạy với cả hai app, gian cũ (meta_app_id null) vẫn đi app chính
process.env.META_APP2_ID ??= '2208000000000004';
process.env.META_APP2_SECRET ??= 'test-meta-app2-secret-0123456789';
process.env.META_VERIFY_TOKEN ??= 'test-meta-verify-token';
// Cầu nối Shopee, TikTok, Zalo: địa chỉ và khoá giả, config đọc một lần nên phải đặt ở đây
process.env.BRIDGE_SHOPEE_URL ??= 'https://shopee.example';
process.env.BRIDGE_TIKTOK_URL ??= 'https://tiktok.example';
process.env.BRIDGE_ZALO_URL ??= 'https://zalo.example';
process.env.BRIDGE_ZALO_SECRET ??= 'test-bridge-secret-0123456789';
process.env.META_WA_CONFIG_ID ??= '1234500001';
// OAuth client Google giả (nối Google Business Profile): không phải khoá thật
process.env.GOOGLE_OAUTH_CLIENT_ID ??= 'test-google-client.apps.googleusercontent.com';
process.env.GOOGLE_OAUTH_CLIENT_SECRET ??= 'test-google-client-secret-0123456789';
// Sự kiện tin nhắn Lark (chuyển tin WhatsApp về Lark): token và khoá giả
process.env.LARK_EVENT_VERIFICATION_TOKEN ??= 'test-lark-verify-token';
process.env.LARK_EVENT_ENCRYPT_KEY ??= 'test-lark-encrypt-key';
