// Doanh thu và số đơn Sapo theo ngày, theo nguồn đơn, mọi kênh (bảng sapo_daily_sales) cho Dashboard Ads.
// Mỗi 30 phút đọc lại hôm qua và hôm nay của từng kết nối Sapo; ban đêm đọc lại 7 ngày gần nhất (đơn huỷ muộn) và điền dần các ngày còn thiếu trong 30 ngày.
// Ngày tính theo giờ Việt Nam của lúc tạo đơn. Chỉ lưu số đếm và tổng tiền, không lưu thông tin khách.
import { query } from '../db/index.js';
import { listSapoConnections, sapoClientOfConnection } from '../lib/sapo/connections.js';
import type { SapoClient } from '../lib/sapo/client.js';
import { logger } from './log.js';

export const SALES_EVERY_MS = 30 * 60_000;
export const SALES_PAGE_SIZE = 250;
export const SALES_MAX_PAGES = 40;
export const SALES_HISTORY_DAYS = 30;
/** Mỗi lượt ban đêm điền tối đa chừng này ngày còn thiếu, để không chen lệnh Sapo của việc khác */
export const SALES_FILL_PER_TICK = 3;
const VN_OFFSET_MS = 7 * 3_600_000;
const STATUSES = ['open', 'closed', 'cancelled'] as const;

export type SalesClient = Pick<SapoClient, 'listOrdersPage'>;
export interface DaySales {
  source: string;
  orders: number;
  revenue: number;
  cancelled: number;
}

export const vnDay = (nowMs: number, offsetDays = 0): string => new Date(nowMs + VN_OFFSET_MS + offsetDays * 86_400_000).toISOString().slice(0, 10);
/** Khoảng thời gian (UTC) của một ngày theo giờ Việt Nam */
export const dayBounds = (day: string): { from: number; to: number } => {
  const from = Date.parse(`${day}T00:00:00+07:00`);
  return { from, to: from + 86_400_000 };
};
const isNight = (nowMs: number): boolean => {
  const h = new Date(nowMs + VN_OFFSET_MS).getUTCHours();
  return h >= 23 || h < 6;
};

/** Gộp đơn của một ngày theo nguồn đơn. Bỏ trùng theo mã đơn; đơn ngoài ngày (Sapo có khi bỏ qua bộ lọc ngày ở trang sau) bị loại. */
export function aggregateDay(orders: { raw: Record<string, unknown>; bucket: (typeof STATUSES)[number] }[], day: string): DaySales[] {
  const { from, to } = dayBounds(day);
  const seen = new Set<string>();
  const by = new Map<string, DaySales>();
  for (const { raw, bucket } of orders) {
    const id = raw.id === undefined || raw.id === null ? '' : String(raw.id);
    const created = typeof raw.created_on === 'string' ? Date.parse(raw.created_on) : NaN;
    if (!id || seen.has(id) || !Number.isFinite(created) || created < from || created >= to) continue;
    seen.add(id);
    const source = (typeof raw.source_name === 'string' ? raw.source_name : typeof raw.source === 'string' ? raw.source : '').trim().slice(0, 60);
    const row = by.get(source) ?? { source, orders: 0, revenue: 0, cancelled: 0 };
    if (bucket === 'cancelled' || raw.cancelled_on) row.cancelled++;
    else {
      const total = Number(raw.total_price);
      row.orders++;
      row.revenue += Number.isFinite(total) ? Math.round(total) : 0;
    }
    by.set(source, row);
  }
  return [...by.values()];
}

async function readDay(client: SalesClient, day: string, sleep: (ms: number) => Promise<void>): Promise<DaySales[]> {
  const { from, to } = dayBounds(day);
  const all: { raw: Record<string, unknown>; bucket: (typeof STATUSES)[number] }[] = [];
  for (const status of STATUSES) {
    for (let page = 1; page <= SALES_MAX_PAGES; page++) {
      const rows = await client.listOrdersPage(status, page, new Date(from).toISOString(), new Date(to).toISOString());
      for (const raw of rows) all.push({ raw, bucket: status });
      if (rows.length < SALES_PAGE_SIZE) break;
      await sleep(300);
    }
  }
  return aggregateDay(all, day);
}

