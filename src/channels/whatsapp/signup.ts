// Hoàn tất Embedded Signup (chế độ dùng song song với app WhatsApp Business trên điện thoại):
// đổi mã lấy token doanh nghiệp, kiểm số thuộc đúng tài khoản WhatsApp, đăng ký app nhận webhook, xin đồng bộ lịch sử.
// Mã, token chỉ nằm trong yêu cầu gửi Meta; không ghi ra log.
import { whatsappApp } from './app.js';
import { call, GraphError } from '../meta/graph.js';

export interface WhatsappSignupResult {
  token: string;
  /** Tên hiển thị đã được Meta duyệt, hoặc số điện thoại nếu chưa có */
  name: string;
  displayPhone: string;
}

/** Lỗi đồng bộ lịch sử không làm hỏng việc nối: nhân viên vẫn nhận tin mới, chỉ thiếu tin cũ. */
export async function completeWhatsappSignup(
  input: { code: string; wabaId: string; phoneNumberId: string },
  fetchFn: typeof fetch = fetch,
  onWarn: (msg: string) => void = () => undefined,
): Promise<WhatsappSignupResult> {
  // Mã đăng nhập chỉ đổi được bằng đúng app đã mở cửa sổ nối (app theo META_WA_APP)
  const app = whatsappApp();
  if (!app) throw new GraphError('App Meta cho WhatsApp chưa cấu hình');
  const tokenRes = await call('GET', 'oauth/access_token', { client_id: app.id, client_secret: app.secret, code: input.code }, fetchFn);
  const token = tokenRes.access_token;
  if (typeof token !== 'string' || !token) throw new GraphError('Meta không trả token');

  // Id do trình duyệt gửi lên: chỉ tin khi số này nằm trong tài khoản WhatsApp mà token vừa cấp quyền
  const phones = await call('GET', `${encodeURIComponent(input.wabaId)}/phone_numbers`, { fields: 'id,display_phone_number,verified_name', access_token: token }, fetchFn);
  const found = (Array.isArray(phones.data) ? phones.data : []).map((p) => p as Record<string, unknown>).find((p) => String(p.id) === input.phoneNumberId);
  if (!found) throw new GraphError('Số này không thuộc tài khoản WhatsApp vừa nối');

  const sub = await call('POST', `${encodeURIComponent(input.wabaId)}/subscribed_apps`, { access_token: token }, fetchFn);
  if (sub.success !== true) throw new GraphError('Meta không xác nhận đăng ký webhook cho tài khoản WhatsApp');

  // Lịch sử 6 tháng và danh bạ: phải xin trong 24 giờ sau khi nối, kết quả về qua webhook history, smb_app_state_sync
  for (const syncType of ['smb_app_state_sync', 'history']) {
    try {
      await call('POST', `${encodeURIComponent(input.phoneNumberId)}/smb_app_data`, { messaging_product: 'whatsapp', sync_type: syncType, access_token: token }, fetchFn);
    } catch (e) {
      onWarn(`Xin đồng bộ ${syncType} lỗi: ${(e as Error).message}`);
    }
  }

  const display = typeof found.display_phone_number === 'string' ? found.display_phone_number : input.phoneNumberId;
  const verified = typeof found.verified_name === 'string' && found.verified_name ? found.verified_name : '';
  return { token, name: (verified || `WhatsApp ${display}`).slice(0, 120), displayPhone: display };
}
