// Thẻ sản phẩm, đơn hàng của sàn: lọc thân cầu nối, route card / card-image (cầu nối giả, đệm giả), định dạng ở web. Không cần DB.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
process.env.BRIDGE_SHOPEE_URL = 'https://shopee.example';
process.env.BRIDGE_SHOPEE_SECRET = 'test-shopee-bridge-secret-0123456789';
const { CARD_TTL_MS, cardHandler, cardImageHandler, clearOrderDetailCache, getCard, getOrderDetail, sanitizeCard, sanitizeOrderDetail } = await import('../src/server/bridge-card.js');
const { verifyBridge } = await import('../src/channels/bridge/signature.js');
import type { Card, CardEntry, CardKey, CardStore } from '../src/server/bridge-card.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';
import { cardTarget, fmtMoney, moreItemsText, priceText } from '../web/src/pk/conversation/card-format';

const IMG = 'https://down-vn.img.susercontent.com/file/abc';
const item = (over: Record<string, unknown> = {}) => ({
  kind: 'item', id: '28712345678', title: 'Whey NutraBio 100% Whey 5lbs', image: IMG, price_min: 1450000, price_max: 1650000, currency: 'VND',
  url: 'https://shopee.vn/product/1/28712345678', stock: 12, status: 'NORMAL', ...over,
});
const order = (over: Record<string, unknown> = {}) => ({
  kind: 'order', id: '2612038K9ABCD', status: 'READY_TO_SHIP', status_label: 'Chờ lấy hàng', total: 1520000, currency: 'VND', created_at: 1796300000,
  items: [{ name: 'Whey', image: IMG, qty: 1, price: 1450000 }], ...over,
});

describe('lọc thẻ cầu nối trả về', () => {
  it('thẻ sản phẩm hợp lệ giữ đúng các trường hợp đồng, bỏ trường thừa', () => {
    const c = sanitizeCard('item', '28712345678', { ...item(), buyer_phone: '0912345678', secret: 'x' }) as Card;
    expect(c).toEqual(item());
    expect(Object.keys(c).sort()).toEqual(Object.keys(item()).sort());
  });
  it('sai loại, sai mã, thiếu tên hoặc không phải object thì bỏ', () => {
    expect(sanitizeCard('item', '1', item())).toBeNull();
    expect(sanitizeCard('order', '28712345678', item())).toBeNull();
    expect(sanitizeCard('item', '28712345678', item({ title: '  ' }))).toBeNull();
    expect(sanitizeCard('item', '28712345678', null)).toBeNull();
    expect(sanitizeCard('item', '28712345678', [item()])).toBeNull();
  });
  it('cắt độ dài, ảnh ngoài CDN hoặc http bị bỏ, liên kết không phải https bị bỏ', () => {
    const c = sanitizeCard('item', '28712345678', item({ title: 'a'.repeat(500), image: 'https://evil.example/x.jpg', url: 'javascript:alert(1)' })) as Card & { kind: 'item' };
    expect(c.title).toHaveLength(200);
    expect(c.image).toBeNull();
    expect(c.url).toBeNull();
    expect((sanitizeCard('item', '28712345678', item({ image: 'http://down-vn.img.susercontent.com/a.jpg' })) as Card & { kind: 'item' }).image).toBeNull();
  });
  it('giá sai kiểu thành null, chỉ có một đầu thì đầu kia lấy theo', () => {
    const c = sanitizeCard('item', '28712345678', item({ price_min: 99000, price_max: 'abc', stock: -1 })) as Card & { kind: 'item' };
    expect([c.price_min, c.price_max, c.stock]).toEqual([99000, 99000, null]);
  });
  it('đơn hàng: tối đa 5 dòng, không mang tên hay địa chỉ người mua', () => {
    const items = Array.from({ length: 8 }, (_, i) => ({ name: `SP ${i}`, image: IMG, qty: 2, price: 1000, buyer_name: 'An' }));
    const c = sanitizeCard('order', '2612038K9ABCD', { ...order({ items }), buyer_name: 'An', phone: '0912', address: 'x' }) as Card & { kind: 'order' };
    expect(c.items).toHaveLength(5);
    expect(JSON.stringify(c)).not.toMatch(/buyer|phone|address|"An"/);
    expect(c.status_label).toBe('Chờ lấy hàng');
  });
  it('đơn thiếu status_label thì lấy status', () => {
    const c = sanitizeCard('order', '2612038K9ABCD', order({ status_label: undefined })) as Card & { kind: 'order' };
    expect(c.status_label).toBe('READY_TO_SHIP');
  });
});

