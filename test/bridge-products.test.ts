// Danh sách sản phẩm của gian sàn: lọc thân cầu nối, đệm 5 phút, gộp lượt gọi trùng, route products / product-image
// (cầu nối giả, hội thoại giả), và phần thuần của tab Sản phẩm ở web. Không cần DB.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
process.env.BRIDGE_SHOPEE_URL = 'https://shopee.example';
process.env.BRIDGE_SHOPEE_SECRET = 'test-shopee-bridge-secret-0123456789';
const { PRODUCTS_TTL_MS, clearProductsCache, getProducts, productImageHandler, productLink, productsHandler, sanitizeProducts } = await import('../src/server/bridge-products.js');
const { verifyBridge } = await import('../src/channels/bridge/signature.js');
const { bridgeReply } = await import('../src/channels/bridge/client.js');
const { sendErrorNote, sendToChannel } = await import('../src/inbox/send.js');
import { cardTarget } from '../web/src/pk/conversation/card-format';
import type { ProductsKey } from '../src/server/bridge-products.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';
import { CARD_PRODUCT_ID_RE, insertSnippet, productSnippet, shortTitle, stockText } from '../web/src/pk/conversation/product-format';

const IMG = 'https://down-vn.img.susercontent.com/file/abc';
const prod = (over: Record<string, unknown> = {}) => ({
  id: '51301411545', title: 'NutraBio Whey Isolate 2lb', image: IMG, price_min: 1290000, price_max: 1490000, currency: 'VND',
  stock: 34, status: 'normal', url: 'https://shopee.vn/product/1/51301411545', ...over,
});
const body = (products: unknown[], next: unknown = null) => ({ ok: true, next_cursor: next, products });
const jsonRes = (o: unknown, status = 200): Response => new Response(JSON.stringify(o), { status });
const KEY: ProductsKey = { source: 'shopee', account: 'gymplaza', q: '', cursor: null };

beforeEach(() => clearProductsCache());

