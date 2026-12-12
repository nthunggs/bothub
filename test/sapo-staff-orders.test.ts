// Phần Sapo cho nhân viên tạo đơn (không cần DB, không gọi mạng): tài khoản nhân viên, thống kê và đơn theo khách (lọc lại theo mã khách,
// không dùng status=any), tồn theo kho, thân đơn có nhân viên phụ trách và tên người tạo, luật chọn kho mặc định.
import { afterEach, describe, expect, it } from 'vitest';
import { buildOrderBody, buildOrderRecipientBody, CATALOG_STALE_MAX_MS, CATALOG_TTL_MS, clearSapoCache, createSapoClient, isPlaceholderCustomerName, SAPO_UNCONFIRMED_STATUS, SapoError, type OrderInput } from '../src/lib/sapo/client.js';
import { sapoOrderUrl } from '../src/server/sapo-links.js';
import { defaultLocation, DENY_MESSAGE, type OrderAccess } from '../src/server/sapo-order-access.js';

const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const cfg = () => ({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' });
afterEach(() => clearSapoCache());

describe('client Sapo: nhân viên, khách, đơn, tồn theo kho', () => {
  it('listUsers: tên "họ tên", quyền create_orders hoặc full, tài khoản tắt thì không có quyền', async () => {
    const fetchFn = (async () => res(200, { users: [
      { id: 1, first_name: 'Tùng', last_name: 'Nguyễn', email: 'a@x.vn', active: true, permissions: ['read_orders', 'create_orders', 'apply_discounts'] },
      { id: 2, first_name: '', last_name: '', email: 'b@x.vn', active: true, permissions: ['read_orders'] },
      { id: 3, first_name: 'Chủ', last_name: '', email: 'C@x.vn', active: true, account_owner: true, permissions: ['full'] },
      { id: 4, first_name: 'Nghỉ', last_name: 'Việc', active: false, permissions: ['create_orders'] },
      { id: 'x' }, 'rác',
    ] })) as unknown as typeof fetch;
    expect(await createSapoClient(cfg, fetchFn).listUsers()).toEqual([
      { id: '1', name: 'Nguyễn Tùng', active: true, can_create_orders: true, can_discount: true, email: 'a@x.vn', account_owner: false },
      { id: '2', name: 'b@x.vn', active: true, can_create_orders: false, can_discount: false, email: 'b@x.vn', account_owner: false },
      { id: '3', name: 'Chủ', active: true, can_create_orders: true, can_discount: true, email: 'c@x.vn', account_owner: true },
      { id: '4', name: 'Việc Nghỉ', active: false, can_create_orders: false, can_discount: false, email: null, account_owner: false },
    ]);
  });

  it('getCustomer: số đơn và tổng đã mua; không thấy khách thì null; mã sai không gọi mạng', async () => {
    const urls: string[] = [];
    const fetchFn = (async (url: URL) => {
      const u = new URL(String(url));
      urls.push(u.pathname);
      return u.pathname === '/admin/customers/9.json' ? res(404, {}) : res(200, { customer: { id: 5, orders_count: 3, total_spent: '5400000.0' } });
    }) as unknown as typeof fetch;
    const c = createSapoClient(cfg, fetchFn);
    expect(await c.getCustomer('5')).toEqual({ orders_count: 3, total_spent_vnd: 5400000 });
    expect(await c.getCustomer('9')).toBeNull();
    expect(await c.getCustomer('../x')).toBeNull();
    expect(urls).toEqual(['/admin/customers/5.json', '/admin/customers/9.json']);
  });

  it('listOrdersByCustomer: hỏi từng trạng thái (không status=any), bỏ đơn của khách khác, mới nhất trước, đơn huỷ nhận ra qua cancelled_on', async () => {
    const urls: URL[] = [];
    const order = (id: number, customer: number, day: string, extra: Record<string, unknown> = {}) => ({
      id, name: `SON${id}`, customer: { id: customer }, created_on: `2026-11-${day}T10:00:00Z`, total_price: '300000.0', financial_status: 'paid', fulfillment_status: 'fulfilled',
      location_id: 800006, line_items: [{ name: `SP ${id}`, quantity: 2 }], ...extra,
    });
    const fetchFn = (async (url: URL) => {
      const u = new URL(String(url));
      urls.push(u);
      const st = u.searchParams.get('status');
      if (st === 'open') return res(200, { orders: [order(1, 5, '20'), order(9, 6, '25')] });
      if (st === 'closed') return res(200, { orders: [order(2, 5, '10'), order(3, 5, '28', { cancelled_on: '2026-11-28T11:00:00Z' })] });
      return res(200, { orders: [] });
    }) as unknown as typeof fetch;
    const out = await createSapoClient(cfg, fetchFn).listOrdersByCustomer('5', 2);
    expect(out.map((o) => [o.name, o.status])).toEqual([['SON3', 'cancelled'], ['SON1', 'open']]);
    expect(out[0]).toMatchObject({ total_vnd: 300000, location_id: '800006', items: [{ title: 'SP 3', qty: 2 }], financial_status: 'paid' });
    expect(urls.map((u) => u.searchParams.get('status'))).toEqual(['open', 'closed', 'cancelled']);
    expect(urls.every((u) => u.searchParams.get('customer_id') === '5' && !u.searchParams.has('fields'))).toBe(true);
    expect(await createSapoClient(cfg, fetchFn).listOrdersByCustomer('x', 5)).toEqual([]);
  });

  it('stockAt: tồn "có thể bán" đúng kho, bỏ mã sai và dòng của kho khác; lỗi quyền ném SapoError', async () => {
    const urls: URL[] = [];
    let mode: 'ok' | 'forbidden' = 'ok';
    const fetchFn = (async (url: URL) => {
      const u = new URL(String(url));
      urls.push(u);
      if (mode === 'forbidden') return res(403, {});
      // Mã tồn kho của biến thể: biến thể 1 có mã khác mã biến thể (101), biến thể 2 trùng mã
      const m = u.pathname.match(/\/variants\/(\d+)\.json$/);
      if (m) return res(200, { variant: { id: Number(m[1]), inventory_item_id: m[1] === '1' ? 101 : Number(m[1]) } });
      return res(200, { inventory_levels: [
        { variant_id: 1, inventory_item_id: 101, location_id: 800006, available: 7, on_hand: 9, committed: 2 },
        { variant_id: 1, inventory_item_id: 101, location_id: 800007, available: 3 },
        { variant_id: 2, inventory_item_id: 2, location_id: 800006, available: -1 },
        // Sapo bỏ qua bộ lọc và trả cả dòng của sản phẩm khác: không được lấy nhầm
        { variant_id: 999, inventory_item_id: 999, location_id: 800006, available: 50 },
      ] });
    }) as unknown as typeof fetch;
    const c = createSapoClient(cfg, fetchFn);
    expect(await c.stockAt(['1', '2', 'x'], '800006')).toEqual({ '1': 7, '2': -1 });
    const levelCalls = (): URL[] => urls.filter((x) => x.pathname.endsWith('/inventory_levels.json'));
    // Lọc theo mã tồn kho (Sapo bỏ qua bộ lọc theo mã biến thể)
    expect(levelCalls()[0]!.searchParams.get('inventory_item_ids')).toBe('101,2');
    expect(levelCalls()[0]!.searchParams.get('variant_ids')).toBeNull();
    expect(await c.stockAt([], '800006')).toEqual({});
    expect(levelCalls()).toHaveLength(1);
    // Mã tồn kho đã biết thì không đọc lại biến thể
    const before = urls.length;
    await c.stockAt(['1'], '800006', { fresh: true });
    expect(urls.slice(before).filter((x) => x.pathname.includes('/variants/'))).toHaveLength(0);
    mode = 'forbidden';
    await expect(c.stockAt(['5'], '800006', { fresh: true })).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(c.stockAt(['5'], '800006', { fresh: true })).rejects.toBeInstanceOf(SapoError);
  });

  it('khách có sẵn mang tên giữ chỗ của kênh chat Sapo ("Zalo User Name") thì đặt tên theo đơn; khách có tên thật thì giữ nguyên', async () => {
    expect(['Zalo User Name', ' zalo user ', 'Facebook User Name', 'User', '', null].every((n) => isPlaceholderCustomerName(n))).toBe(true);
    expect(['Tam', 'Nguyễn Văn Users', 'Zalo Shop'].some((n) => isPlaceholderCustomerName(n))).toBe(false);
    const calls: { method: string; path: string; body: unknown }[] = [];
    const client = (first: string, last: string) => createSapoClient(cfg, (async (url: URL, init: RequestInit) => {
      calls.push({ method: init.method ?? 'GET', path: url.pathname, body: init.body ? JSON.parse(String(init.body)) : null });
      return res(200, { customer: { id: 126, first_name: first, last_name: last } });
    }) as unknown as typeof fetch);
    expect(await client('Zalo User Name', '').nameCustomerIfPlaceholder('126', 'Nguyễn Văn Tam')).toBe(true);
    expect(calls).toEqual([
      { method: 'GET', path: '/admin/customers/126.json', body: null },
      { method: 'PUT', path: '/admin/customers/126.json', body: { customer: { id: 126, first_name: 'Tam', last_name: 'Nguyễn Văn' } } },
    ]);
    calls.length = 0;
    // Tên thật có sẵn: không ghi gì lên Sapo. Tên mới cũng là tên giữ chỗ hoặc mã khách sai: không gọi mạng
    expect(await client('Hùng', 'Nguyễn').nameCustomerIfPlaceholder('126', 'Tam')).toBe(false);
    expect(calls.map((x) => x.method)).toEqual(['GET']);
    calls.length = 0;
    expect(await client('Zalo User Name', '').nameCustomerIfPlaceholder('126', 'Zalo User')).toBe(false);
    expect(await client('Zalo User Name', '').nameCustomerIfPlaceholder('abc', 'Tam')).toBe(false);
    expect(calls).toEqual([]);
  });

  it('sửa người nhận của đơn đã tạo: PUT đúng đơn với số điện thoại, ghi chú, địa chỉ giao hàng; không có địa chỉ thì không đụng địa chỉ cũ; mã đơn sai không gọi mạng', async () => {
    expect(buildOrderRecipientBody('435554452', { name: 'Nguyễn Văn Tam', phone: '0901234567', address: '12 Lê Lợi, Bến Nghé, Quận 1, TP.HCM' }, ' giao giờ hành chính ')).toEqual({
      order: { id: 435554452, phone: '0901234567', note: 'giao giờ hành chính', shipping_address: { first_name: 'Tam', last_name: 'Nguyễn Văn', phone: '0901234567', address1: '12 Lê Lợi, Bến Nghé, Quận 1', city: 'TP.HCM', province: 'TP.HCM', country: 'Vietnam' } },
    });
    expect(buildOrderRecipientBody('1', { name: 'Tam', phone: '0901234567', address: null }, null)).toEqual({ order: { id: 1, phone: '0901234567', note: '' } });
    const calls: { method: string; path: string; body: unknown }[] = [];
    const c = createSapoClient(cfg, (async (url: URL, init: RequestInit) => {
      calls.push({ method: init.method ?? 'GET', path: url.pathname, body: init.body ? JSON.parse(String(init.body)) : null });
      return res(200, { order: { id: 435554452, total_price: 2720000 } });
    }) as unknown as typeof fetch);
    expect(await c.updateOrderRecipient('435554452', { name: 'Tam', phone: '0901234567', address: null }, 'gọi trước khi giao')).toEqual({ total_vnd: 2720000 });
    expect(calls).toEqual([{ method: 'PUT', path: '/admin/orders/435554452.json', body: { order: { id: 435554452, phone: '0901234567', note: 'gọi trước khi giao' } } }]);
    await expect(c.updateOrderRecipient('../x', { name: 'Tam', phone: '0901234567', address: null }, null)).rejects.toBeInstanceOf(SapoError);
    expect(calls).toHaveLength(1);
  });

  it('đệm 60 giây cho lịch sử mua: lần hai không gọi lại Sapo; tạo khách tươi khi Duyệt', async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return res(200, { customers: [{ id: 5, phone: '0901234567' }] });
    }) as unknown as typeof fetch;
    const c = createSapoClient(cfg, fetchFn);
    expect(await c.findCustomerByPhone('0901234567', { fresh: false })).toBe('5');
    expect(await c.findCustomerByPhone('0901234567', { fresh: false })).toBe('5');
    expect(calls).toBe(1);
    expect(await c.findCustomerByPhone('0901234567')).toBe('5');
    expect(calls).toBe(2);
  });
});

