import { describe, expect, it } from 'vitest';
import { filterItems } from '../src/lib/price-sources/index.js';
import { clearPriceCache, searchItems } from '../src/lib/price-sources/common.js';
import { AiReplySchema, normalizeClaimedPrices, type PriceLookupItem } from '../src/shared/types.js';
import { parseJsonReply } from '../src/lib/ai-providers/types.js';
import { mapVariation } from '../src/lib/price-sources/poscake-source.js';
import { generateWithFallback, costVnd, type ProviderRow } from '../src/lib/ai-providers/router.js';
import { AiRefusal, AllProvidersFailed, type AiProvider } from '../src/lib/ai-providers/types.js';
import { PRICE_ITEMS, aiRunner } from './helpers/fakes.js';

describe('nguồn giá', () => {
  it('lọc theo vị và size', () => {
    expect(filterItems(PRICE_ITEMS, { name: 'whey', flavor: 'chocolate' }).map((i) => i.sku)).toEqual(['GS-5-CHO']);
  });
  it('món còn hàng xếp trước rồi mới cắt số kết quả: món còn hàng không bị món hết đẩy ra ngoài', () => {
    const out = Array.from({ length: 12 }, (_, n) => ({ sku: `HET-${n}`, name: `Mass Gainer hết ${n}`, price_vnd: 310000, stock: 0 }));
    const items = [...out, { sku: 'CON', name: 'Labrada Muscle Mass Gainer 12 Lbs', price_vnd: 2190000, stock: 168 }];
    const got = filterItems(items, { name: 'mass gainer' });
    expect(got).toHaveLength(10);
    expect(got[0]!.sku).toBe('CON');
    // Cùng còn hoặc cùng hết thì giữ thứ tự nguồn trả
    expect(got.slice(1, 3).map((i) => i.sku)).toEqual(['HET-0', 'HET-1']);
  });
  it('lọc ra rỗng thì trả nguyên danh sách để AI tự xem', () => {
    expect(filterItems(PRICE_ITEMS, { name: 'whey', flavor: 'dâu' })).toHaveLength(2);
  });
  it('POSCake: gộp tên + thuộc tính, bỏ biến thể ẩn hoặc không có giá', () => {
    const v = { id: 'v1', custom_id: 'SKU1', retail_price: 450000, product: { name: 'Creatine' }, fields: [{ name: 'Size', value: '300g' }] };
    expect(mapVariation(v)).toEqual({ sku: 'SKU1', name: 'Creatine - 300g', price_vnd: 450000, stock: null });
    expect(mapVariation({ ...v, is_hidden: true })).toBeNull();
    expect(mapVariation({ ...v, retail_price: 0 })).toBeNull();
  });
});

const row = (id: number): ProviderRow => ({ id, name: `AI ${id}`, kind: 'anthropic', base_url: null, model: 'claude-haiku-5-5', api_key_enc: null, position: id, enabled: true, monthly_budget_vnd: null });
const input = { system: 's', messages: [{ role: 'user' as const, content: 'q' }], tools: [], toolHandler: async () => null, maxToolRounds: 3 };
const failing = (err: Error): AiProvider => ({ kind: 'anthropic', model: 'm', generate: async () => { throw err; } });
const working: AiProvider = {
  kind: 'openai_compatible', model: 'gpt',
  generate: async () => ({ reply: {} as never, usage: { input: 1000, output: 100, cacheRead: 0 }, raw: {}, model: 'gpt' }),
};

describe('router dự phòng', () => {
  it('AI số 1 lỗi thì sang AI số 2 và ghi lại AI nào trả lời', async () => {
    const res = await generateWithFallback(input, { providers: [{ row: row(1), impl: failing(new Error('429')) }, { row: row(2), impl: working }] });
    expect(res.provider.id).toBe(2);
    expect(res.attempts).toHaveLength(1);
  });
  it('AI từ chối cũng sang AI kế', async () => {
    const res = await generateWithFallback(input, { providers: [{ row: row(1), impl: failing(new AiRefusal()) }, { row: row(2), impl: working }] });
    expect(res.provider.id).toBe(2);
  });
  it('hết AI thì ném AllProvidersFailed', async () => {
    await expect(generateWithFallback(input, { providers: [{ row: row(1), impl: failing(new Error('x')) }] })).rejects.toBeInstanceOf(AllProvidersFailed);
  });
  it('tính tiền theo bảng giá', () => {
    // haiku: 1000*0.1 + 100*0.5 = 150 / 1e6 USD * 26000
    expect(costVnd('claude-haiku-5-5', { input: 1000, output: 100, cacheRead: 0 })).toBeCloseTo(3.9, 1);
  });
  it('bản giả AI "none" không bị gọi nhầm', async () => {
    await expect(aiRunner('none')(input as never)).rejects.toThrow();
  });
});