export async function saveDay(store: string, day: string, rows: DaySales[]): Promise<void> {
  // Ghi dòng "tổng" rỗng khi ngày không có đơn, để biết ngày đó đã đọc rồi (không điền lại mãi)
  const list = rows.length ? rows : [{ source: '', orders: 0, revenue: 0, cancelled: 0 }];
  await query('DELETE FROM sapo_daily_sales WHERE store=$1 AND day=$2 AND NOT (source = ANY($3::text[]))', [store, day, list.map((r) => r.source)]);
  await query(
    `INSERT INTO sapo_daily_sales (store, day, source, orders, revenue_vnd, cancelled_orders, synced_at)
     SELECT $1, $2::date, s, o, r, c, now() FROM unnest($3::text[], $4::int[], $5::bigint[], $6::int[]) AS t(s, o, r, c)
     ON CONFLICT (store, day, source) DO UPDATE SET orders=EXCLUDED.orders, revenue_vnd=EXCLUDED.revenue_vnd, cancelled_orders=EXCLUDED.cancelled_orders, synced_at=now()`,
    [store, day, list.map((r) => r.source), list.map((r) => r.orders), list.map((r) => r.revenue), list.map((r) => r.cancelled)],
  );
}

/** Các ngày cần đọc ở lượt này: hôm qua và hôm nay; ban đêm thêm 7 ngày gần nhất và vài ngày còn thiếu trong 30 ngày. */
export function daysToRead(nowMs: number, have: Set<string>): string[] {
  const days = new Set([vnDay(nowMs, -1), vnDay(nowMs)]);
  if (isNight(nowMs)) {
    for (let i = 2; i <= 7; i++) days.add(vnDay(nowMs, -i));
    let filled = 0;
    for (let i = 8; i <= SALES_HISTORY_DAYS && filled < SALES_FILL_PER_TICK; i++) {
      const d = vnDay(nowMs, -i);
      if (!have.has(d)) {
        days.add(d);
        filled++;
      }
    }
  }
  return [...days].sort();
}

export interface SalesDeps {
  stores: () => Promise<{ store: string; client: SalesClient }[]>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const realDeps: SalesDeps = {
  stores: async () => (await listSapoConnections()).map((c) => ({ store: c.store, client: sapoClientOfConnection(c) })),
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

let running = false;

export async function syncDailySales(deps: SalesDeps = realDeps): Promise<{ stores: number; days: number }> {
  if (running) return { stores: 0, days: 0 };
  running = true;
  let days = 0;
  try {
    const stores = await deps.stores();
    for (const s of stores) {
      const have = new Set((await query<{ day: string }>('SELECT DISTINCT day::text AS day FROM sapo_daily_sales WHERE store=$1 AND day >= $2::date', [s.store, vnDay(deps.now(), -SALES_HISTORY_DAYS)])).map((r) => r.day));
      for (const day of daysToRead(deps.now(), have)) {
        try {
          await saveDay(s.store, day, await readDay(s.client, day, deps.sleep));
          days++;
        } catch (e) {
          logger.warn({ err: (e as Error).name }, 'đọc doanh thu Sapo theo ngày lỗi, lượt sau thử lại');
          break; // Sapo đang lỗi: dừng cửa hàng này, không dồn lệnh
        }
      }
    }
    if (days) logger.info({ stores: stores.length, days }, 'cập nhật doanh thu Sapo theo ngày');
    return { stores: stores.length, days };
  } finally {
    running = false;
  }
}

/** Timer không giữ tiến trình sống. Lượt đầu sau 2 phút. */
export function startSapoDailySalesLoop(): void {
  const tick = (): void => {
    syncDailySales().catch((e: unknown) => logger.warn({ err: (e as Error).name }, 'vòng doanh thu Sapo theo ngày lỗi'));
  };
  setTimeout(tick, 120_000).unref();
  setInterval(tick, SALES_EVERY_MS).unref();
}
