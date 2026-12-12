// Lớp chuyển đổi nguồn giá/tồn kho theo bot. Chỉ gọi API sản phẩm, biến thể, tồn kho.
import { decrypt } from '../crypto.js';
import type { PriceSource } from './common.js';
import { createSapoSource, type SapoConfig } from './sapo-source.js';
import { createPoscakeSource, type PoscakeConfig } from './poscake-source.js';

export * from './common.js';

export interface BotPriceRow {
  id: number;
  price_source: 'none' | 'sapo' | 'poscake';
  price_config_enc: string | null;
}

/** Tạo nguồn giá cho bot. Cấu hình chỉ giải mã lúc gọi, không giữ bản rõ. */
export function getPriceSource(bot: BotPriceRow): PriceSource | null {
  if (bot.price_source === 'none' || !bot.price_config_enc) return null;
  const enc = bot.price_config_enc;
  const load = <T>(): T => JSON.parse(decrypt(enc)) as T;
  if (bot.price_source === 'sapo') return createSapoSource(() => load<SapoConfig>(), `bot${bot.id}`);
  return createPoscakeSource(() => load<PoscakeConfig>(), `bot${bot.id}`);
}
