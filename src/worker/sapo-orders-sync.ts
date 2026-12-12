// Đồng bộ ĐƠN MỚI từ Sapo về bảng conversation_sapo_orders mỗi 15 phút (không đồng bộ bảng khách: hàng trăm nghìn khách, chỉ vài chục hội thoại có số).
// Mỗi cửa hàng Sapo (gom theo bot có nguồn giá Sapo): đọc đơn tạo từ mốc trừ 30 phút chồng lấn (ba trạng thái, đủ trang), khớp với hội thoại
// (a) thẻ PSID của Sapo Social: pages.external_id = page_id_<mã>, conversations.customer_external_id = channel_user_id_<PSID>;
// (b) số điện thoại chuẩn hoá = conversations.customer_phone ở gian có bot cùng cửa hàng. Một đơn khớp nhiều hội thoại thì mỗi hội thoại một dòng.
// Ghi đè theo (hội thoại, mã đơn) nên đổi trạng thái, huỷ đều được cập nhật; mỗi lượt còn đọc lại theo mã tối đa 50 đơn chưa xong dưới 14 ngày để bắt đơn huỷ.
// - Lần đầu chưa có mốc: kéo 30 ngày, giãn ~300 ms giữa các trang để không chen lệnh Sapo của nhân viên. Hai lượt không chồng nhau.
// - Đọc theo từng khoảng một ngày, cũ trước (cửa hàng gần 1.000 đơn mỗi ngày; đọc một mạch 30 ngày là hơn 100 trang và Sapo trả lỗi ở trang sâu).
//   Xong khoảng nào ghi và đẩy mốc tới hết khoảng đó, nên lỗi hay khởi động lại giữa chừng thì lượt sau làm tiếp từ mốc. Mỗi trang thử lại tối đa 2 lần.
// - Chỉ lưu đơn khớp hội thoại, không lưu tên, số điện thoại, địa chỉ. Nhật ký một dòng mỗi lượt, chỉ có số đếm.
// - Đơn của Sapo Social (có thẻ mã Page và mã khách) còn được ghi vào chỉ mục sapo_social_orders dù khách chưa nhắn botHub, để khi khách cũ nhắn
//   lần đầu thì nối được ngay (sapo-social-orders.ts). Đơn cũ 12 tháng được kéo lùi dần vào ban đêm (backfillHistory), làm tiếp được sau khi dừng.
import { one, query } from '../db/index.js';
import { decrypt } from '../lib/crypto.js';
import { normalizeSapoStore } from '../lib/price-sources/sapo-source.js';
import type { SapoClient, SapoConfig, SapoCustomerProfile } from '../lib/sapo/client.js';
import { toSyncedOrder, type SyncedOrder } from '../lib/sapo/order-tags.js';
import { sapoClientFor } from '../inbox/order-bot/index.js';
import { fillPhones } from '../inbox/customer-phone.js';
import { linkSocialOrders, upsertSocialOrders } from './sapo-social-orders.js';
import { fillAddressesFromSapo } from './sapo-address-fill.js';
import { logger } from './log.js';

export const SYNC_EVERY_MS = 15 * 60_000;
export const OVERLAP_MS = 30 * 60_000;
export const BACKFILL_DAYS = 30;
export const PAGE_SIZE = 250;
export const WINDOW_MS = 86_400_000;
export const PAGE_RETRIES = 2;
export const MAX_PAGES_PER_STATUS = 200;
export const REFRESH_MAX = 50;
export const REFRESH_DAYS = 14;
const LOCATIONS_EVERY_MS = 6 * 3_600_000;
/** Kéo lùi đơn cũ tới chừng này ngày trước (duyệt 12 tháng, 07/12/2026) */
export const HISTORY_DAYS = 365;
/** Mỗi lượt đồng bộ ban đêm dành tối đa chừng này cho việc kéo lùi, để lượt 15 phút sau không bị chồng */
export const HISTORY_BUDGET_MS = 12 * 60_000;
/** Nối đơn cũ với hội thoại mới: kiểm mỗi phút (chỉ truy vấn DB; chỉ gọi Sapo khi có hội thoại vừa nối chưa có số điện thoại) */
export const LINK_EVERY_MS = 60_000;
const VN_OFFSET_MS = 7 * 3_600_000;
/** Ban đêm giờ Việt Nam (23:00 đến trước 06:00): lúc kéo lùi đơn cũ để không chen lệnh Sapo của nhân viên */
export const isNight = (nowMs: number): boolean => {
  const h = new Date(nowMs + VN_OFFSET_MS).getUTCHours();
  return h >= 23 || h < 6;
};
const BATCH = 500;

