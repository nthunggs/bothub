// Nhân viên tự tạo đơn Sapo trong màn hội thoại, và xem lịch sử mua của khách. Gắn dưới /api/pk/conversation cùng draft-orders.ts
// (cùng đơn nháp, cùng chốt an toàn khi Duyệt). Ngoài phạm vi gian là 404 như mọi lệnh hội thoại.
// - Tạo đơn: cần quyền tạo đơn (orderAccess) và kho nằm trong kho được phân (403 nếu không, chưa có lệnh nào tới Sapo). Không phụ thuộc cờ order_bot của gian.
// - Mỗi hội thoại một đơn nháp đang mở: đã có thì trả đơn đó. Đơn nhân viên lập đánh dấu đã sửa để bot không ghi đè.
// - Tìm sản phẩm trên danh mục Sapo đã đệm, tồn là "có thể bán" của kho đang chọn.
// - Lịch sử mua đọc Sapo qua đệm 60 giây của client; chỉ xem, ai thấy hội thoại cũng xem được. Không ghi log tên, số điện thoại, địa chỉ.
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query } from '../../db/index.js';
import { sapoClientFor } from '../../inbox/order-bot/index.js';
import { normalizeVnPhone, SapoError, sapoErrorText, type SapoClient } from '../../lib/sapo/client.js';
import { toSyncedOrder } from '../../lib/sapo/order-tags.js';
import { audit } from '../audit.js';
import type { AppEnv } from '../auth-middleware.js';
import { storeKeyOf } from '../order-stock.js';
import { sapoOrderUrl, storeOfConfig } from '../sapo-links.js';
import { findProductGroups, productTitle, stockAtLocation } from '../product-search.js';
import { assertCanCreate, assertLocationAllowed, defaultLocation, orderAccess } from '../sapo-order-access.js';
import { HttpError, idParam, parseBody, parseQuery } from '../util.js';
import { loadDraft, pageOf, publicDraft, sapoOfPage, variantIdSchema, type DraftOrderDeps } from './draft-orders.js';
import { guard, loadConv } from './inbox.js';
import { resolveAddress } from '../../lib/sapo/address-units.js';

/** Số đơn gần nhất hiện ở lịch sử mua */
export const HISTORY_ORDERS = 10;

const createSchema = z.object({ location_id: variantIdSchema.optional() });
const productsQuery = z.object({ q: z.string().trim().max(100).default(''), location_id: variantIdSchema.optional() });
const customerQuery = z.object({ phone: z.string().trim().max(20).optional() });
const historyQuery = z.object({ phone: z.string().trim().max(20).optional(), /** live=1: bỏ bảng đã đồng bộ, hỏi Sapo trực tiếp (nút "Làm mới") */ live: z.literal('1').optional() });

/** Đệm kết quả lịch sử mua (5 phút) và tên kho (5 phút), có giới hạn kích thước như đệm đọc của client */
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX = 500;
interface Cached<T> { at: number; value: T }
const historyCache = new Map<string, Cached<Record<string, unknown>>>();
const customerCache = new Map<string, Cached<Record<string, unknown>>>();
const locationsCache = new Map<string, Cached<Map<string, string>>>();
function cacheGet<T>(m: Map<string, Cached<T>>, key: string): T | null {
  const hit = m.get(key);
  return hit && Date.now() - hit.at < CACHE_TTL_MS ? hit.value : null;
}
function cacheSet<T>(m: Map<string, Cached<T>>, key: string, value: T): void {
  if (m.size >= CACHE_MAX) m.clear();
  m.set(key, { at: Date.now(), value });
}
export function clearPurchaseHistoryCache(): void {
  historyCache.clear();
  customerCache.clear();
  locationsCache.clear();
  manualLookups.clear();
}
async function locationNames(store: string, sapo: SapoClient): Promise<Map<string, string>> {
  const hit = cacheGet(locationsCache, store);
  if (hit) return hit;
  const names = new Map((await sapo.listLocations({ fresh: false }).catch(() => [])).map((l) => [l.id, l.name]));
  if (names.size) cacheSet(locationsCache, store, names);
  return names;
}

/** Số lần tra số điện thoại nhập tay tối đa mỗi người mỗi giờ (đếm trong bộ nhớ, mất khi khởi động lại) */
export const MANUAL_LOOKUPS_PER_HOUR = 60;
const manualLookups = new Map<number, { start: number; n: number }>();
function takeManualLookup(userId: number): void {
  const now = Date.now();
  const cur = manualLookups.get(userId);
  if (!cur || now - cur.start >= 3_600_000) {
    manualLookups.set(userId, { start: now, n: 1 });
    return;
  }
  if (cur.n >= MANUAL_LOOKUPS_PER_HOUR) throw new HttpError(429, `Bạn đã tra số điện thoại nhập tay ${MANUAL_LOOKUPS_PER_HOUR} lần trong một giờ. Đợi một lúc rồi tra tiếp.`);
  cur.n += 1;
}

