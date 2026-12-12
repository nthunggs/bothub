// Số liệu "Up AOV" cho tab Thống kê: số lần thẻ gợi ý hiện, số lần bấm "Chèn lời mời", và doanh số ghi nhận theo từng loại
// (upsell, cross-sell, CTKM) cho nhân viên đã mời. Số lần hiện và bấm tính theo ngày bấm (sự kiện 90 ngày gần đây cộng số đã gộp theo ngày);
// doanh số tính theo ngày đơn được duyệt, lấy từ bảng đã chốt upsell_wins (đơn mới và sản phẩm thêm trên Sapo), bỏ đơn đã huỷ trên Sapo.
import { query } from '../../db/index.js';
import type { UpsellItemKind } from '../../lib/upsell/events.js';
import { dayKey, type Range } from './time.js';

/** Trần số dòng doanh số đọc cho một lần xem (một năm của cửa hàng vài chục đơn bán thêm mỗi ngày vẫn dưới mức này) */
export const MAX_WIN_ROWS = 20_000;
/** Số dòng đối chiếu trả về giao diện (mới nhất trước) */
export const WIN_LIST_ROWS = 500;

export interface UpsellCell {
  staff: number;
  /** 'YYYY-MM-DD' theo giờ Việt Nam */
  day: string;
  shown: number;
  inserted: number;
}

export interface UpsellWin {
  id: number;
  staff: number;
  /** Lúc đơn được duyệt (ms) và ngày theo giờ Việt Nam */
  at: number;
  day: string;
  item: UpsellItemKind;
  promo_name: string | null;
  /** Khoá gộp theo đơn: mã đơn nháp, không còn thì mã đơn Sapo */
  order_key: string;
  order_name: string | null;
  title: string;
  qty: number;
  /** Tiền hàng được ghi nhận (upsell: đã trừ base_vnd là tiền hàng của sản phẩm khách đặt trước đó) */
  amount_vnd: number;
  base_vnd: number;
  /** order = đơn mới duyệt trong botHub; sapo_edit = sản phẩm thêm vào đơn cũ trên Sapo */
  source: 'order' | 'sapo_edit';
}

/** Số lần hiện và bấm theo (nhân viên, ngày) của các gian trong khoảng xem. Nhân viên đã xoá là mã 0. */
export async function upsellCells(pageIds: number[], r: Range): Promise<UpsellCell[]> {
  if (!pageIds.length) return [];
  const live = await query<UpsellCell>(
    `SELECT COALESCE(e.user_id, 0)::int AS staff, (e.at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS day,
            count(*) FILTER (WHERE e.kind = 'shown')::int AS shown,
            count(*) FILTER (WHERE e.kind = 'insert')::int AS inserted
     FROM upsell_events e
     WHERE e.page_id = ANY($1::bigint[]) AND e.at >= $2 AND e.at < $3 AND e.kind IN ('shown', 'insert')
     GROUP BY 1, 2`,
    [pageIds, new Date(r.from), new Date(r.to)],
  );
  const old = await query<UpsellCell>(
    `SELECT user_id::int AS staff, day::text AS day, shown, inserted FROM upsell_daily
     WHERE page_id = ANY($1::bigint[]) AND day >= $2::date AND day <= $3::date`,
    [pageIds, dayKey(r.from), dayKey(r.to - 1)],
  );
  return [...live, ...old];
}

