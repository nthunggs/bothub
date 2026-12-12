// Đồng bộ đơn Sapo (không cần DB): đọc đơn thô (thẻ PSID, số điện thoại, huỷ, dòng hàng) và vòng đọc trang
// (lọc lại theo ngày, bỏ trùng, dừng khi trang sau bỏ qua bộ lọc).
import { describe, expect, it } from 'vitest';
import { pageIdOfTags, psidOfTags, toSyncedOrder } from '../src/lib/sapo/order-tags.js';
import { clearSapoCache, createSapoClient, sapoReadCacheSize } from '../src/lib/sapo/client.js';
import { fetchOrdersSince, PAGE_SIZE, type SyncClient } from '../src/worker/sapo-orders-sync.js';

const raw = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 5001, name: 'SON360001', created_on: '2026-12-05T03:00:00Z', total_price: '3300000.0000', status: 'open', financial_status: 'pending', fulfillment_status: null,
  location_id: 800006, tags: 'ChatOmniAI, channel_user_id_9988776655, page_id_1122334455, post_id_77', phone: '0901234567',
  customer: { phone: '+84 902 222 333' }, shipping_address: { phone: '0900 000 009', address1: 'không được lưu' }, line_items: [{ name: 'Whey Gold', quantity: 2 }], ...over,
});

describe('đọc đơn Sapo cho đồng bộ', () => {
  it('dòng hàng kèm mã sản phẩm, số lượng hiện còn và tiền hàng hiện còn (trừ giảm giá dòng và phần giảm giá cả đơn chia theo tỉ lệ); dòng đã bỏ còn 0', () => {
    const o = toSyncedOrder({
      id: 7001, name: 'SON7001', created_on: '2026-12-08T03:00:00Z', total_price: 575000, current_cart_discount_amount: 60000,
      line_items: [
        { name: 'Whey', variant_id: 11, quantity: 2, current_quantity: 2, price: 300000, total_discount: 0, discounted_unit_price: 300000 },
        { name: 'Bình', variant_id: 12, quantity: 1, current_quantity: 1, price: 250000, total_discount: 50000, discounted_unit_price: 200000 },
        { name: 'Đã bỏ', variant_id: 13, quantity: 1, current_quantity: 1, price: 100000, deleted: true },
        { name: 'Giảm còn 0', variant_id: 14, quantity: 3, current_quantity: 0, price: 100000 },
        { name: 'Không mã', quantity: 1, price: 10000 },
      ],
    })!;
    // Tiền hàng hiện còn: 600.000 + 200.000 + 10.000 = 810.000 đ; giảm cả đơn 60.000 đ chia theo tỉ lệ (44.444 và 14.815 cho hai dòng đầu)
    expect(o.items).toEqual([
      { title: 'Whey', qty: 2, variant_id: '11', live_qty: 2, net_vnd: 555556 },
      { title: 'Bình', qty: 1, variant_id: '12', live_qty: 1, net_vnd: 185185 },
      { title: 'Đã bỏ', qty: 1, variant_id: '13', live_qty: 0, net_vnd: 0 },
      { title: 'Giảm còn 0', qty: 3, variant_id: '14', live_qty: 0, net_vnd: 0 },
      { title: 'Không mã', qty: 1 },
    ]);
    // Không có discounted_unit_price: lấy giá trừ giảm giá của dòng chia theo số lượng
    expect(toSyncedOrder({ id: 7002, created_on: '2026-12-08T03:00:00Z', line_items: [{ name: 'A', variant_id: 21, quantity: 2, price: 100000, total_discount: 20000 }] })!.items)
      .toEqual([{ title: 'A', qty: 2, variant_id: '21', live_qty: 2, net_vnd: 180000 }]);
  });

  it('thẻ PSID và mã page; số điện thoại chuẩn hoá từ mọi chỗ trên đơn; chỉ giữ trường cần lưu', () => {
    expect(psidOfTags('a, channel_user_id_123, b')).toBe('123');
    expect(pageIdOfTags('page_id_456, x')).toBe('456');
    expect(psidOfTags('Bot+')).toBeNull();
    const o = toSyncedOrder(raw(), 'open')!;
    expect(o).toMatchObject({ id: '5001', name: 'SON360001', total_vnd: 3300000, status: 'open', cancelled: false, location_id: '800006', psid: '9988776655', page_tag: '1122334455', items: [{ title: 'Whey Gold', qty: 2 }] });
    expect(o.phones.sort()).toEqual(['0900000009', '0901234567', '0902222333']);
    expect(JSON.stringify({ ...o, phones: undefined })).not.toMatch(/không được lưu|090/);
  });

  it('đơn huỷ (danh sách cancelled hoặc có cancelled_on) không tính; trạng thái theo danh sách đã hỏi; thiếu mã hoặc ngày thì bỏ; tối đa 20 dòng', () => {
    expect(toSyncedOrder(raw(), 'cancelled')).toMatchObject({ status: 'cancelled', cancelled: true });
    expect(toSyncedOrder(raw({ cancelled_on: '2026-12-05T04:00:00Z' }), 'closed')).toMatchObject({ status: 'cancelled', cancelled: true });
    expect(toSyncedOrder(raw({ status: 'closed' }))).toMatchObject({ status: 'closed', cancelled: false });
    expect(toSyncedOrder(raw({ id: null }))).toBeNull();
    expect(toSyncedOrder(raw({ created_on: 'hôm qua' }))).toBeNull();
    expect(toSyncedOrder(raw({ line_items: Array.from({ length: 30 }, (_, i) => ({ title: `SP ${i}`, quantity: 1 })) }))!.items).toHaveLength(20);
  });
});

