// Hướng dẫn kết nối từng nền tảng (tab Hướng dẫn trên trang Kết nối kênh): gồm chuẩn bị, các bước trên trang nhà cung cấp, quyền cần xin,
// địa chỉ botHub cần khai báo (lấy từ máy chủ, có nút chép), lưu ý và cách kiểm tra. Nội dung trung tính, dùng được cho mọi doanh nghiệp.
import { Button, Input } from 'antd';
import type { ReactNode } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { useUser } from '../../auth';
import { useNotify } from './bot-kit';
import { useIntegrations } from './integration-config';

type EndpointKey =
  | 'meta_webhook' | 'meta_oauth' | 'ads_oauth' | 'google_oauth' | 'lark_oauth' | 'privacy' | 'data_deletion' | 'host'
  | 'threads_oauth' | 'threads_uninstall' | 'threads_delete'
  | 'hook_shopee' | 'hook_tiktok_shop' | 'hook_tiktok_comment' | 'hook_zalo_oa' | 'hook_zalo_personal';

interface Guide {
  key: string;
  title: string;
  logo: string;
  intro: string;
  prepare: string[];
  steps: { title?: string; items: ReactNode[] }[];
  permissions?: { name: string; why: string }[];
  urls: { label: string; key: EndpointKey }[];
  notes: string[];
  verify: string[];
  links: { label: string; url: string }[];
}

const B = ({ children }: { children: ReactNode }) => <b>{children}</b>;

