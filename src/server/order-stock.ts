// Tồn theo kho giữ trong bộ nhớ cho màn tìm sản phẩm (xem lib/sapo/stock-map.ts). Khoá theo cửa hàng (băm cấu hình Sapo của bot) và kho.
import { createHash } from 'node:crypto';
import type { SapoClient } from '../lib/sapo/client.js';
import { stockMaps, type StockView } from '../lib/sapo/stock-map.js';

/** Khoá cửa hàng ngắn, không lộ cấu hình */
export const storeKeyOf = (configEnc: string): string => createHash('sha256').update(configEnc).digest('hex').slice(0, 16);

/** Bản đồ tồn của kho; chưa có thì bắt đầu tải (không chờ), quá hạn thì làm mới ở nền. */
export function stockViewFor(configEnc: string, sapo: SapoClient, locationId: string): StockView {
  return stockMaps.get(`${storeKeyOf(configEnc)}|${locationId}`, () => sapo.listInventoryAt(locationId));
}
