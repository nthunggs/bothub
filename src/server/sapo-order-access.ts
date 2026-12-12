// Quyền tạo đơn Sapo của nhân viên botHub. Khoá API Sapo là một khoá chung, nên quyền theo người và theo kho do botHub chặn:
// - Người dùng phải đang hoạt động, gắn một tài khoản Sapo (users.sapo_user_id) có quyền tạo đơn (users.sapo_can_create_orders),
//   và được phân ít nhất một kho (user_sapo_locations). Quản trị cũng không được bỏ qua: đơn nào cũng phải có tên người tạo và đúng kho.
// - Mọi lệnh tạo đơn, sửa đơn nháp đổi kho hay thêm dòng, duyệt đơn đều gọi orderAccess rồi kiểm kho trước khi chạm Sapo.
import { one, query } from '../db/index.js';
import { sapoClientFor } from '../inbox/order-bot/index.js';
import type { SapoClient, SapoStaffUser } from '../lib/sapo/client.js';
import { logger } from '../worker/log.js';
import { HttpError } from './util.js';

export type OrderDenyReason = 'no_sapo_account' | 'no_create_right' | 'no_location';

export interface OrderAccess {
  canCreate: boolean;
  /** Kho (location_id Sapo) được tạo đơn, theo thứ tự số tăng dần */
  locations: string[];
  /** Kho chính Quản trị chọn cho người này (luôn nằm trong locations), null = chưa chọn */
  preferredLocation: string | null;
  sapoUserId: string | null;
  /** Tên tài khoản Sapo đã gắn (hiện ở "Nhân viên phụ trách") */
  sapoUserName: string | null;
  /** Được giảm giá (tài khoản Sapo có quyền apply_discounts) và tạo đơn được */
  canDiscount: boolean;
  /** Lý do không tạo được (null khi canCreate) */
  denyReason: OrderDenyReason | null;
}

export const DENY_MESSAGE: Record<OrderDenyReason, string> = {
  no_sapo_account: 'Bạn chưa được gắn tài khoản Sapo. Nhờ Quản trị gắn ở Cài đặt › Nhân viên.',
  no_create_right: 'Tài khoản Sapo của bạn không có quyền tạo đơn. Nhờ Quản trị kiểm ở Sapo và Cài đặt › Nhân viên.',
  no_location: 'Bạn chưa được phân kho nào để tạo đơn. Nhờ Quản trị chọn kho ở Cài đặt › Nhân viên.',
};

interface AccessRow {
  sapo_user_id: string | null;
  sapo_can_create_orders: boolean;
  sapo_can_discount: boolean;
  sapo_user_name: string | null;
  active: boolean;
  locations: string[] | null;
  default_location: string | null;
}

/** Quyền tạo đơn của một người dùng botHub, đọc lại từ DB mỗi lần (đổi quyền có hiệu lực ngay, không chờ phiên mới). */
export async function orderAccess(user: { id: number }): Promise<OrderAccess> {
  const row = await one<AccessRow>(
    `SELECT u.sapo_user_id::text AS sapo_user_id, u.sapo_can_create_orders, u.sapo_can_discount, u.sapo_user_name, u.active, u.sapo_default_location_id::text AS default_location,
            (SELECT array_agg(l.location_id::text ORDER BY l.location_id) FROM user_sapo_locations l WHERE l.user_id = u.id) AS locations
     FROM users u WHERE u.id=$1`,
    [user.id],
  );
  const locations = row?.locations ?? [];
  const denyReason: OrderDenyReason | null = !row || !row.active || !row.sapo_user_id ? 'no_sapo_account'
    : !row.sapo_can_create_orders ? 'no_create_right'
      : locations.length === 0 ? 'no_location' : null;
  return {
    canCreate: denyReason === null, locations: denyReason === null ? locations : [],
    preferredLocation: denyReason === null && row?.default_location && locations.includes(row.default_location) ? row.default_location : null,
    sapoUserId: row?.sapo_user_id ?? null,
    sapoUserName: row?.sapo_user_name ?? null, canDiscount: denyReason === null && !!row?.sapo_can_discount, denyReason,
  };
}