const sapoFail = (e: unknown, fallback: string): HttpError => new HttpError(502, e instanceof SapoError ? sapoErrorText(e, false) : fallback);

interface SyncedRow {
  sapo_order_id: string; name: string; created_on: Date; total_vnd: string; status: string; cancelled: boolean; financial_status: string | null; fulfillment_status: string | null;
  location_id: string | null; items: { title: string; qty: number }[]; synced_at: Date;
}

/**
 * Lịch sử mua từ bảng đơn đã đồng bộ (cùng dạng trả lời như hỏi Sapo, kèm source 'synced' và giờ đồng bộ). Tổng và số đơn tính trên các đơn chưa huỷ đã đồng bộ.
 * Tên kho lấy từ danh sách worker lưu theo cửa hàng, nên không gọi Sapo. Chưa có dòng nào thì null (hỏi Sapo như trước).
 */
async function syncedHistory(convId: number, phone: string | null, configEnc: string | null): Promise<Record<string, unknown> | null> {
  const rows = await query<SyncedRow>(
    `SELECT sapo_order_id::text AS sapo_order_id, name, created_on, total_vnd::text AS total_vnd, status, cancelled, financial_status, fulfillment_status, location_id::text AS location_id, items, synced_at
     FROM conversation_sapo_orders WHERE conversation_id=$1 ORDER BY created_on DESC, sapo_order_id DESC LIMIT 200`,
    [convId],
  );
  if (!rows.length) return null;
  let names: Record<string, string> = {};
  const store = configEnc ? storeOfConfig(configEnc) : null;
  if (store) names = (await one<{ locations: Record<string, string> | null }>('SELECT locations FROM sapo_order_sync WHERE store=$1', [store]))?.locations ?? {};
  const live = rows.filter((r) => !r.cancelled);
  return {
    available: true, phone_known: phone !== null, phone, source: 'synced', synced_at: new Date(Math.max(...rows.map((r) => new Date(r.synced_at).getTime()))).toISOString(),
    customer: { orders_count: live.length, total_spent_vnd: live.reduce((a, r) => a + Number(r.total_vnd), 0) },
    orders: rows.slice(0, HISTORY_ORDERS).map((r) => ({
      name: r.name, sapo_order_url: sapoOrderUrl(store, r.sapo_order_id), created_on: new Date(r.created_on).toISOString(), total_vnd: Number(r.total_vnd), status: r.cancelled ? 'cancelled' : r.status,
      financial_status: r.financial_status, fulfillment_status: r.fulfillment_status, location_name: r.location_id ? (names[r.location_id] ?? null) : null, items: r.items,
    })),
  };
}

const addressUnitsSchema = z.object({ address: z.string().max(300).optional(), province_code: z.string().regex(/^[A-Za-z0-9]{1,10}$/).optional() });