/** Đệm trong bộ nhớ; ageMs chỉnh tay để thử hạn. */
function memStore(): CardStore & { rows: Map<string, CardEntry>; puts: number } {
  const rows = new Map<string, CardEntry>();
  const k = (x: CardKey): string => `${x.source}|${x.account}|${x.kind}|${x.id}`;
  const s = {
    rows, puts: 0,
    async get(x: CardKey) { return rows.get(k(x)) ?? null; },
    async put(x: CardKey, card: Card) { s.puts++; rows.set(k(x), { data: card, ageMs: 0, errorAgeMs: null }); },
    async putError(x: CardKey) { const e = rows.get(k(x)); rows.set(k(x), { data: e?.data ?? null, ageMs: e?.ageMs ?? null, errorAgeMs: 0 }); },
  };
  return s;
}
const jsonRes = (o: unknown, status = 200): Response => new Response(JSON.stringify(o), { status });
const KEY: CardKey = { source: 'shopee', account: 'gymplaza', kind: 'item', id: '28712345678' };

describe('getCard', () => {
  it('gọi cầu nối có chữ ký GET trên chuỗi rỗng và đúng tham số; lần sau còn hạn không gọi nữa', async () => {
    const store = memStore();
    const calls: { url: URL; sig: boolean }[] = [];
    const fetchFn = vi.fn(async (u: URL, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      calls.push({ url: u, sig: verifyBridge(process.env.BRIDGE_SHOPEE_SECRET!, h.get('x-bot-timestamp') ?? undefined, h.get('x-bot-signature') ?? undefined, '') });
      return jsonRes({ ok: true, card: item() });
    }) as unknown as typeof fetch;
    const r1 = await getCard(KEY, { fetchFn, store });
    expect(r1.ok && r1.card.kind === 'item' && r1.card.title).toBe('Whey NutraBio 100% Whey 5lbs');
    expect(calls[0]!.sig).toBe(true);
    expect(calls[0]!.url.pathname).toBe('/internal/bot/card');
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ source: 'shopee', account: 'gymplaza', kind: 'item', id: '28712345678' });
    await getCard(KEY, { fetchFn, store });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it('nhiều yêu cầu cùng mã cùng lúc chỉ gọi cầu nối một lần', async () => {
    const store = memStore();
    const fetchFn = vi.fn(async () => jsonRes({ ok: true, card: item() })) as unknown as typeof fetch;
    await Promise.all([getCard(KEY, { fetchFn, store }), getCard(KEY, { fetchFn, store }), getCard(KEY, { fetchFn, store })]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it('quá hạn thì gọi lại; hạn sản phẩm 6 giờ, đơn 10 phút', async () => {
    const store = memStore();
    const fetchFn = vi.fn(async () => jsonRes({ ok: true, card: item() })) as unknown as typeof fetch;
    await getCard(KEY, { fetchFn, store });
    store.rows.set('shopee|gymplaza|item|28712345678', { data: item() as Card, ageMs: CARD_TTL_MS.item - 1000, errorAgeMs: null });
    await getCard(KEY, { fetchFn, store });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    store.rows.set('shopee|gymplaza|item|28712345678', { data: item() as Card, ageMs: CARD_TTL_MS.item + 1000, errorAgeMs: null });
    await getCard(KEY, { fetchFn, store });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(CARD_TTL_MS.order).toBe(10 * 60_000);
  });
  it('cầu nối lỗi: có bản cũ thì dùng bản cũ, không có thì 502 (not_found thì 404); lỗi vừa xảy ra thì không dồn gọi lại', async () => {
    const store = memStore();
    store.rows.set('shopee|gymplaza|item|28712345678', { data: item() as Card, ageMs: CARD_TTL_MS.item + 1000, errorAgeMs: null });
    const down = vi.fn(async () => { throw new Error('network'); }) as unknown as typeof fetch;
    const r = await getCard(KEY, { fetchFn: down, store });
    expect(r).toMatchObject({ ok: true, stale: true });
    await getCard(KEY, { fetchFn: down, store });
    expect(down).toHaveBeenCalledTimes(1);
    const empty = memStore();
    expect(await getCard(KEY, { fetchFn: down, store: empty })).toMatchObject({ ok: false, status: 502 });
    const nf = vi.fn(async () => jsonRes({ ok: false, error: 'not_found', retryable: false })) as unknown as typeof fetch;
    expect(await getCard(KEY, { fetchFn: nf, store: memStore() })).toMatchObject({ ok: false, status: 404 });
  });
  it('thân sai (thẻ không khớp mã) coi như lỗi, không ghi đệm', async () => {
    const store = memStore();
    const fetchFn = (async () => jsonRes({ ok: true, card: item({ id: '999' }) })) as unknown as typeof fetch;
    expect(await getCard(KEY, { fetchFn, store })).toMatchObject({ ok: false });
    expect(store.puts).toBe(0);
  });
});

describe('route card, card-image', () => {
  const store = memStore();
  const conv = (over: Record<string, unknown> = {}) => async () => ({ id: 7, channel_kind: 'shopee', platform: 'shopee', account: 'gymplaza', role: 'agent', ...over }) as never;
  const mk = (loadConv: () => Promise<never>, fetchFn?: typeof fetch): Hono<AppEnv> => {
    const a = new Hono<AppEnv>();
    a.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: String(e) }, 500)));
    a.use('*', async (c, next) => (c.set('user', { id: 1, username: 'u', display_name: 'U', role: 'agent', scopes: [] } as AuthUser), next()));
    a.get('/conversations/:id/card', cardHandler({ loadConv, fetchFn, store }));
    a.get('/conversations/:id/card-image', cardImageHandler({ loadConv, fetchFn, store }));
    return a;
  };
  beforeEach(() => store.rows.clear());

  it('trả thẻ với ảnh đổi thành địa chỉ nội bộ, không lộ địa chỉ CDN', async () => {
    const fetchFn = (async () => jsonRes({ ok: true, card: item() })) as unknown as typeof fetch;
    const r = await mk(conv(), fetchFn).request('/conversations/7/card?kind=item&id=28712345678');
    expect(r.status).toBe(200);
    const body = (await r.json()) as { card: { title: string; image: string; price_min: number } };
    expect(body.card.title).toContain('Whey');
    expect(body.card.image).toBe('/api/pk/conversation/conversations/7/card-image?kind=item&id=28712345678&i=0');
    expect(JSON.stringify(body)).not.toContain('susercontent');
  });
  it('mã sai định dạng hoặc loại lạ: 400, không gọi cầu nối', async () => {
    const fetchFn = vi.fn() as unknown as typeof fetch;
    const app = mk(conv(), fetchFn);
    for (const q of ['kind=item&id=../x', 'kind=item&id=' + 'a'.repeat(41), 'kind=voucher&id=1', 'kind=item', 'kind=item&id=a%20b']) {
      expect((await app.request(`/conversations/7/card?${q}`)).status).toBe(400);
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it('ngoài phạm vi gian hoặc không phải gian sàn: 404, không gọi cầu nối', async () => {
    const fetchFn = vi.fn() as unknown as typeof fetch;
    const denied = async () => { throw new HttpError(404, 'Không thấy hội thoại'); };
    expect((await mk(denied as never, fetchFn).request('/conversations/7/card?kind=item&id=1')).status).toBe(404);
    expect((await mk(denied as never, fetchFn).request('/conversations/7/card-image?kind=item&id=1&i=0')).status).toBe(404);
    expect((await mk(conv({ channel_kind: 'meta', platform: 'facebook' }), fetchFn).request('/conversations/7/card?kind=item&id=1')).status).toBe(404);
    expect((await mk(conv({ channel_kind: 'zalo', platform: 'zalo_oa' }), fetchFn).request('/conversations/7/card?kind=item&id=1')).status).toBe(404);
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it('cầu nối hỏng và chưa có đệm: 502 (không phải 500)', async () => {
    const fetchFn = (async () => { throw new Error('down'); }) as unknown as typeof fetch;
    expect((await mk(conv(), fetchFn).request('/conversations/7/card?kind=item&id=1')).status).toBe(502);
  });
  it('card-image: tải qua CDN cho phép với header riêng tư; chưa có thẻ đệm hoặc i vượt số dòng thì 404', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(16)]);
    const cdn = vi.fn(async () => new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } })) as unknown as typeof fetch;
    const app = mk(conv(), cdn);
    expect((await app.request('/conversations/7/card-image?kind=order&id=2612038K9ABCD&i=0')).status).toBe(404);
    store.rows.set('shopee|gymplaza|order|2612038K9ABCD', { data: sanitizeCard('order', '2612038K9ABCD', order()), ageMs: 0, errorAgeMs: null });
    const ok = await app.request('/conversations/7/card-image?kind=order&id=2612038K9ABCD&i=0');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect(ok.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(String((cdn as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0])).toBe(IMG);
    expect((await app.request('/conversations/7/card-image?kind=order&id=2612038K9ABCD&i=3')).status).toBe(404);
    expect((await app.request('/conversations/7/card-image?kind=order&id=2612038K9ABCD&i=9')).status).toBe(400);
  });
});