export type SyncClient = Pick<SapoClient, 'listOrdersPage' | 'getOrder' | 'listLocations'>;
export interface SyncStore {
  store: string;
  botIds: number[];
  client: SyncClient;
  /** Tra hồ sơ khách Sapo theo số điện thoại (để điền địa chỉ cho hội thoại); test không cần thì bỏ trống */
  profiles?: (phone: string) => Promise<SapoCustomerProfile[]>;
}
export interface SyncDeps {
  stores: () => Promise<SyncStore[]>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Giãn giữa hai lệnh Sapo liên tiếp (test đặt 0) */
  pageDelayMs: number;
}

/** Các cửa hàng Sapo của bot có nguồn giá Sapo (gom theo tên cửa hàng); cấu hình hỏng thì bỏ qua. */
async function loadStores(): Promise<SyncStore[]> {
  const bots = await query<{ id: number; price_config_enc: string }>("SELECT id, price_config_enc FROM bots WHERE price_source='sapo' AND price_config_enc IS NOT NULL ORDER BY id");
  const byStore = new Map<string, SyncStore>();
  for (const b of bots) {
    let store: string | null = null;
    try {
      store = normalizeSapoStore((JSON.parse(decrypt(b.price_config_enc)) as SapoConfig).store);
    } catch {
      store = null;
    }
    if (!store) continue;
    const hit = byStore.get(store);
    if (hit) hit.botIds.push(Number(b.id));
    else {
      const client = sapoClientFor({ price_source: 'sapo', price_config_enc: b.price_config_enc });
      if (client) byStore.set(store, { store, botIds: [Number(b.id)], client, profiles: (phone) => client.findCustomerProfiles(phone) });
    }
  }
  return [...byStore.values()];
}

export const realSyncDeps: SyncDeps = { stores: loadStores, now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), pageDelayMs: 300 };

export interface StoreResult { fetched: number; matched: number; rows: number; refreshed: number; refreshFailed: number; backfill: boolean; social: number; linked: number; historyWindows: number }

/** Một trang đơn, thử lại khi Sapo lỗi tạm (chờ lâu dần). Hết lượt thử thì ném lỗi cuối. */
async function pageWithRetry(client: SyncClient, status: 'open' | 'closed' | 'cancelled', page: number, min: string, max: string | undefined, deps: Pick<SyncDeps, 'sleep' | 'pageDelayMs'>): Promise<Record<string, unknown>[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.listOrdersPage(status, page, min, max);
    } catch (e) {
      if (attempt >= PAGE_RETRIES) throw e;
      await deps.sleep(deps.pageDelayMs * 10 * (attempt + 1));
    }
  }
}

/**
 * Đọc đơn tạo trong [`since`, `until`) (ba trạng thái, đủ trang; không có `until` thì tới hiện tại). Trang sau có khi Sapo bỏ qua bộ lọc ngày
 * nên luôn lọc lại theo created_on và bỏ trùng theo mã; Sapo trả mới nhất trước, nên một trang có đơn cũ hơn `since` là trang cuối cần đọc.
 * Lỗi Sapo sau các lần thử lại thì ném lên (bên gọi không đẩy mốc).
 */
export async function fetchOrdersSince(client: SyncClient, since: Date, deps: Pick<SyncDeps, 'sleep' | 'pageDelayMs'>, until?: Date): Promise<SyncedOrder[]> {
  const seen = new Set<string>();
  const out: SyncedOrder[] = [];
  const min = since.getTime();
  const max = until ? until.getTime() : Infinity;
  for (const status of ['open', 'closed', 'cancelled'] as const) {
    for (let page = 1; page <= MAX_PAGES_PER_STATUS; page++) {
      if (page > 1 || status !== 'open') await deps.sleep(deps.pageDelayMs);
      const list = await pageWithRetry(client, status, page, since.toISOString(), until?.toISOString(), deps);
      let reachedOlder = false;
      for (const raw of list) {
        const o = toSyncedOrder(raw, status);
        if (!o) continue;
        const at = Date.parse(o.created_on);
        if (at < min) {
          reachedOlder = true;
          continue;
        }
        if (at >= max || seen.has(o.id)) continue;
        seen.add(o.id);
        out.push(o);
      }
      if (list.length < PAGE_SIZE || reachedOlder) break;
    }
  }
  return out;
}

