// Thành phần và hướng dẫn sử dụng lấy từ mô tả sản phẩm của cửa hàng: tách mục khỏi HTML, đưa cho bot ở chi_tiet_san_pham,
// công cụ dò của gian sàn (SKU trước, tên sau), cài đặt và cách chọn cửa hàng nguồn. Không cần DB, không gọi mạng.
import { describe, expect, it, vi } from 'vitest';
import { bridgeCatalog, productVariants } from '../src/inbox/order-bot/catalog.js';
import { factsSourceOf, PRODUCT_FACTS_DEFAULTS, productFactsSettingsOf } from '../src/inbox/order-bot/facts-source.js';
import { orderToolsContext } from '../src/inbox/order-bot/index.js';
import { ASSIST_RULES } from '../src/inbox/ai-assist.js';
import { decideOrderAnswer, FACTS_RULE } from '../src/inbox/order-bot/decide.js';
import { priceMismatches } from '../src/inbox/order-bot/gates.js';
import { createToolbox, toolNames, type ToolboxCtx } from '../src/inbox/order-bot/tools.js';
import type { SapoClient, SapoVariant } from '../src/lib/sapo/client.js';
import { hasFacts, htmlToLines, INGREDIENTS_MAX, productFactsOf } from '../src/lib/sapo/product-facts.js';
import { skuList } from '../src/server/bridge-products.js';
import type { AiReply } from '../src/shared/types.js';
import { routerResult } from './helpers/fakes.js';
import { fakeCatalog, ITEMS, MemStore } from './helpers/order-bot-fakes.js';

// Mô tả mẫu theo đúng cấu trúc trang sản phẩm thật: giới thiệu dài, rồi các mục có tiêu đề h2 và bảng
const DESC = `
<p>Now Inositol là sản phẩm bổ sung ${'giới thiệu '.repeat(60)}</p>
<h2><strong>THÀNH PHẦN CÓ TRONG NOW INOSITOL</strong></h2>
<table><tbody>
<tr><td>Thành phần chính</td><td>500mg Inositol</td></tr>
<tr><td>Serving size</td><td>1 Veg Capsule</td></tr>
</tbody></table>
<h2>CÔNG DỤNG</h2><p>Đoạn công dụng không được lấy.</p>
<h2>HƯỚNG DẪN SỬ DỤNG NOW INOSITOL HIỆU QUẢ</h2>
<p>Người lớn: Uống 1 viên mỗi ngày hoặc theo chỉ dẫn của chuyên gia y tế.</p>
<h3>THÀNH PHẦN DINH DƯỠNG</h3>
<p>Supplement Facts<br>Serving Size: 1 Veg Capsule</p>
<table><tr><th></th><th>Amount Per Serving</th><th>% Daily Value</th></tr><tr><td>Vitamin B-12</td><td>1,000 mcg</td><td>41,667%</td></tr></table>
<p>Other Ingredients: Rice Flour &amp; Silicon Dioxide.</p>`;