describe('client Sapo: gửi lại không kèm nhân viên, đọc đủ trang, tồn theo nhóm', () => {
  const input: OrderInput = {
    customerId: '77', locationId: '800006', customer: { name: 'Nguyễn Thị Lan', phone: '0901234567', address: '12 Lê Lợi, Bến Nghé, TP.HCM' },
    lines: [{ variant_id: '9001', qty: 2 }], note: null, idempotencyKey: 'abc-123', conversationId: 42, assigneeSapoUserId: '111', creatorName: 'Tùng',
  };
  const posts = (statuses: (number | 'network')[]) => {
    const bodies: Record<string, unknown>[] = [];
    const fetchFn = (async (_url: URL, init: RequestInit = {}) => {
      bodies.push(JSON.parse(String(init.body)).order);
      const st = statuses[bodies.length - 1] ?? 201;
      if (st === 'network') throw new TypeError('fetch failed');
      return st === 201 ? res(201, { order: { id: 5, name: 'SON5', total_price: '100.0' } }) : res(st, { errors: { assignee_id: ['x'] } });
    }) as unknown as typeof fetch;
    return { bodies, client: createSapoClient(cfg, fetchFn) };
  };

  it('Sapo từ chối 422 khi có nhân viên: gửi lại đúng một lần không kèm assignee_id, tên người tạo thành thẻ của đơn', async () => {
    const { bodies, client } = posts([422, 201]);
    expect(await client.createOrder(input)).toMatchObject({ id: '5' });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toHaveProperty('assignee_id', 111);
    expect(bodies[1]).not.toHaveProperty('assignee_id');
    expect(String(bodies[0]!.tags)).not.toContain('Tạo bởi');
    expect(String(bodies[1]!.tags)).toContain('Tạo bởi Tùng');
    // Gửi lại vẫn bị từ chối: báo lỗi, không gửi lần ba
    const again = posts([422, 422]);
    await expect(again.client.createOrder(input)).rejects.toMatchObject({ kind: 'invalid' });
    expect(again.bodies).toHaveLength(2);
  });

  it('lỗi 5xx hoặc mất kết nối (không rõ kết quả) và 422 khi không có nhân viên: không gửi lại', async () => {
    for (const st of [500, 'network'] as const) {
      const r = posts([st, 201]);
      await expect(r.client.createOrder(input)).rejects.toMatchObject({ unknownOutcome: true });
      expect(r.bodies, String(st)).toHaveLength(1);
    }
    const none = posts([422, 201]);
    await expect(none.client.createOrder({ ...input, assigneeSapoUserId: null })).rejects.toMatchObject({ kind: 'invalid' });
    expect(none.bodies).toHaveLength(1);
  });

  it('listUsers đọc đủ các trang đến trang ngắn; trả sai dạng thì báo lỗi', async () => {
    const pages: string[] = [];
    const mk = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: from + i, first_name: 'A', last_name: 'B', active: true, permissions: [] }));
    const fetchFn = (async (url: URL) => {
      const u = new URL(String(url));
      pages.push(`${u.searchParams.get('page')}/${u.searchParams.get('limit')}`);
      const page = Number(u.searchParams.get('page'));
      return res(200, { users: page === 1 ? mk(1, 250) : page === 2 ? mk(251, 3) : [] });
    }) as unknown as typeof fetch;
    expect((await createSapoClient(cfg, fetchFn).listUsers())).toHaveLength(253);
    expect(pages).toEqual(['1/250', '2/250']);
    const bad = (async () => res(200, { users: 'lỗi' })) as unknown as typeof fetch;
    await expect(createSapoClient(cfg, bad).listUsers()).rejects.toBeInstanceOf(SapoError);
  });

  it('stockAt hỏi từng nhóm tối đa 10 biến thể; cặp biến thể-kho không có dòng thì không có khoá (chưa rõ, không phải 0)', async () => {
    const sizes: number[] = [];
    const fetchFn = (async (url: URL) => {
      const u = new URL(String(url));
      const m = u.pathname.match(/\/variants\/(\d+)\.json$/);
      if (m) return res(200, { variant: { id: Number(m[1]), inventory_item_id: Number(m[1]) } });
      const ids = (u.searchParams.get('inventory_item_ids') ?? '').split(',');
      sizes.push(ids.length);
      // Biến thể số lẻ không có dòng tồn ở kho này
      return res(200, { inventory_levels: ids.filter((i) => Number(i) % 2 === 0).map((i) => ({ variant_id: Number(i), location_id: 800006, available: Number(i) })) });
    }) as unknown as typeof fetch;
    const ids = Array.from({ length: 20 }, (_, i) => String(i + 1));
    const out = await createSapoClient(cfg, fetchFn).stockAt(ids, '800006');
    expect(sizes).toEqual([10, 10]);
    expect(Object.keys(out)).toHaveLength(10);
    expect(out['2']).toBe(2);
    expect('1' in out).toBe(false);
  });

  it('findCustomerSummary: lấy số đơn và tổng đã mua từ kết quả tìm khách; thiếu thì null', async () => {
    const fetchFn = (async () => res(200, { customers: [
      { id: 5, phone: '0911111111', orders_count: 9 },
      { id: 6, phone: '+84 901 234 567', orders_count: 4, total_spent: '1200000.0' },
    ] })) as unknown as typeof fetch;
    const c = createSapoClient(cfg, fetchFn);
    expect(await c.findCustomerSummary('0901234567')).toEqual({ id: '6', orders_count: 4, total_spent_vnd: 1200000 });
    expect(await c.findCustomerSummary('0911111111')).toEqual({ id: '5', orders_count: 9, total_spent_vnd: null });
    expect(await c.findCustomerSummary('0988888888')).toBeNull();
  });
});

