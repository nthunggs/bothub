// Vòng đồng bộ chỉ số quảng cáo: mỗi 30 phút đọc hôm qua và hôm nay của các tài khoản đã bật; mỗi ngày một lượt sau 02:00 (giờ Việt Nam)
// đọc lại 7 ngày gần nhất, vì Meta còn cộng thêm đơn vào các ngày trước theo cửa sổ ghi nhận. Chưa có tài khoản nào bật thì không gọi ra ngoài.
import { getSetting, setSetting } from '../db/index.js';
import { defaultAdsSyncDeps, enabledAdsAccountIds, syncAdsAccount, type AdsSyncDeps } from '../lib/ads/sync.js';
import { logger } from './log.js';

export const ADS_SYNC_EVERY_MS = 30 * 60_000;
export const ADS_DEEP_DAYS = 7;
const DEEP_KEY = 'ads_sync_deep_day';
const VN_OFFSET_MS = 7 * 3_600_000;

export const vnDay = (nowMs: number, offsetDays = 0): string => new Date(nowMs + VN_OFFSET_MS + offsetDays * 86_400_000).toISOString().slice(0, 10);
const vnHour = (nowMs: number): number => new Date(nowMs + VN_OFFSET_MS).getUTCHours();

/** Lượt này đọc lùi mấy ngày: 7 ngày cho lượt đầu tiên sau 02:00 mỗi ngày, còn lại 1 ngày (hôm qua + hôm nay). */
export function daysBack(nowMs: number, lastDeepDay: string): number {
  return vnHour(nowMs) >= 2 && lastDeepDay !== vnDay(nowMs) ? ADS_DEEP_DAYS : 1;
}

let running = false;

export async function adsSyncTick(nowMs: number = Date.now(), deps: AdsSyncDeps = defaultAdsSyncDeps(true)): Promise<{ accounts: number; ok: number; rows: number }> {
  if (running) return { accounts: 0, ok: 0, rows: 0 };
  running = true;
  try {
    const ids = await enabledAdsAccountIds();
    if (!ids.length) return { accounts: 0, ok: 0, rows: 0 };
    const back = daysBack(nowMs, await getSetting<string>(DEEP_KEY, ''));
    let ok = 0;
    let rows = 0;
    for (const id of ids) {
      const r = await syncAdsAccount(id, vnDay(nowMs, -back), vnDay(nowMs), deps);
      if (r.ok) ok++;
      rows += r.rows;
    }
    if (back > 1 && ok === ids.length) await setSetting(DEEP_KEY, vnDay(nowMs));
    logger.info({ accounts: ids.length, ok, rows, days: back + 1 }, 'đồng bộ chỉ số quảng cáo');
    return { accounts: ids.length, ok, rows };
  } finally {
    running = false;
  }
}

/** Timer không giữ tiến trình sống. Lượt đầu sau 90 giây để không chen lúc khởi động. */
export function startAdsSyncLoop(): void {
  const tick = (): void => {
    adsSyncTick().catch((e: unknown) => logger.warn({ err: (e as Error).name }, 'vòng đồng bộ chỉ số quảng cáo lỗi'));
  };
  setTimeout(tick, 90_000).unref();
  setInterval(tick, ADS_SYNC_EVERY_MS).unref();
}