describe('tách mục thành phần, hướng dẫn sử dụng khỏi mô tả', () => {
  it('lấy đúng các mục có tiêu đề thành phần và cách dùng, giữ hàng của bảng, bỏ mục khác', () => {
    const f = productFactsOf(DESC);
    expect(f.ingredients).toContain('THÀNH PHẦN CÓ TRONG NOW INOSITOL');
    expect(f.ingredients).toContain('Thành phần chính | 500mg Inositol');
    expect(f.ingredients).toContain('Vitamin B-12 | 1,000 mcg | 41,667%');
    expect(f.ingredients).toContain('Other Ingredients: Rice Flour & Silicon Dioxide.');
    expect(f.ingredients).not.toContain('Đoạn công dụng');
    expect(f.usage).not.toContain('Đoạn công dụng');
    expect(f.ingredients).not.toContain('giới thiệu');
    expect(f.usage).toBe('HƯỚNG DẪN SỬ DỤNG NOW INOSITOL HIỆU QUẢ\nNgười lớn: Uống 1 viên mỗi ngày hoặc theo chỉ dẫn của chuyên gia y tế.');
    expect(hasFacts(f)).toBe(true);
  });
  it('tiêu đề là đoạn in đậm ngắn cũng tính; đoạn in đậm dài là câu văn', () => {
    const f = productFactsOf('<p>Mở đầu</p><p><strong>Cách dùng</strong></p><p>Pha 1 muỗng với 200ml nước.</p><p><b>Thành phần</b></p><ul><li>Whey Isolate</li><li>Cacao</li></ul>');
    expect(f.usage).toBe('Cách dùng\nPha 1 muỗng với 200ml nước.');
    expect(f.ingredients).toBe('Thành phần\nWhey Isolate\nCacao');
    const long = productFactsOf(`<p><strong>Thành phần của sản phẩm này ${'rất '.repeat(40)}tốt</strong></p><p>Whey</p>`);
    expect(long.ingredients).toBeNull();
  });
  it('mô tả trống, không có mục, hay mục rỗng thì null; không lấy chữ ngoài mục', () => {
    expect(productFactsOf('')).toEqual({ ingredients: null, usage: null });
    expect(productFactsOf(null)).toEqual({ ingredients: null, usage: null });
    expect(productFactsOf('<p>Sản phẩm có thành phần tự nhiên, cách dùng đơn giản.</p>')).toEqual({ ingredients: null, usage: null });
    expect(productFactsOf('<h2>Thành phần</h2><h2>Bảo quản</h2><p>Nơi khô ráo</p>')).toEqual({ ingredients: null, usage: null });
    expect(hasFacts(productFactsOf(''))).toBe(false);
  });
  it('mục quá dài thì cắt theo dòng và đánh dấu còn nữa; bỏ script, giải mã ký tự HTML', () => {
    const rows = Array.from({ length: 200 }, (_, i) => `<tr><td>Chất ${i}</td><td>${i} mg</td></tr>`).join('');
    const f = productFactsOf(`<h2>Thành phần</h2><table>${rows}</table>`);
    expect(f.ingredients!.length).toBeLessThanOrEqual(INGREDIENTS_MAX);
    expect(f.ingredients!.endsWith('\n…')).toBe(true);
    expect(f.ingredients).toContain('Chất 0 | 0 mg');
    expect(htmlToLines('<p>A&nbsp;&amp;&nbsp;B &#8211; C</p><script>alert(1)</script><div>D</div>')).toBe('A & B – C\nD');
  });
});

// Cửa hàng nguồn giả: danh mục có SKU, chi tiết có mục thành phần
const SAPO_ITEMS: SapoVariant[] = [
  { variant_id: '7001', product_id: '301', title: 'Now Inositol Capsules 500mg', sku: 'NOW-INO-500', price_vnd: 590000, stock: 4, published: true },
  { variant_id: '7002', product_id: '302', title: 'Now Inositol Powder 227g', sku: 'NOW-INO-PWD', price_vnd: 690000, stock: 2, published: true },
  { variant_id: '7003', product_id: '303', title: 'Now Methyl B-12 1000mcg', sku: 'NOW-B12', price_vnd: 390000, stock: 9, published: true },
];
const factsSapo = (over: Partial<SapoClient> = {}) => ({
  listCatalog: vi.fn(async () => SAPO_ITEMS),
  searchVariants: vi.fn(async (q: string) => SAPO_ITEMS.filter((v) => q.toLowerCase().split(/\s+/).every((t) => v.title.toLowerCase().includes(t)))),
  getVariant: vi.fn(async (id: string) => {
    const v = SAPO_ITEMS.find((x) => x.variant_id === id);
    if (!v) return null;
    return { ...v, facts: id === '7003' ? { ingredients: 'Thành phần\nVitamin B-12 | 1,000 mcg | 41,667%', usage: null } : productFactsOf(DESC) };
  }),
  ...over,
}) as unknown as SapoClient;