describe('vòng đọc trang đơn', () => {
  const at = (min: number): string => new Date(Date.parse('2026-12-05T10:00:00Z') - min * 60_000).toISOString();
  const order = (id: number, min: number) => raw({ id, created_on: at(min), tags: '' });
  const fake = (pages: Record<string, Record<string, unknown>[][]>, calls: string[] = []): SyncClient => ({
    listOrdersPage: async (status, page, min) => {
      calls.push(`${status}:${page}:${min ? 'min' : '-'}`);
      return pages[status]?.[page - 1] ?? [];
    },
    getOrder: async () => null,
    listLocations: async () => [],
  });
  const deps = { sleep: async () => undefined, pageDelayMs: 0 };

  it('đọc đủ ba trạng thái, trang đầy thì đọc tiếp, trang ngắn thì dừng; bỏ trùng theo mã', async () => {
    const full = Array.from({ length: PAGE_SIZE }, (_, i) => order(1000 + i, 5));
    const calls: string[] = [];
    const out = await fetchOrdersSince(fake({ open: [full, [order(1000, 5), order(2000, 6)]], closed: [[order(3000, 7)]], cancelled: [] }, calls), new Date(at(60)), deps);
    expect(out).toHaveLength(PAGE_SIZE + 2);
    expect(new Set(out.map((o) => o.id)).size).toBe(out.length);
    expect(calls).toEqual(['open:1:min', 'open:2:min', 'closed:1:min', 'cancelled:1:min']);
  });

  it('trang sau bỏ qua bộ lọc ngày (trả đơn cũ): lọc lại theo created_on và dừng ngay, không đọc hết kho đơn', async () => {
    const page1 = Array.from({ length: PAGE_SIZE }, (_, i) => order(1000 + i, i < 10 ? 5 : 600)); // có đơn cũ hơn mốc 60 phút
    const calls: string[] = [];
    const out = await fetchOrdersSince(fake({ open: [page1, [order(9999, 700)]], closed: [], cancelled: [] }, calls), new Date(at(60)), deps);
    expect(out).toHaveLength(10);
    expect(calls).toEqual(['open:1:min', 'closed:1:min', 'cancelled:1:min']);
  });

  it('trang lỗi tạm thì thử lại; có mốc trên (until) thì gửi created_on_max và bỏ đơn tạo từ mốc trên trở đi', async () => {
    let fails = 2;
    const maxSeen: (string | undefined)[] = [];
    const client: SyncClient = {
      ...fake({}),
      listOrdersPage: async (status, _page, _min, max) => {
        maxSeen.push(max);
        if (status === 'open' && fails-- > 0) throw new Error('sapo_server');
        return status === 'open' ? [order(1, 50), order(2, 10)] : [];
      },
    };
    const out = await fetchOrdersSince(client, new Date(at(60)), deps, new Date(at(30)));
    expect(out.map((o) => o.id)).toEqual(['1']);
    expect(maxSeen).toHaveLength(5); // open: 2 lần lỗi + 1 lần được, closed, cancelled
    expect(new Set(maxSeen)).toEqual(new Set([at(30)]));
  });

  it('lỗi Sapo giữa chừng ném lên (bên gọi không đẩy mốc)', async () => {
    const client: SyncClient = { ...fake({}), listOrdersPage: async (status) => { if (status === 'closed') throw new Error('sapo'); return []; } };
    await expect(fetchOrdersSince(client, new Date(at(60)), deps)).rejects.toThrow('sapo');
  });
});

describe('trang đơn của lượt đồng bộ không nằm lại trong bộ đệm đọc', () => {
  it('kéo nhiều ngày liên tiếp: bộ đệm không giữ trang đơn nào (mỗi ngày một khoá, giữ lại là hết bộ nhớ); lệnh đọc khác vẫn đệm như cũ', async () => {
    clearSapoCache();
    const res = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    let calls = 0;
    const fetchFn = (async (url: URL) => { calls++; return res(url.pathname.endsWith('/users.json') ? { users: [] } : { orders: [raw()] }); }) as unknown as typeof fetch;
    const c = createSapoClient(() => ({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' }), fetchFn);
    for (let day = 1; day <= 30; day++) {
      const d = String(day).padStart(2, '0');
      expect(await c.listOrdersPage('open', 1, `2026-11-${d}T00:00:00.000Z`, `2026-11-${d}T23:59:59.000Z`)).toHaveLength(1);
    }
    expect(calls).toBe(30);
    expect(sapoReadCacheSize()).toBe(0);
    await c.listUsers();
    expect(sapoReadCacheSize()).toBe(1);
    clearSapoCache();
  });
});
