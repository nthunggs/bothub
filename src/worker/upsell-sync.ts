// Gợi ý sau duyệt đơn: 30 phút một lần đọc lại nguồn Up AOV (Lark Base hoặc Google Sheets) của từng bot đã dán link ở Bot › Cài đặt bot › Up AOV.
// Bot chưa có nguồn thì không làm gì (không gọi Lark, Google hay Sapo). Lỗi của bot này (nguồn, quyền, Sapo) ghi vào trạng thái của bot đó
// và không chặn các bot sau; dữ liệu lần trước vẫn dùng tiếp. Cùng nhịp đó chốt doanh số ghi nhận cho các đơn mới duyệt (một câu lệnh trong DB, không gọi ra ngoài).
import { settleUpsell } from '../lib/upsell/events.js';
import { listSources, SYNC_EVERY_MS, syncUpsell, type SyncDeps, type SyncState } from '../lib/upsell/sync.js';
import { logger } from './log.js';

const FIRST_DELAY_MS = 60_000;

/** Một lượt cho mọi bot có nguồn, lần lượt từng bot; trả trạng thái theo mã bot (rỗng khi chưa bot nào có nguồn). Không ném lỗi. */
export async function upsellSyncTick(deps?: SyncDeps): Promise<Map<number, SyncState>> {
  const out = new Map<number, SyncState>();
  for (const src of await listSources()) {
    try {
      out.set(src.botId, await syncUpsell(src.botId, {}, deps));
    } catch (e) {
      logger.warn({ botId: src.botId, err: (e as Error).name }, 'đồng bộ gợi ý bán thêm của bot lỗi');
    }
  }
  return out;
}

export function startUpsellSyncLoop(deps?: SyncDeps): () => void {
  const tick = (): void => {
    settleUpsell().catch((e) => logger.warn({ err: (e as Error).name }, 'chốt doanh số gợi ý sau duyệt đơn lỗi'));
    upsellSyncTick(deps).catch((e) => logger.warn({ err: (e as Error).name }, 'vòng đồng bộ gợi ý bán thêm lỗi'));
  };
  const first = setTimeout(tick, FIRST_DELAY_MS);
  const every = setInterval(tick, SYNC_EVERY_MS);
  first.unref();
  every.unref();
  return () => { clearTimeout(first); clearInterval(every); };
}