const bridge = (skus?: string[]) => bridgeCatalog('shopee', 'nowfoods', async () => ({
  ok: true, supported: true,
  page: { products: [{ id: '42355168996', title: 'Viên uống Inositol Now (100 viên) giúp bổ trứng', price_min: 546500, price_max: 546500, currency: 'VND', stock: 7, ...(skus ? { skus } : {}) }] },
}));
const box = (over: Partial<ToolboxCtx>) => {
  const store = new MemStore();
  return { store, tb: createToolbox({ convId: 50, pageId: 13, catalog: null, sapo: null, store, kb: [], ...over }) };
};
type Out = { ket_qua: Record<string, string> | null; ghi_chu?: string; ten_gan_giong?: string[]; san_pham?: string };

describe('bot đọc thành phần, hướng dẫn sử dụng', () => {
  it('gian có danh mục Sapo: chi_tiet_san_pham kèm hai mục khi cài đặt cho phép, không kèm khi tắt', async () => {
    const withFacts = fakeCatalog();
    withFacts.detail = async (id) => ({ ...ITEMS.find((i) => i.id === id)!, description: 'Mô tả ngắn', facts: productFactsOf(DESC) });
    const on = box({ catalog: withFacts, facts: { sapo: null } });
    await on.tb.handler('tim_san_pham', { q: 'creatine' });
    const a = (await on.tb.handler('chi_tiet_san_pham', { id: '9003' })) as Out;
    expect(a.ket_qua!.thanh_phan).toContain('<<<DU_LIEU_CUA_HANG');
    expect(a.ket_qua!.thanh_phan).toContain('Thành phần chính | 500mg Inositol // Serving size | 1 Veg Capsule');
    expect(a.ket_qua!.cach_dung).toContain('Uống 1 viên mỗi ngày');
    // Gian Sapo không cần công cụ dò riêng
    expect(on.tb.defs.map((d) => d.name)).not.toContain('thanh_phan_cach_dung');

    const off = box({ catalog: withFacts });
    await off.tb.handler('tim_san_pham', { q: 'creatine' });
    const b = (await off.tb.handler('chi_tiet_san_pham', { id: '9003' })) as Out;
    expect(b.ket_qua).not.toHaveProperty('thanh_phan');
    expect(b.ket_qua).not.toHaveProperty('cach_dung');
  });

  it('gian sàn: có công cụ dò khi có cửa hàng nguồn; khớp theo SKU của sản phẩm đã thấy, không trả giá hay tồn của cửa hàng nguồn', async () => {
    expect(toolNames(bridge(), false)).not.toContain('thanh_phan_cach_dung');
    expect(toolNames(bridge(), false, true)).toContain('thanh_phan_cach_dung');
    expect(toolNames(fakeCatalog(), true, true)).not.toContain('thanh_phan_cach_dung');
    expect(toolNames(null, false, true)).toContain('thanh_phan_cach_dung');

    const sapo = factsSapo();
    const { tb } = box({ catalog: bridge(['now-ino-500', 'X']), facts: { sapo } });
    const found = (await tb.handler('tim_san_pham', { q: 'inositol' })) as { sku?: string }[];
    expect(JSON.stringify(found)).toContain('now-ino-500');
    const pricesBefore = [...tb.state.toolPrices];
    const r = (await tb.handler('thanh_phan_cach_dung', { ma: '42355168996', ten: 'tên sai hẳn' })) as Out;
    expect(r.ket_qua!.khop_theo).toBe('SKU');
    expect(r.ket_qua!.san_pham).toBe('Now Inositol Capsules 500mg');
    expect(r.ket_qua!.thanh_phan).toContain('500mg Inositol');
    expect(r.ghi_chu).toBeUndefined();
    expect(sapo.searchVariants).not.toHaveBeenCalled();
    expect(JSON.stringify(r)).not.toContain('590000');
    // Giá của cửa hàng nguồn không vào danh sách giá được phép; số "41,667%" trong bảng thì có, để cổng kiểm giá không báo nhầm
    expect(tb.state.toolPrices.filter((p) => !pricesBefore.includes(p))).toEqual([41667]);
    expect(priceMismatches('Vitamin B-12 1,000 mcg (41,667% giá trị hằng ngày)', [], tb.state.toolPrices)).toEqual([]);
    expect(tb.state.used.at(-1)).toEqual({ name: 'thanh_phan_cach_dung', args: { ma: '42355168996', ten: 'tên sai hẳn' }, count: 1 });
  });

  it('gian sàn: không có SKU hoặc SKU không khớp thì dò theo tên, kèm lời dặn kiểm đúng sản phẩm và tên gần giống', async () => {
    const sapo = factsSapo();
    const { tb } = box({ catalog: bridge(['KHONG-CO']), facts: { sapo } });
    await tb.handler('tim_san_pham', { q: 'inositol' });
    const r = (await tb.handler('thanh_phan_cach_dung', { ma: '42355168996', ten: 'now inositol' })) as Out;
    expect(r.ket_qua!.khop_theo).toBe('tên');
    expect(r.ket_qua!.san_pham).toBe('Now Inositol Capsules 500mg');
    expect(r.ten_gan_giong).toEqual(['Now Inositol Powder 227g']);
    expect(r.ghi_chu).toContain('Khớp theo tên');
    // Chưa tìm sản phẩm (ma null) vẫn dò theo tên được
    const n = (await box({ catalog: bridge(), facts: { sapo } }).tb.handler('thanh_phan_cach_dung', { ma: null, ten: 'now methyl b-12' })) as Out;
    expect(n.ket_qua!.thanh_phan).toContain('41,667%');
    expect(n.ket_qua).not.toHaveProperty('cach_dung');
    expect(n.ghi_chu).toContain('chưa có hướng dẫn sử dụng');
    expect(n.ghi_chu).toContain('kiến thức chung');
  });

  it('không thấy sản phẩm, mô tả không có mục, hay gian không có cửa hàng nguồn: báo rõ, không đoán', async () => {
    const sapo = factsSapo({ getVariant: vi.fn(async () => ({ ...SAPO_ITEMS[0]!, facts: { ingredients: null, usage: null } })) as unknown as SapoClient['getVariant'] });
    const { tb } = box({ catalog: bridge(), facts: { sapo } });
    const none = (await tb.handler('thanh_phan_cach_dung', { ma: null, ten: 'creatine xyz' })) as Out;
    expect(none.ket_qua).toBeNull();
    expect(none.ghi_chu).toContain('Tra tiếp sổ tay (tra_chinh_sach)');
    expect(none.ghi_chu).toContain('kiến thức chung');
    expect(none.ghi_chu).toContain('không bịa con số riêng');
    const empty = (await tb.handler('thanh_phan_cach_dung', { ma: null, ten: 'now inositol capsules' })) as Out;
    expect(empty.ket_qua).toBeNull();
    expect(empty.san_pham).toBe('Now Inositol Capsules 500mg');
    expect(empty.ghi_chu).toContain('chưa có bảng thành phần và hướng dẫn sử dụng');
    // Gian không có cửa hàng nguồn: công cụ không nằm trong danh sách, gọi thì bị chặn
    const off = box({ catalog: bridge() });
    expect(off.tb.defs.map((d) => d.name)).not.toContain('thanh_phan_cach_dung');
    expect(JSON.stringify(await off.tb.handler('thanh_phan_cach_dung', { ma: null, ten: 'now inositol' }))).toContain('không dùng được ở gian này');
  });
});

