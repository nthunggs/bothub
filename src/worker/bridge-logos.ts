// Điền logo cho gian cầu nối chưa có logo (Shopee, TikTok Seller, TikTok Social, Zalo) từ danh sách gian của app nguồn
// (GET /internal/bot/accounts, phụ lục hợp đồng 03/12/2026 (4)). Gian chưa từng có tin thì không nhận logo qua sự kiện,
// nên cần đường này. Chỉ điền khi gian chưa có logo; logo Quản trị tải tay không bị đè (setAccountLogo lo).
import { query } from '../db/index.js';
import { fetchBridgeAccounts } from '../channels/bridge/accounts.js';
import { inboxRepo } from '../inbox/repo.js';
import type { BridgeSource } from '../inbox/types.js';
import { logger } from './log.js';

const EVERY_MS = 6 * 3600_000;

/** platform của gian → nguồn cầu nối */
const SOURCE_OF: Record<string, BridgeSource> = {
  shopee: 'shopee', tiktok_shop: 'tiktok_shop', tiktok: 'tiktok_comment', zalo_oa: 'zalo_oa', zalo_personal: 'zalo_personal',
};

export interface BridgeLogoDeps {
  missing: () => Promise<{ id: number; platform: string; external_id: string }[]>;
  accounts: typeof fetchBridgeAccounts;
  setLogo: (pageId: number, url: string) => Promise<void>;
}

const realDeps: BridgeLogoDeps = {
  missing: () => query<{ id: number; platform: string; external_id: string }>(
    `SELECT id, platform, external_id FROM pages WHERE avatar_url IS NULL AND channel_kind <> 'meta' AND external_id IS NOT NULL`,
  ),
  accounts: fetchBridgeAccounts,
  setLogo: inboxRepo.setAccountLogo,
};

/** Trả số gian đã điền logo. App nguồn chưa có lệnh (null) thì bỏ qua nguồn đó. */
export async function syncBridgeLogos(deps: BridgeLogoDeps = realDeps): Promise<number> {
  const pages = await deps.missing();
  const bySource = new Map<BridgeSource, typeof pages>();
  for (const p of pages) {
    const s = SOURCE_OF[p.platform];
    if (s) bySource.set(s, [...(bySource.get(s) ?? []), p]);
  }
  let filled = 0;
  for (const [source, list] of bySource) {
    const accounts = await deps.accounts(source);
    if (!accounts) continue;
    const logoOf = new Map(accounts.filter((a) => a.logo).map((a) => [a.account, a.logo!]));
    for (const p of list) {
      const logo = logoOf.get(p.external_id);
      if (!logo) continue;
      await deps.setLogo(Number(p.id), logo);
      filled++;
    }
  }
  return filled;
}

export function startBridgeLogoLoop(): () => void {
  const tick = (): void => {
    syncBridgeLogos()
      .then((n) => { if (n) logger.info({ filled: n }, 'đã điền logo gian từ app nguồn'); })
      .catch((e) => logger.warn({ err: (e as Error).name }, 'vòng điền logo gian lỗi'));
  };
  const first = setTimeout(tick, 60_000);
  const every = setInterval(tick, EVERY_MS);
  first.unref();
  every.unref();
  return () => { clearTimeout(first); clearInterval(every); };
}