describe('client Sapo: tồn theo kho, ảnh, giảm giá và phí giao hàng', () => {
  it('listInventoryAt: đọc hết các trang với location_ids, bỏ dòng của kho khác', async () => {
    const urls: URL[] = [];
    const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ variant_id: from + i, location_id: 800006, available: from + i }));
    const fetchFn = (async (url: URL) => {
      const u = new URL(String(url));
      urls.push(u);
      const page = Number(u.searchParams.get('page'));
      return res(200, { inventory_levels: page === 1 ? rows(1, 250) : [...rows(251, 3), { variant_id: 9, location_id: 1, available: 99 }] });
    }) as unknown as typeof fetch;
    const m = await createSapoClient(cfg, fetchFn).listInventoryAt('800006');
    expect(m.size).toBe(253);
    expect(m.get('253')).toBe(253);
    expect(urls.map((u) => `${u.searchParams.get('location_ids')}/${u.searchParams.get('limit')}/${u.searchParams.get('page')}`)).toEqual(['800006/250/1', '800006/250/2']);
    expect(urls.every((u) => !u.searchParams.has('location_id'))).toBe(true);
  });

  it('danh mục kèm ảnh: ảnh liệt kê biến thể, không thì ảnh theo image_id, không thì ảnh đầu; chỉ nhận https bizweb.dktcdn.net', async () => {
    const img = (id: number, path: string, variantIds: number[] = []) => ({ id, src: `https://bizweb.dktcdn.net/100/1/products/${path}`, position: id, variant_ids: variantIds });
    const fetchFn = (async () => res(200, { products: [
      { id: 1, title: 'Whey', images: [img(10, 'a.jpg', [101]), img(11, 'b.jpg'), img(12, 'c.jpg')], variants: [
        { id: 101, title: 'Chocolate', price: '100', sku: 'S1', inventory_management: 'bizweb', inventory_quantity: 3, image_id: 11 },
        { id: 102, title: 'Vani', price: '100', sku: 'S2', image_id: 11 },
        { id: 103, title: 'Default Title', price: '100', sku: 'S3' },
      ] },
      { id: 2, title: 'Không ảnh', variants: [{ id: 201, title: 'x', price: '100' }] },
      { id: 3, title: 'Ảnh lạ', images: [{ id: 1, src: 'https://evil.example/x.jpg', variant_ids: [] }, { id: 2, src: 'http://bizweb.dktcdn.net/y.jpg' }], variants: [{ id: 301, title: 'y', price: '100' }] },
    ] })) as unknown as typeof fetch;
    const cat = await createSapoClient(cfg, fetchFn).listCatalog();
    const by = (id: string) => cat.find((v) => v.variant_id === id)!;
    expect(by('101')).toMatchObject({ image_url: 'https://bizweb.dktcdn.net/100/1/products/a.jpg', variant: 'Chocolate' });
    expect(by('102').image_url).toBe('https://bizweb.dktcdn.net/100/1/products/b.jpg');
    expect(by('103')).toMatchObject({ image_url: 'https://bizweb.dktcdn.net/100/1/products/a.jpg', variant: null });
    expect(by('201').image_url).toBeNull();
    expect(by('301').image_url).toBeNull();
  });

  it('danh mục: hỏi cùng lúc chỉ đọc Sapo một lần; quá hạn thì trả ngay bản cũ và làm mới ở nền; quá cũ thì chờ bản mới', async () => {
    let calls = 0;
    let price = '100';
    let t = 0;
    const fetchFn = (async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 5));
      return res(200, { products: [{ id: 1, title: 'Whey', variants: [{ id: 101, title: 'Chocolate', price }] }] });
    }) as unknown as typeof fetch;
    const c = createSapoClient(cfg, fetchFn, () => t);
    const [a, b] = await Promise.all([c.listCatalog(), createSapoClient(cfg, fetchFn, () => t).listCatalog()]);
    expect(calls).toBe(1);
    expect(a).toBe(b);
    // Quá hạn đệm: trả ngay giá cũ, lượt làm mới chạy ở nền
    t = CATALOG_TTL_MS + 1;
    price = '120';
    expect((await c.listCatalog())[0]!.price_vnd).toBe(100);
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toBe(2);
    expect((await c.listCatalog())[0]!.price_vnd).toBe(120);
    expect(calls).toBe(2);
    // Quá cũ: chờ bản mới
    t += CATALOG_STALE_MAX_MS + 1;
    price = '150';
    expect((await c.listCatalog())[0]!.price_vnd).toBe(150);
    expect(calls).toBe(3);
  });

  it('thân đơn: discount_codes và shipping_lines đúng dạng đã thử, chỉ khi > 0', () => {
    const base: OrderInput = {
      customerId: '77', locationId: '800006', customer: { name: 'Nguyễn Thị Lan', phone: '0901234567', address: '12 Lê Lợi, Bến Nghé, TP.HCM' },
      lines: [{ variant_id: '9001', qty: 2 }], note: null, idempotencyKey: 'abc-123', conversationId: 42,
    };
    const o = (extra: Partial<OrderInput>) => (buildOrderBody({ ...base, ...extra }) as { order: Record<string, unknown> }).order;
    expect(o({ discountVnd: 5000, shippingFeeVnd: 30000 })).toMatchObject({
      discount_codes: [{ code: 'botHub', amount: 5000, type: 'fixed_amount' }],
      shipping_lines: [{ title: 'Phí giao hàng', price: 30000, code: 'custom' }],
      ...SAPO_UNCONFIRMED_STATUS,
    });
    expect(o({ discountVnd: 0, shippingFeeVnd: 0 })).not.toHaveProperty('discount_codes');
    expect(o({})).not.toHaveProperty('shipping_lines');
    expect(o({ shippingFeeVnd: 10000 })).not.toHaveProperty('discount_codes');
  });
});

