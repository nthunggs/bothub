// Thẻ đơn hàng gửi khách (không cần DB, không gọi mạng): thân thẻ hoá đơn Messenger đúng định dạng Meta, tin chữ tóm tắt, mẫu tin xác nhận,
// đường gửi tin mẫu của Meta (giữ phân loại lỗi, chỉ Messenger Facebook), tên miền cửa hàng và link sản phẩm của danh mục Sapo.
import { describe, expect, it } from 'vitest';
import { classifyGraphError, metaReply } from '../src/channels/meta/send.js';
import { clearSapoCache, createSapoClient, storeDisplayName } from '../src/lib/sapo/client.js';
import { cardsText, genericPayload, MAX_PRODUCT_CARDS, type ProductCard } from '../src/inbox/product-cards.js';
import { defaultConfirmText, fillTemplate, moneyVi, receiptPayload, summaryText, type OrderCard } from '../src/inbox/order-card.js';
import { productUrl } from '../src/server/api/send-products.js';

const CARD: OrderCard = {
  order_name: 'SON360001', customer_name: 'Nguyễn Thị Lan', subtotal_vnd: 3_300_000, shipping_vnd: 30_000, discount_vnd: 5_000, total_vnd: 3_325_000,
  items: [
    { title: 'Whey Gold Standard 5lbs - Chocolate', sku: 'WG-1', variant: 'Chocolate', qty: 2, price_vnd: 1_650_000, image_url: 'https://bizweb.dktcdn.net/100/1/products/a.jpg' },
    { title: 'Bình lắc', sku: null, variant: null, qty: 1, price_vnd: 100_000, image_url: 'https://evil.example/x.jpg' },
  ],
};

const PCARDS: ProductCard[] = [
  { title: 'Whey Gold Standard 5lbs', variant: 'Chocolate', price_vnd: 1_350_000, image_url: 'https://bizweb.dktcdn.net/100/1/products/a.jpg', url: 'https://gymplaza.vn/whey-gold' },
  { title: 'Bình lắc', variant: null, price_vnd: 100_000, image_url: 'https://evil.example/x.jpg', url: null },
];

describe('thẻ hoá đơn Messenger', () => {
  it('đúng định dạng receipt của Send API: mã đơn, món, tổng, giảm giá; không có khối địa chỉ; chỉ ảnh https của CDN Sapo', () => {
    const p = receiptPayload(CARD);
    expect(p).toMatchObject({
      template_type: 'receipt', recipient_name: 'Nguyễn Thị Lan', order_number: 'SON360001', currency: 'VND', payment_method: 'Thanh toán khi nhận hàng',
      summary: { subtotal: 3_300_000, shipping_cost: 30_000, total_cost: 3_325_000 }, adjustments: [{ name: 'Giảm giá', amount: 5_000 }],
    });
    expect(p).not.toHaveProperty('address');
    const els = p.elements as Record<string, unknown>[];
    expect(els[0]).toEqual({ title: 'Whey Gold Standard 5lbs - Chocolate', subtitle: 'SKU: WG-1 | Chocolate', quantity: 2, price: 1_650_000, currency: 'VND', image_url: 'https://bizweb.dktcdn.net/100/1/products/a.jpg' });
    expect(els[1]).toEqual({ title: 'Bình lắc', quantity: 1, price: 100_000, currency: 'VND' });
  });

  it('không có giảm giá, phí giao: bỏ adjustments và shipping_cost; chữ quá dài bị cắt theo giới hạn', () => {
    const p = receiptPayload({ ...CARD, discount_vnd: 0, shipping_vnd: 0, customer_name: '', items: [{ ...CARD.items[0]!, title: 'x'.repeat(200) }] });
    expect(p).not.toHaveProperty('adjustments');
    expect(p.summary).toEqual({ subtotal: 3_300_000, total_cost: 3_325_000 });
    expect(p.recipient_name).toBe('Quý khách');
    expect(((p.elements as { title: string }[])[0]!.title).length).toBeLessThanOrEqual(80);
  });
});