/** Không đủ quyền tạo đơn thì 403 kèm lý do (chưa có lệnh nào tới Sapo). */
export function assertCanCreate(a: OrderAccess): void {
  if (!a.canCreate) throw new HttpError(403, DENY_MESSAGE[a.denyReason!], { code: a.denyReason });
}

/** Kho yêu cầu phải nằm trong kho được phép, nếu không 403. */
export function assertLocationAllowed(a: OrderAccess, locationId: string): void {
  if (!a.locations.includes(locationId)) throw new HttpError(403, 'Bạn không được tạo đơn ở kho này.', { code: 'location_denied' });
}

/** Kho mặc định: kho của gian nếu được phép, không thì kho chính của người đó, không có kho chính thì kho mã nhỏ nhất. */
export function defaultLocation(a: Pick<OrderAccess, 'locations' | 'preferredLocation'>, pageLocationId: string | null): string | null {
  if (pageLocationId && a.locations.includes(pageLocationId)) return pageLocationId;
  return a.preferredLocation && a.locations.includes(a.preferredLocation) ? a.preferredLocation : a.locations[0] ?? null;
}

/**
 * Kho được XEM tồn ở hộp "Gửi sản phẩm" (chỉ xem, không phải kho tạo đơn): Quản trị xem mọi kho của cửa hàng;
 * người khác xem các kho được phân để tạo đơn, chưa được phân thì kho của gian (nếu gian có kho). Tên kho đệm 60 giây; Sapo lỗi thì hiện theo mã.
 */
export async function viewableLocations(role: string, a: Pick<OrderAccess, 'locations'>, sapo: SapoClient, pageLocationId: string | null): Promise<{ id: string; name: string }[]> {
  const store = await sapo.listLocations({ fresh: false }).catch(() => [] as { id: string; name: string }[]);
  const names = new Map(store.map((l) => [l.id, l.name]));
  const ids = role === 'admin' && store.length ? store.map((l) => l.id)
    : a.locations.length ? a.locations : pageLocationId ? [pageLocationId] : [];
  return ids.map((id) => ({ id, name: names.get(id) ?? `Kho ${id}` }));
}

/** Client Sapo của bot đầu tiên có nguồn giá Sapo (khoá chung của cửa hàng): đọc danh sách tài khoản, kho cho màn Nhân viên và worker. */
export async function staffSapoClient(fetchFn: typeof fetch = fetch): Promise<SapoClient | null> {
  const bot = await one<{ price_source: 'sapo'; price_config_enc: string | null }>("SELECT price_source, price_config_enc FROM bots WHERE price_source='sapo' AND price_config_enc IS NOT NULL ORDER BY id LIMIT 1");
  return bot ? sapoClientFor(bot, fetchFn) : null;
}

/**
 * Đồng bộ tên và quyền tạo đơn của mọi người đã gắn tài khoản Sapo từ danh sách tài khoản Sapo (một lệnh users.json).
 * Tài khoản Sapo bị tắt hoặc không còn trong danh sách thì mất quyền tạo đơn. Danh sách rỗng thì bỏ qua cả lần đồng bộ.
 */
export async function syncStaffSapoRights(users: SapoStaffUser[]): Promise<number> {
  // Danh sách rỗng (Sapo trả thiếu): giữ nguyên quyền hiện có, không khoá hết mọi người
  if (users.length === 0) {
    logger.warn('Sapo trả danh sách tài khoản nhân viên rỗng, bỏ qua đồng bộ quyền');
    return 0;
  }
  const rows = await query(
    `UPDATE users u SET sapo_user_name = COALESCE(s.name, u.sapo_user_name), sapo_can_create_orders = COALESCE(s.can, false),
       sapo_can_discount = COALESCE(s.disc, false), sapo_synced_at = now()
     FROM users x LEFT JOIN unnest($1::bigint[], $2::text[], $3::boolean[], $4::boolean[]) AS s(id, name, can, disc) ON s.id = x.sapo_user_id
     WHERE x.id = u.id AND u.sapo_user_id IS NOT NULL RETURNING u.id`,
    [users.map((u) => u.id), users.map((u) => u.name), users.map((u) => u.can_create_orders), users.map((u) => u.can_discount)],
  );
  return rows.length;
}
