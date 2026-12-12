// Dữ liệu của bot tư vấn và tạo đơn trong Postgres: nguồn gốc mã sản phẩm, giỏ nháp, đơn nháp. Công cụ của bot chỉ đi qua
// giao diện OrderBotStore (test dùng bản trong bộ nhớ). Không ghi log nội dung; tên, số điện thoại, địa chỉ chỉ nằm trong bảng.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { one, query, withTx } from '../../db/index.js';

export type CatalogSource = 'sapo' | 'bridge';

/** Một sản phẩm/biến thể công cụ đã trả trong hội thoại (nguồn gốc mã). */
export interface SeenItem {
  source: CatalogSource;
  item_id: string;
  product_id: string | null;
  title: string;
  sku: string | null;
  price_vnd: number | null;
  stock: number | null;
}

export interface CartLine {
  variant_id: string;
  product_id: string | null;
  sku: string | null;
  title: string;
  price_vnd: number;
  qty: number;
  /** Giảm giá trên mỗi đơn vị của dòng đơn nháp (nhân viên đặt, 0 = không giảm) và lý do; giỏ của bot không có */
  discount_vnd?: number;
  discount_reason?: string | null;
}

export interface DraftCustomer {
  name: string;
  phone: string;
  address: string;
  note: string | null;
}

export type SaveDraftResult =
  | { ok: true; id: number; created: boolean; total_vnd: number; lines: CartLine[] }
  | { ok: false; reason: 'empty_cart' | 'approving' | 'staff_edited'; id?: number };

export interface OrderBotStore {
  rememberSeen(convId: number, items: SeenItem[]): Promise<void>;
  getSeen(convId: number, source: CatalogSource, itemId: string): Promise<SeenItem | null>;
  cart(convId: number): Promise<CartLine[]>;
  /** Ghi một dòng giỏ (thêm mới hoặc đặt lại số lượng) */
  setCartLine(convId: number, line: CartLine): Promise<void>;
  removeCartLine(convId: number, variantId: string): Promise<boolean>;
  /** Mã đơn Sapo của các đơn bot lập trong chính hội thoại này và nhân viên đã duyệt, mới nhất trước */
  approvedSapoOrderIds(convId: number, limit: number): Promise<string[]>;
  /** Số lần tra đơn không khớp của hội thoại trong 1 giờ qua */
  lookupFailuresLastHour(convId: number): Promise<number>;
  recordLookupFailure(convId: number): Promise<void>;
  /** Tạo hoặc cập nhật đơn nháp đang mở của hội thoại từ giỏ hiện tại */
  saveDraftFromCart(convId: number, pageId: number, customer: DraftCustomer): Promise<SaveDraftResult>;
}

/** Số dòng nguồn gốc giữ lại cho mỗi hội thoại (mới nhất) */
export const PROVENANCE_CAP = 200;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export const lineTotal = (lines: Pick<CartLine, 'price_vnd' | 'qty'>[]): number => lines.reduce((a, l) => a + l.price_vnd * l.qty, 0);
/** Tổng giảm giá của các dòng (mỗi đơn vị × số lượng) */
export const lineDiscountTotal = (lines: Pick<CartLine, 'discount_vnd' | 'qty'>[]): number => lines.reduce((a, l) => a + (l.discount_vnd ?? 0) * l.qty, 0);
/** Tiền hàng sau giảm giá từng dòng: (giá − giảm) × số lượng */
export const netLineTotal = (lines: Pick<CartLine, 'price_vnd' | 'discount_vnd' | 'qty'>[]): number => lines.reduce((a, l) => a + (l.price_vnd - (l.discount_vnd ?? 0)) * l.qty, 0);

function toLine(r: Record<string, unknown>): CartLine {
  return {
    variant_id: String(r.variant_id), product_id: (r.product_id as string | null) ?? null, sku: (r.sku as string | null) ?? null,
    title: String(r.title), price_vnd: Number(r.price_vnd), qty: Number(r.qty),
  };
}

async function cartRows(c: Pick<pg.PoolClient, 'query'> | null, convId: number): Promise<CartLine[]> {
  const sql = 'SELECT variant_id, product_id, sku, title, price_vnd, qty FROM bot_cart_items WHERE conversation_id=$1 ORDER BY added_at, variant_id';
  const rows = c ? (await c.query(sql, [convId])).rows : await query(sql, [convId]);
  return rows.map(toLine);
}