describe('lọc danh sách sản phẩm cầu nối trả về', () => {
  it('giữ đúng các trường hợp đồng, bỏ trường thừa, giữ next_cursor', () => {
    const r = sanitizeProducts('shopee', body([{ ...prod(), cost_price: 900000, buyer_phone: '0912' }], 'abc|2'))!;
    expect(r.products).toEqual([prod()]);
    expect(Object.keys(r.products[0]!).sort()).toEqual(Object.keys(prod()).sort());
    expect(r.next_cursor).toBe('abc|2');
  });
  it('SKU app nguồn trả thì giữ (đã lọc); không có hoặc rỗng thì không có trường skus', () => {
    const r = sanitizeProducts('shopee', body([prod({ skus: [' NOW-1 ', 'now-1', '', 7] }), prod({ id: '2', skus: [] }), prod({ id: '3', skus: 'NOW-3' })]))!;
    expect(r.products[0]!.skus).toEqual(['NOW-1']);
    expect(r.products[1]).not.toHaveProperty('skus');
    expect(r.products[2]).not.toHaveProperty('skus');
  });
  it('thân sai (ok khác true, products không phải mảng, không phải object) thì null', () => {
    expect(sanitizeProducts('shopee', { ok: false, products: [] })).toBeNull();
    expect(sanitizeProducts('shopee', { ok: true, products: 'x' })).toBeNull();
    expect(sanitizeProducts('shopee', null)).toBeNull();
    expect(sanitizeProducts('shopee', [prod()])).toBeNull();
  });
  it('bỏ dòng thiếu tên, mã sai định dạng, mã trùng; mã số đổi thành chuỗi', () => {
    const r = sanitizeProducts('shopee', body([prod({ title: ' ' }), prod({ id: '../x' }), prod({ id: 123 }), prod({ id: 123, title: 'trùng' }), 'rác', null]))!;
    expect(r.products.map((p) => p.id)).toEqual(['123']);
  });
  it('cắt tên 200 ký tự, ảnh ngoài CDN bị bỏ, giá và tồn sai kiểu thành null, cursor lạ bỏ', () => {
    const r = sanitizeProducts('shopee', body([prod({ title: 'a'.repeat(500), image: 'https://evil.example/x.jpg', price_min: 'x', price_max: 99000, stock: -1 })], 'có dấu cách'))!;
    const p = r.products[0]!;
    expect(p.title).toHaveLength(200);
    expect(p.image).toBeNull();
    expect([p.price_min, p.price_max, p.stock]).toEqual([99000, 99000, null]);
    expect(r.next_cursor).toBeNull();
  });
  it('tối đa 50 sản phẩm một trang', () => {
    const many = Array.from({ length: 80 }, (_, i) => prod({ id: String(1000 + i) }));
    expect(sanitizeProducts('shopee', body(many))!.products).toHaveLength(50);
  });
  it('link: chỉ https trên tên miền của đúng sàn', () => {
    expect(productLink('shopee', 'https://shopee.vn/product/1/2')).toBe('https://shopee.vn/product/1/2');
    expect(productLink('shopee', 'https://shopee.com.my/product/1/2')).toBe('https://shopee.com.my/product/1/2');
    expect(productLink('shopee', 'https://m.shopee.vn/x')).toBe('https://m.shopee.vn/x');
    expect(productLink('tiktok_shop', 'https://shop.tiktok.com/view/product/1')).toBe('https://shop.tiktok.com/view/product/1');
    expect(productLink('tiktok_shop', 'https://www.tiktokshop.com/p/1')).toBe('https://www.tiktokshop.com/p/1');
    for (const bad of [
      'http://shopee.vn/product/1/2', 'https://shopee.vn.evil.com/x', 'https://evilshopee.vn/x', 'https://shopee.com/x', 'https://user:pw@shopee.vn/x',
      'https://shopee.vn:8443/x', 'javascript:alert(1)', 'https://shop.tiktok.com/x', 'not a url', 'https://' + 'a'.repeat(600) + '.shopee.vn',
    ]) expect(productLink('shopee', bad)).toBeNull();
    expect(productLink('tiktok_shop', 'https://shopee.vn/product/1/2')).toBeNull();
    expect(productLink('tiktok_shop', 'https://tiktok.com.evil.io/x')).toBeNull();
    expect(sanitizeProducts('shopee', body([prod({ url: 'https://evil.example/p' })]))!.products[0]!.url).toBeNull();
  });
});