describe('thiếu thành phần, hướng dẫn sử dụng ở cửa hàng: tra tiếp nguồn khác rồi mới chuyển nhân viên', () => {
  const reply = (r: Partial<AiReply>): AiReply => ({ tra_loi: 'Dạ', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '', ...r });
  const input = (runAi: Parameters<typeof decideOrderAnswer>[0]['runAi']) => ({
    kb: [], context: [{ id: '1', from: 'customer' as const, text: 'uống sau ăn hay trước ăn em', at: '' }], customerText: 'uống sau ăn hay trước ăn em', pageName: 'NOW Foods', platform: 'shopee' as const,
    source: 'inbox' as const, now: new Date('2026-12-09T08:00:00Z'), isFirstBotMessage: false, budgetExceeded: false, runAi,
    tools: { convId: 50, pageId: 13, catalog: bridge(), sapo: null, store: new MemStore(), facts: { sapo: factsSapo() } },
  });
  it('luật của bot: thiếu mục thì tra sổ tay, hết thì được dùng kiến thức chung; con số riêng của sản phẩm thì chuyển nhân viên', () => {
    expect(FACTS_RULE).toContain('tra tiếp nguồn khác của cửa hàng trước khi chuyển');
    expect(FACTS_RULE).toContain('tra_chinh_sach');
    expect(FACTS_RULE).toContain('được trả lời bằng kiến thức chung');
    expect(FACTS_RULE).toContain('dùng theo liều ghi trên nhãn');
    expect(FACTS_RULE).toContain('Không bịa con số riêng của đúng sản phẩm');
    expect(FACTS_RULE).toContain('Luật 7 và luật 8 vẫn giữ nguyên');
    expect(FACTS_RULE).not.toContain('không dùng kiến thức riêng');
    // Trợ lý soạn: cùng nguyên tắc, kèm ghi chú để nhân viên kiểm
    expect(ASSIST_RULES).toContain('được soạn theo kiến thức chung');
    expect(ASSIST_RULES).toContain('theo kiến thức chung, chưa có trong mô tả hay sổ tay');
  });
  it('cửa hàng không có sản phẩm nhưng bot trả lời được từ nguồn khác: không bị ép chuyển nhân viên', async () => {
    const d = await decideOrderAnswer(input(async (i) => {
      const r = (await i.toolHandler('thanh_phan_cach_dung', { ma: null, ten: 'creatine xyz' })) as Out;
      expect(r.ghi_chu).toContain('Tra tiếp sổ tay (tra_chinh_sach)');
      await i.toolHandler('tra_chinh_sach', { q: 'cách dùng creatine' });
      return routerResult(reply({ tra_loi: 'Dạ theo hướng dẫn của shop, creatine dùng 3–5g mỗi ngày ạ.' }));
    }));
    expect(d.route).toBe('ai');
    expect(d.replyText).toContain('creatine');
  });
  it('tra hết không có: AI đặt can_nhan_vien thì hội thoại chuyển nhân viên', async () => {
    const d = await decideOrderAnswer(input(async (i) => {
      const r = (await i.toolHandler('thanh_phan_cach_dung', { ma: null, ten: 'now methyl b-12' })) as Out;
      expect(r.ghi_chu).toContain('chưa có hướng dẫn sử dụng');
      return routerResult(reply({ tra_loi: 'Dạ em nhờ nhân viên kiểm ạ.', can_nhan_vien: true, ly_do: 'mô tả và sổ tay chưa có hướng dẫn sử dụng' }));
    }));
    expect(d.route).toBe('handoff');
    expect(d.replyText).toBeNull();
  });
  it('gian có danh mục Sapo: chi tiết thiếu mục nào thì kèm lời dặn tra sổ tay rồi mới chuyển nhân viên', async () => {
    const cat = fakeCatalog();
    cat.detail = async (id) => ({ ...ITEMS.find((i) => i.id === id)!, facts: { ingredients: 'Thành phần\nWhey Isolate', usage: null } });
    const { tb } = box({ catalog: cat, facts: { sapo: null } });
    await tb.handler('tim_san_pham', { q: 'creatine' });
    const r = (await tb.handler('chi_tiet_san_pham', { id: '9003' })) as Out;
    expect(r.ket_qua!.thanh_phan).toContain('Whey Isolate');
    expect(r.ghi_chu).toBe('Mô tả của cửa hàng chưa có hướng dẫn sử dụng. Khách hỏi mục đó thì tra tiếp sổ tay (tra_chinh_sach); sổ tay cũng không có thì trả lời bằng kiến thức chung về loại sản phẩm, nói rõ là thông tin chung và dặn dùng theo nhãn; không bịa con số riêng của sản phẩm này.');
    // Công tắc tắt: không có lời dặn, bot giữ cách trả lời cũ
    const off = box({ catalog: cat });
    await off.tb.handler('tim_san_pham', { q: 'creatine' });
    expect(await off.tb.handler('chi_tiet_san_pham', { id: '9003' })).not.toHaveProperty('ghi_chu');
  });
});

