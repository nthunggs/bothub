// Địa chỉ đơn trên trang quản trị Sapo, để nhân viên bấm "Xem đơn trên Sapo" (Sapo tự đòi đăng nhập và quyền). Máy chủ dựng sẵn, trình duyệt không tự ghép;
// chỉ có tên cửa hàng trong địa chỉ, không có khoá. Thiếu cấu hình hoặc mã số đơn không hợp lệ thì null và giao diện không hiện nút.
import { decrypt } from '../lib/crypto.js';
import { normalizeSapoStore } from '../lib/price-sources/sapo-source.js';

/** Tên cửa hàng Sapo trong cấu hình (đã mã hoá) của bot; không đọc được thì null */
export function storeOfConfig(enc: string | null | undefined): string | null {
  if (!enc) return null;
  try {
    return normalizeSapoStore((JSON.parse(decrypt(enc)) as { store?: string }).store);
  } catch {
    return null;
  }
}

/** https://<cửa hàng>.mysapo.net/admin/orders/<mã số đơn> */
export function sapoOrderUrl(store: string | null, orderId: string | number | null | undefined): string | null {
  const id = orderId === null || orderId === undefined ? '' : String(orderId);
  return store && /^\d{1,20}$/.test(id) ? `https://${store}.mysapo.net/admin/orders/${id}` : null;
}
