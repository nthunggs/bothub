// Mỗi ngày một lần đồng bộ quyền tạo đơn của nhân viên đã gắn tài khoản Sapo (một lệnh users.json): tài khoản Sapo bị tắt
// hoặc bị xoá thì người đó mất quyền tạo đơn ở botHub, không chờ Quản trị mở màn Nhân viên. Không có tiến trình mới.
import { staffSapoClient, syncStaffSapoRights } from '../server/sapo-order-access.js';
import { SapoError, type SapoClient } from '../lib/sapo/client.js';
import { logger } from './log.js';

const EVERY_MS = 24 * 3_600_000;

export interface StaffSapoSyncDeps {
  client: () => Promise<SapoClient | null>;
}

/** Trả số người đã cập nhật, null nếu chưa có bot nối Sapo. Lỗi Sapo thì ném lên để vòng lặp ghi log (không đổi quyền ai). */
export async function syncStaffSapo(deps: StaffSapoSyncDeps = { client: () => staffSapoClient() }): Promise<number | null> {
  const sapo = await deps.client();
  if (!sapo) return null;
  return syncStaffSapoRights(await sapo.listUsers());
}

export function startStaffSapoSyncLoop(deps?: StaffSapoSyncDeps): () => void {
  const tick = (): void => {
    syncStaffSapo(deps)
      .then((n) => { if (n) logger.info({ users: n }, 'đã đồng bộ quyền tạo đơn Sapo của nhân viên'); })
      .catch((e) => logger.warn({ err: e instanceof SapoError ? `sapo_${e.kind}` : (e as Error).name }, 'đồng bộ quyền Sapo của nhân viên lỗi'));
  };
  const first = setTimeout(tick, 120_000);
  const every = setInterval(tick, EVERY_MS);
  first.unref();
  every.unref();
  return () => { clearTimeout(first); clearInterval(every); };
}