describe('tin chữ và mẫu xác nhận', () => {
  it('tin tóm tắt cho kênh khác: mã đơn, từng món × số lượng, giảm giá, phí giao, tổng', () => {
    expect(summaryText(CARD)).toBe([
      'Đơn hàng SON360001',
      '- Whey Gold Standard 5lbs - Chocolate × 2: 3.300.000đ',
      '- Bình lắc × 1: 100.000đ',
      'Giảm giá: -5.000đ',
      'Phí giao hàng: 30.000đ',
      'Tổng cộng: 3.325.000đ',
    ].join('\n'));
    expect(moneyVi(1234567)).toBe('1.234.567đ');
  });

  it('điền chỗ {ten} {ma_don} {tong_tien} {dia_chi} {ten_gian}; chỗ điền lạ giữ nguyên; mẫu mặc định bỏ câu "Giao đến" khi không có địa chỉ', () => {
    const v = { ten: 'Lan', ma_don: 'SON1', tong_tien: '1.000đ', dia_chi: '12 Lê Lợi', ten_shop: 'Gymplaza', ten_gian: 'Gymplaza.vn - Dinh dưỡng' };
    expect(fillTemplate('{ten_shop} / {ten_gian}: {ten} {ma_don} {tong_tien} {dia_chi} {khac} {ten}', v)).toBe('Gymplaza / Gymplaza.vn - Dinh dưỡng: Lan SON1 1.000đ 12 Lê Lợi {khac} Lan');
    expect(fillTemplate(defaultConfirmText(true), v)).toBe('Gymplaza gửi anh/chị Lan đơn hàng SON1, tổng 1.000đ. Giao đến: 12 Lê Lợi. Anh/chị kiểm tra lại thông tin và xác nhận giúp shop nhé!');
    expect(fillTemplate(defaultConfirmText(false), v)).not.toContain('Giao đến');
  });
});

describe('gửi tin mẫu qua Meta', () => {
  const cred = { token: 'tok', facebookPageId: 'P1' };
  const deps = (fetchFn: typeof fetch) => ({ credentialFor: async () => cred, fetchFn });
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('Messenger Facebook: thân Send API là attachment template, messaging_type RESPONSE', async () => {
    let body: Record<string, unknown> = {};
    const fetchFn = (async (_u: URL, init: RequestInit) => { body = JSON.parse(String(init.body)); return reply(200, { message_id: 'm_1' }); }) as unknown as typeof fetch;
    const r = await metaReply({ platform: 'facebook', account: 'P1', conversationExternalId: 'm:PSID', text: '', template: receiptPayload(CARD) }, deps(fetchFn));
    expect(r).toEqual({ ok: true, messageId: 'm_1' });
    expect(body).toMatchObject({ recipient: { id: 'PSID' }, messaging_type: 'RESPONSE', message: { attachment: { type: 'template', payload: { template_type: 'receipt', order_number: 'SON360001' } } } });
    expect(body.message).not.toHaveProperty('text');
  });

  it('Instagram và bình luận từ chối tin mẫu; lỗi quá 24 giờ của Meta giữ phân loại cũ', async () => {
    const never = (async () => { throw new Error('không được gọi'); }) as unknown as typeof fetch;
    // Hoá đơn chỉ có ở Facebook; thẻ sản phẩm (generic) Instagram nhận
    expect(await metaReply({ platform: 'instagram', account: 'P1', conversationExternalId: 'm:IG', text: '', template: receiptPayload(CARD) }, deps(never))).toMatchObject({ ok: false, error: 'channel_not_supported' });
    expect(await metaReply({ platform: 'whatsapp', account: 'P1', conversationExternalId: 'm:84', text: '', template: genericPayload(PCARDS) }, deps(never))).toMatchObject({ ok: false, error: 'channel_not_supported' });
    expect(await metaReply({ platform: 'facebook', account: 'P1', conversationExternalId: 'c:55', text: '', template: receiptPayload(CARD) }, deps(never))).toMatchObject({ ok: false, error: 'channel_not_supported' });
    const outside = (async () => reply(400, { error: { code: 10, error_subcode: 2018278, message: 'x' } })) as unknown as typeof fetch;
    const r = await metaReply({ platform: 'facebook', account: 'P1', conversationExternalId: 'm:PSID', text: '', template: receiptPayload(CARD) }, deps(outside));
    expect(r).toMatchObject({ ok: false, error: classifyGraphError(400, 10, 2018278).error });
    expect(r).toMatchObject({ error: 'meta_outside_window', unknownOutcome: false });
  });
});

