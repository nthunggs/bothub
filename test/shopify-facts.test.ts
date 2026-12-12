// Nguồn tư vấn từ cửa hàng Shopify: chia mô tả thành các mục có tên, tra theo SKU có đệm, hai cách xác thực, thứ tự nguồn trong công cụ của bot.
// Shopify giả qua fetch, không gọi mạng, không cần DB.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeCatalog } from '../src/inbox/order-bot/catalog.js';
import { FACTS_RULE } from '../src/inbox/order-bot/decide.js';
import { factsSourceOf, productFactsSettingsOf, ProductFactsSettingsSchema } from '../src/inbox/order-bot/facts-source.js';
import { createToolbox, toolNames, type ToolboxCtx } from '../src/inbox/order-bot/tools.js';
import { productSectionsOf, SECTION_MAX, SECTIONS_TOTAL_MAX } from '../src/lib/product-sections.js';
import type { SapoClient, SapoVariant } from '../src/lib/sapo/client.js';
import { productFactsOf } from '../src/lib/sapo/product-facts.js';
import { normalizeShopDomain } from '../src/lib/shopify-connections.js';
import { faqOf, infoFactsOf, LABEL_MAX, labelTablesOf, labelTextFor, originOf } from '../src/lib/shopify-metafields.js';
import {
  checkShopify, clearShopifyFactsCache, labelOfVariant, SHOPIFY_API_VERSION, SHOPIFY_CACHE_TTL_MS, SHOPIFY_DOMAIN_RE, SHOPIFY_ERROR_TTL_MS, shopifyFactsSource, ShopifyError,
  type ShopFacts, type ShopFactsSource, type ShopifyConn,
} from '../src/lib/shopify-facts.js';
import { shopDomainOf } from '../web/src/pk/bot/shopify-connections';
import { fakeCatalog, ITEMS, MemStore } from './helpers/order-bot-fakes.js';

// Mô tả rút gọn, giữ đúng tiêu đề và tên cột của một mô tả thật ở cửa hàng: tóm tắt, điểm nổi bật, thương hiệu, so sánh, bảng thành phần 3 cột,
// công dụng, đánh giá người dùng, cách dùng, lưu ý, dùng kèm, ưu nhược điểm, và một tiêu đề lạ
const SHOP_DESC = `
<p>Giới thiệu mở đầu không có tiêu đề ${'rất dài '.repeat(40)}</p>
<h2>Bảng tóm tắt thông tin sản phẩm</h2>
<table><tr><td>Thương hiệu</td><td>Mẫu</td></tr><tr><td>Khẩu phần</td><td>1 muỗng (30 g)</td></tr><tr><td>Số lần dùng</td><td>73</td></tr><tr><td>Giá niêm yết</td><td>1.650.000đ</td></tr><tr><td>Phân khúc</td><td>Cao cấp</td></tr></table>
<h2>Điểm nổi bật của công thức Whey Mẫu 5 Lbs</h2><ul><li>25 g đạm mỗi lần dùng</li><li>Ít đường</li></ul>
<h2>Phân tích thành phần chi tiết &amp; cơ chế khoa học</h2>
<table><thead><tr><th>Thành phần</th><th>Hàm lượng / quy cách</th><th>Đánh giá chuyên môn &amp; vai trò hỗ trợ</th></tr></thead>
<tbody>
<tr><td>Whey Protein Isolate</td><td>25 g</td><td>Hấp thu nhanh sau tập</td></tr>
<tr><td>BCAA</td><td>5,5 g</td><td>Hỗ trợ phục hồi cơ</td></tr>
</tbody></table>
<h2>Công dụng &amp; lợi ích hỗ trợ của Whey Mẫu 5 Lbs</h2><p>Bổ sung đạm cho người tập luyện.</p>
<h2>Cách dùng Whey Mẫu 5 Lbs và bảng liều lượng khuyến nghị</h2>
<table><tr><th>Đối tượng</th><th>Liều lượng</th><th>Thời điểm</th><th>Cách pha</th></tr>
<tr><td>Người tập gym</td><td>1 muỗng</td><td>Sau tập 30 phút</td><td>Pha với 200ml nước</td></tr></table>
<h2>Nên sử dụng cùng sản phẩm nào để đạt kết quả tối ưu?</h2><p>Creatine Mẫu, BCAA Mẫu.</p>
<h2>Bảng đánh giá ưu &amp; nhược điểm của Whey Mẫu 5 Lbs</h2><p>Ưu: dễ tan. Nhược: giá cao hơn whey concentrate.</p>
<h2>Whey Mẫu 5 Lbs khác gì so với Whey Isolate Mẫu?</h2><p>Vị béo hơn, giá mỗi lần dùng mềm hơn.</p>
<h2>Uy tín thương hiệu &amp; vị thế của Hãng Mẫu</h2><p>Thương hiệu số một thế giới.</p>
<h2>Trải nghiệm thực tế &amp; đánh giá từ người dùng về Whey Mẫu 5 Lbs</h2><p>Anh A: dùng rất tốt, tăng 5 kg cơ.</p>
<h2>Đối tượng phù hợp</h2><p>Người tập thể hình từ 18 tuổi.</p>
<h2>Lưu ý quan trọng khi sử dụng Whey Mẫu 5 Lbs</h2><p>Không phải là thuốc. Uống đủ nước.</p>`;

describe('chia mô tả thành các mục có tên', () => {
  const s = productSectionsOf(SHOP_DESC);
  it('bảng thành phần chỉ giữ tên chất và hàm lượng (bỏ cột đánh giá); cách dùng giữ đủ cột; mỗi mục kèm tiêu đề cửa hàng viết', () => {
    expect(s.thanh_phan).toBe([
      'Phân tích thành phần chi tiết & cơ chế khoa học',
      'Thành phần | Hàm lượng / quy cách',
      'Whey Protein Isolate | 25 g',
      'BCAA | 5,5 g',
    ].join('\n'));
    expect(s.cach_dung).toBe('Cách dùng Whey Mẫu 5 Lbs và bảng liều lượng khuyến nghị\nĐối tượng | Liều lượng | Thời điểm | Cách pha\nNgười tập gym | 1 muỗng | Sau tập 30 phút | Pha với 200ml nước');
    // Bảng hai cột "tên | giá trị" không có hàng tiêu đề thì để nguyên, kể cả khi ô có chữ "công dụng"
    expect(productSectionsOf('<h2>Thành phần</h2><table><tr><td>Thành phần chính</td><td>Whey, có công dụng bổ sung đạm</td></tr></table>').thanh_phan).toBe('Thành phần\nThành phần chính | Whey, có công dụng bổ sung đạm');
  });
  it('các mục tư vấn khác vào đúng trường theo tiêu đề thật; tiêu đề lạ vào khac; dòng nêu giá tiền bị bỏ', () => {
    expect(s.tom_tat).toBe('Bảng tóm tắt thông tin sản phẩm\nThương hiệu | Mẫu\nKhẩu phần | 1 muỗng (30 g)\nSố lần dùng | 73\nPhân khúc | Cao cấp');
    expect(s.diem_noi_bat).toBe('Điểm nổi bật của công thức Whey Mẫu 5 Lbs\n25 g đạm mỗi lần dùng\nÍt đường');
    expect(s.cong_dung).toBe('Công dụng & lợi ích hỗ trợ của Whey Mẫu 5 Lbs\nBổ sung đạm cho người tập luyện.');
    expect(s.dung_kem).toBe('Nên sử dụng cùng sản phẩm nào để đạt kết quả tối ưu?\nCreatine Mẫu, BCAA Mẫu.');
    expect(s.uu_nhuoc).toBe('Bảng đánh giá ưu & nhược điểm của Whey Mẫu 5 Lbs\nƯu: dễ tan. Nhược: giá cao hơn whey concentrate.');
    expect(s.so_sanh).toBe('Whey Mẫu 5 Lbs khác gì so với Whey Isolate Mẫu?\nVị béo hơn, giá mỗi lần dùng mềm hơn.');
    expect(s.luu_y).toBe('Lưu ý quan trọng khi sử dụng Whey Mẫu 5 Lbs\nKhông phải là thuốc. Uống đủ nước.');
    expect(s.khac).toBe('Đối tượng phù hợp\nNgười tập thể hình từ 18 tuổi.');
    expect(JSON.stringify(s)).not.toMatch(/1\.650\.000|Giá niêm yết/);
  });
  it('thương hiệu và đánh giá người dùng có mục riêng; phần mở đầu không có tiêu đề không lấy', () => {
    expect(s.thuong_hieu).toBe('Uy tín thương hiệu & vị thế của Hãng Mẫu\nThương hiệu số một thế giới.');
    expect(s.danh_gia_nguoi_dung).toBe('Trải nghiệm thực tế & đánh giá từ người dùng về Whey Mẫu 5 Lbs\nAnh A: dùng rất tốt, tăng 5 kg cơ.');
    expect(JSON.stringify(s)).not.toContain('Giới thiệu mở đầu');
  });
  it('mỗi mục có trần riêng, cả lượt không quá trần tổng, mục ưu tiên thấp bị bỏ trước', () => {
    const long = (title: string) => `<h2>${title}</h2>${Array.from({ length: 200 }, (_, i) => `<p>dòng ${i} ${'chữ '.repeat(8)}</p>`).join('')}`;
    const big = productSectionsOf(['Uy tín thương hiệu', 'Đánh giá từ người dùng', 'Thành phần', 'Cách dùng', 'Tóm tắt', 'Lưu ý', 'Công dụng', 'Điểm nổi bật', 'Nên dùng cùng', 'Ưu điểm', 'Khác gì so với', 'Mục lạ'].map(long).join(''));
    for (const [k, v] of Object.entries(big)) expect(v.length).toBeLessThanOrEqual(SECTION_MAX[k as keyof typeof SECTION_MAX]);
    expect(Object.values(big).join('').length).toBeLessThanOrEqual(SECTIONS_TOTAL_MAX);
    expect(big.thanh_phan!.length).toBeGreaterThan(1600);
    expect(big.thanh_phan!.endsWith('…')).toBe(true);
    expect(big.cach_dung!.length).toBeGreaterThan(1000);
    // Thiếu chỗ thì thương hiệu và đánh giá người dùng bị cắt trước, dù đứng đầu mô tả
    expect(big.thuong_hieu).toBeUndefined();
    expect(big.danh_gia_nguoi_dung).toBeUndefined();
  });
  it('mô tả trống hoặc không có tiêu đề thì không có mục nào; bộ tách của mô tả Sapo không đổi', () => {
    expect(productSectionsOf('')).toEqual({});
    expect(productSectionsOf('<p>Chỉ có một đoạn giới thiệu.</p>')).toEqual({});
    // Bộ tách của mô tả Sapo vẫn như bản đang chạy: hai mục, không thêm dòng khẩu phần, không bỏ cột nào
    const f = productFactsOf(SHOP_DESC);
    expect(f.ingredients).toContain('Whey Protein Isolate | 25 g | Hấp thu nhanh sau tập');
    expect(f.ingredients).not.toContain('Khẩu phần');
    expect(f.usage).toContain('Sau tập 30 phút');
  });
});

