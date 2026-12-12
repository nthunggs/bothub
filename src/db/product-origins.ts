// Đọc, thay danh sách nguồn gốc sản phẩm (xách tay / tem phụ) của một bot. Tải lại file là thay toàn bộ trong một giao dịch.
import { query, withTx } from './index.js';
import type { ProductOrigin } from '../lib/product-origins.js';

export async function loadProductOrigins(botId: number): Promise<ProductOrigin[]> {
  return query<ProductOrigin>('SELECT sku, name, kind, note FROM product_origins WHERE bot_id=$1 ORDER BY id', [botId]);
}

export async function replaceProductOrigins(botId: number, items: ProductOrigin[]): Promise<number> {
  return withTx(async (cl) => {
    await cl.query('DELETE FROM product_origins WHERE bot_id=$1', [botId]);
    // Chèn theo lô 500 dòng
    for (let i = 0; i < items.length; i += 500) {
      const part = items.slice(i, i + 500);
      const vals: unknown[] = [];
      const rows = part.map((o, j) => {
        vals.push(botId, o.sku, o.name, o.kind, o.note);
        const b = j * 5;
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5})`;
      });
      await cl.query(`INSERT INTO product_origins (bot_id, sku, name, kind, note) VALUES ${rows.join(',')}`, vals);
    }
    return items.length;
  });
}