interface Match { conversationId: number; order: SyncedOrder; by: 'psid' | 'phone' }

/** Khớp đơn với hội thoại của các gian dùng cửa hàng này: PSID + mã page trước, rồi số điện thoại. Mỗi (hội thoại, đơn) một lần, PSID thắng. */
export async function matchOrders(botIds: number[], orders: SyncedOrder[]): Promise<Match[]> {
  const found = new Map<string, Match>();
  const psids = [...new Set(orders.flatMap((o) => (o.psid ? [o.psid] : [])))];
  if (psids.length) {
    const convs = await query<{ id: string; psid: string; page: string }>(
      `SELECT c.id, c.customer_external_id AS psid, p.external_id AS page FROM conversations c JOIN pages p ON p.id = c.page_id
       WHERE p.bot_id = ANY($1::bigint[]) AND c.customer_external_id = ANY($2::text[])`,
      [botIds, psids],
    );
    const by = new Map<string, number[]>();
    for (const c of convs) by.set(`${c.page}|${c.psid}`, [...(by.get(`${c.page}|${c.psid}`) ?? []), Number(c.id)]);
    for (const o of orders) {
      if (!o.psid || !o.page_tag) continue;
      for (const id of by.get(`${o.page_tag}|${o.psid}`) ?? []) found.set(`${id}|${o.id}`, { conversationId: id, order: o, by: 'psid' });
    }
  }
  const phones = [...new Set(orders.flatMap((o) => o.phones))];
  if (phones.length) {
    const convs = await query<{ id: string; phone: string }>(
      `SELECT c.id, c.customer_phone AS phone FROM conversations c JOIN pages p ON p.id = c.page_id WHERE p.bot_id = ANY($1::bigint[]) AND c.customer_phone = ANY($2::text[])`,
      [botIds, phones],
    );
    const by = new Map<string, number[]>();
    for (const c of convs) by.set(c.phone, [...(by.get(c.phone) ?? []), Number(c.id)]);
    for (const o of orders) for (const p of o.phones) for (const id of by.get(p) ?? []) if (!found.has(`${id}|${o.id}`)) found.set(`${id}|${o.id}`, { conversationId: id, order: o, by: 'phone' });
  }
  return [...found.values()];
}

/** Số điện thoại điền cho hội thoại khớp theo PSID: đơn chưa huỷ có đúng một số hợp lệ; mỗi hội thoại lấy số của đơn mới nhất */
export function phonesToFill(matches: Match[]): { conversationId: number; phone: string }[] {
  const out = new Map<number, { phone: string; at: number }>();
  for (const m of matches) {
    if (m.by !== 'psid' || m.order.cancelled || m.order.phones.length !== 1) continue;
    const at = Date.parse(m.order.created_on);
    const cur = out.get(m.conversationId);
    if (!cur || at > cur.at) out.set(m.conversationId, { phone: m.order.phones[0]!, at });
  }
  return [...out].map(([conversationId, v]) => ({ conversationId, phone: v.phone }));
}