describe('sản phẩm nhiều vị: bảng thành phần trong mô tả là của một phân loại', () => {
  const WHEY: SapoVariant[] = [
    { variant_id: '8001', product_id: '401', title: 'Whey Gold 5lbs - Chocolate', sku: 'W-CHO', variant: 'Chocolate', price_vnd: 1650000, stock: 3, published: true },
    { variant_id: '8002', product_id: '401', title: 'Whey Gold 5lbs - Vanilla', sku: 'W-VAN', variant: 'Vanilla', price_vnd: 1650000, stock: 2, published: true },
    { variant_id: '8003', product_id: '401', title: 'Whey Gold 5lbs - Dâu', sku: 'W-DAU', variant: 'Dâu', price_vnd: 1650000, stock: 0, published: false },
    { variant_id: '8004', product_id: '402', title: 'Creatine 300g', sku: 'CR', variant: null, price_vnd: 450000, stock: 9, published: true },
  ];
  it('tên phân loại: chỉ tính phân loại đang bán trên web, từ 2 trở lên mới trả', () => {
    expect(productVariants(WHEY, '401')).toEqual(['Chocolate', 'Vanilla']);
    expect(productVariants(WHEY, '402')).toEqual([]);
    expect(productVariants(WHEY, null)).toEqual([]);
  });
  it('gian Sapo: chi tiết sản phẩm nhiều vị kèm phan_loai và lời dặn không khẳng định cho vị khác; sản phẩm một phân loại thì không', async () => {
    const cat = fakeCatalog();
    cat.detail = async (id) => ({ ...ITEMS.find((i) => i.id === id)!, facts: productFactsOf(DESC), ...(id === '9001' ? { variants: ['Vani', 'Chocolate'] } : {}) });
    const { tb } = box({ catalog: cat, facts: { sapo: null } });
    await tb.handler('tim_san_pham', { q: 'whey' });
    const many = (await tb.handler('chi_tiet_san_pham', { id: '9001' })) as { ket_qua: { phan_loai?: string[] }; ghi_chu?: string };
    expect(many.ket_qua.phan_loai).toEqual(['Vani', 'Chocolate']);
    expect(many.ghi_chu).toContain('bảng thành phần trong mô tả là của MỘT phân loại');
    expect(many.ghi_chu).toContain('không khẳng định bảng này cho vị khác');
    await tb.handler('tim_san_pham', { q: 'creatine' });
    const one = (await tb.handler('chi_tiet_san_pham', { id: '9003' })) as { ket_qua: Record<string, unknown>; ghi_chu?: string };
    expect(one.ket_qua).not.toHaveProperty('phan_loai');
    expect(one.ghi_chu).toBeUndefined();
  });
  it('gian sàn: công cụ dò cũng kèm phan_loai theo danh mục của cửa hàng nguồn', async () => {
    const sapo = {
      listCatalog: vi.fn(async () => WHEY),
      searchVariants: vi.fn(async () => [WHEY[0]!]),
      getVariant: vi.fn(async () => ({ ...WHEY[0]!, facts: productFactsOf(DESC) })),
    } as unknown as SapoClient;
    const { tb } = box({ catalog: bridge(), facts: { sapo } });
    const r = (await tb.handler('thanh_phan_cach_dung', { ma: null, ten: 'whey gold' })) as Out & { ket_qua: { phan_loai?: string[] } };
    expect(r.ket_qua.phan_loai).toEqual(['Chocolate', 'Vanilla']);
    expect(r.ghi_chu).toContain('của MỘT phân loại');
  });
  it('mô tả có mục thành phần riêng từng vị: giữ nguyên tiêu đề từng mục để chọn đúng vị', () => {
    const f = productFactsOf('<h2>Thành phần vị Chocolate</h2><p>Whey, cacao 5g</p><h2>Thành phần vị Vanilla</h2><p>Whey, hương vani</p>');
    expect(f.ingredients).toBe('Thành phần vị Chocolate\nWhey, cacao 5g\nThành phần vị Vanilla\nWhey, hương vani');
  });
  it('luật của bot và trợ lý soạn: chưa rõ vị thì hỏi lại, không khẳng định cho vị khác, cần đúng bảng của một vị thì để nhân viên gửi ảnh nhãn', () => {
    expect(FACTS_RULE).toContain('Khách chưa nói vị thì hỏi lại đang xem vị nào');
    expect(FACTS_RULE).toContain('không khẳng định cho vị khác');
    expect(FACTS_RULE).toContain('đặt can_nhan_vien=true để nhân viên gửi ảnh nhãn');
    expect(ASSIST_RULES).toContain('khách chưa nói vị thì soạn câu hỏi lại vị');
    expect(ASSIST_RULES).toContain('để nhân viên gửi ảnh nhãn đúng vị');
  });
});