describe('getProducts', () => {
  it('gọi cầu nối có chữ ký GET trên chuỗi rỗng, đúng tham số (limit 20); lần sau còn hạn không gọi nữa', async () => {
    const calls: { url: URL; sig: boolean }[] = [];
    const fetchFn = vi.fn(async (u: URL, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      calls.push({ url: u, sig: verifyBridge(process.env.BRIDGE_SHOPEE_SECRET!, h.get('x-bot-timestamp') ?? undefined, h.get('x-bot-signature') ?? undefined, '') });
      return jsonRes(body([prod()]));
    }) as unknown as typeof fetch;
    const r = await getProducts({ ...KEY, q: 'whey', cursor: 'c1' }, { fetchFn });
    expect(r).toMatchObject({ ok: true, supported: true });
    expect(calls[0]!.sig).toBe(true);
    expect(calls[0]!.url.pathname).toBe('/internal/bot/products');
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ source: 'shopee', account: 'gymplaza', limit: '20', q: 'whey', cursor: 'c1' });
    await getProducts({ ...KEY, q: 'WHEY', cursor: 'c1' }, { fetchFn });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it('khác từ khoá hoặc khác trang là khoá đệm khác; quá 5 phút thì gọi lại', async () => {
    let t = 1_000_000;
    const now = () => t;
    const fetchFn = vi.fn(async () => jsonRes(body([prod()]))) as unknown as typeof fetch;
    await getProducts(KEY, { fetchFn, now });
    await getProducts({ ...KEY, q: 'whey' }, { fetchFn, now });
    await getProducts({ ...KEY, cursor: 'p2' }, { fetchFn, now });
    expect(fetchFn).toHaveBeenCalledTimes(3);
    t += PRODUCTS_TTL_MS - 1;
    await getProducts(KEY, { fetchFn, now });
    expect(fetchFn).toHaveBeenCalledTimes(3);
    t += 2;
    await getProducts(KEY, { fetchFn, now });
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });
  it('nhiều yêu cầu cùng khoá cùng lúc chỉ gọi cầu nối một lần', async () => {
    const fetchFn = vi.fn(async () => jsonRes(body([prod()]))) as unknown as typeof fetch;
    const rs = await Promise.all([getProducts(KEY, { fetchFn }), getProducts(KEY, { fetchFn }), getProducts(KEY, { fetchFn })]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(rs.every((r) => r.ok)).toBe(true);
  });
  it('cầu nối trả 404 (chưa có lệnh) thì chưa hỗ trợ; lỗi mạng, thân sai thì lỗi và không đệm', async () => {
    const nf = vi.fn(async () => new Response('404 Not Found', { status: 404 })) as unknown as typeof fetch;
    expect(await getProducts(KEY, { fetchFn: nf })).toEqual({ ok: true, supported: false, reason: 'not_implemented' });
    clearProductsCache();
    const down = vi.fn(async () => { throw new Error('down'); }) as unknown as typeof fetch;
    expect(await getProducts(KEY, { fetchFn: down })).toEqual({ ok: false, error: 'network' });
    expect(await getProducts(KEY, { fetchFn: down })).toEqual({ ok: false, error: 'network' });
    expect(down).toHaveBeenCalledTimes(2);
    const bad = vi.fn(async () => jsonRes({ ok: true, products: 'x' })) as unknown as typeof fetch;
    expect(await getProducts(KEY, { fetchFn: bad })).toEqual({ ok: false, error: 'invalid_body' });
    const err = vi.fn(async () => jsonRes({ ok: false, error: 'rate_limited' })) as unknown as typeof fetch;
    expect(await getProducts(KEY, { fetchFn: err })).toEqual({ ok: false, error: 'rate_limited' });
  });
  it('cầu nối chưa cấu hình khoá thì chưa hỗ trợ, không gọi mạng', async () => {
    const fetchFn = vi.fn() as unknown as typeof fetch;
    expect(await getProducts({ ...KEY, source: 'tiktok_shop' }, { fetchFn })).toEqual({ ok: true, supported: false, reason: 'not_configured' });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('route products, product-image', () => {
  const conv = (over: Record<string, unknown> = {}) => async () => ({ id: 7, page_id: 3, channel_kind: 'shopee', platform: 'shopee', account: 'gymplaza', role: 'agent', ...over }) as never;
  const mk = (loadConv: () => Promise<never>, fetchFn?: typeof fetch): Hono<AppEnv> => {
    const a = new Hono<AppEnv>();
    a.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: String(e) }, 500)));
    a.use('*', async (c, next) => (c.set('user', { id: 1, username: 'u', display_name: 'U', role: 'agent', scopes: [] } as AuthUser), next()));
    a.get('/conversations/:id/products', productsHandler({ loadConv, fetchFn }));
    a.get('/conversations/:id/product-image', productImageHandler({ loadConv, fetchFn }));
    return a;
  };

  it('trả sản phẩm với ảnh đổi thành địa chỉ nội bộ, không lộ CDN; header riêng tư', async () => {
    const fetchFn = vi.fn(async () => jsonRes(body([prod(), prod({ id: '2', image: null })], 'n2'))) as unknown as typeof fetch;
    const r = await mk(conv(), fetchFn).request('/conversations/7/products?q=whey');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const b = (await r.json()) as { supported: boolean; next_cursor: string; products: { id: string; image: string | null; url: string; stock: number }[] };
    expect(b.supported).toBe(true);
    expect(b.next_cursor).toBe('n2');
    expect(b.products[0]!.image).toBe('/api/pk/conversation/conversations/7/product-image?id=51301411545');
    expect(b.products[0]!.url).toBe('https://shopee.vn/product/1/51301411545');
    expect(b.products[1]!.image).toBeNull();
    expect(JSON.stringify(b)).not.toContain('susercontent');
  });
  it('lần hai cùng từ khoá lấy từ đệm, không gọi cầu nối', async () => {
    const fetchFn = vi.fn(async () => jsonRes(body([prod()]))) as unknown as typeof fetch;
    const app = mk(conv(), fetchFn);
    expect((await app.request('/conversations/7/products?q=whey')).status).toBe(200);
    expect((await app.request('/conversations/7/products?q=%20whey%20')).status).toBe(200);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it('ngoài phạm vi gian: 404 cả danh sách lẫn ảnh, không gọi cầu nối', async () => {
    const fetchFn = vi.fn() as unknown as typeof fetch;
    const denied = async () => { throw new HttpError(404, 'Không thấy hội thoại'); };
    expect((await mk(denied as never, fetchFn).request('/conversations/7/products')).status).toBe(404);
    expect((await mk(denied as never, fetchFn).request('/conversations/7/product-image?id=1')).status).toBe(404);
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it('gian không phải Shopee, TikTok Seller: 404 có lý do rõ, không gọi cầu nối', async () => {
    const fetchFn = vi.fn() as unknown as typeof fetch;
    for (const over of [{ channel_kind: 'meta', platform: 'facebook' }, { channel_kind: 'zalo', platform: 'zalo_oa' }, { channel_kind: 'tiktok', platform: 'tiktok' }]) {
      const r = await mk(conv(over), fetchFn).request('/conversations/7/products');
      expect(r.status).toBe(404);
      expect(((await r.json()) as { error: string }).error).toContain('Shopee, TikTok Seller');
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it('cầu nối chưa có lệnh (404): 200 supported=false, giao diện báo chưa hỗ trợ', async () => {
    const fetchFn = vi.fn(async () => new Response('Not Found', { status: 404 })) as unknown as typeof fetch;
    const r = await mk(conv(), fetchFn).request('/conversations/7/products');
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ supported: false, reason: 'not_implemented', products: [], next_cursor: null });
  });
  it('cầu nối hỏng: 502; từ khoá quá 80 ký tự hoặc cursor lạ: 400, không gọi cầu nối', async () => {
    const down = (async () => { throw new Error('down'); }) as unknown as typeof fetch;
    expect((await mk(conv(), down).request('/conversations/7/products')).status).toBe(502);
    const fetchFn = vi.fn() as unknown as typeof fetch;
    const app = mk(conv(), fetchFn);
    const long = await app.request(`/conversations/7/products?q=${'a'.repeat(81)}`);
    expect(long.status).toBe(400);
    expect(((await long.json()) as { error: string }).error).toBe('Từ khoá tối đa 80 ký tự');
    expect((await app.request('/conversations/7/products?cursor=a%20b')).status).toBe(400);
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it('product-image: chỉ ảnh của sản phẩm vừa lấy, tải qua CDN cho phép với header riêng tư; mã lạ 400, chưa lấy 404', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(16)]);
    const fetchFn = vi.fn(async (u: URL | string) =>
      String(u).startsWith('https://shopee.example')
        ? jsonRes(body([prod()]))
        : new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } })) as unknown as typeof fetch;
    const app = mk(conv(), fetchFn);
    expect((await app.request('/conversations/7/product-image?id=51301411545')).status).toBe(404);
    await app.request('/conversations/7/products');
    const ok = await app.request('/conversations/7/product-image?id=51301411545');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect(ok.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(String((fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0])).toBe(IMG);
    expect((await app.request('/conversations/7/product-image?id=999')).status).toBe(404);
    expect((await app.request('/conversations/7/product-image?id=../x')).status).toBe(400);
    // Gian khác cùng mã sản phẩm không dùng được ảnh của gian này
    expect((await mk(conv({ account: 'other' }), fetchFn).request('/conversations/7/product-image?id=51301411545')).status).toBe(404);
  });
});

describe('phần thuần của tab Sản phẩm', () => {
  it('tồn kho: "Còn N", "Hết hàng", không báo thì rỗng', () => {
    expect(stockText(34)).toBe('Còn 34');
    expect(stockText(1200)).toBe('Còn 1.200');
    expect(stockText(0)).toBe('Hết hàng');
    expect(stockText(null)).toBe('');
  });
  it('tên ngắn: giữ nguyên khi ngắn, cắt ở khoảng trắng kèm "…" khi dài', () => {
    expect(shortTitle('Whey  NutraBio 2lb')).toBe('Whey NutraBio 2lb');
    const t = shortTitle('NutraBio 100% Whey Protein Isolate 5lbs vị Chocolate Peanut Butter nhập khẩu chính hãng');
    expect(t.length).toBeLessThanOrEqual(60);
    expect(t.endsWith('…')).toBe(true);
    expect(t).not.toMatch(/\s…$/);
    expect(productSnippet('Whey 2lb', 'https://shopee.vn/product/1/2')).toBe('Whey 2lb: https://shopee.vn/product/1/2');
  });
  it('chèn tại con trỏ: ô trống, cuối câu, giữa câu, con trỏ vượt độ dài', () => {
    expect(insertSnippet('', 0, 'X')).toEqual({ text: 'X', caret: 1 });
    expect(insertSnippet('Dạ shop gửi ạ', 13, 'X')).toEqual({ text: 'Dạ shop gửi ạ\nX', caret: 15 });
    expect(insertSnippet('Dạ\n', 3, 'X')).toEqual({ text: 'Dạ\nX', caret: 4 });
    expect(insertSnippet('Dạ ạ', 3, 'X')).toEqual({ text: 'Dạ \nX\nạ', caret: 5 });
    expect(insertSnippet('ab', 99, 'X')).toEqual({ text: 'ab\nX', caret: 4 });
  });
});

describe('gửi thẻ sản phẩm (phụ lục hợp đồng 03/12/2026 (6))', () => {
  const base = { source: 'shopee' as const, account: 'gymplaza', conversationId: 'c1', replyToMessageId: null, idempotencyKey: 'staff:k1', sentBy: 'staff' as const };
  const bodyOf = (f: ReturnType<typeof vi.fn>, i: number) => JSON.parse(String((f.mock.calls[i] as unknown as [URL, RequestInit])[1].body)) as Record<string, unknown>;
  it('cầu nối nhận product_id kèm text rỗng, đúng chữ ký; tin chữ thường không có trường này', async () => {
    const f = vi.fn(async (_u: URL, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      expect(verifyBridge(process.env.BRIDGE_SHOPEE_SECRET!, h.get('x-bot-timestamp') ?? undefined, h.get('x-bot-signature') ?? undefined, String(init?.body))).toBe(true);
      return jsonRes({ ok: true, message_id: 'm1' });
    });
    expect(await bridgeReply({ ...base, text: '', productId: '56765297350' }, f as unknown as typeof fetch)).toEqual({ ok: true, messageId: 'm1' });
    expect(bodyOf(f, 0)).toMatchObject({ text: '', product_id: '56765297350', sent_by: 'staff', idempotency_key: 'staff:k1' });
    await bridgeReply({ ...base, text: 'Dạ' }, f as unknown as typeof fetch);
    expect(bodyOf(f, 1)).not.toHaveProperty('product_id');
  });
  it('gửi kèm nhiều ảnh, tệp: cầu nối trả mã các tin sau ở extra_ids, botHub giữ lại để nhận ra tin dội về; giá trị lạ thì bỏ', async () => {
    const f = vi.fn(async () => jsonRes({ ok: true, message_id: 'i1', extra_ids: ['i2', '', 7, 'i3'] }));
    const att = { type: 'image' as const, name: 'a.png', mime: 'image/png', size: 10, sha256: 'a'.repeat(64), url: 'https://bot.example.com/files/out/x?exp=1&sig=a' };
    expect(await bridgeReply({ ...base, text: '', attachments: [att, att, att] }, f as unknown as typeof fetch)).toEqual({ ok: true, messageId: 'i1', extraIds: ['i2', 'i3'] });
    expect((bodyOf(f as never, 0).attachments as unknown[]).length).toBe(3);
  });
  it('app nguồn cũ trả 400 thì giữ mã http_400 để hộp thư báo chưa hỗ trợ', async () => {
    const f = (async () => jsonRes({ error: 'bad request' }, 400)) as unknown as typeof fetch;
    expect(await bridgeReply({ ...base, text: '', productId: '1' }, f)).toMatchObject({ ok: false, error: 'http_400' });
  });
  it('lớp gửi từ chối thẻ ở Meta, Zalo, bình luận TikTok và mã không phải số, không gọi mạng', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const req = { account: 'a', conversationExternalId: 'c', replyToMessageId: null, text: '', idempotencyKey: 'k', sentBy: 'staff' as const };
    for (const [channel, platform, productId] of [['meta', 'facebook', '1'], ['zalo', 'zalo_oa', '1'], ['tiktok', 'tiktok', '1'], ['shopee', 'shopee', 'abc']] as const) {
      expect(await sendToChannel({ ...req, channel, platform, productId })).toMatchObject({ ok: false, error: 'channel_not_supported' });
    }
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(sendErrorNote('product_card_not_supported')).toBe('app nguồn chưa hỗ trợ gửi thẻ, dùng Chèn link');
  });
  it('khung chat vẽ thẻ cho tin thẻ gửi đi (item) và thẻ TikTok Shop dội về (PRODUCT_CARD); nút Gửi thẻ chỉ cho mã số', () => {
    expect(cardTarget({ kind: 'item', product_id: '56765297350', order_id: null, text: '' })).toEqual({ kind: 'item', id: '56765297350', compact: false });
    expect(cardTarget({ kind: 'PRODUCT_CARD', product_id: '1729', order_id: null, text: '' })).toEqual({ kind: 'item', id: '1729', compact: false });
    expect(CARD_PRODUCT_ID_RE.test('56765297350')).toBe(true);
    expect(CARD_PRODUCT_ID_RE.test('A1')).toBe(false);
  });
});

describe('không hiện lại thẻ trùng', async () => {
  const { repeatsPreviousCard } = await import('../web/src/pk/conversation/card-format.js');
  const card = { kind: 'item', product_id: '57713440159', order_id: null, text: null, sender: 'customer', at: '2026-12-03T14:23:58Z' } as const;
  const text = { kind: null, product_id: '57713440159', order_id: null, text: 'Cách sd ntn vậy shop', sender: 'customer', at: '2026-12-03T14:24:09Z' } as const;
  it('tin chữ ngay sau thẻ cùng sản phẩm thì ẩn thẻ nhỏ; khác sản phẩm, khác phía hoặc cách xa thì vẫn hiện', () => {
    expect(repeatsPreviousCard(text as never, card as never)).toBe(true);
    expect(repeatsPreviousCard({ ...text, product_id: '1' } as never, card as never)).toBe(false);
    expect(repeatsPreviousCard({ ...text, sender: 'staff' } as never, card as never)).toBe(false);
    expect(repeatsPreviousCard({ ...text, at: '2026-12-03T15:30:00Z' } as never, card as never)).toBe(false);
    expect(repeatsPreviousCard(card as never, undefined)).toBe(false);
  });
});