/** Ghi đè các dòng khớp (theo hội thoại + mã đơn): đổi trạng thái, huỷ, tổng tiền đều được cập nhật. Trả số dòng. */
export async function upsertMatches(matches: Match[]): Promise<number> {
  let n = 0;
  for (let i = 0; i < matches.length; i += BATCH) {
    const part = matches.slice(i, i + BATCH);
    await query(
      `INSERT INTO conversation_sapo_orders (conversation_id, sapo_order_id, name, created_on, total_vnd, status, cancelled, financial_status, fulfillment_status, location_id, items, matched_by, synced_at)
       SELECT x.conv, x.oid, x.name, x.created, x.total, x.status, x.cancelled, x.fin, x.ful, x.loc, x.items::jsonb, x.by, now()
       FROM unnest($1::bigint[], $2::bigint[], $3::text[], $4::timestamptz[], $5::bigint[], $6::text[], $7::boolean[], $8::text[], $9::text[], $10::bigint[], $11::text[], $12::text[])
         AS x(conv, oid, name, created, total, status, cancelled, fin, ful, loc, items, by)
       ON CONFLICT (conversation_id, sapo_order_id) DO UPDATE SET name = EXCLUDED.name, created_on = EXCLUDED.created_on, total_vnd = EXCLUDED.total_vnd,
         status = EXCLUDED.status, cancelled = EXCLUDED.cancelled, financial_status = EXCLUDED.financial_status, fulfillment_status = EXCLUDED.fulfillment_status,
         location_id = EXCLUDED.location_id, items = EXCLUDED.items, synced_at = now(),
         matched_by = CASE WHEN EXCLUDED.matched_by = 'psid' THEN 'psid' ELSE conversation_sapo_orders.matched_by END`,
      [
        part.map((m) => m.conversationId), part.map((m) => m.order.id), part.map((m) => m.order.name), part.map((m) => m.order.created_on), part.map((m) => m.order.total_vnd),
        part.map((m) => m.order.status), part.map((m) => m.order.cancelled), part.map((m) => m.order.financial_status), part.map((m) => m.order.fulfillment_status),
        part.map((m) => m.order.location_id), part.map((m) => JSON.stringify(m.order.items)), part.map((m) => m.by),
      ],
    );
    n += part.length;
  }
  return n;
}

/** Đọc lại theo mã các đơn đã lưu chưa huỷ, chưa xong, dưới 14 ngày (tối đa 50, đơn lâu chưa làm mới trước) để bắt đơn bị huỷ hay xong. */
async function refreshOpen(client: SyncClient, deps: Pick<SyncDeps, 'sleep' | 'pageDelayMs'>): Promise<{ refreshed: number; failed: number }> {
  const due = await query<{ id: string }>(
    `SELECT sapo_order_id::text AS id FROM conversation_sapo_orders WHERE NOT cancelled AND status <> 'closed' AND created_on > now() - ($1 || ' days')::interval
     GROUP BY sapo_order_id ORDER BY min(synced_at) LIMIT $2`,
    [String(REFRESH_DAYS), REFRESH_MAX],
  );
  let refreshed = 0;
  let failed = 0;
  for (const { id } of due) {
    await deps.sleep(Math.min(deps.pageDelayMs, 100));
    try {
      const o = toSyncedOrder(await client.getOrder(id));
      if (!o) continue;
      await query(
        `UPDATE conversation_sapo_orders SET name=$2, total_vnd=$3, status=$4, cancelled=$5, financial_status=$6, fulfillment_status=$7, location_id=$8, items=$9::jsonb, synced_at=now()
         WHERE sapo_order_id=$1`,
        [id, o.name, o.total_vnd, o.status, o.cancelled, o.financial_status, o.fulfillment_status, o.location_id, JSON.stringify(o.items)],
      );
      refreshed++;
    } catch (e) {
      failed++;
      if ((e as { kind?: string }).kind === 'rate_limited') break;
    }
  }
  return { refreshed, failed };
}

/** Tên kho (mã → tên) của cửa hàng, làm mới tối đa 6 giờ một lần, để khối lịch sử mua hiện tên kho mà không gọi Sapo. Lỗi thì bỏ qua. */
async function refreshLocations(s: SyncStore, nowMs: number): Promise<void> {
  const st = await one<{ at: Date | null }>('SELECT locations_at AS at FROM sapo_order_sync WHERE store=$1', [s.store]);
  if (st?.at && nowMs - new Date(st.at).getTime() < LOCATIONS_EVERY_MS) return;
  try {
    const names = Object.fromEntries((await s.client.listLocations({ fresh: true })).map((l) => [l.id, l.name]));
    await query(
      `INSERT INTO sapo_order_sync (store, locations, locations_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (store) DO UPDATE SET locations = EXCLUDED.locations, locations_at = now()`,
      [s.store, JSON.stringify(names)],
    );
  } catch {
    // tên kho là phần phụ
  }
}