export const dbOrderBotStore: OrderBotStore = {
  async rememberSeen(convId, items) {
    if (!items.length) return;
    await query(
      `INSERT INTO bot_seen_products (conversation_id, source, item_id, product_id, title, sku, price_vnd, stock, seen_at)
       SELECT $1, x.source, x.item_id, x.product_id, x.title, x.sku, x.price, x.stock, now()
       FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::bigint[], $8::int[]) AS x(source, item_id, product_id, title, sku, price, stock)
       ON CONFLICT (conversation_id, source, item_id) DO UPDATE SET product_id=EXCLUDED.product_id, title=EXCLUDED.title, sku=EXCLUDED.sku,
         price_vnd=EXCLUDED.price_vnd, stock=EXCLUDED.stock, seen_at=now()`,
      [convId, items.map((i) => i.source), items.map((i) => i.item_id), items.map((i) => i.product_id), items.map((i) => i.title),
        items.map((i) => i.sku), items.map((i) => i.price_vnd), items.map((i) => i.stock)],
    );
    // Giữ PROVENANCE_CAP dòng mới nhất của hội thoại
    await query(
      `DELETE FROM bot_seen_products WHERE conversation_id=$1 AND (source, item_id) IN (
         SELECT source, item_id FROM bot_seen_products WHERE conversation_id=$1 ORDER BY seen_at DESC, item_id OFFSET $2)`,
      [convId, PROVENANCE_CAP],
    );
  },
  async getSeen(convId, source, itemId) {
    const r = await one<Record<string, unknown>>(
      'SELECT source, item_id, product_id, title, sku, price_vnd, stock FROM bot_seen_products WHERE conversation_id=$1 AND source=$2 AND item_id=$3',
      [convId, source, itemId],
    );
    return r
      ? { source: r.source as CatalogSource, item_id: String(r.item_id), product_id: (r.product_id as string | null) ?? null, title: String(r.title), sku: (r.sku as string | null) ?? null, price_vnd: num(r.price_vnd), stock: num(r.stock) }
      : null;
  },
  cart: (convId) => cartRows(null, convId),
  async setCartLine(convId, l) {
    await query(
      `INSERT INTO bot_cart_items (conversation_id, variant_id, product_id, sku, title, price_vnd, qty) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (conversation_id, variant_id) DO UPDATE SET qty=EXCLUDED.qty, price_vnd=EXCLUDED.price_vnd, title=EXCLUDED.title, sku=EXCLUDED.sku, product_id=EXCLUDED.product_id`,
      [convId, l.variant_id, l.product_id, l.sku, l.title, l.price_vnd, l.qty],
    );
  },
  async removeCartLine(convId, variantId) {
    return (await query('DELETE FROM bot_cart_items WHERE conversation_id=$1 AND variant_id=$2 RETURNING 1', [convId, variantId])).length > 0;
  },
  async approvedSapoOrderIds(convId, limit) {
    const rows = await query<{ sapo_order_id: string }>(
      `SELECT sapo_order_id FROM draft_orders WHERE conversation_id=$1 AND status='approved' AND sapo_order_id IS NOT NULL
       ORDER BY approved_at DESC NULLS LAST, id DESC LIMIT $2`,
      [convId, limit],
    );
    return rows.map((r) => r.sapo_order_id);
  },
  async lookupFailuresLastHour(convId) {
    const r = await one<{ n: number }>("SELECT count(*)::int AS n FROM bot_order_lookup_failures WHERE conversation_id=$1 AND failed_at > now() - interval '1 hour'", [convId]);
    return r?.n ?? 0;
  },
  async recordLookupFailure(convId) {
    await query('INSERT INTO bot_order_lookup_failures (conversation_id) VALUES ($1)', [convId]);
  },
  async saveDraftFromCart(convId, pageId, cu) {
    return withTx(async (c) => {
      const lines = await cartRows(c, convId);
      if (!lines.length) return { ok: false, reason: 'empty_cart' } as const;
      const open = (await c.query<{ id: string; approve_started_at: Date | null; staff_edited_at: Date | null }>(
        "SELECT id, approve_started_at, staff_edited_at FROM draft_orders WHERE conversation_id=$1 AND status='draft' FOR UPDATE",
        [convId],
      )).rows[0];
      if (open?.approve_started_at) return { ok: false, reason: 'approving', id: Number(open.id) } as const;
      // Nhân viên đã sửa đơn nháp: bot không ghi đè (chỉ gắn "Cần kiểm" ở lượt)
      if (open?.staff_edited_at) return { ok: false, reason: 'staff_edited', id: Number(open.id) } as const;
      let id: number;
      if (open) {
        id = Number(open.id);
        await c.query('UPDATE draft_orders SET customer_name=$2, customer_phone=$3, address=$4, note=$5, last_error=NULL, updated_at=now() WHERE id=$1', [id, cu.name, cu.phone, cu.address, cu.note]);
        await c.query('DELETE FROM draft_order_lines WHERE draft_order_id=$1', [id]);
      } else {
        const r = await c.query<{ id: string }>(
          'INSERT INTO draft_orders (conversation_id, page_id, customer_name, customer_phone, address, note, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
          [convId, pageId, cu.name, cu.phone, cu.address, cu.note, randomUUID()],
        );
        id = Number(r.rows[0]!.id);
      }
      for (const l of lines) {
        await c.query('INSERT INTO draft_order_lines (draft_order_id, variant_id, product_id, sku, title, price_vnd, qty) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, l.variant_id, l.product_id, l.sku, l.title, l.price_vnd, l.qty]);
      }
      return { ok: true, id, created: !open, total_vnd: lineTotal(lines), lines } as const;
    });
  },
};