export function staffOrderRoutes(deps: DraftOrderDeps = {}): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const fetchFn = deps.fetchFn ?? fetch;

  /**
   * Danh mục địa chỉ của Sapo cho ô chọn Tỉnh/Thành, Phường/Xã: mọi tỉnh; phường (kèm quận/huyện) của một tỉnh; và kết quả dò dòng địa chỉ
   * đang có để điền sẵn các ô. POST để dòng địa chỉ của khách nằm trong thân yêu cầu, không nằm trên đường dẫn (không vào nhật ký truy cập).
   */
  r.post('/conversations/:id/address-units', async (c) => {
    const convId = idParam(c);
    const body = await parseBody(c, addressUnitsSchema);
    await loadConv(convId, c.get('user'));
    const sapo = sapoOfPage(await pageOf(convId), fetchFn);
    const units = await sapo.listAddressUnits().catch((e: unknown) => { throw sapoFail(e, 'Chưa đọc được danh mục địa chỉ từ Sapo'); });
    const resolved = body.address?.trim() ? resolveAddress(body.address, units) : null;
    const provinceCode = body.province_code ?? resolved?.province?.code ?? null;
    const districtName = new Map(units.districts.filter((d) => d.province_code === provinceCode).map((d) => [d.code, d.name]));
    const wards = provinceCode
      ? units.wards.filter((w) => w.province_code === provinceCode).map((w) => ({ code: w.code, name: w.name, district_code: w.district_code, district: districtName.get(w.district_code) ?? '' }))
      : [];
    c.header('Cache-Control', 'private, no-store');
    return c.json({ provinces: units.provinces, wards, resolved });
  });

  /** Nhân viên bấm "Tạo đơn": lập đơn nháp nguồn staff với kho đã chọn (mặc định kho của gian nếu được phép, không thì kho đầu tiên của người đó). */
  r.post('/conversations/:id/order', async (c) => {
    const convId = idParam(c);
    const body = await parseBody(c, createSchema);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    const page = await pageOf(convId);
    sapoOfPage(page, fetchFn); // gian không tạo đơn Sapo được (sàn, bot chưa nối Sapo): 400
    const access = await orderAccess(user);
    assertCanCreate(access);
    const locationId = body.location_id ?? defaultLocation(access, page.sapo_location_id)!;
    assertLocationAllowed(access, locationId);
    // Điền sẵn tên và số điện thoại khách đã có ở hồ sơ hội thoại
    const known = await one<{ customer_name: string | null; customer_phone: string | null; customer_address: string | null }>('SELECT customer_name, customer_phone, customer_address FROM conversations WHERE id=$1', [convId]);
    // Một hội thoại một đơn nháp đang mở (chỉ mục duy nhất): đang có thì không tạo thêm, trả đơn đó
    const made = await one<{ id: string }>(
      `INSERT INTO draft_orders (conversation_id, page_id, source, created_by, location_id, customer_name, customer_phone, address, staff_edited_at, idempotency_key)
       VALUES ($1,$2,'staff',$3,$4,$5,$6,$8,now(),$7) ON CONFLICT DO NOTHING RETURNING id`,
      [convId, conv.page_id, user.id, locationId, known?.customer_name?.trim().slice(0, 100) || null, normalizeVnPhone(known?.customer_phone), randomUUID(), known?.customer_address?.trim().slice(0, 300) || null],
    );
    const draftId = made ? Number(made.id) : Number((await one<{ id: string }>("SELECT id FROM draft_orders WHERE conversation_id=$1 AND status='draft'", [convId]))?.id);
    if (!draftId) throw new HttpError(409, 'Không tạo được đơn nháp, thử lại');
    if (made) await audit(user.id, 'DRAFT_ORDER_CREATE', 'draft_order', draftId, undefined, { conversation_id: convId, location_id: locationId, source: 'staff' });
    c.header('Cache-Control', 'private, no-store');
    return c.json({ created: !!made, draft: await publicDraft(await loadDraft(convId, draftId)) }, made ? 201 : 200);
  });

  /**
   * Tìm sản phẩm theo tên hoặc SKU, hoàn toàn trong bộ nhớ: danh mục Sapo đã đệm (kèm ảnh) và bản đồ tồn của kho đang chọn (không gọi Sapo mỗi lần gõ).
   * q trống: danh sách mặc định gồm hàng còn ở kho này, nhiều nhất trước. stock_ready=false khi bản đồ tồn của kho đang tải lần đầu (giao diện hỏi lại sau ~1,5 giây).
   */
  r.get('/conversations/:id/order/products', async (c) => {
    const convId = idParam(c);
    const q = parseQuery(c, productsQuery);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    const page = await pageOf(convId);
    const sapo = sapoOfPage(page, fetchFn);
    const access = await orderAccess(user);
    assertCanCreate(access);
    const locationId = q.location_id ?? defaultLocation(access, page.sapo_location_id)!;
    assertLocationAllowed(access, locationId);
    c.header('Cache-Control', 'private, no-store');
    try {
      const found = await findProductGroups(sapo, page.price_config_enc!, locationId, q.q);
      return c.json({
        stock_ready: found.stock_ready,
        products: found.items.map((v) => ({
          id: v.variant_id, title: v.title, sku: v.sku, variant: v.variant ?? null, price_vnd: v.price_vnd, image_url: v.image_url ?? null,
          stock_at_location: stockAtLocation(v, found.stock),
          product_id: v.product_id ?? v.variant_id, product_title: productTitle(v), hit: found.hits.has(v.variant_id),
        })),
      });
    } catch (e) {
      throw sapoFail(e, 'Không tìm được sản phẩm trên Sapo');
    }
  });

  /**
   * Khách cũ trên Sapo cho màn tạo đơn (nhân viên gõ xong số điện thoại, hoặc để trống: lấy số đã lưu ở hội thoại, không có thì số trên đơn Sapo mới nhất của hội thoại): số hồ sơ Sapo có đúng số này, hồ sơ chính (nhiều đơn nhất) với số đơn, tổng đã mua,
   * tên, địa chỉ đã lưu (tối đa 5), và đơn chưa huỷ tạo trong 24 giờ qua. Trả thêm phone (số dùng để tra) và source (input | conversation | order); không trả email, mã khách; đệm 5 phút theo cửa hàng và số;
   * không ghi số vào nhật ký. Sapo lỗi: found=false kèm error=true, màn tạo đơn vẫn dùng bình thường. Cần quyền tạo đơn như các lệnh đơn khác.
   */
  r.get('/conversations/:id/order/customer', async (c) => {
    const convId = idParam(c);
    const q = parseQuery(c, customerQuery);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    const page = await pageOf(convId);
    const sapo = sapoOfPage(page, fetchFn);
    assertCanCreate(await orderAccess(user));
    c.header('Cache-Control', 'private, no-store');
    // Số dùng để tra, theo thứ tự: số nhân viên vừa gõ, số đã lưu ở hội thoại, số trên đơn Sapo chưa huỷ mới nhất đã khớp hội thoại (đọc đơn đó trên Sapo)
    let phone: string | null = null;
    let source: 'input' | 'conversation' | 'order' = 'input';
    if (q.phone) {
      phone = normalizeVnPhone(q.phone);
      if (!phone) throw new HttpError(400, 'Số điện thoại chưa đúng dạng (10 số, vd 0901234567)');
    } else {
      phone = normalizeVnPhone((await one<{ customer_phone: string | null }>('SELECT customer_phone FROM conversations WHERE id=$1', [convId]))?.customer_phone);
      source = 'conversation';
      if (!phone) {
        source = 'order';
        const last = await one<{ id: string }>('SELECT sapo_order_id::text AS id FROM conversation_sapo_orders WHERE conversation_id=$1 AND NOT cancelled ORDER BY created_on DESC LIMIT 1', [convId]);
        try {
          const o = last ? toSyncedOrder(await sapo.getOrder(last.id)) : null;
          phone = o && !o.cancelled && o.phones.length === 1 ? o.phones[0]! : null;
        } catch {
          return c.json({ found: false, error: true });
        }
      }
    }
    if (!phone) return c.json({ found: false });
    const key = `${storeKeyOf(page.price_config_enc!)}|${phone}`;
    const cached = cacheGet(customerCache, key);
    if (cached) return c.json({ ...cached, phone, source });
    try {
      const profiles = await sapo.findCustomerProfiles(phone);
      if (!profiles.length) {
        const none = { found: false };
        cacheSet(customerCache, key, none);
        return c.json({ ...none, phone, source });
      }
      const main = [...profiles].sort((a, b) => b.orders_count - a.orders_count)[0]!;
      const orders = main.orders_count > 0 ? await sapo.listOrdersByCustomer(main.id, 5) : [];
      const since = Date.now() - 24 * 3_600_000;
      const recent = orders.find((o) => o.status !== 'cancelled' && o.created_on && Date.parse(o.created_on) >= since);
      let by = recent?.by_name ?? null;
      // Chỉ có mã tài khoản Sapo của người tạo: tra tên trong botHub (người đã gắn tài khoản Sapo)
      if (recent && !by && recent.by_id) by = (await one<{ n: string | null }>('SELECT COALESCE(sapo_user_name, display_name) AS n FROM users WHERE sapo_user_id=$1', [recent.by_id]))?.n ?? null;
      const result = {
        found: true, profiles: profiles.length, orders_count: main.orders_count, total_spent_vnd: main.total_spent_vnd, name: main.name, addresses: main.addresses,
        recent_order: recent ? { name: recent.name, created_on: recent.created_on, by, sapo_order_url: sapoOrderUrl(storeOfConfig(page.price_config_enc), recent.id) } : null,
      };
      cacheSet(customerCache, key, result);
      return c.json({ ...result, phone, source });
    } catch {
      return c.json({ found: false, error: true });
    }
  });

  /**
   * Lịch sử mua của khách trên Sapo: số đơn, tổng đã mua, tối đa 10 đơn gần nhất. Ai thấy hội thoại đều xem theo số đã lưu ở hồ sơ hội thoại.
   * Tra số khác (tham số phone) chỉ người có quyền trả lời hội thoại này; mỗi lần ghi nhật ký (chỉ mã hội thoại, không ghi số) và tối đa
   * MANUAL_LOOKUPS_PER_HOUR lần mỗi giờ mỗi người. Gian có bot chưa nối Sapo: available=false. Kết quả đệm 5 phút theo cửa hàng và số.
   */
  r.get('/conversations/:id/purchase-history', async (c) => {
    const convId = idParam(c);
    const q = parseQuery(c, historyQuery);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    c.header('Cache-Control', 'private, no-store');
    let phone: string | null = null;
    if (q.phone) {
      try {
        guard(conv, user, 'reply');
      } catch {
        throw new HttpError(403, 'Bạn chưa được tra số điện thoại khác trên hội thoại này.');
      }
      phone = normalizeVnPhone(q.phone);
      if (!phone) throw new HttpError(400, 'Số điện thoại chưa đúng dạng (10 số, vd 0901234567)');
      takeManualLookup(user.id);
      await audit(user.id, 'PURCHASE_HISTORY_LOOKUP', 'conversation', convId, undefined, { conversation_id: convId });
    } else {
      phone = normalizeVnPhone((await one<{ customer_phone: string | null }>('SELECT customer_phone FROM conversations WHERE id=$1', [convId]))?.customer_phone);
    }
    const page = await pageOf(convId);
    // Hội thoại đã có đơn Sapo đồng bộ về (worker 15 phút): trả từ bảng, không gọi Sapo. Số nhập tay và nút "Làm mới" (live=1) hỏi Sapo trực tiếp.
    if (!q.phone && q.live !== '1') {
      const synced = await syncedHistory(convId, phone, page.price_config_enc);
      if (synced) return c.json(synced);
    }
    const sapo = page.price_source === 'sapo' && page.price_config_enc ? sapoClientFor({ price_source: 'sapo', price_config_enc: page.price_config_enc }, fetchFn) : null;
    if (!sapo) return c.json({ available: false, phone_known: phone !== null, phone, customer: null, orders: [] });
    if (!phone) return c.json({ available: true, phone_known: false, phone: null, customer: null, orders: [] });
    const store = storeKeyOf(page.price_config_enc!);
    const cached = q.live === '1' ? null : cacheGet(historyCache, `${store}|${phone}`);
    if (cached) return c.json(cached);
    try {
      // Mọi hồ sơ Sapo có đúng số này (một số có thể có nhiều hồ sơ khách): gộp đơn, bỏ trùng theo mã đơn, cộng số đơn và tổng của các hồ sơ
      const profiles = (await sapo.findCustomerProfiles(phone)).slice(0, 3);
      let result: Record<string, unknown>;
      if (!profiles.length) {
        result = { available: true, phone_known: true, phone, customer: null, orders: [], source: 'live' };
      } else {
        const [lists, names] = await Promise.all([Promise.all(profiles.map((p) => sapo.listOrdersByCustomer(p.id, HISTORY_ORDERS))), locationNames(store, sapo)]);
        const byId = new Map<string, (typeof lists)[number][number]>();
        for (const o of lists.flat()) if (!byId.has(o.id || `${o.name}|${o.created_on}`)) byId.set(o.id || `${o.name}|${o.created_on}`, o);
        const merged = [...byId.values()].sort((a, b) => Date.parse(b.created_on ?? '') - Date.parse(a.created_on ?? ''));
        const alive = merged.filter((o) => o.status !== 'cancelled');
        // Sapo chỉ cộng đơn đã thanh toán vào total_spent nên đơn chờ thu tiền cho ra 0đ: tổng hiện ra là giá trị các đơn chưa huỷ, không thấp hơn tổng Sapo trả
        const sapoSpent = profiles.reduce((a, p) => a + p.total_spent_vnd, 0);
        const sapoCount = profiles.reduce((a, p) => a + p.orders_count, 0);
        result = {
          available: true, phone_known: true, phone, source: 'live',
          customer: { orders_count: Math.max(sapoCount, alive.length), total_spent_vnd: Math.max(sapoSpent, alive.reduce((a, o) => a + o.total_vnd, 0)), profiles: profiles.length },
          orders: merged.slice(0, HISTORY_ORDERS).map(({ id, location_id, by_name: _byName, by_id: _byId, ...o }) => ({ ...o, sapo_order_url: sapoOrderUrl(storeOfConfig(page.price_config_enc), id), location_name: location_id ? (names.get(location_id) ?? null) : null })),
        };
      }
      cacheSet(historyCache, `${store}|${phone}`, result);
      return c.json(result);
    } catch (e) {
      throw sapoFail(e, 'Không đọc được lịch sử mua từ Sapo');
    }
  });

  return r;
}