describe('tên miền cửa hàng và link sản phẩm', () => {
  const cfg = () => ({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' });
  const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('storeDomain: đọc store.json một lần rồi đệm; tên miền sai dạng hoặc Sapo lỗi thì null', async () => {
    clearSapoCache();
    let calls = 0;
    const ok = (async () => { calls++; return res(200, { store: { domain: 'GymPlaza.vn' } }); }) as unknown as typeof fetch;
    const c = createSapoClient(cfg, ok);
    expect(await c.storeDomain()).toBe('gymplaza.vn');
    expect(await c.storeDomain()).toBe('gymplaza.vn');
    expect(calls).toBe(1);
    clearSapoCache();
    for (const body of [{ store: { domain: 'bad domain!' } }, { store: { domain: 'x' } }, { store: {} }, {}]) {
      clearSapoCache();
      expect(await createSapoClient(cfg, (async () => res(200, body)) as unknown as typeof fetch).storeDomain()).toBeNull();
    }
    clearSapoCache();
    expect(await createSapoClient(cfg, (async () => res(403, {})) as unknown as typeof fetch).storeDomain()).toBeNull();
    clearSapoCache();
  });

  it('danh mục có alias và published của sản phẩm cha; link = https://<tên miền>/<alias>, null khi chưa đăng web, không alias hợp lệ hoặc không có tên miền', async () => {
    clearSapoCache();
    const fetchFn = (async () => res(200, { products: [
      { id: 1, title: 'Whey', alias: 'whey-gold', published_on: '2026-01-01T00:00:00Z', variants: [{ id: 11, title: 'Choco', price: '100', sku: 'A' }] },
      { id: 2, title: 'Quà', alias: 'qua-tang', published_on: '', variants: [{ id: 21, title: 'x', price: '100' }] },
      { id: 3, title: 'Lạ', alias: 'Có Dấu/../x', published_on: '2026-01-01T00:00:00Z', variants: [{ id: 31, title: 'x', price: '100' }] },
    ] })) as unknown as typeof fetch;
    const cat = await createSapoClient(cfg, fetchFn).listCatalog();
    const by = (id: string) => cat.find((v) => v.variant_id === id)!;
    expect(by('11')).toMatchObject({ alias: 'whey-gold', published: true });
    expect(by('21')).toMatchObject({ alias: 'qua-tang', published: false });
    expect(by('31').alias).toBeNull();
    expect(productUrl('gymplaza.vn', by('11'))).toBe('https://gymplaza.vn/whey-gold');
    expect(productUrl('gymplaza.vn', by('21'))).toBeNull();
    expect(productUrl('gymplaza.vn', by('31'))).toBeNull();
    expect(productUrl(null, by('11'))).toBeNull();
    clearSapoCache();
  });
});

describe('thẻ sản phẩm gửi thẳng vào chat', () => {
  it('mẫu generic: mỗi món một phần tử, "Giá: …", ảnh chỉ của CDN Sapo; có url thì có default_action và nút "Xem sản phẩm", không có url thì không có nút', () => {
    const p = genericPayload(PCARDS);
    expect(p.template_type).toBe('generic');
    const els = p.elements as Record<string, unknown>[];
    expect(els[0]).toEqual({
      title: 'Whey Gold Standard 5lbs - Chocolate', subtitle: 'Giá: 1.350.000đ', image_url: 'https://bizweb.dktcdn.net/100/1/products/a.jpg',
      default_action: { type: 'web_url', url: 'https://gymplaza.vn/whey-gold' }, buttons: [{ type: 'web_url', title: 'Xem sản phẩm', url: 'https://gymplaza.vn/whey-gold' }],
    });
    expect(els[1]).toEqual({ title: 'Bình lắc', subtitle: 'Giá: 100.000đ' });
  });

  it('tối đa 10 phần tử, tên cắt 80 ký tự', () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ ...PCARDS[0]!, title: `${'x'.repeat(120)}${i}` }));
    const els = genericPayload(many).elements as { title: string }[];
    expect(els).toHaveLength(MAX_PRODUCT_CARDS);
    expect(els.every((e) => e.title.length <= 80)).toBe(true);
  });

  it('tin chữ cho kênh khác: mỗi món hai dòng (tên (phân loại) - giá, rồi link), bỏ dòng link khi không có url, các món cách nhau một dòng trống', () => {
    expect(cardsText(PCARDS)).toBe('Whey Gold Standard 5lbs (Chocolate) - Giá: 1.350.000đ\nhttps://gymplaza.vn/whey-gold\n\nBình lắc - Giá: 100.000đ');
  });

  it('Messenger: thân Send API là attachment template generic', async () => {
    let body: Record<string, unknown> = {};
    const fetchFn = (async (_u: URL, init: RequestInit) => { body = JSON.parse(String(init.body)); return new Response(JSON.stringify({ message_id: 'm_2' }), { status: 200, headers: { 'Content-Type': 'application/json' } }); }) as unknown as typeof fetch;
    for (const platform of ['facebook', 'instagram']) {
      const r = await metaReply({ platform, account: 'P1', conversationExternalId: 'm:X', text: '', template: genericPayload(PCARDS) }, { credentialFor: async () => ({ token: 't', facebookPageId: 'P1' }), fetchFn });
      expect(r, platform).toEqual({ ok: true, messageId: 'm_2' });
      expect(body, platform).toMatchObject({ message: { attachment: { type: 'template', payload: { template_type: 'generic' } } }, messaging_type: 'RESPONSE' });
    }
  });
});