async function syncStore(s: SyncStore, deps: SyncDeps): Promise<StoreResult> {
  const runStart = new Date(deps.now());
  const state = await one<{ watermark: Date | null }>('SELECT watermark FROM sapo_order_sync WHERE store=$1', [s.store]);
  const backfill = !state?.watermark;
  let from = state?.watermark ? new Date(new Date(state.watermark).getTime() - OVERLAP_MS) : new Date(runStart.getTime() - BACKFILL_DAYS * 86_400_000);
  let fetched = 0;
  let rows = 0;
  let social = 0;
  const matched = new Set<string>();
  // Từng khoảng một ngày, cũ trước. Xong khoảng nào đẩy mốc tới hết khoảng đó; đơn tạo sát mốc được lượt sau đọc lại nhờ chồng lấn 30 phút
  while (from.getTime() < runStart.getTime()) {
    const to = new Date(Math.min(from.getTime() + WINDOW_MS, runStart.getTime()));
    const last = to.getTime() >= runStart.getTime();
    const orders = await fetchOrdersSince(s.client, from, deps, last ? undefined : to);
    social += await upsertSocialOrders(s.store, orders);
    const matches = await matchOrders(s.botIds, orders);
    rows += await upsertMatches(matches);
    // Khớp theo PSID mà hội thoại chưa có số: điền số của đơn (đơn mới nhất chưa huỷ, chỉ khi đơn có đúng một số hợp lệ); không ghi đè số đang có
    await fillPhones(phonesToFill(matches)).catch(() => 0);
    fetched += orders.length;
    for (const m of matches) matched.add(m.order.id);
    await query(
      `INSERT INTO sapo_order_sync (store, watermark, last_run_at) VALUES ($1, $2, now())
       ON CONFLICT (store) DO UPDATE SET watermark = EXCLUDED.watermark, last_run_at = now()`,
      [s.store, to],
    );
    from = to;
  }
  const refresh = await refreshOpen(s.client, deps);
  await refreshLocations(s, deps.now());
  // Ban đêm: kéo lùi thêm đơn cũ. Lỗi Sapo ở phần này không làm hỏng lượt đồng bộ đơn mới (mốc kéo lùi chỉ đẩy khi một ngày đọc xong)
  const history = isNight(deps.now())
    ? await backfillHistory(s, deps).catch((e: unknown) => {
        logger.warn({ err: (e as { kind?: string }).kind ? `sapo_${(e as { kind: string }).kind}` : (e as Error).name }, 'kéo lùi đơn Sapo cũ lỗi, lượt sau làm tiếp');
        return { windows: 0 };
      })
    : { windows: 0 };
  const link = await linkSocialOrders(s.store, s.botIds, s.client);
  return { fetched, matched: matched.size, rows, refreshed: refresh.refreshed, refreshFailed: refresh.failed, backfill, social, linked: link.linked, historyWindows: history.windows };
}

export interface HistoryResult { windows: number; fetched: number; social: number; done: boolean }

/**
 * Kéo lùi đơn cũ: từ mốc đã kéo (lần đầu là hiện tại) lùi từng ngày về HISTORY_DAYS ngày trước, ngày gần trước ngày xa.
 * Mỗi ngày đọc xong thì ghi chỉ mục Sapo Social, nối với hội thoại đang có (mã khách hoặc số điện thoại) và đẩy mốc history_from,
 * nên dừng giữa chừng (hết giờ đêm, hết ngân sách thời gian, Sapo lỗi, khởi động lại) thì lượt sau làm tiếp. `days` để test rút ngắn.
 */
export async function backfillHistory(s: SyncStore, deps: SyncDeps, days = HISTORY_DAYS, budgetMs = HISTORY_BUDGET_MS): Promise<HistoryResult> {
  const startedAt = Date.now();
  const target = deps.now() - days * 86_400_000;
  const st = await one<{ h: Date | null }>('SELECT history_from AS h FROM sapo_order_sync WHERE store=$1', [s.store]);
  let cursor = st?.h ? new Date(st.h).getTime() : deps.now();
  const out: HistoryResult = { windows: 0, fetched: 0, social: 0, done: cursor <= target };
  while (cursor > target && Date.now() - startedAt < budgetMs) {
    const from = Math.max(cursor - WINDOW_MS, target);
    const orders = await fetchOrdersSince(s.client, new Date(from), deps, new Date(cursor));
    out.social += await upsertSocialOrders(s.store, orders);
    const matches = await matchOrders(s.botIds, orders);
    await upsertMatches(matches);
    await fillPhones(phonesToFill(matches)).catch(() => 0);
    await query(
      `INSERT INTO sapo_order_sync (store, history_from) VALUES ($1, $2) ON CONFLICT (store) DO UPDATE SET history_from = EXCLUDED.history_from`,
      [s.store, new Date(from)],
    );
    cursor = from;
    out.windows++;
    out.fetched += orders.length;
    await deps.sleep(deps.pageDelayMs);
  }
  out.done = cursor <= target;
  return out;
}