describe('cài đặt và cửa hàng nguồn', () => {
  it('mặc định bot chưa dùng; giá trị lưu sai thì lấy mặc định từng trường', () => {
    expect(productFactsSettingsOf(null)).toEqual(PRODUCT_FACTS_DEFAULTS);
    expect(PRODUCT_FACTS_DEFAULTS.bot_enabled).toBe(false);
    expect(productFactsSettingsOf({ bot_enabled: true, sapo_connection_id: 'x' })).toEqual({ bot_enabled: true, sapo_connection_id: null, shopify_connection_id: null });
    expect(productFactsSettingsOf({ bot_enabled: 'yes', sapo_connection_id: 3 })).toEqual({ bot_enabled: false, sapo_connection_id: 3, shopify_connection_id: null });
    expect(productFactsSettingsOf({ shopify_connection_id: 4 }).shopify_connection_id).toBe(4);
    expect(productFactsSettingsOf({ shopify_connection_id: -1 }).shopify_connection_id).toBeNull();
  });
  it('chọn kết nối thì dùng kết nối đó; chưa chọn, kết nối đã xoá hay lỗi thì dùng Sapo của bot; không có gì thì null', async () => {
    const botSapo = factsSapo();
    const connSapo = factsSapo();
    const bot = { id: 1, name: 'Bot', brand: '', price_source: 'sapo' as const, price_config_enc: 'x' };
    const src = factsSourceOf(() => botSapo, async (id) => (id === 7 ? connSapo : id === 9 ? Promise.reject(new Error('db')) : null));
    expect((await src(bot, 7)).sapo).toBe(connSapo);
    expect((await src(null, 7)).sapo).toBe(connSapo);
    expect((await src(bot, null)).sapo).toBe(botSapo);
    expect((await src(bot, 8)).sapo).toBe(botSapo);
    expect((await src(bot, 9)).sapo).toBe(botSapo);
    expect((await src(null, null)).sapo).toBeNull();
  });
  it('ngữ cảnh công cụ mang nguồn theo lượt; không truyền thì tính năng tắt', () => {
    const env = { store: new MemStore(), sapoFor: () => null, bridgeProducts: async () => ({ ok: true as const, supported: false as const }) };
    const page = { id: 13, channel_kind: 'shopee', platform: 'shopee' as const, bot: null };
    expect(orderToolsContext(env, page, 5, 'nowfoods').facts).toBeNull();
    const sapo = factsSapo();
    expect(orderToolsContext(env, page, 5, 'nowfoods', 'inbox', { sapo }).facts).toEqual({ sapo });
  });
  it('SKU cầu nối trả: bỏ rỗng, bỏ trùng không phân biệt hoa thường, bỏ mã quá dài, tối đa 30 mã; không phải mảng thì rỗng', () => {
    expect(skuList([' NOW-1 ', 'now-1', '', 5, 'B', 'x'.repeat(61)])).toEqual(['NOW-1', 'B']);
    expect(skuList(Array.from({ length: 50 }, (_, i) => `S${i}`))).toHaveLength(30);
    expect(skuList('NOW-1')).toEqual([]);
    expect(skuList(undefined)).toEqual([]);
  });
});