describe('chi tiết đơn (bấm vào thẻ đơn)', () => {
  const detail = (over: Record<string, unknown> = {}) => ({
    recipient: { name: 'N******n', phone: '******46', address: '***, Xã Gia Lâm, Thành phố Hà Nội' },
    payment_method: 'Thanh toán khi nhận hàng', buyer_note: 'Giao giờ hành chính', paid_at: 1796400300, ship_by: 1796500000,
    packages: [{ carrier: 'SPX Express', service: 'Nhanh', tracking_number: 'SPXVN00000000000X', status_label: 'Giao hàng thành công' }],
    timeline: [{ at: 1796410000, label: 'Đã lấy hàng' }, { at: 1796490000, label: 'Giao hàng thành công' }],
    ...over,
  });
  const OKEY: CardKey = { source: 'shopee', account: 'gymplaza', kind: 'order', id: '2612038K9ABCD' };
  beforeEach(() => clearOrderDetailCache());

  it('lọc: giữ đúng trường hợp đồng, mốc mới nhất trước, tối đa 5 kiện và 30 mốc', () => {
    const d = sanitizeOrderDetail({ ...detail(), secret: 'x', packages: Array.from({ length: 8 }, () => ({ carrier: 'A', extra: 1 })), timeline: Array.from({ length: 40 }, (_, i) => ({ at: 1796400000 + i, label: `m${i}` })) })!;
    expect(Object.keys(d).sort()).toEqual(['buyer_note', 'packages', 'paid_at', 'payment_method', 'recipient', 'ship_by', 'timeline']);
    expect(d.packages).toHaveLength(5);
    expect(d.packages[0]).toEqual({ carrier: 'A', service: null, tracking_number: null, status_label: null });
    expect(d.timeline).toHaveLength(30);
    expect(d.timeline[0]!.at).toBeGreaterThan(d.timeline[1]!.at);
    expect(sanitizeOrderDetail(detail()).timeline.map((t: { label: string }) => t.label)).toEqual(['Giao hàng thành công', 'Đã lấy hàng']);
    expect(sanitizeOrderDetail(undefined)).toBeNull();
    expect(sanitizeOrderDetail('x')).toBeNull();
  });

  it('người nhận chỉ nhận khi đã che (có dấu *): cầu nối lỡ gửi bản đầy đủ thì botHub bỏ trường đó; che kín hết thì không có người nhận', () => {
    const leak = sanitizeOrderDetail(detail({ recipient: { name: 'Nguyen Van A', phone: '0912345678', address: '***, Xã Gia Lâm, Hà Nội' } }))!;
    expect(leak.recipient).toEqual({ name: null, phone: null, address: '***, Xã Gia Lâm, Hà Nội' });
    expect(sanitizeOrderDetail(detail({ recipient: { name: 'Nguyen Van A', phone: '0912345678', address: '12 Phố Huế, Hà Nội' } }))!.recipient).toBeNull();
    expect(sanitizeOrderDetail(detail({ recipient: null }))!.recipient).toBeNull();
    // Mốc sai kiểu, nhãn trống bị bỏ; giờ sai thành null
    const d = sanitizeOrderDetail(detail({ timeline: [{ at: 'x', label: 'a' }, { at: 1796400000, label: '' }, { at: 1796400001, label: 'ok' }], paid_at: -1 }))!;
    expect(d.timeline).toEqual([{ at: 1796400001, label: 'ok' }]);
    expect(d.paid_at).toBeNull();
  });

  it('getOrderDetail: hỏi cầu nối kèm detail=1 có chữ ký, đệm 10 phút, ghi thẻ vào đệm để lấy ảnh; cầu nối cũ không trả detail thì detail null', async () => {
    const store = memStore();
    const urls: URL[] = [];
    const fetchFn = vi.fn(async (u: URL, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      expect(verifyBridge(process.env.BRIDGE_SHOPEE_SECRET!, h.get('x-bot-timestamp') ?? undefined, h.get('x-bot-signature') ?? undefined, '')).toBe(true);
      urls.push(u);
      return jsonRes({ ok: true, card: { ...order(), detail: detail() } });
    }) as unknown as typeof fetch;
    let now = 1_000_000;
    const r = await getOrderDetail(OKEY, { fetchFn, store }, () => now);
    expect(r.ok && r.detail?.packages[0]?.tracking_number).toBe('SPXVN00000000000X');
    expect(Object.fromEntries(urls[0]!.searchParams)).toEqual({ source: 'shopee', account: 'gymplaza', kind: 'order', id: '2612038K9ABCD', detail: '1' });
    expect(store.puts).toBe(1);
    now += CARD_TTL_MS.order - 1;
    await getOrderDetail(OKEY, { fetchFn, store }, () => now);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now += 2;
    await getOrderDetail(OKEY, { fetchFn, store }, () => now);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    clearOrderDetailCache();
    const old = (async () => jsonRes({ ok: true, card: order() })) as unknown as typeof fetch;
    const r2 = await getOrderDetail(OKEY, { fetchFn: old, store });
    expect(r2.ok && r2.detail).toBeNull();
  });

  it('getOrderDetail: cầu nối lỗi thì dùng bản cũ nếu có, không có thì 502 (not_found 404); vừa lỗi thì không gọi dồn', async () => {
    const store = memStore();
    let mode: 'ok' | 'down' | 'gone' = 'gone';
    const fetchFn = vi.fn(async () => (mode === 'ok' ? jsonRes({ ok: true, card: { ...order(), detail: detail() } }) : mode === 'gone' ? jsonRes({ ok: false, error: 'not_found' }) : jsonRes({}, 500))) as unknown as typeof fetch;
    let now = 5_000_000;
    expect(await getOrderDetail(OKEY, { fetchFn, store }, () => now)).toMatchObject({ ok: false, status: 404 });
    expect(await getOrderDetail(OKEY, { fetchFn, store }, () => now)).toMatchObject({ ok: false, status: 502 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now += 61_000;
    mode = 'ok';
    expect((await getOrderDetail(OKEY, { fetchFn, store }, () => now)).ok).toBe(true);
    now += CARD_TTL_MS.order + 1;
    mode = 'down';
    const stale = await getOrderDetail(OKEY, { fetchFn, store }, () => now);
    expect(stale.ok && stale.detail?.payment_method).toBe('Thanh toán khi nhận hàng');
  });

  it('route card?detail=1: trả thẻ (ảnh nội bộ) kèm detail; detail sai giá trị 400; thẻ sản phẩm kèm detail vẫn trả thẻ thường', async () => {
    const store = memStore();
    const fetchFn = vi.fn(async (u: URL) => jsonRes({ ok: true, card: u.searchParams.get('kind') === 'order' ? { ...order(), detail: detail() } : item() })) as unknown as typeof fetch;
    const a = new Hono<AppEnv>();
    a.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: String(e) }, 500)));
    a.use('*', async (c, next) => (c.set('user', { id: 1, username: 'u', display_name: 'U', role: 'agent', scopes: [] } as AuthUser), next()));
    a.get('/conversations/:id/card', cardHandler({ loadConv: async () => ({ id: 7, channel_kind: 'shopee', platform: 'shopee', account: 'gymplaza', role: 'agent' }) as never, fetchFn, store }));
    const r = await a.request('/conversations/7/card?kind=order&id=2612038K9ABCD&detail=1');
    expect(r.status).toBe(200);
    const body = (await r.json()) as { card: { items: { image: string }[] }; detail: { recipient: { phone: string }; timeline: unknown[] } };
    expect(body.card.items[0]!.image).toBe('/api/pk/conversation/conversations/7/card-image?kind=order&id=2612038K9ABCD&i=0');
    expect(body.detail.recipient.phone).toBe('******46');
    expect(body.detail.timeline).toHaveLength(2);
    expect(JSON.stringify(body)).not.toContain('susercontent');
    expect((await a.request('/conversations/7/card?kind=order&id=2612038K9ABCD&detail=yes')).status).toBe(400);
    const it2 = (await (await a.request('/conversations/7/card?kind=item&id=28712345678&detail=1')).json()) as Record<string, unknown>;
    expect(it2).not.toHaveProperty('detail');
  });
});