const TOKEN = 'shpat_token_gia_chi_dung_cho_test_01';
const CFG: ShopifyConn = { domain: 'cua-hang-mau.myshopify.com', auth: { kind: 'token', token: TOKEN } };
const CLIENT: ShopifyConn = { domain: 'cua-hang-mau.myshopify.com', auth: { kind: 'client', clientId: '0123456789abcdef0123456789abcdef', clientSecret: 'shpss_secret_gia_chi_dung_cho_test_03' } };
// Metafield theo đúng hình dạng cửa hàng lưu: bảng trên nhãn riêng từng phân loại, hỏi đáp, xuất xứ
const LABELS = JSON.stringify({
  tables: [
    {
      variants: ['51630914273497'], title: 'Nutrition Facts', serving: '1 muỗng (32 g)', servings: 'Khoảng 71',
      rows: [{ n: 'Năng lượng', a: '120 kcal', i: 0, p: '375 kcal' }, { n: 'Tổng chất béo', a: '2 g', i: 0, d: '3%' }, { n: 'Chất béo bão hòa', a: '1 g', i: 1, d: '5%' }, { n: 'Chất béo trans', a: '0 g', i: 2 }, { n: 'Chất đạm', a: '24 g', i: 0 }],
      amino: [{ n: 'Leucine', a: '2,6 g' }], ingredients: 'Whey protein isolate, bột ca cao', allergens: 'Sữa, đậu nành', footnotes: ['* Giá trị hằng ngày dựa trên chế độ 2.000 kcal', 'Không có'],
      source_url: 'https://hang.example/nhan-chocolate.png', source_host: 'hang.example',
    },
    { variants: [51630914273498, '51630914273500'], servings_by_variant: { '51630914273498': 'Khoảng 73', '51630914273500': 'Khoảng 30', '999': '1' }, title: 'Nutrition Facts', serving: '1 muỗng (31 g)', servings: 'Khoảng 73', rows: [{ n: 'Năng lượng', a: '110 kcal' }, { n: 'Chất đạm', a: '24 g' }], amino: [], ingredients: 'Whey protein isolate, hương vani', allergens: '', footnotes: [] },
  ],
});
const FAQ = JSON.stringify([{ q: 'Uống lúc nào tốt nhất?', a: 'Sau tập trong 30 phút.' }, { q: 'Giá bao nhiêu?', a: 'Giá bán 1.650.000đ.' }, { q: 'Có dùng được khi giảm cân không?', a: 'Được, tính vào tổng đạm trong ngày.' }]);
const VARIANTS = [{ id: 'gid://shopify/ProductVariant/51630914273497', title: 'Chocolate' }, { id: 'gid://shopify/ProductVariant/51630914273498', title: 'Vanilla' }, { id: 'gid://shopify/ProductVariant/51630914273499', title: 'Strawberry' }];
const variantNode = (sku: string, variants: string[] = ['Default Title'], meta: Record<string, string | null> = {}) => ({
  data: {
    productVariants: {
      nodes: [{
        id: 'gid://shopify/ProductVariant/900', sku, title: variants[0],
        product: {
          title: 'Whey Mẫu 5 Lbs', vendor: 'Hãng Mẫu', productType: 'Whey Protein', tags: ['Dạng: Bột', 'pancake-import', 'Nhóm:  Whey protein', 'Whey Protein Blend', 'dạng: bột', 'Giá: 1.650.000đ', 'sale:2026', 'Thương hiệu: Hãng Mẫu'],
          descriptionHtml: SHOP_DESC, variants: { nodes: variants.map((title, i) => ({ id: `gid://shopify/ProductVariant/${900 + i}`, title })) },
          ...Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, v === null ? null : { value: v }])),
        },
      }],
    },
  },
});
const jres = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('tra theo SKU ở cửa hàng Shopify', () => {
  beforeEach(() => clearShopifyFactsCache());

  it('gọi Admin GraphQL đúng địa chỉ, token ở header, tìm đúng SKU; trả thành phần, cách dùng và tên phân loại', async () => {
    const calls: { url: string; headers: Record<string, string>; body: { query: string; variables: { q: string } } }[] = [];
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), headers: init!.headers as Record<string, string>, body: JSON.parse(String(init!.body)) });
      return jres(200, variantNode('8936000000017', ['Chocolate', 'Vanilla', 'Chocolate']));
    }) as typeof fetch;
    const r = await shopifyFactsSource(CFG, fetchFn).bySku(' 8936000000017 ');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://cua-hang-mau.myshopify.com/admin/api/${SHOPIFY_API_VERSION}/graphql.json`);
    expect(calls[0]!.headers['x-shopify-access-token']).toBe(TOKEN);
    expect(calls[0]!.body.variables).toEqual({ q: 'sku:"8936000000017"' });
    expect(calls[0]!.body.query).not.toMatch(/image|media|featuredImage/i);
    expect(r).toMatchObject({ title: 'Whey Mẫu 5 Lbs', vendor: 'Hãng Mẫu', type: 'Whey Protein', variants: ['Chocolate', 'Vanilla'] });
    // Tag: chỉ giữ dạng "Khoá: giá trị" có khoá viết hoa; bỏ nhãn nhập liệu, tag không có dấu hai chấm, tag trùng, tag nêu giá
    expect(r!.attributes).toEqual(['Dạng: Bột', 'Nhóm: Whey protein', 'Thương hiệu: Hãng Mẫu']);
    expect(calls[0]!.body.query).toContain('tags');
    expect(r!.sections.thanh_phan).toContain('Whey Protein Isolate | 25 g');
    expect(r!.sections.cach_dung).toContain('Sau tập 30 phút');
    expect(r!.sections.luu_y).toContain('Uống đủ nước');
  });

  it('Shopify trả vài phân loại gần giống: chọn đúng bản có SKU bằng SKU hỏi, dù không đứng đầu', async () => {
    const near = (sku: string, title: string) => ({ sku, product: { title, vendor: '', productType: '', tags: [], descriptionHtml: SHOP_DESC, variants: { nodes: [{ title: 'Default Title' }] } } });
    const calls: { query: string }[] = [];
    const fetchFn = (async (_u: string | URL, init?: RequestInit) => {
      calls.push(JSON.parse(String(init!.body)));
      return jres(200, { data: { productVariants: { nodes: [near('ABC-10', 'Sản phẩm 10 Lbs'), near('ABC-1', 'Sản phẩm 1 Lb'), near('ABC-12', 'Sản phẩm 12 Lbs')] } } });
    }) as typeof fetch;
    expect((await shopifyFactsSource(CFG, fetchFn).bySku('abc-1'))!.title).toBe('Sản phẩm 1 Lb');
    expect(calls[0]!.query).toContain('productVariants(first: 5');
  });

  it('Shopify trả phân loại có SKU khác (tìm theo từ khoá), hoặc không trả gì: coi như không có', async () => {
    const other = vi.fn(async () => jres(200, variantNode('KHAC'))) as unknown as typeof fetch;
    expect(await shopifyFactsSource(CFG, other).bySku('ABC-1')).toBeNull();
    clearShopifyFactsCache();
    const none = vi.fn(async () => jres(200, { data: { productVariants: { nodes: [] } } })) as unknown as typeof fetch;
    expect(await shopifyFactsSource(CFG, none).bySku('ABC-1')).toBeNull();
    // Sản phẩm một phân loại ("Default Title") thì không có danh sách phân loại
    clearShopifyFactsCache();
    const one = vi.fn(async () => jres(200, variantNode('ABC-1'))) as unknown as typeof fetch;
    expect((await shopifyFactsSource(CFG, one).bySku('abc-1'))!.variants).toEqual([]);
  });

  it('đệm theo SKU vài giờ, kể cả kết quả "không có"; hết hạn thì hỏi lại', async () => {
    let t = 1_000_000;
    const fetchFn = vi.fn(async () => jres(200, variantNode('S1')));
    const src = shopifyFactsSource(CFG, fetchFn as unknown as typeof fetch, () => t);
    await src.bySku('S1');
    await src.bySku('s1');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const none = vi.fn(async () => jres(200, { data: { productVariants: { nodes: [] } } }));
    const src2 = shopifyFactsSource(CFG, none as unknown as typeof fetch, () => t);
    expect(await src2.bySku('S2')).toBeNull();
    expect(await src2.bySku('S2')).toBeNull();
    expect(none).toHaveBeenCalledTimes(1);
    t += SHOPIFY_CACHE_TTL_MS + 1;
    await src.bySku('S1');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('lỗi mạng, hết giờ chờ, token bị từ chối: trả null (không ném lỗi) và chỉ nhớ ngắn', async () => {
    let t = 5_000_000;
    const down = vi.fn(async () => { throw new Error('timeout'); });
    const src = shopifyFactsSource(CFG, down as unknown as typeof fetch, () => t);
    expect(await src.bySku('S9')).toBeNull();
    expect(await src.bySku('S9')).toBeNull();
    expect(down).toHaveBeenCalledTimes(1);
    t += SHOPIFY_ERROR_TTL_MS + 1;
    expect(await src.bySku('S9')).toBeNull();
    expect(down).toHaveBeenCalledTimes(2);
    clearShopifyFactsCache();
    const denied = vi.fn(async () => jres(401, { errors: 'Invalid API key or access token' }));
    expect(await shopifyFactsSource(CFG, denied as unknown as typeof fetch).bySku('S9')).toBeNull();
  });

  it('SKU có ký tự lạ, tên miền hay token sai dạng: không gọi ra ngoài', async () => {
    const fetchFn = vi.fn(async () => jres(200, variantNode('S1')));
    expect(await shopifyFactsSource(CFG, fetchFn as unknown as typeof fetch).bySku('a" OR sku:*')).toBeNull();
    expect(await shopifyFactsSource(CFG, fetchFn as unknown as typeof fetch).bySku('')).toBeNull();
    expect(await shopifyFactsSource({ ...CFG, domain: 'evil.example.com' }, fetchFn as unknown as typeof fetch).bySku('S1')).toBeNull();
    expect(await shopifyFactsSource({ ...CFG, auth: { kind: 'token', token: 'co dau cach\r\nX-Hack: 1' } }, fetchFn as unknown as typeof fetch).bySku('S2')).toBeNull();
    expect(await shopifyFactsSource({ ...CLIENT, auth: { kind: 'client', clientId: 'x y', clientSecret: 'shpss_secret_gia_chi_dung_cho_test_03' } }, fetchFn as unknown as typeof fetch).bySku('S3')).toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('kiểm kết nối: trả tên cửa hàng và số sản phẩm; token sai ném lỗi auth; tên miền lạ ném bad_config mà không gọi', async () => {
    const ok = vi.fn(async () => jres(200, { data: { shop: { name: 'Cửa hàng mẫu' }, productsCount: { count: 1230 } } }));
    expect(await checkShopify(CFG, ok as unknown as typeof fetch)).toEqual({ name: 'Cửa hàng mẫu', products: 1230 });
    const denied = vi.fn(async () => jres(401, {}));
    await expect(checkShopify(CFG, denied as unknown as typeof fetch)).rejects.toMatchObject({ kind: 'auth' });
    const scope = vi.fn(async () => jres(200, { errors: [{ message: 'Access denied for productsCount field. Required access: read_products' }] }));
    await expect(checkShopify(CFG, scope as unknown as typeof fetch)).rejects.toBeInstanceOf(ShopifyError);
    const never = vi.fn();
    await expect(checkShopify({ ...CFG, domain: 'bot.example.com' }, never as unknown as typeof fetch)).rejects.toMatchObject({ kind: 'bad_config' });
    expect(never).not.toHaveBeenCalled();
  });

  it('app Dev Dashboard: đổi Client ID và Client secret lấy token 24 giờ, dùng lại tới gần hết hạn; token bị thu hồi thì xin lại một lần', async () => {
    let t = 9_000_000;
    let issued = 0;
    let revoked = false;
    const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, body: String(init!.body), headers: init!.headers as Record<string, string> });
      if (u.endsWith('/admin/oauth/access_token')) {
        issued += 1;
        return jres(200, { access_token: `tokenhex0123456789abcdef0000${issued}`, scope: 'read_products', expires_in: 86399 });
      }
      if (revoked && (init!.headers as Record<string, string>)['x-shopify-access-token']!.endsWith('1')) return jres(401, {});
      return jres(200, { data: { shop: { name: 'Cửa hàng mẫu' }, productsCount: { count: 12 } } });
    }) as typeof fetch;
    expect(await checkShopify(CLIENT, fetchFn, () => t)).toEqual({ name: 'Cửa hàng mẫu', products: 12 });
    expect(calls[0]!.url).toBe('https://cua-hang-mau.myshopify.com/admin/oauth/access_token');
    expect(calls[0]!.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(new URLSearchParams(calls[0]!.body).get('grant_type')).toBe('client_credentials');
    expect(new URLSearchParams(calls[0]!.body).get('client_id')).toBe('0123456789abcdef0123456789abcdef');
    expect(calls[1]!.headers['x-shopify-access-token']).toBe('tokenhex0123456789abcdef00001');
    // Lượt sau dùng lại token còn hạn
    await checkShopify(CLIENT, fetchFn, () => t);
    expect(issued).toBe(1);
    // Token bị thu hồi giữa chừng: xin token mới và gọi lại đúng một lần
    revoked = true;
    expect(await checkShopify(CLIENT, fetchFn, () => t)).toMatchObject({ name: 'Cửa hàng mẫu' });
    expect(issued).toBe(2);
    // Gần hết 24 giờ thì xin lại
    t += 86_399_000;
    await checkShopify(CLIENT, fetchFn, () => t);
    expect(issued).toBe(3);
  });

  it('app Dev Dashboard: khoá sai báo auth; app và cửa hàng khác tổ chức báo org; Shopify lỗi 5xx báo network', async () => {
    const reply = (status: number, body: unknown) => (async () => jres(status, body)) as unknown as typeof fetch;
    await expect(checkShopify(CLIENT, reply(400, { error: 'invalid_client' }))).rejects.toMatchObject({ kind: 'auth' });
    // Câu Shopify trả thật khi Client secret sai
    await expect(checkShopify(CLIENT, reply(400, { error: 'invalid_request', error_description: 'Missing or invalid client secret' }))).rejects.toMatchObject({ kind: 'secret' });
    await expect(checkShopify(CLIENT, reply(400, { error: 'shop_not_permitted', error_description: 'Client credentials cannot be performed on this shop.' }))).rejects.toMatchObject({ kind: 'org' });
    await expect(checkShopify(CLIENT, reply(503, {}))).rejects.toMatchObject({ kind: 'network' });
    await expect(checkShopify(CLIENT, reply(200, { access_token: 'ngắn' }))).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('tên miền: chỉ nhận dạng ten.myshopify.com; ô nhập bỏ https:// và đường dẫn dán kèm, gõ mỗi tên cửa hàng cũng được', () => {
    for (const ok of ['cua-hang-mau.myshopify.com', 'a1.myshopify.com']) expect(SHOPIFY_DOMAIN_RE.test(ok)).toBe(true);
    for (const bad of ['myshopify.com', 'a.myshopify.com.evil.com', 'evil.com/a.myshopify.com', '-a.myshopify.com', 'A.myshopify.com', 'a.myshopify.com:8080', 'a b.myshopify.com']) expect(SHOPIFY_DOMAIN_RE.test(bad)).toBe(false);
    for (const norm of [normalizeShopDomain, shopDomainOf]) {
      expect(norm(' https://Cua-Hang-Mau.myshopify.com/admin/products ')).toBe('cua-hang-mau.myshopify.com');
      expect(norm('cua-hang-mau')).toBe('cua-hang-mau.myshopify.com');
      for (const bad of ['cuahang.vn', 'a.myshopify.com.evil.com', 'evil.com/a.myshopify.com', 'a.myshopify.com:8080', '']) expect(norm(bad)).toBeNull();
    }
  });
});

// Cửa hàng Sapo giả: mô tả cũ chỉ có cách dùng và một bảng thành phần khác
const SAPO_ITEMS: SapoVariant[] = [
  { variant_id: '7001', product_id: '301', title: 'Whey Mẫu 5 Lbs - Chocolate', sku: '8936000000017', variant: 'Chocolate', price_vnd: 1650000, stock: 4, published: true },
  { variant_id: '7002', product_id: '302', title: 'Whey Khác 2 Lbs', sku: 'KHAC-2', price_vnd: 890000, stock: 2, published: true },
];
const SAPO_FACTS = { ingredients: 'Thành phần\nBảng cũ ở Sapo', usage: 'Hướng dẫn sử dụng\nCách dùng ở Sapo' };
const sapoOf = (facts = SAPO_FACTS) => ({
  listCatalog: vi.fn(async () => SAPO_ITEMS),
  searchVariants: vi.fn(async (q: string) => SAPO_ITEMS.filter((v) => q.toLowerCase().split(/\s+/).every((t) => v.title.toLowerCase().includes(t)))),
  getVariant: vi.fn(async (id: string) => ({ ...SAPO_ITEMS.find((x) => x.variant_id === id)!, facts })),
}) as unknown as SapoClient;
const shopOf = (found: Awaited<ReturnType<ShopFactsSource['bySku']>>): ShopFactsSource & { bySku: ReturnType<typeof vi.fn> } => ({ bySku: vi.fn(async () => found) });
const V = { choco: { id: '51630914273497', title: 'Chocolate' }, vani: { id: '51630914273498', title: 'Vanilla' }, dau: { id: '51630914273499', title: 'Strawberry' } };
const NO_META = { variant: V.choco, variantList: [V.choco, V.vani], labels: [], infoFacts: null, origin: null };
const SHOP_HIT: ShopFacts = { ...NO_META, title: 'Whey Mẫu 5 Lbs', vendor: 'Hãng Mẫu', type: 'Whey Protein', attributes: ['Dạng: Bột', 'Nhóm: Whey protein'], sections: productSectionsOf(SHOP_DESC), variants: ['Chocolate', 'Vanilla'] };
const bridge = (skus?: string[]) => bridgeCatalog('shopee', 'gian-mau', async () => ({
  ok: true, supported: true, page: { products: [{ id: '42355168996', title: 'Sữa tăng cơ Whey Mẫu 5 Lbs', price_min: 1500000, price_max: 1500000, currency: 'VND', stock: 7, ...(skus ? { skus } : {}) }] },
}));
const box = (over: Partial<ToolboxCtx>) => createToolbox({ convId: 50, pageId: 13, catalog: null, sapo: null, store: new MemStore(), kb: [], ...over });
type Out = { ket_qua: Record<string, string | string[]> | null; ghi_chu?: string; san_pham?: string };

describe('thứ tự nguồn: cửa hàng Shopify theo SKU, rồi mô tả Sapo', () => {
  it('gian sàn: SKU có ở Shopify thì lấy bảng của Shopify, không dò theo tên ở Sapo, không trả giá của nguồn', async () => {
    const shop = shopOf(SHOP_HIT);
    const sapo = sapoOf();
    const tb = box({ catalog: bridge(['8936000000017']), facts: { sapo, shop } });
    await tb.handler('tim_san_pham', { q: 'whey' });
    const r = (await tb.handler('thanh_phan_cach_dung', { ma: '42355168996', ten: 'whey khác' })) as Out;
    expect(shop.bySku).toHaveBeenCalledWith('8936000000017');
    expect(sapo.searchVariants).not.toHaveBeenCalled();
    expect(r.ket_qua!.khop_theo).toBe('SKU');
    expect(r.ket_qua!.san_pham).toBe('Whey Mẫu 5 Lbs');
    expect(r.ket_qua!.thanh_phan).toContain('Whey Protein Isolate | 25 g');
    expect(r.ket_qua!.thanh_phan).not.toContain('Bảng cũ ở Sapo');
    expect(r.ket_qua!.phan_loai).toEqual(['Chocolate', 'Vanilla']);
    expect(r.ghi_chu).toContain('của MỘT phân loại');
    expect(JSON.stringify(r)).not.toContain('1650000');
    // Các mục tư vấn khác của mô tả đi kèm, bọc khung dữ liệu cửa hàng
    expect(r.ket_qua).toMatchObject({ hang: 'Hãng Mẫu', loai: 'Whey Protein' });
    expect(r.ket_qua!.thuoc_tinh).toContain('Dạng: Bột; Nhóm: Whey protein');
    // Danh sách vị, cỡ vẫn là phan_loai, không lẫn với tag
    expect(r.ket_qua!.phan_loai).toEqual(['Chocolate', 'Vanilla']);
    for (const k of ['tom_tat', 'diem_noi_bat', 'cong_dung', 'luu_y', 'dung_kem', 'uu_nhuoc', 'so_sanh', 'thuong_hieu', 'danh_gia_nguoi_dung', 'thong_tin_khac']) expect(String(r.ket_qua![k])).toContain('DU_LIEU_CUA_HANG');
    expect(r.ket_qua!.dung_kem).toContain('Creatine Mẫu');
    expect(r.ket_qua!.luu_y).toContain('Uống đủ nước');
    expect(r.ket_qua!.danh_gia_nguoi_dung).toContain('tăng 5 kg cơ');
    expect(JSON.stringify(r).length).toBeLessThan(9000);
  });

  it('gian sàn: Shopify có sản phẩm nhưng mô tả không có thành phần, cách dùng thì vẫn trả các mục tư vấn kèm lời dặn mục thiếu', async () => {
    const onlyAdvice: ShopFacts = { ...SHOP_HIT, sections: { cong_dung: 'Công dụng\nBổ sung đạm.' }, variants: [] };
    const sapo = sapoOf();
    const tb = box({ catalog: bridge(['SKU-CHI-CO-O-SHOPIFY']), facts: { sapo, shop: shopOf(onlyAdvice) } });
    await tb.handler('tim_san_pham', { q: 'whey' });
    const r = (await tb.handler('thanh_phan_cach_dung', { ma: '42355168996', ten: 'whey khác' })) as Out;
    expect(r.ket_qua!.cong_dung).toContain('Bổ sung đạm');
    expect(r.ket_qua).not.toHaveProperty('thanh_phan');
    expect(r.ghi_chu).toContain('chưa có bảng thành phần và hướng dẫn sử dụng');
    // Đã xác định sản phẩm theo SKU ở Shopify: không dò theo tên sang sản phẩm khác ở Sapo
    expect(sapo.searchVariants).not.toHaveBeenCalled();
  });

  it('gian sàn: Shopify thiếu một mục thì mục đó lấy ở Sapo khi Sapo khớp cùng SKU; Sapo chỉ khớp theo tên thì không ghép', async () => {
    const onlyIngredients: ShopFacts = { ...SHOP_HIT, sections: { thanh_phan: 'Thành phần\nBảng ở Shopify' } };
    const tb = box({ catalog: bridge(['8936000000017']), facts: { sapo: sapoOf(), shop: shopOf(onlyIngredients) } });
    await tb.handler('tim_san_pham', { q: 'whey' });
    const r = (await tb.handler('thanh_phan_cach_dung', { ma: '42355168996', ten: 'whey mẫu' })) as Out;
    expect(r.ket_qua!.thanh_phan).toContain('Bảng ở Shopify');
    expect(r.ket_qua!.cach_dung).toContain('Cách dùng ở Sapo');
    // SKU của sàn không có ở Sapo: không ghép cách dùng của sản phẩm Sapo khớp theo tên
    const tb2 = box({ catalog: bridge(['SKU-CHI-CO-O-SHOPIFY']), facts: { sapo: sapoOf(), shop: shopOf(onlyIngredients) } });
    await tb2.handler('tim_san_pham', { q: 'whey' });
    const r2 = (await tb2.handler('thanh_phan_cach_dung', { ma: '42355168996', ten: 'whey khác' })) as Out;
    expect(r2.ket_qua!.thanh_phan).toContain('Bảng ở Shopify');
    expect(r2.ket_qua).not.toHaveProperty('cach_dung');
    expect(r2.ghi_chu).toContain('chưa có hướng dẫn sử dụng');
  });

  it('gian sàn: Shopify không có SKU, lỗi, hoặc sản phẩm chưa có SKU thì rơi xuống mô tả Sapo như trước', async () => {
    const miss = shopOf(null);
    const tb = box({ catalog: bridge(['8936000000017']), facts: { sapo: sapoOf(), shop: miss } });
    await tb.handler('tim_san_pham', { q: 'whey' });
    const r = (await tb.handler('thanh_phan_cach_dung', { ma: '42355168996', ten: 'whey' })) as Out;
    expect(r.ket_qua!.khop_theo).toBe('SKU');
    expect(r.ket_qua!.thanh_phan).toContain('Bảng cũ ở Sapo');
    const broken: ShopFactsSource = { bySku: vi.fn(async () => { throw new Error('boom'); }) };
    const tb2 = box({ catalog: bridge(['8936000000017']), facts: { sapo: sapoOf(), shop: broken } });
    await tb2.handler('tim_san_pham', { q: 'whey' });
    expect(((await tb2.handler('thanh_phan_cach_dung', { ma: '42355168996', ten: 'whey' })) as Out).ket_qua!.thanh_phan).toContain('Bảng cũ ở Sapo');
    // Không có SKU: không hỏi Shopify, dò theo tên ở Sapo
    const noSku = shopOf(SHOP_HIT);
    const tb3 = box({ catalog: bridge(), facts: { sapo: sapoOf(), shop: noSku } });
    await tb3.handler('tim_san_pham', { q: 'whey' });
    const r3 = (await tb3.handler('thanh_phan_cach_dung', { ma: '42355168996', ten: 'whey mẫu' })) as Out;
    expect(noSku.bySku).not.toHaveBeenCalled();
    expect(r3.ket_qua!.khop_theo).toBe('tên');
  });

  it('gian sàn chỉ có cửa hàng Shopify (không có Sapo): vẫn có công cụ dò; không thấy thì báo tra tiếp sổ tay', async () => {
    expect(toolNames(bridge(), false, true)).toContain('thanh_phan_cach_dung');
    const tb = box({ catalog: bridge(['8936000000017']), facts: { sapo: null, shop: shopOf(null) } });
    expect(tb.defs.map((d) => d.name)).toContain('thanh_phan_cach_dung');
    await tb.handler('tim_san_pham', { q: 'whey' });
    const r = (await tb.handler('thanh_phan_cach_dung', { ma: '42355168996', ten: 'whey' })) as Out;
    expect(r.ket_qua).toBeNull();
    expect(r.ghi_chu).toContain('Tra tiếp sổ tay');
  });

  it('gian có danh mục Sapo, Nguồn Data là cửa hàng Shopify: chi tiết chỉ lấy ở Shopify theo SKU của biến thể, không trộn mô tả Sapo; chưa bật thì không hỏi Shopify', async () => {
    const cat = fakeCatalog();
    cat.detail = async (id) => ({ ...ITEMS.find((i) => i.id === id)!, facts: SAPO_FACTS, variants: ['Vani', 'Chocolate'] });
    const shop = shopOf({ ...SHOP_HIT, sections: { thanh_phan: 'Thành phần\nBảng ở Shopify', luu_y: 'Lưu ý\nUống đủ nước.' }, variants: [] });
    const tb = box({ catalog: cat, facts: { sapo: null, shop } });
    await tb.handler('tim_san_pham', { q: 'whey' });
    const r = (await tb.handler('chi_tiet_san_pham', { id: '9001' })) as Out;
    expect(shop.bySku).toHaveBeenCalledWith('GS-5-VAN');
    expect(r.ket_qua!.thanh_phan).toContain('Bảng ở Shopify');
    // Shopify không có mục cách dùng cho SKU này: không lấy bù từ mô tả Sapo của gian
    expect(r.ket_qua).not.toHaveProperty('cach_dung');
    expect(JSON.stringify(r)).not.toContain('Cách dùng ở Sapo');
    // Bảng lấy ở Shopify, sản phẩm ở đó một phân loại: không gắn lời dặn theo vị của danh mục Sapo
    expect(r.ket_qua).not.toHaveProperty('phan_loai');
    expect(r.ket_qua!.luu_y).toContain('Uống đủ nước');
    const off = shopOf(SHOP_HIT);
    const tb2 = box({ catalog: cat });
    await tb2.handler('tim_san_pham', { q: 'whey' });
    await tb2.handler('chi_tiet_san_pham', { id: '9001' });
    expect(off.bySku).not.toHaveBeenCalled();
  });

  it('nguồn của một lượt là đúng một cửa hàng: đã chọn Shopify thì chỉ Shopify (kết nối đã xoá hoặc đọc lỗi thì không có nguồn, không tự sang Sapo); chưa chọn thì Sapo', async () => {
    const sapo = sapoOf();
    const shop = shopOf(null);
    const bot = { id: 1, name: 'Bot', brand: '', price_source: 'sapo' as const, price_config_enc: 'x' };
    const byId = vi.fn(async (id: number) => (id === 5 ? shop : id === 6 ? Promise.reject(new Error('db')) : null));
    const src = factsSourceOf(() => sapo, async () => null, byId);
    expect(await src(bot, null, 5)).toEqual({ sapo: null, shop });
    // Lỡ lưu cả hai (dữ liệu cũ): vẫn chỉ Shopify
    expect(await src(bot, 3, 5)).toEqual({ sapo: null, shop });
    expect(await src(bot, null, 404)).toEqual({ sapo: null });
    expect(await src(bot, null, 6)).toEqual({ sapo: null });
    byId.mockClear();
    expect(await src(bot, null, null)).toEqual({ sapo });
    expect(await src(bot, null)).toEqual({ sapo });
    expect(byId).not.toHaveBeenCalled();
    expect(await factsSourceOf(() => sapo, async () => null)(bot, null, 5)).toEqual({ sapo: null });
    // Cài đặt đã lưu mang cả hai nguồn: đọc ra chỉ còn Shopify; lưu mới mà chọn cả hai thì bị từ chối
    expect(productFactsSettingsOf({ bot_enabled: true, sapo_connection_id: 1, shopify_connection_id: 2 })).toEqual({ bot_enabled: true, sapo_connection_id: null, shopify_connection_id: 2 });
    expect(ProductFactsSettingsSchema.safeParse({ bot_enabled: true, sapo_connection_id: 1, shopify_connection_id: 2 }).success).toBe(false);
    expect(ProductFactsSettingsSchema.safeParse({ bot_enabled: true, sapo_connection_id: 1, shopify_connection_id: null }).success).toBe(true);
  });

  it('luật của bot: được tư vấn bằng các mục khác của mô tả, vẫn giữ luật 7, luật 8 và chốt mỗi vị một bảng', () => {
    for (const k of ['tom_tat', 'diem_noi_bat', 'cong_dung', 'luu_y', 'dung_kem', 'uu_nhuoc', 'so_sanh', 'thuong_hieu', 'danh_gia_nguoi_dung', 'thuoc_tinh', 'thong_tin_khac']) expect(FACTS_RULE).toContain(k);
    expect(FACTS_RULE).toContain('theo phần đánh giá trên trang sản phẩm của shop');
    expect(FACTS_RULE).toMatch(/không bịa tên người, số sao/);
    expect(FACTS_RULE).toMatch(/luật 7/);
    expect(FACTS_RULE).toMatch(/luật 8 vẫn chuyển nhân viên/);
    expect(FACTS_RULE).toContain('mỗi vị có bảng thành phần riêng');
    expect(FACTS_RULE).toContain('Chép đúng tên chất và con số');
  });
});

describe('metafield của sản phẩm: bảng nhãn theo phân loại, hỏi đáp, xuất xứ', () => {
  it('bảng nhãn: mỗi bảng gắn mã phân loại, có khẩu phần, từng dòng "tên | hàm lượng", amino, thành phần, dị ứng; không lấy đường dẫn nguồn', () => {
    const [choco, vani] = labelTablesOf(LABELS);
    expect(choco!.variantIds).toEqual(['51630914273497']);
    expect(vani!.variantIds).toEqual(['51630914273498', '51630914273500']);
    // Một bảng dùng chung cho hai cỡ: cỡ có số lần dùng khác thì có bản chữ riêng; mã không thuộc bảng bị bỏ
    expect(Object.keys(vani!.textByVariant)).toEqual(['51630914273500']);
    expect(labelTextFor(vani!, '51630914273500')).toContain('Số lần dùng: Khoảng 30');
    expect(labelTextFor(vani!, '51630914273498')).toContain('Số lần dùng: Khoảng 73');
    expect(choco!.text).toBe([
      'Bảng trên nhãn: Nutrition Facts · Khẩu phần: 1 muỗng (32 g) · Số lần dùng: Khoảng 71',
      'Năng lượng | 120 kcal | trên 100 g: 375 kcal',
      'Tổng chất béo | 2 g | 3% giá trị hằng ngày',
      '– Chất béo bão hòa | 1 g | 5% giá trị hằng ngày',
      '– – Chất béo trans | 0 g',
      'Chất đạm | 24 g',
      'Amino:',
      'Leucine | 2,6 g',
      'Thành phần: Whey protein isolate, bột ca cao',
      'Dị ứng: Sữa, đậu nành',
      'Ghi chú trên nhãn: * Giá trị hằng ngày dựa trên chế độ 2.000 kcal',
    ].join('\n'));
    expect(JSON.stringify(labelTablesOf(LABELS))).not.toMatch(/hang\.example|source/);
  });
  it('JSON hỏng, sai dạng, quá lớn hoặc bảng rỗng: coi như không có', () => {
    for (const bad of ['{tables:', '"chuỗi"', '42', '', null, undefined, JSON.stringify({ tables: [{ variants: ['1'], rows: [] }] }), JSON.stringify({ tables: 'x' }), `{"tables":[${' '.repeat(400_001)}]}`]) expect(labelTablesOf(bad)).toEqual([]);
    expect(faqOf('[')).toBeNull();
    expect(infoFactsOf('{}')).toBeNull();
    // Mã phân loại không phải số thì bỏ mã, bảng vẫn giữ (chỉ dùng được cho sản phẩm một phân loại)
    expect(labelTablesOf(JSON.stringify({ tables: [{ variants: ['abc; DROP'], rows: [['Đạm', '24 g']] }] }))[0]!.variantIds).toEqual([]);
  });
  it('hỏi đáp: ghép từng cặp hỏi, đáp; bỏ cặp nêu giá tiền. Xuất xứ: một dòng chữ', () => {
    expect(faqOf(FAQ)).toBe('Hỏi: Uống lúc nào tốt nhất?\nĐáp: Sau tập trong 30 phút.\nHỏi: Có dùng được khi giảm cân không?\nĐáp: Được, tính vào tổng đạm trong ngày.');
    expect(originOf('  Hoa  Kỳ ')).toBe('Hoa Kỳ');
    for (const bad of ['', null, '{"a":1}', '["Mỹ"]', 7]) expect(originOf(bad === 7 ? {} : bad)).toBeNull();
  });
  it('chọn bảng của một phân loại: đúng mã thì lấy; phân loại chưa có bảng thì null, không mượn bảng của vị khác', () => {
    const shop = { labels: labelTablesOf(LABELS), infoFacts: null, variantList: [V.choco, V.vani, V.dau] };
    expect(labelOfVariant(shop, V.choco)).toContain('120 kcal');
    expect(labelOfVariant(shop, V.vani)).toContain('110 kcal');
    expect(labelOfVariant(shop, V.dau)).toBeNull();
    // Bảng không ghi thuộc phân loại nào: chỉ dùng cho sản phẩm một phân loại
    const loose = labelTablesOf(JSON.stringify({ tables: [{ title: 'Supplement Facts', rows: [['Vitamin C', '500 mg']] }] }));
    expect(labelOfVariant({ labels: loose, infoFacts: null, variantList: [{ id: '1', title: 'Default Title' }] }, { id: '1', title: 'Default Title' })).toContain('Vitamin C | 500 mg');
    expect(labelOfVariant({ labels: loose, infoFacts: null, variantList: [V.choco, V.vani] }, V.choco)).toBeNull();
  });
  it('bảng dự phòng (info.facts): chỉ dùng khi không có bảng theo phân loại, và tên bảng nêu đúng vị hoặc sản phẩm một phân loại', () => {
    const info = infoFactsOf(JSON.stringify({ title: 'Supplement Facts - Vị Chocolate', rows: [['Đạm', '24 g'], ['BCAA', '5,5 g']] }))!;
    expect(info.text).toBe('Bảng trên nhãn: Supplement Facts - Vị Chocolate\nĐạm | 24 g\nBCAA | 5,5 g');
    const big = { id: '9', title: 'Chocolate / 5 Lbs' };
    expect(labelOfVariant({ labels: [], infoFacts: info, variantList: [big, V.vani] }, big)).toContain('Đạm | 24 g');
    expect(labelOfVariant({ labels: [], infoFacts: info, variantList: [big, V.vani] }, V.vani)).toBeNull();
    expect(labelOfVariant({ labels: [], infoFacts: info, variantList: [V.vani] }, V.vani)).toContain('Đạm | 24 g');
    // Tên phân loại chỉ có cỡ (không biết vị): không chắc thì bỏ
    expect(labelOfVariant({ labels: [], infoFacts: info, variantList: [{ id: '3', title: '5 Lbs' }, { id: '4', title: '10 Lbs' }] }, { id: '3', title: '5 Lbs' })).toBeNull();
    // Đã có bảng theo phân loại thì không dùng bảng dự phòng cho phân loại thiếu bảng
    expect(labelOfVariant({ labels: labelTablesOf(LABELS), infoFacts: info, variantList: [V.choco, V.dau] }, V.dau)).toBeNull();
  });
  it('tra theo SKU: câu truy vấn lấy mã phân loại và bốn metafield; kết quả có phân loại khớp SKU, bảng nhãn, hỏi đáp, xuất xứ', async () => {
    clearShopifyFactsCache();
    const calls: { query: string }[] = [];
    const node = variantNode('S-CHOCO', ['Chocolate', 'Vanilla'], { supplementFacts: LABELS, faq: FAQ, origin: 'Hoa Kỳ', infoFacts: null });
    node.data.productVariants.nodes[0]!.id = VARIANTS[0]!.id;
    node.data.productVariants.nodes[0]!.product.variants.nodes = VARIANTS;
    const fetchFn = (async (_u: string | URL, init?: RequestInit) => { calls.push(JSON.parse(String(init!.body))); return jres(200, node); }) as typeof fetch;
    const r = (await shopifyFactsSource(CFG, fetchFn).bySku('s-choco'))!;
    for (const part of ['id sku title', 'namespace: "specs", key: "supplement_facts"', 'namespace: "info", key: "faq"', 'namespace: "legal", key: "origin"', 'namespace: "info", key: "facts"']) expect(calls[0]!.query).toContain(part);
    expect(calls[0]!.query).not.toMatch(/image|media|source_url/i);
    expect(r.variant).toEqual(V.choco);
    expect(r.variantList).toEqual([V.choco, V.vani, V.dau]);
    expect(r.variants).toEqual(['Chocolate', 'Vanilla', 'Strawberry']);
    expect(labelOfVariant(r, r.variant)).toContain('Khẩu phần: 1 muỗng (32 g)');
    expect(r.sections.hoi_dap).toContain('Hỏi: Uống lúc nào tốt nhất?');
    expect(r.origin).toBe('Hoa Kỳ');
    // Cửa hàng không có metafield nào: mọi thứ như trước
    clearShopifyFactsCache();
    const plain = (await shopifyFactsSource(CFG, (async () => jres(200, variantNode('S1'))) as unknown as typeof fetch).bySku('S1'))!;
    expect(plain).toMatchObject({ labels: [], infoFacts: null, origin: null });
    expect(plain.sections.hoi_dap).toBeUndefined();
  });
});

describe('bảng thành phần của đúng vị khách hỏi', () => {
  const withLabels: ShopFacts = { ...SHOP_HIT, variant: V.choco, variantList: [V.choco, V.vani, V.dau], variants: ['Chocolate', 'Vanilla', 'Strawberry'], labels: labelTablesOf(LABELS), origin: 'Hoa Kỳ', sections: { ...SHOP_HIT.sections, hoi_dap: faqOf(FAQ)! } };
  const ask = async (shop: ShopFacts, phan_loai: string | null) => {
    const tb = box({ catalog: bridge(['S-CHOCO']), facts: { sapo: sapoOf(), shop: shopOf(shop) } });
    await tb.handler('tim_san_pham', { q: 'whey' });
    return (await tb.handler('thanh_phan_cach_dung', { ma: '42355168996', ten: 'whey mẫu', phan_loai })) as Out;
  };

  it('tên vị khách hỏi trùng một phần tên vị khác: lấy đúng vị có tên khớp trọn, không lấy vị khớp SKU chỉ vì tên có chứa chữ đó', async () => {
    const pb = { id: '51630914273501', title: 'Chocolate Peanut Butter / 5 Lbs' };
    const plain = { id: '51630914273497', title: 'Chocolate / 5 Lbs' };
    const pbLabel = JSON.stringify({ tables: [{ variants: [pb.id], title: 'Nutrition Facts', serving: '1 muỗng (36 g)', servings: '63', rows: [{ n: 'Năng lượng', a: '140 kcal', i: 0 }], amino: [], ingredients: 'Whey, bơ đậu phộng', allergens: 'Đậu phộng', footnotes: [] }] });
    const shop: ShopFacts = { ...withLabels, variant: pb, variantList: [pb, plain, V.vani], variants: [pb.title, plain.title, 'Vanilla'], labels: [...labelTablesOf(LABELS), ...labelTablesOf(pbLabel)] };
    const r = await ask(shop, 'chocolate');
    expect(r.ket_qua!.bang_cua_phan_loai).toBe('Chocolate / 5 Lbs');
    expect(r.ket_qua!.thanh_phan).toContain('120 kcal');
    expect(r.ket_qua!.thanh_phan).not.toContain('Đậu phộng');
    // Hỏi đúng tên đầy đủ của vị kia thì ra bảng của vị kia
    expect((await ask(shop, 'Chocolate Peanut Butter')).ket_qua!.thanh_phan).toContain('140 kcal');
    // Chữ nằm lưng chừng một từ không tính là khớp: "choco" không phải tên vị nào
    expect((await ask(shop, 'choco')).ghi_chu).toMatch(/không có|không thấy|không khớp/i);
  });

  it('gian sàn, khách chưa nói vị: trả bảng nhãn của phân loại khớp SKU, ghi rõ tên phân loại, kèm danh sách vị, hỏi đáp và xuất xứ', async () => {
    const r = await ask(withLabels, null);
    expect(r.ket_qua!.thanh_phan).toContain('Bảng trên nhãn: Nutrition Facts · Khẩu phần: 1 muỗng (32 g)');
    expect(r.ket_qua!.thanh_phan).toContain('Chất đạm | 24 g');
    expect(r.ket_qua!.thanh_phan).toContain('DU_LIEU_CUA_HANG');
    // Bảng nhãn thay cho bảng viết trong mô tả
    expect(r.ket_qua!.thanh_phan).not.toContain('Phân tích thành phần chi tiết');
    expect(r.ket_qua!.bang_cua_phan_loai).toBe('Chocolate');
    expect(r.ket_qua!.phan_loai).toEqual(['Chocolate', 'Vanilla', 'Strawberry']);
    expect(r.ghi_chu).toContain('bảng trên nhãn của đúng phân loại "Chocolate"');
    expect(r.ghi_chu).toContain('gọi lại công cụ này với phan_loai');
    // Không còn lời dặn "bảng của MỘT phân loại không rõ"
    expect(r.ghi_chu).not.toContain('của MỘT phân loại');
    expect(r.ket_qua!.xuat_xu).toBe('Hoa Kỳ');
    expect(r.ket_qua!.hoi_dap).toContain('Uống lúc nào tốt nhất');
    expect(JSON.stringify(r)).not.toMatch(/hang\.example|1\.650\.000/);
  });

  it('gian sàn, khách hỏi vị khác: gọi lại với tên vị thì ra bảng của đúng vị đó (không phân biệt hoa thường, dấu)', async () => {
    const r = await ask(withLabels, 'vanilla');
    expect(r.ket_qua!.bang_cua_phan_loai).toBe('Vanilla');
    expect(r.ket_qua!.thanh_phan).toContain('Khẩu phần: 1 muỗng (31 g)');
    expect(r.ket_qua!.thanh_phan).toContain('Năng lượng | 110 kcal');
    expect(r.ket_qua!.thanh_phan).not.toContain('120 kcal');
  });

  it('vị chưa có bảng riêng: dùng bảng trong mô tả, nói rõ chưa có bảng của vị đó và giữ lời dặn mỗi vị một bảng', async () => {
    const r = await ask(withLabels, 'Strawberry');
    expect(r.ket_qua).not.toHaveProperty('bang_cua_phan_loai');
    expect(r.ket_qua!.thanh_phan).toContain('Phân tích thành phần chi tiết');
    expect(r.ket_qua!.thanh_phan).not.toMatch(/120 kcal|110 kcal/);
    expect(r.ghi_chu).toContain('chưa lưu bảng nhãn riêng cho phân loại "Strawberry"');
    expect(r.ghi_chu).toContain('của MỘT phân loại');
  });

  it('tên vị không có ở cửa hàng: nói rõ, trả bảng của phân loại khớp SKU kèm tên phân loại', async () => {
    const r = await ask(withLabels, 'Matcha');
    expect(r.ghi_chu).toContain('không có phân loại tên "Matcha"');
    expect(r.ket_qua!.bang_cua_phan_loai).toBe('Chocolate');
  });

  it('cùng vị nhiều cỡ: ưu tiên phân loại khớp SKU, rồi phân loại có bảng riêng', async () => {
    const small = { id: '51630914273497', title: 'Chocolate / 2 Lbs' };
    const large = { id: '777', title: 'Chocolate / 5 Lbs' };
    const shop: ShopFacts = { ...withLabels, variant: large, variantList: [small, large, V.vani], variants: ['Chocolate / 2 Lbs', 'Chocolate / 5 Lbs', 'Vanilla'] };
    // SKU là cỡ 5 Lbs (chưa có bảng riêng), khách hỏi "chocolate": giữ đúng phân loại của SKU, không mượn bảng cỡ khác
    const r = await ask(shop, 'chocolate');
    expect(r.ket_qua).not.toHaveProperty('bang_cua_phan_loai');
    expect(r.ghi_chu).toContain('chưa lưu bảng nhãn riêng cho phân loại "Chocolate / 5 Lbs"');
    // SKU là vị khác: chọn phân loại Chocolate có bảng riêng
    const r2 = await ask({ ...shop, variant: V.vani }, 'chocolate');
    expect(r2.ket_qua!.bang_cua_phan_loai).toBe('Chocolate / 2 Lbs');
  });

  it('sản phẩm một phân loại có bảng nhãn: dùng bảng nhãn, không gắn tên phân loại hay lời dặn theo vị', async () => {
    const one = { id: '51630914273497', title: 'Default Title' };
    const r = await ask({ ...withLabels, variant: one, variantList: [one], variants: [] }, null);
    expect(r.ket_qua!.thanh_phan).toContain('Khẩu phần: 1 muỗng (32 g)');
    expect(r.ket_qua).not.toHaveProperty('bang_cua_phan_loai');
    expect(r.ket_qua).not.toHaveProperty('phan_loai');
    expect(r.ghi_chu ?? '').not.toMatch(/phân loại/);
  });

  it('mô tả không theo khuôn nhưng có bảng nhãn: vẫn trả được bảng và không dò sang sản phẩm khác theo tên', async () => {
    const sapo = sapoOf();
    const tb = box({ catalog: bridge(['SKU-CHI-CO-O-SHOPIFY']), facts: { sapo, shop: shopOf({ ...withLabels, sections: {} }) } });
    await tb.handler('tim_san_pham', { q: 'whey' });
    const r = (await tb.handler('thanh_phan_cach_dung', { ma: '42355168996', ten: 'whey khác', phan_loai: null })) as Out;
    expect(r.ket_qua!.thanh_phan).toContain('Chất đạm | 24 g');
    expect(sapo.searchVariants).not.toHaveBeenCalled();
  });

  it('gian có danh mục Sapo: sản phẩm là một phân loại cụ thể, chi tiết trả bảng nhãn của đúng phân loại đó', async () => {
    const cat = fakeCatalog();
    cat.detail = async (id) => ({ ...ITEMS.find((i) => i.id === id)!, facts: SAPO_FACTS, variants: ['Vani', 'Chocolate'] });
    const tb = box({ catalog: cat, facts: { sapo: null, shop: shopOf({ ...withLabels, variant: V.vani }) } });
    await tb.handler('tim_san_pham', { q: 'whey' });
    const r = (await tb.handler('chi_tiet_san_pham', { id: '9001' })) as Out;
    expect(r.ket_qua!.bang_cua_phan_loai).toBe('Vanilla');
    expect(r.ket_qua!.thanh_phan).toContain('Năng lượng | 110 kcal');
    expect(r.ket_qua!.thanh_phan).not.toContain('Bảng cũ ở Sapo');
    expect(r.ket_qua!.cach_dung).toBeDefined();
    expect(r.ghi_chu).toContain('bảng trên nhãn của đúng phân loại "Vanilla"');
    expect(r.ghi_chu).toContain('xem chi tiết đúng sản phẩm của phân loại đó');
    expect(r.ket_qua!.xuat_xu).toBe('Hoa Kỳ');
  });

  it('bảng nhãn dài hơn bảng trong mô tả: bỏ mục ưu tiên thấp để cả lượt vẫn trong trần tổng, không bỏ thành phần và cách dùng', async () => {
    const fat = (n: number) => `Tiêu đề\n${'chữ '.repeat(Math.ceil(n / 4))}`.slice(0, n);
    const sections = { thanh_phan: 'Thành phần\nngắn', cach_dung: fat(1100), tom_tat: fat(650), luu_y: fat(650), cong_dung: fat(850), diem_noi_bat: fat(850), dung_kem: fat(450), uu_nhuoc: fat(650), so_sanh: fat(650), thuong_hieu: fat(550), danh_gia_nguoi_dung: fat(120) };
    const r = await ask({ ...withLabels, sections }, null);
    expect(r.ket_qua!.thanh_phan).toContain('Chất đạm | 24 g');
    expect(r.ket_qua!.cach_dung).toBeDefined();
    expect(r.ket_qua).not.toHaveProperty('danh_gia_nguoi_dung');
    expect(r.ket_qua!.so_sanh).toBeDefined();
  });

  it('bảng nhãn dài (đa vitamin 40 chất có % giá trị hằng ngày): đọc trọn, chất cuối bảng vẫn có; cách dùng dài của cửa hàng không bị cắt lần hai', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ n: `Vitamin thử số ${i + 1} (dạng hoạt chất)`, a: `${i + 1} mg`, i: 0, d: `${(i + 1) * 10}%` }));
    const labels = labelTablesOf(JSON.stringify({ tables: [{ variants: [V.choco.id], title: 'Supplement Facts', serving: '2 viên', servings: '60', rows }] }));
    expect(labels[0]!.text.endsWith('…')).toBe(false);
    const usage = `Cách dùng\n${'Uống sau ăn, mỗi lần một viên. '.repeat(36)}`.slice(0, 1150);
    const r = await ask({ ...withLabels, labels, sections: { cach_dung: usage } }, null);
    expect(r.ket_qua!.thanh_phan).toContain('Vitamin thử số 40 (dạng hoạt chất) | 40 mg | 400% giá trị hằng ngày');
    expect(String(r.ket_qua!.cach_dung).length).toBeGreaterThan(1100);
    expect(r.ghi_chu).not.toContain('đã bị cắt');
  });

  it('bảng dài cỡ bảng dài nhất ở cửa hàng thật (89 dòng kèm danh sách thành phần dài, gần 7.000 ký tự): đọc trọn, không cắt', () => {
    const rows = Array.from({ length: 89 }, (_, i) => ({ n: `Chất số ${i + 1}`, a: `${i + 1} mg`, i: 0, d: '10%' }));
    const ingredients = `${'Thành phần mẫu, '.repeat(180)}hết danh sách`;
    const [label] = labelTablesOf(JSON.stringify({ tables: [{ variants: [V.choco.id], title: 'Supplement Facts', serving: '2 viên', servings: '60', rows, ingredients, allergens: 'Sữa', footnotes: ['** Chưa có giá trị khuyến nghị hằng ngày.'] }] }));
    expect(label!.text.length).toBeGreaterThan(6500);
    expect(label!.text.length).toBeLessThan(LABEL_MAX);
    expect(label!.text.endsWith('…')).toBe(false);
    expect(label!.text).toContain('Chất số 89 | 89 mg | 10% giá trị hằng ngày');
    expect(label!.text).toContain('hết danh sách');
    expect(label!.text).toContain('Ghi chú trên nhãn: ** Chưa có giá trị khuyến nghị hằng ngày.');
  });

  it('bảng nhãn vượt trần: cắt có dấu "…" và dặn không khẳng định sản phẩm không có chất nằm ngoài phần đọc được', async () => {
    const rows = Array.from({ length: 95 }, (_, i) => ({ n: `Chiết xuất thảo mộc dài tên số ${i + 1}`, a: `${i + 1} mg`, i: 0, d: '**' }));
    // Dài hơn mọi bảng thật: 95 dòng kèm danh sách thành phần rất dài
    const labels = labelTablesOf(JSON.stringify({ tables: [{ variants: [V.choco.id], title: 'Supplement Facts', rows, ingredients: 'Chiết xuất mẫu, '.repeat(400) }] }));
    expect(labels[0]!.text.endsWith('…')).toBe(true);
    const r = await ask({ ...withLabels, labels }, null);
    expect(r.ghi_chu).toContain('phần cuối đã bị cắt');
    expect(r.ghi_chu).toContain('KHÔNG khẳng định sản phẩm không có');
  });

  it('luật của bot: có bảng của đúng phân loại thì nêu luôn kèm tên phân loại; vị khác thì tra lại, không dùng bảng vị này cho vị khác', () => {
    expect(FACTS_RULE).toContain('bang_cua_phan_loai');
    expect(FACTS_RULE).toMatch(/không cần hỏi lại vị/);
    expect(FACTS_RULE).toMatch(/không dùng bảng của vị này cho vị khác/);
    expect(FACTS_RULE).toContain('KHÔNG có bang_cua_phan_loai mà có phan_loai');
    for (const k of ['hoi_dap', 'xuat_xu']) expect(FACTS_RULE).toContain(k);
    expect(FACTS_RULE).toMatch(/xách tay, nhập khẩu vẫn theo nguon_hang/);
  });
});