const GUIDES: Guide[] = [
  {
    key: 'facebook',
    title: 'Facebook và Instagram',
    logo: 'facebook',
    intro:
      'Kết nối Trang Facebook và tài khoản Instagram chuyên nghiệp để nhận, trả lời tin nhắn và bình luận ngay trong botHub. Kết nối dùng một ứng dụng do chính doanh nghiệp tạo trên Meta for Developers; cùng ứng dụng này dùng cho WhatsApp.',
    prepare: [
      'Tài khoản Facebook có quyền quản trị các Trang cần kết nối.',
      'Tài khoản Instagram chuyên nghiệp (doanh nghiệp hoặc nhà sáng tạo) đã liên kết với Trang.',
      'Danh mục đầu tư doanh nghiệp (Business Portfolio) trên Meta; nên hoàn tất xác minh doanh nghiệp trước khi gửi xét duyệt ứng dụng.',
      'Trang chính sách quyền riêng tư công khai. botHub có sẵn địa chỉ ở mục "Địa chỉ cần khai báo".',
    ],
    steps: [
      {
        items: [
          <>Truy cập Meta for Developers → <B>Ứng dụng của tôi</B> → <B>Tạo ứng dụng</B>, chọn loại dành cho doanh nghiệp và gắn với danh mục đầu tư doanh nghiệp của bạn.</>,
          <>Thêm các trường hợp sử dụng: tương tác với khách hàng trên Messenger, quản lý tin nhắn và nội dung trên Instagram, quản lý mọi thứ trên Trang.</>,
          <><B>Cài đặt ứng dụng → Thông tin cơ bản</B>: điền tên miền ứng dụng (tên miền botHub), URL chính sách quyền riêng tư, URL hướng dẫn xoá dữ liệu; sao chép <B>App ID</B> và <B>App Secret</B>.</>,
          <><B>Facebook Login for Business → Cài đặt</B>: thêm địa chỉ đăng nhập Meta vào danh sách URI chuyển hướng OAuth hợp lệ. Nếu dùng Dashboard quảng cáo, thêm cả địa chỉ kết nối quảng cáo.</>,
          <><B>Webhooks</B>: với đối tượng <B>Page</B> và <B>Instagram</B>, khai báo URL gọi lại là địa chỉ webhook Meta và một mã xác minh do bạn tự đặt. Đăng ký các trường: Page gồm messages, message_echoes, messaging_postbacks, messaging_referrals, feed, standby; Instagram gồm messages, comments, standby.</>,
          <>Trong botHub, mở <B>Connect → Facebook → tab Cấu hình</B>, nhập App ID, App Secret và mã xác minh (giống bước 5, từ 8 ký tự), bấm <B>Lưu</B>. Các ô <B>App ID thứ hai</B>, <B>App Secret của app thứ hai</B> và <B>App dùng cho WhatsApp</B> chỉ điền khi doanh nghiệp chạy song song hai ứng dụng Meta; bình thường để trống.</>,
          <>Bấm <B>Nối Facebook/Instagram</B>, đăng nhập và cấp quyền cho các Trang, tài khoản Instagram cần dùng. Sau đó bấm <B>Chọn Trang từ Meta</B> để chọn Trang đưa vào botHub; botHub tự đăng ký nhận sự kiện cho từng Trang được thêm.</>,
        ],
      },
    ],
    permissions: [
      { name: 'pages_show_list, pages_manage_metadata', why: 'liệt kê Trang và đăng ký nhận sự kiện của Trang' },
      { name: 'pages_messaging', why: 'nhận và gửi tin nhắn Messenger' },
      { name: 'pages_read_engagement, pages_read_user_content', why: 'đọc bài viết và bình luận' },
      { name: 'pages_manage_engagement', why: 'trả lời, ẩn, thích bình luận' },
      { name: 'business_management', why: 'đọc tài sản trong danh mục doanh nghiệp' },
      { name: 'instagram_basic, instagram_manage_messages, instagram_manage_comments', why: 'tin nhắn và bình luận Instagram' },
      { name: 'ads_read, ads_mcp_management', why: 'chỉ khi nối quảng cáo: đọc chi phí và kết quả quảng cáo cho Dashboard quảng cáo (trang Kết nối → Quảng cáo)' },
    ],
    urls: [
      { label: 'URL gọi lại webhook Meta', key: 'meta_webhook' },
      { label: 'URI chuyển hướng OAuth (đăng nhập Meta)', key: 'meta_oauth' },
      { label: 'URI chuyển hướng kết nối quảng cáo (tuỳ chọn)', key: 'ads_oauth' },
      { label: 'URL chính sách quyền riêng tư', key: 'privacy' },
      { label: 'URL hướng dẫn xoá dữ liệu', key: 'data_deletion' },
      { label: 'Tên miền ứng dụng', key: 'host' },
    ],
    notes: [
      'Khi ứng dụng ở chế độ phát triển, chỉ tài khoản có vai trò trong ứng dụng mới đăng nhập và nhận dữ liệu được. Để dùng với Trang do người khác quản lý, cần gửi xét duyệt các quyền trên ở mức truy cập nâng cao.',
      'Tài khoản Instagram phải cho phép công cụ được kết nối truy cập tin nhắn (trong phần cài đặt tin nhắn của ứng dụng Instagram), nếu không tin nhắn Instagram sẽ không về botHub.',
      'Nếu Trang bật định tuyến cuộc trò chuyện và giao hội thoại cho ứng dụng khác, Meta gửi tin qua trường standby; giữ trường này trong danh sách đăng ký.',
      'Trang mới thêm luôn ở trạng thái tắt. Gắn bot và chọn chế độ trong bảng gian trước khi bật.',
    ],
    verify: ['Thẻ Facebook hiện "Đã nối qua app Meta".', 'Nhắn thử vào Trang từ một tài khoản khác; tin xuất hiện ở Hội thoại sau vài giây.'],
    links: [
      { label: 'Meta for Developers', url: 'https://developers.facebook.com/apps' },
      { label: 'Tài liệu Messenger Platform', url: 'https://developers.facebook.com/docs/messenger-platform' },
      { label: 'Tài liệu Instagram Platform', url: 'https://developers.facebook.com/docs/instagram-platform' },
    ],
  },
  {
    key: 'whatsapp',
    title: 'WhatsApp Business',
    logo: 'whatsapp',
    intro:
      'botHub dùng WhatsApp Cloud API qua cùng ứng dụng Meta ở mục Facebook. Có hai cách chính thức: đăng ký nhúng (số tiếp tục dùng được trong ứng dụng WhatsApp Business trên điện thoại) hoặc token người dùng hệ thống (số chạy hoàn toàn trên Cloud API). Cách thứ ba, quét mã QR như WhatsApp Web, không chính thức và có thể bị khóa số.',
    prepare: [
      'Ứng dụng Meta đã cấu hình ở mục Facebook.',
      'Tài khoản WhatsApp Business (WABA) trong danh mục đầu tư doanh nghiệp, có số điện thoại đã xác minh.',
      'Doanh nghiệp đã xác minh trên Meta (để nâng hạn mức gửi và xin quyền nâng cao).',
    ],
    steps: [
      {
        title: 'Bước chung',
        items: [
          <>Trong ứng dụng Meta, thêm trường hợp sử dụng <B>Kết nối với khách hàng qua WhatsApp</B>.</>,
          <><B>Webhooks</B> → đối tượng <B>WhatsApp Business Account</B>: URL gọi lại là địa chỉ webhook Meta, mã xác minh giống mã đã nhập trong botHub. Đăng ký các trường messages, smb_message_echoes, history, smb_app_state_sync, account_update.</>,
        ],
      },
      {
        title: 'Cách A. Đăng ký nhúng, dùng song song điện thoại',
        items: [
          <>Ứng dụng cần là Nhà cung cấp công nghệ (Tech Provider). Khi kết nối tài khoản WhatsApp của doanh nghiệp khác, ứng dụng phải được duyệt whatsapp_business_management và whatsapp_business_messaging ở mức nâng cao.</>,
          <><B>Facebook Login for Business → Cấu hình</B> → tạo cấu hình loại <B>WhatsApp Embedded Signup</B>, cho phép kết nối số đang dùng ứng dụng WhatsApp Business. Sao chép <B>Configuration ID</B> vào ô tương ứng trong Cấu hình app Meta của botHub.</>,
          <>Cài đặt ứng dụng: thêm tên miền botHub vào tên miền ứng dụng; bật đăng nhập bằng JavaScript SDK và thêm địa chỉ botHub vào danh sách tên miền được phép.</>,
          <>Trong botHub, ở thẻ WhatsApp bấm <B>Nối bằng đăng ký nhúng</B>, đăng nhập Facebook, chọn số và xác nhận bằng mã QR trên điện thoại. Nên đồng ý chia sẻ lịch sử trò chuyện.</>,
        ],
      },
      {
        title: 'Cách B. Token người dùng hệ thống',
        items: [
          <>Dùng khi số nằm trong tài khoản WhatsApp của chính doanh nghiệp sở hữu ứng dụng. <B>Cài đặt doanh nghiệp → Người dùng hệ thống</B> → thêm người dùng; gán tài sản là tài khoản WhatsApp (toàn quyền) và ứng dụng.</>,
          <>Tạo token cho đúng ứng dụng, chọn hai quyền whatsapp_business_management và whatsapp_business_messaging.</>,
          <>Trong botHub bấm <B>Nối WhatsApp bằng token</B>, dán token, <B>Kiểm tra token</B>, rồi <B>Thêm gian</B> cho số cần dùng (số đã có gian thì nút ghi <B>Dùng token này</B>). Nếu Meta không liệt kê tài khoản, nhập mã tài khoản WhatsApp Business.</>,
        ],
      },
      {
        title: 'Cách C. Quét mã QR (thiết bị liên kết), không chính thức',
        items: [
          <>Không cần ứng dụng Meta hay tài khoản doanh nghiệp: botHub liên kết như một thiết bị WhatsApp Web. <B>Không chính thức</B>, WhatsApp có thể khóa số; nên thử bằng số phụ trước.</>,
          <>Trong botHub bấm <B>Quét mã QR</B>. Trên điện thoại mở WhatsApp › <B>Thiết bị đã liên kết</B> › <B>Liên kết thiết bị</B> và quét mã. Mã tự đổi khi hết hạn.</>,
          <>Quét xong botHub tạo gian "WhatsApp QR" ở trạng thái tắt. Muốn ngắt thì bấm <B>Ngắt kết nối</B> ở danh sách phiên phía trên bảng gian, hoặc gỡ thiết bị trong WhatsApp.</>,
        ],
      },
    ],
    permissions: [
      { name: 'whatsapp_business_management', why: 'đọc số điện thoại, đăng ký nhận sự kiện của tài khoản WhatsApp' },
      { name: 'whatsapp_business_messaging', why: 'nhận và gửi tin nhắn' },
    ],
    urls: [
      { label: 'URL gọi lại webhook Meta', key: 'meta_webhook' },
      { label: 'Tên miền ứng dụng và JavaScript SDK', key: 'host' },
    ],
    notes: [
      'Đăng ký số lên Cloud API bằng token (cách B) làm số không còn dùng được trong ứng dụng WhatsApp Business trên điện thoại. Muốn dùng song song, chọn cách A.',
      'Số chỉ đang chạy trong ứng dụng điện thoại sẽ hiện trạng thái chưa ở Cloud API; botHub chưa nhận tin cho tới khi kết nối theo cách A hoặc đăng ký Cloud API.',
      'Chỉ gửi tin tự do trong 24 giờ kể từ tin cuối của khách; ngoài khoảng này WhatsApp chỉ cho gửi tin mẫu đã được duyệt.',
      'Cách C (quét mã QR): chỉ nhận tin 1-1 (tin nhóm bỏ qua), không kéo lịch sử cũ, không giới hạn 24 giờ nhưng gửi bị giãn cách (tối đa 20 tin mỗi 10 phút, 400 tin mỗi ngày). Tin anh gõ trên điện thoại hiện là tin nhân viên và không kích bot. Phiên rớt hoặc bị đăng xuất thì botHub báo trên trang này và báo Lark; quét lại cùng số là dùng lại gian cũ.',
      'Lịch sử trò chuyện chỉ đồng bộ được trong 24 giờ sau khi kết nối. Với cách A, botHub gửi yêu cầu đồng bộ ngay lúc nối; cách B không đồng bộ lịch sử.',
    ],
    verify: ['Số vừa nối xuất hiện trong danh sách gian của thẻ WhatsApp.', 'Nhắn thử vào số từ một điện thoại khác; tin xuất hiện ở Hội thoại.'],
    links: [
      { label: 'Tài liệu WhatsApp Cloud API', url: 'https://developers.facebook.com/docs/whatsapp/cloud-api' },
      { label: 'Tài liệu đăng ký nhúng', url: 'https://developers.facebook.com/docs/whatsapp/embedded-signup' },
    ],
  },
  {
    key: 'google',
    title: 'Google Business Profile',
    logo: 'google',
    intro: 'Đưa đánh giá Google của từng địa điểm kinh doanh vào hộp thư botHub và trả lời công khai ngay trong botHub.',
    prepare: [
      'Tài khoản Google là chủ sở hữu hoặc người quản lý các hồ sơ doanh nghiệp đã xác minh.',
      'Một dự án Google Cloud của doanh nghiệp.',
      'Quyền truy cập Business Profile API do Google cấp cho dự án (gửi yêu cầu qua biểu mẫu của Google; trước khi được duyệt, hạn mức API bằng 0).',
    ],
    steps: [
      {
        items: [
          <>Trong Google Cloud, bật các API: My Business Account Management API, My Business Business Information API, Google My Business API.</>,
          <><B>Google Auth Platform → Đối tượng (Audience)</B>: chọn loại người dùng phù hợp và chuyển trạng thái xuất bản sang <B>In production</B>.</>,
          <><B>Google Auth Platform → Clients</B> → tạo OAuth client loại <B>Web application</B>, thêm URI chuyển hướng ở mục "Địa chỉ cần khai báo".</>,
          <>Trong botHub, mở <B>Connect → Google Business → tab Cấu hình</B>, nhập Client ID và Client secret, bấm <B>Lưu</B>.</>,
          <>Bấm <B>Nối Google Business</B>, đăng nhập tài khoản quản lý hồ sơ và cấp quyền, rồi bấm <B>Thêm địa điểm</B>.</>,
        ],
      },
    ],
    permissions: [
      { name: 'https://www.googleapis.com/auth/business.manage', why: 'đọc đánh giá và đăng câu trả lời' },
      { name: 'openid, email, profile', why: 'biết tài khoản Google nào đã kết nối (tên, email) để hiện trong botHub' },
    ],
    urls: [{ label: 'URI chuyển hướng OAuth', key: 'google_oauth' }],
    notes: [
      'Ở trạng thái Testing, mã làm mới của Google hết hạn sau 7 ngày và botHub sẽ mất kết nối hằng tuần.',
      'Nếu ứng dụng chưa được Google xác minh, màn hình đăng nhập hiện cảnh báo; quản trị viên chọn Nâng cao để tiếp tục.',
      'Lần nhập đầu, đánh giá cũ về botHub dưới dạng lịch sử. Tự động trả lời theo số sao mặc định tắt, bật trong cài đặt của từng gian.',
    ],
    verify: ['Thẻ Google Business liệt kê tài khoản Google đã nối.', 'Sau khi thêm địa điểm, bấm Đồng bộ đánh giá; đánh giá xuất hiện ở Hội thoại.'],
    links: [
      { label: 'Google Cloud Console', url: 'https://console.cloud.google.com' },
      { label: 'Tài liệu Business Profile APIs', url: 'https://developers.google.com/my-business' },
    ],
  },
  {
    key: 'threads',
    title: 'Threads',
    logo: 'threads',
    intro:
      'Kết nối tài khoản Threads để đọc câu trả lời dưới các bài của tài khoản và các lần người khác nhắc tên tài khoản, rồi trả lời công khai ngay trong botHub. Threads dùng đăng nhập riêng (Threads Login) với Threads App ID và Threads App Secret, khác App ID của ứng dụng Meta. Bot không tự trả lời Threads: chỉ nhân viên bấm gửi.',
    prepare: [
      'Một ứng dụng trên Meta for Developers có trường hợp sử dụng "Truy cập vào API Threads".',
      'Tài khoản Threads cần kết nối; khi ứng dụng chưa được Meta duyệt quyền, tài khoản đó phải được thêm làm người thử Threads (Threads Tester) của ứng dụng và đã chấp nhận lời mời.',
    ],
    steps: [
      {
        items: [
          <>Trong ứng dụng, mở <B>Trường hợp sử dụng → Truy cập vào API Threads → Tùy chỉnh</B>, thêm các quyền ở mục "Quyền cần xin".</>,
          <>Ở mục <B>Cài đặt</B> của trường hợp sử dụng Threads, khai báo ba địa chỉ ở mục "Địa chỉ cần khai báo" (chuyển hướng, gỡ cài đặt, xoá dữ liệu), rồi chép <B>Threads App ID</B> và <B>Threads App Secret</B>.</>,
          <>Khi ứng dụng chưa được duyệt: <B>Vai trò trong ứng dụng → Vai trò → Thêm người → Người dùng thử Threads</B>, nhập tên tài khoản Threads; chủ tài khoản chấp nhận lời mời trong Threads (Cài đặt → Tài khoản → Quyền truy cập website).</>,
          <>Trong botHub, mở <B>Connect → Threads → tab Cấu hình</B>, nhập Threads App ID và Threads App Secret, bấm <B>Lưu</B>.</>,
          <>Bấm <B>Nối tài khoản Threads</B>, đăng nhập Threads và cấp quyền. Mỗi tài khoản Threads là một gian, gian mới luôn ở trạng thái tắt bot.</>,
        ],
      },
    ],
    permissions: [
      { name: 'threads_basic', why: 'đọc tên và ảnh của tài khoản, danh sách bài đã đăng' },
      { name: 'threads_read_replies', why: 'đọc câu trả lời dưới bài của tài khoản' },
      { name: 'threads_manage_replies', why: 'trả lời và ẩn/hiện câu trả lời dưới bài' },
      { name: 'threads_content_publish', why: 'Threads yêu cầu quyền này để đăng câu trả lời; botHub không đăng bài mới' },
      { name: 'threads_manage_mentions', why: 'đọc và trả lời các lần người khác nhắc tên tài khoản' },
    ],
    urls: [
      { label: 'URL chuyển hướng (Redirect Callback URL)', key: 'threads_oauth' },
      { label: 'URL gỡ cài đặt (Uninstall Callback URL)', key: 'threads_uninstall' },
      { label: 'URL xoá dữ liệu (Delete Callback URL)', key: 'threads_delete' },
    ],
    notes: [
      'botHub đọc Threads 10 phút một lần cho mỗi tài khoản (Threads chỉ gửi webhook cho ứng dụng đã được duyệt); câu trả lời mới hiện trong botHub chậm nhất khoảng 15 phút.',
      'botHub đọc các bài đăng trong 7 ngày gần nhất. Lần nhập đầu, câu trả lời cũ về như lịch sử.',
      'Threads chỉ cho ẩn câu trả lời cấp 1 dưới bài của chính tài khoản; mỗi câu trả lời tối đa 500 ký tự. Threads không có API tin nhắn riêng.',
      'Mã truy cập Threads sống 60 ngày, botHub tự gia hạn trước khi hết hạn.',
    ],
    verify: ['Thẻ Threads liệt kê tài khoản đã nối và lần đồng bộ gần nhất.', 'Trả lời thử một bài của tài khoản bằng tài khoản khác, bấm Đồng bộ ngay; câu trả lời xuất hiện ở Hội thoại.'],
    links: [
      { label: 'Meta for Developers', url: 'https://developers.facebook.com/apps' },
      { label: 'Tài liệu Threads API', url: 'https://developers.facebook.com/docs/threads' },
    ],
  },
  {
    key: 'shopee',
    title: 'Shopee',
    logo: 'shopee',
    intro:
      'Shopee chỉ mở API trò chuyện và đơn hàng cho ứng dụng đã đăng ký trên Shopee Open Platform. botHub kết nối Shopee qua một dịch vụ cầu nối: ứng dụng riêng giữ khoá Shopee, nhận sự kiện từ Shopee và chuyển cho botHub.',
    prepare: [
      'Tài khoản Shopee Open Platform của doanh nghiệp và một ứng dụng đã được Shopee duyệt.',
      'Dịch vụ cầu nối Shopee đã cài đặt, có địa chỉ HTTPS (do đơn vị triển khai cung cấp).',
    ],
    steps: [
      {
        items: [
          <>Trên Shopee Open Platform, tạo ứng dụng và khai báo các quyền cần dùng: trò chuyện với người mua, đơn hàng, sản phẩm. Chờ Shopee duyệt.</>,
          <>Khai báo địa chỉ IP của máy chủ gọi API nếu Shopee yêu cầu, và hoàn tất khai báo nhu cầu dữ liệu cá nhân nếu cần xem thông tin người nhận trên thẻ đơn hàng.</>,
          <>Cấu hình dịch vụ cầu nối bằng Partner ID, Partner Key của ứng dụng; uỷ quyền từng shop cho ứng dụng.</>,
          <>Ở dịch vụ cầu nối, đặt địa chỉ nhận sự kiện của botHub (mục bên dưới) và một khoá ký chung dài tối thiểu 16 ký tự.</>,
          <>Trong botHub, mở <B>Connect → Shopee → tab Cấu hình</B>, nhập địa chỉ dịch vụ cầu nối và khoá ký chung giống bước 4, bấm <B>Lưu</B>.</>,
          <>Bấm <B>Thêm gian Shopee</B> và chọn shop do dịch vụ cầu nối liệt kê.</>,
        ],
      },
    ],
    urls: [{ label: 'Địa chỉ nhận sự kiện Shopee', key: 'hook_shopee' }],
    notes: [
      'Khoá ký dùng hai chiều: botHub ký lệnh gửi trả lời, dịch vụ cầu nối ký sự kiện gửi về. Hai bên phải dùng cùng một khoá.',
      'Thẻ sản phẩm gửi trong trò chuyện Shopee phải là sản phẩm của chính shop đó.',
      'Đổi khoá ký: cập nhật ở dịch vụ cầu nối và botHub cùng lúc để không gián đoạn.',
    ],
    verify: ['Thẻ Shopee hiện "Đã cấu hình cầu nối" và hộp Thêm gian liệt kê được shop.', 'Nhắn thử từ một tài khoản người mua; tin xuất hiện ở Hội thoại.'],
    links: [{ label: 'Shopee Open Platform', url: 'https://open.shopee.com' }],
  },
  {
    key: 'tiktok',
    title: 'TikTok Shop và TikTok Social',
    logo: 'tiktok_shop',
    intro:
      'Tin nhắn người mua TikTok Shop và bình luận dưới video của tài khoản TikTok (gian TikTok Social) đi qua một dịch vụ cầu nối TikTok. Hai loại gian dùng chung một cấu hình. TikTok Social chỉ có bình luận: TikTok chưa mở tin nhắn riêng của tài khoản cho kết nối này.',
    prepare: [
      'Ứng dụng trên TikTok Shop Partner Center, xin phạm vi Customer Service để trò chuyện với người mua (TikTok xét duyệt vì có thông tin cá nhân).',
      'Tài khoản TikTok doanh nghiệp và quyền đọc, trả lời bình luận nếu dùng gian TikTok Social.',
      'Dịch vụ cầu nối TikTok đã cài đặt, có địa chỉ HTTPS.',
    ],
    steps: [
      {
        items: [
          <>Trên TikTok Shop Partner Center, tạo ứng dụng, chọn các phạm vi cần dùng (Customer Service, đơn hàng, sản phẩm) và gửi xét duyệt.</>,
          <>Cấu hình dịch vụ cầu nối bằng App Key, App Secret của ứng dụng; uỷ quyền từng shop. Mỗi khi được duyệt thêm phạm vi mới, chủ shop phải uỷ quyền lại.</>,
          <>Ở dịch vụ cầu nối, đặt hai địa chỉ nhận sự kiện của botHub (mục bên dưới) và một khoá ký chung dài tối thiểu 16 ký tự.</>,
          <>Trong botHub, mở <B>Connect → TikTok Shop → tab Cấu hình</B>, nhập địa chỉ dịch vụ cầu nối và khoá ký chung, bấm <B>Lưu</B>.</>,
          <>Bấm <B>Thêm gian TikTok Shop</B> hoặc <B>Thêm gian TikTok Social</B> (bình luận) và chọn tài khoản do dịch vụ cầu nối liệt kê.</>,
        ],
      },
    ],
    urls: [
      { label: 'Địa chỉ nhận sự kiện TikTok Shop', key: 'hook_tiktok_shop' },
      { label: 'Địa chỉ nhận sự kiện TikTok Social (bình luận)', key: 'hook_tiktok_comment' },
    ],
    notes: [
      'Trước khi phạm vi Customer Service được duyệt, gian TikTok Shop chưa nhận được tin của người mua; hộp Thêm gian hiện "chưa có quyền chat".',
      'Câu trả lời bình luận TikTok tối đa 150 ký tự; botHub chặn gửi khi vượt.',
    ],
    verify: ['Thẻ TikTok Shop hiện "Đã cấu hình cầu nối" và hộp Thêm gian liệt kê được tài khoản.', 'Gửi thử một tin từ tài khoản người mua hoặc một bình luận; nội dung xuất hiện ở Hội thoại.'],
    links: [{ label: 'TikTok Shop Partner Center', url: 'https://partner.tiktokshop.com' }],
  },
  {
    key: 'zalo',
    title: 'Zalo OA và Zalo cá nhân',
    logo: 'zalo_oa',
    intro:
      'Zalo Official Account kết nối qua Zalo for Developers; tài khoản Zalo cá nhân chỉ nhận tin để theo dõi. Cả hai đi qua một dịch vụ cầu nối Zalo.',
    prepare: [
      'Zalo Official Account đã xác thực.',
      'Ứng dụng trên Zalo for Developers đã liên kết với OA và được cấp quyền gửi, nhận tin của OA.',
      'Dịch vụ cầu nối Zalo đã cài trên cùng máy chủ với botHub. Mọi thao tác quản trị Zalo làm trong botHub, chỉ tài khoản Quản trị dùng được; không có trang quản trị hay mã quản trị riêng.',
    ],
    steps: [
      {
        title: 'Zalo OA',
        items: [
          <>Người quản trị máy chủ cài dịch vụ cầu nối Zalo cạnh botHub theo tài liệu cài đặt đi kèm, đặt một khoá chung dài tối thiểu 32 ký tự.</>,
          <>Trong botHub, mở <B>Connect → Zalo OA → tab Cấu hình</B>, nhập địa chỉ dịch vụ cầu nối (thường là <B>http://zalo-agent:3397</B>) và khoá ký chung giống khoá ở dịch vụ cầu nối, bấm <B>Lưu</B>. Bảng tài khoản và hai địa chỉ Webhook URL, Callback URL hiện ra là đã thông.</>,
          <>Trên Zalo for Developers, tạo ứng dụng, liên kết OA, xin các quyền gửi tin, quản lý tin nhắn, quản lý thông tin OA; khai Webhook URL và Callback URL đúng như tab Cấu hình hiện, bật các sự kiện người dùng gửi tin, OA gửi tin. Đưa ID ứng dụng, khoá bí mật ứng dụng, khoá bí mật OA cho người quản trị máy chủ đặt vào dịch vụ cầu nối.</>,
          <>Cũng ở tab Cấu hình, mục <B>Tài khoản Zalo OA đã nối</B>: nhập bí danh, bấm <B>Nối OA mới</B>, sang Zalo bấm Cho phép bằng tài khoản quản trị viên của OA. Khi ứng dụng xin thêm quyền thì bấm <B>Cấp quyền lại</B> ở dòng OA đó.</>,
          <>Bấm <B>Thêm gian Zalo OA</B> và chọn OA.</>,
        ],
      },
      {
        title: 'Zalo cá nhân',
        items: [
          <>Mở <B>Connect → Zalo cá nhân → tab Cấu hình</B>, nhập bí danh rồi bấm <B>Nối nick mới (hiện mã QR)</B>; mở Zalo trên điện thoại của nick đó, quét mã và bấm Đăng nhập.</>,
          <>Bấm <B>Thêm gian Zalo cá nhân</B> và chọn tài khoản.</>,
        ],
      },
    ],
    urls: [
      { label: 'Địa chỉ nhận sự kiện Zalo OA', key: 'hook_zalo_oa' },
      { label: 'Địa chỉ nhận sự kiện Zalo cá nhân', key: 'hook_zalo_personal' },
    ],
    notes: [
      'Zalo OA cho gửi tin tư vấn trong 48 giờ sau tin gần nhất của người dùng. Ngoài 48 giờ bot và tin tự động của botHub không gửi; nhân viên vẫn bấm gửi được, Zalo nhận hay từ chối tuỳ quy định và gói OA.',
      'Tài khoản Zalo cá nhân không có API chính thức, Zalo có thể khoá tài khoản. Ở kênh này bot không soạn và không tự gửi; chỉ nhân viên bấm gửi tay, dịch vụ cầu nối giãn cách và giới hạn số tin mỗi ngày. Nên dùng Zalo OA cho chăm sóc khách hàng.',
    ],
    verify: ['Thẻ Zalo OA hiện "Đã cấu hình cầu nối".', 'Nhắn thử vào OA; tin xuất hiện ở Hội thoại.'],
    links: [{ label: 'Zalo for Developers', url: 'https://developers.zalo.me' }],
  },
  {
    key: 'lark',
    title: 'Lark',
    logo: 'lark',
    intro: 'Dùng một ứng dụng Lark nội bộ để nhân viên đăng nhập botHub bằng tài khoản Lark của tổ chức, và để botHub gửi cảnh báo vận hành qua tin nhắn Lark.',
    prepare: ['Quyền tạo ứng dụng trên Lark Developer của tổ chức và quyền phê duyệt phát hành ứng dụng.'],
    steps: [
      {
        items: [
          <>Trên Lark Developer, tạo <B>ứng dụng tự xây dựng</B> (Custom App) cho tổ chức.</>,
          <>Mục <B>Credentials &amp; Basic Info</B>: sao chép App ID (dạng cli_…) và App Secret.</>,
          <>Mục <B>Security Settings</B>: thêm địa chỉ đăng nhập Lark (mục bên dưới) vào danh sách Redirect URL.</>,
          <>Bật tính năng <B>Bot</B> nếu muốn nhận cảnh báo bằng tin nhắn riêng.</>,
          <>Mục <B>Permissions</B>: thêm các quyền ở bảng bên dưới.</>,
          <>Tạo phiên bản, đặt phạm vi khả dụng cho nhân viên cần dùng botHub, gửi phê duyệt và phát hành.</>,
          <>Trong botHub, mở <B>Connect → Lark → tab Cấu hình</B>, nhập App ID, App Secret và (tuỳ chọn) tenant key, bấm <B>Lưu</B>.</>,
        ],
      },
    ],
    permissions: [
      { name: 'contact:user.base:readonly', why: 'đọc tên, email khi nhân viên đăng nhập' },
      { name: 'im:message:send_as_bot', why: 'gửi cảnh báo bằng tin nhắn riêng (tuỳ chọn)' },
    ],
    urls: [{ label: 'Redirect URL đăng nhập Lark', key: 'lark_oauth' }],
    notes: [
      'Nhập sai App Secret làm nhân viên không đăng nhập được bằng Lark. Giữ một tài khoản quản trị đăng nhập bằng mật khẩu để khắc phục.',
      'Nhân viên đăng nhập lần đầu chưa có quyền; quản trị viên phân quyền ở Cài đặt → Phân quyền.',
      'Cảnh báo cũng gửi được vào một nhóm Lark bằng webhook của bot nhóm (Cài đặt bot → Cảnh báo Lark → Bot của một nhóm Lark); cách này không cần bật Bot và không cần quyền im:message:send_as_bot.',
      'Tenant key giới hạn đăng nhập trong đúng tổ chức Lark của bạn; để trống thì kiểm theo phạm vi khả dụng của ứng dụng.',
    ],
    verify: ['Đăng xuất rồi đăng nhập lại bằng Lark.', 'Ở Cài đặt bot → Cảnh báo Lark, bấm Gửi tin thử.'],
    links: [{ label: 'Lark Developer', url: 'https://open.larksuite.com/app' }],
  },
  {
    key: 'shopify',
    title: 'Shopify',
    logo: 'shopify',
    intro: 'Nối một cửa hàng Shopify để bot và trợ lý soạn đọc mô tả sản phẩm ở đó khi tư vấn: bảng thành phần, cách dùng, tóm tắt, công dụng, lưu ý, sản phẩm nên dùng kèm, so sánh, thương hiệu, đánh giá của người dùng. Sản phẩm ở các gian được khớp sang Shopify bằng SKU. botHub chỉ đọc chữ của mô tả, không tải ảnh và không ghi gì lên Shopify.',
    prepare: [
      'Tài khoản chủ cửa hàng hoặc nhân viên có quyền quản lý app, đăng nhập được Shopify Dev Dashboard (dev.shopify.com).',
      'Tên miền dạng <tên cửa hàng>.myshopify.com của cửa hàng (Shopify admin › Settings › Domains).',
      'SKU của sản phẩm trên Shopify trùng với SKU trên Sapo và trên các sàn.',
    ],
    steps: [
      {
        title: 'Tạo app trên Dev Dashboard (Shopify không còn cho tạo app trong trang quản trị cửa hàng)',
        items: [
          <>Mở <B>Dev Dashboard</B>, chọn đúng tổ chức đang chứa cửa hàng, vào <B>Apps</B> và tạo một app (đặt tên tuỳ ý, vd "botHub đọc sản phẩm").</>,
          <>Tạo một <B>version</B> cho app: ở phần access scopes chỉ cần <B>read_products</B>, rồi phát hành version.</>,
          <>Cài app lên cửa hàng (<B>Install</B>) và chấp nhận quyền đọc sản phẩm.</>,
          <>Vào <B>Settings</B> của app, chép <B>Client ID</B> và <B>Client secret</B>.</>,
        ],
      },
      {
        title: 'Nối vào botHub',
        items: [
          <>Mở <B>Connect → Shopify → tab Kết nối</B>, bấm <B>Thêm kết nối Shopify</B>.</>,
          <>Nhập tên gọi, tên miền cửa hàng, dán Client ID và Client secret, bấm <B>Lưu và kiểm kết nối</B>. Kết nối được thì thấy tên cửa hàng và số sản phẩm.</>,
          <>Mở <B>Cài đặt bot → Thành phần và hướng dẫn sử dụng</B>, chọn cửa hàng vừa nối ở ô <B>Cửa hàng Shopify làm nguồn</B>.</>,
        ],
      },
    ],
    permissions: [{ name: 'read_products', why: 'đọc tên, SKU, phân loại và mô tả của sản phẩm' }],
    urls: [],
    notes: [
      'App và cửa hàng phải thuộc cùng một tổ chức trên Dev Dashboard; khác tổ chức thì Shopify từ chối cấp token.',
      'Cửa hàng đã có sẵn app tạo từ trước trong trang quản trị (Settings › Apps and sales channels › Develop apps) thì chọn cách xác thực "Admin API access token" và dán token bắt đầu bằng shpat_ của app đó.',
      'Client secret và token được lưu mã hoá, không hiện lại. Token làm việc của app Dev Dashboard sống 24 giờ, botHub tự xin lại.',
      'Mỗi SKU được nhớ khoảng 3 giờ: sửa mô tả trên Shopify thì bot thấy nội dung mới sau khoảng đó.',
      'Sản phẩm nhiều vị dùng chung một mô tả: bot hỏi lại vị và không khẳng định bảng thành phần cho vị khác.',
    ],
    verify: ['Ở tab Kết nối, bấm Kiểm kết nối: thấy tên cửa hàng và số sản phẩm.', 'Ở Bot → Thử bot, hỏi thành phần hoặc cách dùng của một sản phẩm có SKU trên Shopify.'],
    links: [{ label: 'Shopify Dev Dashboard', url: 'https://dev.shopify.com/dashboard' }],
  },
];

function CopyRow({ label, value }: { label: string; value: string }) {
  const toast = useNotify();
  const copy = (): void => {
    navigator.clipboard.writeText(value).then(() => toast('Đã chép'), () => toast('Trình duyệt không cho chép, bôi đen để chép', 'error'));
  };
  return (
    <div className="pk-guide-url">
      <span className="pk-int-label">{label}</span>
      <div className="pk-bot-copy-row">
        <Input readOnly value={value} aria-label={label} onFocus={(e) => e.currentTarget.select()} />
        <Button onClick={copy}>Chép</Button>
      </div>
    </div>
  );
}

/** Địa chỉ botHub lấy từ máy chủ; vai không đọc được cấu hình thì suy từ địa chỉ trang đang mở. */
function useEndpoints(): Record<EndpointKey, string> {
  const isAdmin = useUser().role === 'admin';
  const res = useIntegrations(isAdmin);
  const o = window.location.origin;
  const fallback: Record<EndpointKey, string> = {
    meta_webhook: `${o}/hooks/meta`, meta_oauth: `${o}/api/channels/meta/callback`, ads_oauth: `${o}/api/ads-connect/callback`,
    google_oauth: `${o}/api/channels/google/callback`, lark_oauth: `${o}/api/auth/lark/callback`, privacy: `${o}/privacy`, data_deletion: `${o}/data-deletion`, host: window.location.host,
    threads_oauth: `${o}/api/channels/threads/callback`, threads_uninstall: `${o}/hooks/threads/uninstall`, threads_delete: `${o}/hooks/threads/delete`,
    hook_shopee: `${o}/hooks/shopee`, hook_tiktok_shop: `${o}/hooks/tiktok_shop`, hook_tiktok_comment: `${o}/hooks/tiktok_comment`,
    hook_zalo_oa: `${o}/hooks/zalo_oa`, hook_zalo_personal: `${o}/hooks/zalo_personal`,
  };
  return { ...fallback, ...(res.data?.endpoints as Partial<Record<EndpointKey, string>> | undefined) };
}

/** Hướng dẫn một nền tảng (theo khoá hướng dẫn), đặt trong tab Hướng dẫn của trang Kết nối kênh. */
export function GuideBody({ guideKey }: { guideKey: string }) {
  const guide = GUIDES.find((g) => g.key === guideKey);
  const ep = useEndpoints();
  if (!guide) return <p className="pk-bot-muted">Chưa có hướng dẫn cho nền tảng này.</p>;
  let n = 0;
  return (
    <div className="pk-guide-body">
      <p className="pk-guide-intro">{guide.intro}</p>
      <h3>Cần chuẩn bị</h3>
      <ul>{guide.prepare.map((t) => <li key={t}>{t}</li>)}</ul>
      <h3>Các bước</h3>
      {guide.steps.map((s, i) => (
        <div key={i}>
          {s.title && <h4>{s.title}</h4>}
          <ol start={n + 1}>{s.items.map((it, j) => { n += 1; return <li key={j}>{it}</li>; })}</ol>
        </div>
      ))}
      {guide.permissions && (
        <>
          <h3>Quyền cần cấp</h3>
          <table className="pk-guide-table">
            <tbody>{guide.permissions.map((p) => <tr key={p.name}><td><code>{p.name}</code></td><td>{p.why}</td></tr>)}</tbody>
          </table>
        </>
      )}
      <h3>Địa chỉ cần khai báo</h3>
      {guide.urls.map((u) => <CopyRow key={u.key} label={u.label} value={ep[u.key]} />)}
      <h3>Lưu ý</h3>
      <ul>{guide.notes.map((t) => <li key={t}>{t}</li>)}</ul>
      <h3>Kiểm tra kết nối</h3>
      <ul>{guide.verify.map((t) => <li key={t}>{t}</li>)}</ul>
      <h3>Tài liệu của nhà cung cấp</h3>
      <ul>{guide.links.map((l) => <li key={l.url}><a href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a></li>)}</ul>
    </div>
  );
}

/** Khoá hướng dẫn → thẻ nền tảng trên trang Kết nối kênh (hướng dẫn gộp vào tab của từng nền tảng). */
const GUIDE_TO_KIND: Record<string, string> = { facebook: 'facebook', whatsapp: 'whatsapp', google: 'google', threads: 'threads', shopee: 'shopee', tiktok: 'tiktok_shop', zalo: 'zalo_oa', lark: 'lark', shopify: 'shopify' };

/** Địa chỉ cũ /connect/huong-dan/:platform: chuyển sang tab Hướng dẫn của nền tảng tương ứng. */
export function ConnectGuideRedirect() {
  const { platform } = useParams();
  const kind = GUIDE_TO_KIND[platform ?? ''] ?? 'facebook';
  return <Navigate to={`/connect?kenh=${kind}&tab=huong-dan`} replace />;
}