describe('tên cửa hàng và hồ sơ khách Sapo', () => {
  const cfg = () => ({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' });
  const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('tên cửa hàng: toàn chữ hoa thì viết hoa chữ đầu mỗi từ, còn lại giữ nguyên; lấy cùng lần đọc với tên miền', async () => {
    expect(storeDisplayName('GYMPLAZA')).toBe('Gymplaza');
    expect(storeDisplayName('SAMPLE PLUS QUỐC TẾ')).toBe('Sample Plus Quốc Tế');
    expect(storeDisplayName('Gymplaza VN')).toBe('Gymplaza VN');
    expect(storeDisplayName('  ')).toBeNull();
    expect(storeDisplayName(5)).toBeNull();
    clearSapoCache();
    let calls = 0;
    const c = createSapoClient(cfg, (async () => { calls++; return res(200, { store: { domain: 'gymplaza.vn', name: 'GYMPLAZA' } }); }) as unknown as typeof fetch);
    expect(await c.storeName()).toBe('Gymplaza');
    expect(await c.storeDomain()).toBe('gymplaza.vn');
    expect(calls).toBe(1);
    clearSapoCache();
    expect(await createSapoClient(cfg, (async () => res(200, { store: { domain: 'gymplaza.vn' } })) as unknown as typeof fetch).storeName()).toBeNull();
    clearSapoCache();
  });

  it('findCustomerProfiles: chỉ hồ sơ có đúng số (ở hồ sơ hoặc địa chỉ), địa chỉ ghép từ số nhà, phường, quận, tỉnh (mặc định đứng đầu, bỏ trùng, bỏ phần trống, tối đa 5); không có email', async () => {
    const fetchFn = (async () => res(200, { customers: [
      { id: 55, phone: '0901234567', email: 'a@x.vn', last_name: 'Nguyễn', first_name: 'Lan', orders_count: 4, total_spent: '7000000.0',
        default_address: { address1: '12 Lê Lợi', ward: 'Bến Nghé', district: 'Quận 1', province: 'TP.HCM', city: 'TP.HCM', phone: '0901234567' },
        addresses: [{ address1: '5 Hai Bà Trưng', ward: '', district: 'Quận 3', province: 'TP.HCM' }, { address1: '12 Lê Lợi', ward: 'Bến Nghé', district: 'Quận 1', province: 'TP.HCM' }] },
      { id: 56, phone: null, orders_count: 1, addresses: [{ phone: '+84 901 234 567', address1: 'Số 9' }] },
      { id: 57, phone: '0988888888', orders_count: 9 },
    ] })) as unknown as typeof fetch;
    const out = await createSapoClient(cfg, fetchFn).findCustomerProfiles('0901234567');
    expect(out.map((p) => p.id)).toEqual(['55', '56']);
    expect(out[0]).toEqual({ id: '55', name: 'Nguyễn Lan', orders_count: 4, total_spent_vnd: 7_000_000, addresses: ['12 Lê Lợi, Bến Nghé, Quận 1, TP.HCM', '5 Hai Bà Trưng, Quận 3, TP.HCM'] });
    expect(JSON.stringify(out)).not.toContain('a@x.vn');
  });
});