describe('router chỉ có một AI', () => {
  it('lỗi một lần thì thử lại AI đó; lỗi cả hai lần thì báo kèm lý do', async () => {
    let n = 0;
    const flaky: AiProvider = { kind: 'openai_compatible', model: 'gpt', generate: async () => { if (n++ === 0) throw new Error('502 cổng lỗi'); return working.generate(input as never); } };
    const res = await generateWithFallback(input, { providers: [{ row: row(1), impl: flaky }] });
    expect(res.attempts).toHaveLength(1);
    const err = await generateWithFallback(input, { providers: [{ row: row(1), impl: failing(new Error('502 cổng lỗi')) }] }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(AllProvidersFailed);
    expect((err as AllProvidersFailed).attempts).toHaveLength(2);
    expect((err as Error).message).toContain('502 cổng lỗi');
  });
});

describe('tra theo tên khi ô tìm của nguồn chỉ khớp cụm chữ đúng thứ tự', () => {
  const CATALOG: PriceLookupItem[] = [
    { sku: 'OV-CR-500-U', name: 'Ostrovit Creatine Monohydrate 500g - Unflavoured', price_vnd: 640000, stock: 18 },
    { sku: 'OV-CR-500-C', name: 'Ostrovit Creatine Monohydrate 500g - Cherry', price_vnd: 640000, stock: 0 },
    { sku: 'OV-OAT', name: 'Yến Mạch Ostrovit Instant Oats, 5Kg', price_vnd: 750000, stock: 1 },
    { sku: 'NB-CR', name: 'NutraBio Micronized Creatine Monohydrate', price_vnd: 480000, stock: 14 },
  ];
  /** Nguồn giả: chỉ trả món có tên chứa đúng cả cụm đã tìm (như ô tìm của Sapo) */
  const phraseSource = () => {
    const asked: string[] = [];
    const fetchItems = async (q: string): Promise<PriceLookupItem[]> => (asked.push(q), CATALOG.filter((i) => i.name.toLowerCase().includes(q.toLowerCase())));
    return { asked, fetchItems };
  };

  it('khách gõ ngược thứ tự ("Creatine Ostrovit"): cả cụm không ra gì thì tìm theo từng từ và giữ món có đủ mọi từ', async () => {
    clearPriceCache();
    const s = phraseSource();
    const items = await searchItems(s.fetchItems, 'bot-a', 'Creatine Ostrovit');
    expect(items.map((i) => i.sku)).toEqual(['OV-CR-500-U', 'OV-CR-500-C']);
    expect(s.asked).toEqual(['Creatine Ostrovit', 'creatine']);
    // Lọc xong vẫn xếp món còn hàng trước
    expect(filterItems(items, { name: 'Creatine Ostrovit' })[0]!.sku).toBe('OV-CR-500-U');
  });

  it('các từ không liền nhau ("Ostrovit Monohydrate") cũng ra; cả cụm đã ra thì không tìm thêm; một từ thì giữ nguyên cách cũ', async () => {
    clearPriceCache();
    const s = phraseSource();
    expect((await searchItems(s.fetchItems, 'bot-a', 'Ostrovit Monohydrate')).map((i) => i.sku)).toEqual(['OV-CR-500-U', 'OV-CR-500-C']);
    s.asked.length = 0;
    expect(await searchItems(s.fetchItems, 'bot-a', 'Ostrovit Creatine')).toHaveLength(2);
    expect(s.asked).toEqual(['Ostrovit Creatine']);
    expect(await searchItems(s.fetchItems, 'bot-a', 'Khôngcómónnày')).toEqual([]);
  });

  it('không có món nào đủ mọi từ: trả rỗng (không đưa món chỉ khớp một từ để AI khỏi nhầm), và nhớ đệm để không gọi nguồn lặp lại', async () => {
    clearPriceCache();
    const s = phraseSource();
    expect(await searchItems(s.fetchItems, 'bot-a', 'Creatine Dymatize')).toEqual([]);
    const calls = s.asked.length;
    expect(await searchItems(s.fetchItems, 'bot-a', 'Creatine Dymatize')).toEqual([]);
    expect(s.asked.length).toBe(calls);
  });
});

describe('AI trả danh sách giá lệch mẫu', () => {
  const base = { tra_loi: 'Dạ còn hàng ạ.', do_chac: 'cao', can_nhan_vien: false, ly_do: '' };
  it('dãy số trần, giá dạng chuỗi, khoá khác tên: đưa về đúng mẫu thay vì bỏ cả lượt', () => {
    expect(AiReplySchema.parse({ ...base, gia_nhac_toi: [620000] }).gia_nhac_toi).toEqual([{ san_pham: '', gia_vnd: 620000 }]);
    expect(AiReplySchema.parse({ ...base, gia_nhac_toi: ['640.000đ', { ten: 'Whey', gia: 1650000 }, { san_pham: 'Creatine', gia_vnd: 460000.0 }] }).gia_nhac_toi)
      .toEqual([{ san_pham: '', gia_vnd: 640000 }, { san_pham: 'Whey', gia_vnd: 1650000 }, { san_pham: 'Creatine', gia_vnd: 460000 }]);
    expect(AiReplySchema.parse({ ...base, gia_nhac_toi: null }).gia_nhac_toi).toEqual([]);
    expect(normalizeClaimedPrices([{ san_pham: 'A', gia_vnd: 1000 }])).toEqual([{ san_pham: 'A', gia_vnd: 1000 }]);
  });
  it('phần tử không đọc được thành giá: vẫn báo sai mẫu, và lỗi nêu trường sai (không nêu nội dung)', () => {
    expect(() => AiReplySchema.parse({ ...base, gia_nhac_toi: ['chưa rõ giá'] })).toThrow();
    const schema = { name: 'x', json: {}, parse: (v: unknown) => AiReplySchema.parse(v) };
    expect(() => parseJsonReply(JSON.stringify({ ...base, do_chac: 'rất cao', gia_nhac_toi: [] }), schema as never)).toThrow(/JSON của AI sai mẫu: do_chac/);
  });
});