describe('thân đơn Sapo có nhân viên', () => {
  const input: OrderInput = {
    customerId: '77', locationId: '800006', customer: { name: 'Nguyễn Thị Lan', phone: '0901234567', address: '12 Lê Lợi, Bến Nghé, TP.HCM' },
    lines: [{ variant_id: '9001', qty: 2 }], note: 'giao chiều', idempotencyKey: 'abc-123', conversationId: 42,
  };
  it('có nhân viên: gửi assignee_id, ghi chú chỉ còn chữ nhân viên gõ; chưa có thì không gửi assignee_id', () => {
    const withStaff = (buildOrderBody({ ...input, assigneeSapoUserId: '111', creatorName: 'Tùng' }) as { order: Record<string, unknown> }).order;
    expect(withStaff).toMatchObject({ assignee_id: 111, location_id: 800006, ...SAPO_UNCONFIRMED_STATUS });
    expect(withStaff.note).toBe('giao chiều');
    expect(withStaff.source_identifier).toBe('botHub-42');
    const plain = (buildOrderBody(input) as { order: Record<string, unknown> }).order;
    expect(plain).not.toHaveProperty('assignee_id');
    expect(plain.note).toBe('giao chiều');
  });
});

describe('kho mặc định và lý do từ chối', () => {
  const access = (locations: string[], preferredLocation: string | null = null): OrderAccess => ({ canCreate: locations.length > 0, locations, preferredLocation, sapoUserId: '1', denyReason: null } as OrderAccess);
  it('kho của gian nếu được phép, không thì kho đầu tiên; không có kho thì null', () => {
    expect(defaultLocation(access(['800006', '800007']), '800007')).toBe('800007');
    expect(defaultLocation(access(['800006', '800007']), '800008')).toBe('800006');
    expect(defaultLocation(access(['800006']), null)).toBe('800006');
    expect(defaultLocation(access([]), '800006')).toBeNull();
  });
  it('gian không gắn kho được phép: dùng kho chính của người đó thay vì kho mã nhỏ nhất', () => {
    // Nhân viên Sài Gòn: 4 kho, kho chính là kho tổng; kho mã nhỏ nhất là một cửa hàng không có tồn
    const sg = access(['29015', '344869', '800005', '911546'], '911546');
    expect(defaultLocation(sg, null)).toBe('911546');
    expect(defaultLocation(sg, '800006')).toBe('911546');
    expect(defaultLocation(sg, '344869')).toBe('344869');
    expect(defaultLocation(access(['29015', '911546'], '49'), null)).toBe('29015');
  });
  it('mỗi lý do có câu báo tiếng Việt chỉ đường sang Cài đặt', () => {
    for (const m of Object.values(DENY_MESSAGE)) expect(m).toContain('Cài đặt');
  });
});

