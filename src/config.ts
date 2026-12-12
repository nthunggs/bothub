// Đọc cấu hình từ biến môi trường. Không bao giờ log giá trị secret.
import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(3410),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.string().min(1),
  APP_ORIGIN: z.string().url().default('http://localhost:3410'),
  ENCRYPTION_KEY: z.string().min(16),
  SESSION_SECRET: z.string().min(16),
  LARK_APP_ID: z.string().optional().default(''),
  LARK_APP_SECRET: z.string().optional().default(''),
  // tenant_key của tổ chức Lark: có thì chỉ người trong tổ chức này đăng nhập được
  LARK_TENANT_KEY: z.string().optional().default(''),
  ADMIN_USERNAME: z.string().optional().default(''),
  ADMIN_PASSWORD: z.string().optional().default(''),
  LARK_ALERT_WEBHOOK: z.string().optional().default(''),
  // open_id Lark của người nhận cảnh báo riêng (gửi qua app LARK_APP_ID/SECRET); trống thì dùng webhook nhóm nếu có.
  // Người nhận, webhook và bật/tắt từng loại cảnh báo sửa được ở Cài đặt bot → Cảnh báo và báo cáo → Cảnh báo Lark; hai biến này chỉ là giá trị ban đầu
  LARK_ALERT_OPEN_ID: z.string().optional().default(''),
  // Nhận sự kiện tin nhắn Lark (POST /api/lark/events), dùng cho "Chuyển tin WhatsApp về Lark và tự dịch". Lấy ở Lark Developer Console → Events & Callbacks → Encryption Strategy.
  // Để trống Verification Token = tắt đường nhận. Encrypt Key để trống = Lark gửi sự kiện không mã hoá.
  LARK_EVENT_VERIFICATION_TOKEN: z.string().optional().default(''),
  LARK_EVENT_ENCRYPT_KEY: z.string().optional().default(''),
  // Worker canh máy chủ: địa chỉ /healthz trong mạng nội bộ; để trống = không canh
  WATCH_SERVER_URL: z.string().optional().default(''),
  // Cấu hình tích hợp (app Meta, cầu nối, app Lark) nhập được ở Connect trên giao diện; đã lưu trên giao diện thì thắng các biến dưới đây
  // (src/lib/integration-config.ts). App Meta chính. Để trống = tắt kênh Meta.
  META_APP_ID: z.string().optional().default(''),
  META_APP_SECRET: z.string().optional().default(''),
  // App Meta thứ hai (tuỳ chọn): chạy song song app trên, Facebook/Instagram, và WhatsApp khi META_WA_APP=new. Thiếu một trong hai = tắt.
  // Dùng chung META_VERIFY_TOKEN và địa chỉ webhook với app trên.
  META_APP2_ID: z.string().optional().default(''),
  META_APP2_SECRET: z.string().optional().default(''),
  /** Quyền app mới chưa thêm vào trường hợp sử dụng: bỏ khỏi hộp thoại đăng nhập (Meta báo "Invalid Scopes" và chặn). Thêm xong trên Meta thì đặt rỗng. */
  META_APP2_SKIP_SCOPES: z.string().optional().default('pages_manage_engagement,pages_read_user_content,instagram_manage_comments'),
  META_VERIFY_TOKEN: z.string().optional().default(''),
  // App Threads (Threads Login, App ID và secret Threads riêng trong trường hợp sử dụng Threads của app Meta). Trống = tắt nút nối Threads.
  THREADS_APP_ID: z.string().optional().default(''),
  THREADS_APP_SECRET: z.string().optional().default(''),
  META_GRAPH_VERSION: z.string().optional().default('v23.0'),
  // Cấu hình Embedded Signup của WhatsApp (Facebook Login for Business, có dùng song song app điện thoại). Trống = nút nối WhatsApp tắt
  META_WA_CONFIG_ID: z.string().optional().default(''),
  // App Meta dùng cho WhatsApp: legacy = app cũ (META_APP_ID, mặc định), new = app mới (META_APP2_ID, phải là Tech Provider để dùng Embedded Signup song song)
  META_WA_APP: z.enum(['legacy', 'new']).optional().default('legacy'),
  // OAuth client loại "Ứng dụng web" trên Google Cloud để nối Google Business Profile (đọc, trả lời đánh giá). Thiếu một trong hai = tắt nút nối Google.
  // URI chuyển hướng phải khai báo trên Google Cloud: <APP_ORIGIN>/api/channels/google/callback
  GOOGLE_OAUTH_CLIENT_ID: z.string().optional().default(''),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().optional().default(''),
  // Dịch vụ cầu nối sàn (Shopee, TikTok): mỗi dịch vụ một khoá ký, cùng khoá đặt ở dịch vụ đó
  BRIDGE_SHOPEE_URL: z.string().optional().default(''),
  BRIDGE_SHOPEE_SECRET: z.string().optional().default(''),
  BRIDGE_TIKTOK_URL: z.string().optional().default(''),
  BRIDGE_TIKTOK_SECRET: z.string().optional().default(''),
  // Dịch vụ cầu nối Zalo: một khoá cho cả Zalo OA và Zalo cá nhân; có thể gọi trong mạng nội bộ (http://<tên dịch vụ>:<cổng>)
  BRIDGE_ZALO_URL: z.string().optional().default(''),
  BRIDGE_ZALO_SECRET: z.string().optional().default(''),
  // Địa chỉ hub cấp vé đăng nhập (khoá công khai ở /.well-known/hub-keys.json). Để trống thì không có đăng nhập qua hub.
  HUB_ORIGIN: z.string().optional().default(''),
  // Đơn vị vận hành bản cài này: hiện ở trang công khai /privacy và /data-deletion. Nhập ở Connect → Đơn vị vận hành, hoặc đặt ở đây.
  OPERATOR_NAME: z.string().optional().default(''),
  OPERATOR_NAME_EN: z.string().optional().default(''),
  OPERATOR_SHORT_NAME: z.string().optional().default(''),
  OPERATOR_TAX_CODE: z.string().optional().default(''),
  OPERATOR_ADDRESS: z.string().optional().default(''),
  OPERATOR_EMAIL: z.string().optional().default(''),
  OPERATOR_BRANDS: z.string().optional().default(''),
  OPERATOR_META_APPS: z.string().optional().default(''),
  // Bản demo cho người duyệt của TikTok/Meta: chỉ dữ liệu giả, gửi tin chỉ mô phỏng (không gọi nền tảng nào)
  DEMO_MODE: z.enum(['true', 'false']).optional().default('false').transform((v) => v === 'true'),
});

export type Env = z.infer<typeof EnvSchema>;

let cached: Env | null = null;
export function env(): Env {
  if (!cached) {
    const parsed = EnvSchema.safeParse(process.env);
    if (!parsed.success) {
      const missing = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
      throw new Error(`Thiếu hoặc sai biến môi trường: ${missing}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** Giá token (USD / 1 triệu token) để quy tiền, đổi 26.000 đ/USD. Cập nhật khi hãng đổi giá. */
export const TOKEN_PRICES_USD_PER_M: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.2 },
  default: { input: 0.5, output: 1.5, cacheRead: 0.1 },
};
export const VND_PER_USD = 26000;