let running = false;
/** Một lượt đồng bộ cho mọi cửa hàng. null = bỏ qua (không có bot Sapo, hoặc lượt trước chưa xong). */
export async function syncSapoOrders(deps: SyncDeps = realSyncDeps): Promise<StoreResult[] | null> {
  if (running) return null;
  running = true;
  try {
    const stores = await deps.stores();
    if (!stores.length) return null;
    const out: StoreResult[] = [];
    for (const s of stores) {
      try {
        const r = await syncStore(s, deps);
        out.push(r);
        logger.info({ fetched: r.fetched, matched: r.matched, rows: r.rows, refreshed: r.refreshed, refresh_failed: r.refreshFailed, backfill: r.backfill, social: r.social, linked: r.linked, history_windows: r.historyWindows }, 'đồng bộ đơn Sapo xong');
      } catch (e) {
        logger.warn({ err: (e as { kind?: string }).kind ? `sapo_${(e as { kind: string }).kind}` : (e as Error).name }, 'đồng bộ đơn Sapo lỗi, chưa đẩy mốc');
      }
    }
    return out;
  } finally {
    running = false;
  }
}

/** Nối đơn cũ trong chỉ mục với hội thoại vừa xuất hiện, cho mọi cửa hàng. Trả số dòng đơn vừa nối. */
export async function linkSocialOrdersAll(deps: Pick<SyncDeps, 'stores'> = realSyncDeps): Promise<number> {
  let linked = 0;
  for (const s of await deps.stores()) {
    const r = await linkSocialOrders(s.store, s.botIds, s.client);
    linked += r.linked;
    if (r.linked) logger.info({ linked: r.linked, conversations: r.conversations, phones: r.phones }, 'nối đơn Sapo cũ với hội thoại');
  }
  return linked;
}

/** Vòng nối đơn cũ mỗi phút: khách cũ nhắn lần đầu thì trong một phút hội thoại có số đơn, lịch sử mua và số điện thoại. */
export function startSocialLinkLoop(deps: Pick<SyncDeps, 'stores'> = realSyncDeps): () => void {
  let busy = false;
  const every = setInterval(() => {
    if (busy) return;
    busy = true;
    linkSocialOrdersAll(deps)
      .catch((e: unknown) => logger.warn({ err: (e as Error).name }, 'nối đơn Sapo cũ lỗi'))
      // Sau khi nối đơn (có thể vừa điền số điện thoại): hội thoại có số mà chưa có địa chỉ thì tra Sapo, vài hội thoại mỗi phút
      .then(async () => {
        const r = await fillAddressesFromSapo(await deps.stores());
        if (r.filled) logger.info({ checked: r.checked, filled: r.filled }, 'điền địa chỉ hội thoại từ Sapo');
      })
      .catch((e: unknown) => logger.warn({ err: (e as { kind?: string }).kind ? `sapo_${(e as { kind: string }).kind}` : (e as Error).name }, 'điền địa chỉ từ Sapo lỗi, phút sau làm tiếp'))
      .finally(() => { busy = false; });
  }, LINK_EVERY_MS);
  every.unref();
  return () => clearInterval(every);
}

export function startSapoOrdersSyncLoop(deps: SyncDeps = realSyncDeps): () => void {
  const tick = (): void => {
    syncSapoOrders(deps).catch((e: unknown) => logger.warn({ err: (e as Error).name }, 'vòng đồng bộ đơn Sapo lỗi'));
  };
  const first = setTimeout(tick, 60_000);
  const every = setInterval(tick, SYNC_EVERY_MS);
  first.unref();
  every.unref();
  return () => { clearTimeout(first); clearInterval(every); };
}