describe('đơn của khách: bỏ trùng giữa các danh sách trạng thái, địa chỉ xem đơn', () => {
  it('đơn đã huỷ có ở cả closed và cancelled chỉ hiện một lần, giữ nhãn huỷ', async () => {
    clearSapoCache();
    const o = (id: number, extra: Record<string, unknown> = {}) => ({ id, name: `SON${id}`, customer: { id: 5 }, created_on: `2026-11-0${id}T10:00:00Z`, total_price: '100.0', line_items: [], ...extra });
    const fetchFn = (async (url: URL) => {
      const st = new URL(String(url)).searchParams.get('status');
      if (st === 'closed') return res(200, { orders: [o(1), o(2, { cancelled_on: '2026-11-02T11:00:00Z' })] });
      if (st === 'cancelled') return res(200, { orders: [o(2, { cancelled_on: '2026-11-02T11:00:00Z' })] });
      return res(200, { orders: [o(3)] });
    }) as unknown as typeof fetch;
    const out = await createSapoClient(cfg, fetchFn).listOrdersByCustomer('5', 10);
    expect(out.map((x) => [x.id, x.name, x.status])).toEqual([['3', 'SON3', 'open'], ['2', 'SON2', 'cancelled'], ['1', 'SON1', 'closed']]);
  });

  it('địa chỉ xem đơn: https://<cửa hàng>.mysapo.net/admin/orders/<mã số>; thiếu cửa hàng hoặc mã không phải số thì null', () => {
    expect(sapoOrderUrl('gymplaza', '88001')).toBe('https://gymplaza.mysapo.net/admin/orders/88001');
    expect(sapoOrderUrl('gymplaza', 88001)).toBe('https://gymplaza.mysapo.net/admin/orders/88001');
    expect(sapoOrderUrl(null, '88001')).toBeNull();
    expect(sapoOrderUrl('gymplaza', null)).toBeNull();
    expect(sapoOrderUrl('gymplaza', '../x')).toBeNull();
  });
});