describe('định dạng thẻ ở web', () => {
  it('tiền VND kiểu vi-VN, khoảng giá, một giá, không giá', () => {
    expect(fmtMoney(1450000)).toBe('1.450.000 ₫');
    expect(fmtMoney(null)).toBe('');
    expect(priceText(1450000, 1650000)).toBe('1.450.000 ₫ - 1.650.000 ₫');
    expect(priceText(1450000, 1450000)).toBe('1.450.000 ₫');
    expect(priceText(null, 99000)).toBe('99.000 ₫');
    expect(priceText(null, null)).toBe('');
  });
  it('"+N sản phẩm" chỉ khi quá 3 dòng', () => {
    expect(moreItemsText(3)).toBe('');
    expect(moreItemsText(5)).toBe('+2 sản phẩm');
  });
  it('chọn thẻ cho tin: thẻ sản phẩm, đơn, tin thường mang mã (nhỏ), tin trơn không thẻ', () => {
    expect(cardTarget({ kind: 'item', product_id: '1', order_id: null, text: '' })).toEqual({ kind: 'item', id: '1', compact: false });
    expect(cardTarget({ kind: 'variation_card', product_id: '2', order_id: null, text: null })).toEqual({ kind: 'item', id: '2', compact: false });
    expect(cardTarget({ kind: 'order', product_id: null, order_id: 'A1', text: '' })).toEqual({ kind: 'order', id: 'A1', compact: false });
    expect(cardTarget({ kind: 'text', product_id: '3', order_id: null, text: 'giá sao shop' })).toEqual({ kind: 'item', id: '3', compact: true });
    expect(cardTarget({ kind: null, product_id: null, order_id: 'B2', text: 'đơn này' })).toEqual({ kind: 'order', id: 'B2', compact: true });
    expect(cardTarget({ kind: 'sticker', product_id: null, order_id: null, text: '' })).toBeNull();
    expect(cardTarget({ kind: 'order', product_id: null, order_id: null, text: '' })).toBeNull();
  });
});
