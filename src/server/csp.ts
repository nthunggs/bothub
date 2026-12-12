// Chính sách nội dung của trang quản trị. Mặc định chỉ nhận tài nguyên cùng nguồn; khi bật nối WhatsApp (có META_WA_CONFIG_ID)
// nới tối thiểu cho Facebook JS SDK và cửa sổ đăng nhập Embedded Signup, không nới gì khác.
const BASE = {
  'default-src': ["'self'"],
  'script-src': ["'self'"],
  'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
  'font-src': ['https://fonts.gstatic.com'],
  // Ảnh sản phẩm Sapo (màn tạo đơn của nhân viên, thẻ sản phẩm trong catalog Meta) nằm trên CDN của Sapo. Ảnh khách gửi lấy thẳng từ máy chủ ảnh của nền tảng
  // (Zalo, Facebook, Instagram, Shopee, TikTok): tải vòng qua máy chủ botHub ở nước ngoài chậm gấp nhiều lần (07/12).
  // Danh sách phải khớp DIRECT_IMAGE_HOSTS ở web/src/pk/conversation/message-view.tsx
  'img-src': ["'self'", 'data:', 'https://bizweb.dktcdn.net', 'https://sapo.dktcdn.net', 'https://social.dktcdn.net', 'https://*.zdn.vn', 'https://*.zadn.vn', 'https://*.fbcdn.net', 'https://*.cdninstagram.com', 'https://*.susercontent.com', 'https://*.shopeemobile.com', 'https://*.sp.mms.shopee.sg', 'https://*.tiktokcdn.com', 'https://*.tiktokcdn-us.com', 'https://*.ibyteimg.com', 'https://*.byteimg.com'],
  // Video khách gửi phát thẳng từ máy chủ video của nền tảng, không tải về máy chủ botHub (07/12).
  // Danh sách phải khớp DIRECT_VIDEO_HOSTS ở web/src/pk/conversation/message-view.tsx
  'media-src': ["'self'", 'https://*.fbcdn.net', 'https://*.cdninstagram.com', 'https://*.susercontent.com', 'https://*.dlmd.me', 'https://*.zdn.vn', 'https://*.zadn.vn', 'https://*.tiktokcdn.com', 'https://*.tiktokcdn-us.com'],
  'connect-src': ["'self'"],
  'frame-ancestors': ["'none'"],
} as Record<string, string[]>;

const FACEBOOK_SDK = {
  'script-src': ['https://connect.facebook.net'],
  'frame-src': ['https://www.facebook.com', 'https://web.facebook.com', 'https://staticxx.facebook.com'],
  'connect-src': ['https://www.facebook.com', 'https://graph.facebook.com'],
} as Record<string, string[]>;

export function adminCsp(whatsappSignup: boolean): string {
  const merged: Record<string, string[]> = Object.fromEntries(Object.entries(BASE).map(([k, v]) => [k, [...v]]));
  if (whatsappSignup) for (const [k, v] of Object.entries(FACEBOOK_SDK)) merged[k] = [...(merged[k] ?? []), ...v];
  return Object.entries(merged).map(([k, v]) => `${k} ${v.join(' ')}`).join('; ');
}