/** Doanh số đã chốt của các gian, đơn duyệt trong khoảng xem, mới nhất trước. Đơn đã huỷ trên Sapo không tính. */
export async function upsellWins(pageIds: number[], r: Range): Promise<UpsellWin[]> {
  if (!pageIds.length) return [];
  const rows = await query<Omit<UpsellWin, 'at' | 'amount_vnd' | 'base_vnd'> & { at: Date; amount_vnd: string; base_vnd: string }>(
    `SELECT w.id::int AS id, COALESCE(w.user_id, 0)::int AS staff, w.at, (w.at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS day,
            w.item, w.promo_name, COALESCE('d' || w.draft_order_id::text, 's' || w.sapo_order_id, 'w' || w.id::text) AS order_key,
            COALESCE(w.sapo_order_name, w.sapo_order_id) AS order_name, w.title, w.qty, w.amount_vnd::text AS amount_vnd, w.base_vnd::text AS base_vnd, w.source
     FROM upsell_wins w
     WHERE w.page_id = ANY($1::bigint[]) AND w.at >= $2 AND w.at < $3
       AND NOT EXISTS (SELECT 1 FROM conversation_sapo_orders s WHERE w.sapo_order_id ~ '^[0-9]{1,18}$' AND s.sapo_order_id = w.sapo_order_id::bigint AND s.cancelled)
     ORDER BY w.at DESC, w.id DESC LIMIT ${MAX_WIN_ROWS}`,
    [pageIds, new Date(r.from), new Date(r.to)],
  );
  return rows.map((w) => ({ ...w, at: new Date(w.at).getTime(), amount_vnd: Number(w.amount_vnd), base_vnd: Number(w.base_vnd) }));
}

export interface UpsellCounts {
  shown: number;
  inserted: number;
  /** Số đơn và tiền hàng ghi nhận theo từng loại */
  upsell_orders: number;
  upsell_vnd: number;
  cross_orders: number;
  cross_vnd: number;
  promo_orders: number;
  promo_vnd: number;
  /** Số đơn có ít nhất một dòng được ghi nhận (một đơn có cả hai loại chỉ đếm một lần) và tổng tiền hàng ghi nhận */
  orders: number;
  total_vnd: number;
}

export interface UpsellStats {
  byStaff: ({ staff: number } & UpsellCounts)[];
  byDay: ({ day: string } & UpsellCounts)[];
  total: UpsellCounts;
}

function tally(cells: UpsellCell[], wins: UpsellWin[]): UpsellCounts {
  const vnd = (k: UpsellItemKind): number => wins.reduce((t, w) => t + (w.item === k ? w.amount_vnd : 0), 0);
  const orders = (k?: UpsellItemKind): number => new Set(wins.filter((w) => !k || w.item === k).map((w) => w.order_key)).size;
  const upsellVnd = vnd('upsell');
  const crossVnd = vnd('cross_sell');
  const promoVnd = vnd('promo');
  return {
    shown: cells.reduce((t, c) => t + c.shown, 0),
    inserted: cells.reduce((t, c) => t + c.inserted, 0),
    upsell_orders: orders('upsell'), upsell_vnd: upsellVnd,
    cross_orders: orders('cross_sell'), cross_vnd: crossVnd,
    promo_orders: orders('promo'), promo_vnd: promoVnd,
    orders: orders(), total_vnd: upsellVnd + crossVnd + promoVnd,
  };
}

/** Gộp theo nhân viên và theo ngày; `only` (nếu có) giữ lại các nhân viên được chọn. Xếp nhân viên theo doanh số ghi nhận rồi số lần hiện. */
export function groupUpsell(cells: UpsellCell[], wins: UpsellWin[], only: Set<number> | null): UpsellStats {
  const keptCells = only ? cells.filter((c) => only.has(c.staff)) : cells;
  const keptWins = only ? wins.filter((w) => only.has(w.staff)) : wins;
  const group = <K extends string | number>(key: (x: { staff: number; day: string }) => K): Map<K, { cells: UpsellCell[]; wins: UpsellWin[] }> => {
    const m = new Map<K, { cells: UpsellCell[]; wins: UpsellWin[] }>();
    const slot = (k: K): { cells: UpsellCell[]; wins: UpsellWin[] } => {
      let g = m.get(k);
      if (!g) m.set(k, (g = { cells: [], wins: [] }));
      return g;
    };
    for (const c of keptCells) slot(key(c)).cells.push(c);
    for (const w of keptWins) slot(key(w)).wins.push(w);
    return m;
  };
  return {
    byStaff: [...group((x) => x.staff)].map(([staff, g]) => ({ staff, ...tally(g.cells, g.wins) }))
      .sort((a, b) => b.total_vnd - a.total_vnd || b.shown - a.shown || a.staff - b.staff),
    byDay: [...group((x) => x.day)].map(([day, g]) => ({ day, ...tally(g.cells, g.wins) })).sort((a, b) => b.day.localeCompare(a.day)),
    total: tally(keptCells, keptWins),
  };
}
