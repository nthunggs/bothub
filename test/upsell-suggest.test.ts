// Bộ lọc gợi ý bán thêm và CTKM: đã có trong đơn, hết hàng, tắt, sai kênh, sai cửa hàng, ngoài ngày theo giờ Việt Nam, tối đa 2, ưu tiên.
import { describe, expect, it } from 'vitest';
import { normStore } from '../src/lib/upsell/validate.js';
import { MAX_SUGGESTIONS, pickSuggestions, vnToday, type PairRow, type ProductInfo, type PromoRow, type SuggestInput } from '../src/lib/upsell/suggest.js';

const pair = (suggest: string, o: Partial<PairRow> = {}): PairRow => ({ trigger_variant_id: '1', suggest_variant_id: suggest, kind: 'upsell', pitch: `mời ${suggest}`, priority: 5, enabled: true, ...o });
const promo = (o: Partial<PromoRow> = {}): PromoRow => ({
  id: 1, name: 'Xả kho', pitch: 'giảm 10%', offer: '10%', variant_ids: [], date_from: '2026-12-01', date_to: '2026-12-31',
  channels: ['facebook', 'instagram', 'zalo'], stores: [], enabled: true, ...o,
});
const prod = (title: string, o: Partial<ProductInfo> = {}): ProductInfo => ({ title, price_vnd: 100000, untracked: false, ...o });
// 15:00 giờ VN ngày 15/12/2026
const NOW = Date.parse('2026-12-15T15:00:00+07:00');

const base = (o: Partial<SuggestInput> = {}): SuggestInput => ({
  platform: 'facebook', orderVariantIds: new Set(['1']), triggerIds: ['1'],
  pairs: [pair('2'), pair('3'), pair('4')],
  promos: [],
  products: new Map([['2', prod('Hai')], ['3', prod('Ba')], ['4', prod('Bốn')], ['5', prod('Năm')]]),
  stock: new Map([['2', 9], ['3', 9], ['4', 9], ['5', 9]]),
  storeNames: ['Gian Một', 'cuahang-a'], nowMs: NOW, ...o,
});
const ids = (r: ReturnType<typeof pickSuggestions>): string[] => r.items.map((i) => i.variant_id);

describe('gợi ý sản phẩm', () => {
  it('trả tên, giá, nhãn và câu mời; tối đa hai gợi ý', () => {
    const r = pickSuggestions(base());
    expect(MAX_SUGGESTIONS).toBe(2);
    expect(r.items).toHaveLength(2);
    expect(r.items[0]).toEqual({ variant_id: '2', title: 'Hai', image_url: null, price_vnd: 100000, kind: 'upsell', pitch: 'mời 2' });
  });

  it('xếp theo ưu tiên (số nhỏ trước), cùng ưu tiên thì Upsell trước Cross-sell', () => {
    const r = pickSuggestions(base({ pairs: [pair('2', { priority: 3 }), pair('3', { priority: 1, kind: 'cross_sell' }), pair('4', { priority: 3, kind: 'cross_sell' }), pair('5', { priority: 3 })] }));
    expect(ids(r)).toEqual(['3', '2']);
    expect(ids(pickSuggestions(base({ pairs: [pair('4', { kind: 'cross_sell' }), pair('2')], })))).toEqual(['2', '4']);
  });

  it('bỏ sản phẩm đã có trong đơn (kể cả đơn đang soạn) rồi lấy sản phẩm kế tiếp', () => {
    const r = pickSuggestions(base({ orderVariantIds: new Set(['1', '2']) }));
    expect(ids(r)).toEqual(['3', '4']);
  });

  it('bỏ sản phẩm hết hàng ở kho của đơn (0, không có dòng tồn, hoặc chưa biết tồn); sản phẩm không theo dõi tồn vẫn gợi ý', () => {
    expect(ids(pickSuggestions(base({ stock: new Map([['2', 0], ['3', 4], ['4', 4]]) })))).toEqual(['3', '4']);
    expect(ids(pickSuggestions(base({ stock: new Map([['3', 4], ['4', 4]]) })))).toEqual(['3', '4']);
    expect(ids(pickSuggestions(base({ stock: null })))).toEqual([]);
    expect(ids(pickSuggestions(base({ stock: null, products: new Map([['2', prod('Hai', { untracked: true })]]) })))).toEqual(['2']);
  });

  it('bỏ dòng đang tắt, sản phẩm không còn trên Sapo, dòng của sản phẩm khác trong đơn', () => {
    const r = pickSuggestions(base({ pairs: [pair('2', { enabled: false }), pair('3', { trigger_variant_id: '99' }), pair('9'), pair('4')] }));
    expect(ids(r)).toEqual(['4']);
  });

  it('một sản phẩm gợi ý từ hai dòng chỉ hiện một lần', () => {
    const r = pickSuggestions(base({ triggerIds: ['1', '7'], pairs: [pair('2', { priority: 4 }), pair('2', { trigger_variant_id: '7', priority: 1 }), pair('3')] }));
    expect(ids(r)).toEqual(['2', '3']);
    expect(r.items[0]!.pitch).toBe('mời 2');
  });

  it('chỉ Facebook, Instagram, Zalo OA, Zalo cá nhân; Shopee, TikTok, WhatsApp không có gì', () => {
    for (const p of ['facebook', 'instagram', 'zalo_oa', 'zalo_personal']) expect(pickSuggestions(base({ platform: p, promos: [promo()] })).items.length).toBeGreaterThan(0);
    for (const p of ['shopee', 'tiktok_shop', 'tiktok', 'google', 'whatsapp', 'threads']) {
      expect(pickSuggestions(base({ platform: p, promos: [promo()] }))).toEqual({ items: [], promo: null });
    }
  });

  it('không có dòng nào hợp thì không có gì để hiện', () => {
    expect(pickSuggestions(base({ pairs: [] }))).toEqual({ items: [], promo: null });
  });
});

describe('CTKM', () => {
  const pick = (p: PromoRow[], o: Partial<SuggestInput> = {}) => pickSuggestions(base({ promos: p, ...o })).promo;

  it('hiện CTKM đang chạy kèm hạn', () => {
    expect(pick([promo()])).toEqual({ id: 1, name: 'Xả kho', pitch: 'giảm 10%', offer: '10%', date_to: '2026-12-31' });
  });

  it('ngày bắt đầu và kết thúc tính cả hai đầu; chưa tới hoặc hết hạn thì không hiện', () => {
    expect(pick([promo({ date_from: '2026-12-15', date_to: '2026-12-15' })])).not.toBeNull();
    expect(pick([promo({ date_from: '2026-12-16' })])).toBeNull();
    expect(pick([promo({ date_to: '2026-12-14' })])).toBeNull();
  });

  it('ngày tính theo giờ Việt Nam, không theo giờ máy chủ', () => {
    // 23:30 ngày 31/12 giờ VN = 16:30 UTC cùng ngày; 00:10 ngày 01/01 giờ VN vẫn là 31/12 theo UTC
    const lateNight = Date.parse('2026-12-31T23:30:00+07:00');
    const afterMidnight = Date.parse('2027-01-01T00:10:00+07:00');
    expect(vnToday(lateNight)).toBe('2026-12-31');
    expect(vnToday(afterMidnight)).toBe('2027-01-01');
    expect(pick([promo({ date_to: '2026-12-31' })], { nowMs: lateNight })).not.toBeNull();
    expect(pick([promo({ date_to: '2026-12-31' })], { nowMs: afterMidnight })).toBeNull();
    expect(pick([promo({ date_from: '2027-01-01', date_to: '2027-01-31' })], { nowMs: afterMidnight })).not.toBeNull();
  });

  it('đang tắt, sai kênh, sai cửa hàng thì không hiện', () => {
    expect(pick([promo({ enabled: false })])).toBeNull();
    expect(pick([promo({ channels: ['zalo'] })])).toBeNull();
    expect(pick([promo({ channels: ['zalo'] })], { platform: 'zalo_oa' })).not.toBeNull();
    expect(pick([promo({ channels: ['zalo'] })], { platform: 'zalo_personal' })).not.toBeNull();
    // Kênh trống: mọi gian của bot (trong số bốn nền tảng có thẻ); nhãn Shopee, TikTok không làm thẻ của nhân viên hiện ở gian khác
    expect(pick([promo({ channels: [] })])).not.toBeNull();
    expect(pick([promo({ channels: [] })], { platform: 'zalo_personal' })).not.toBeNull();
    expect(pick([promo({ channels: ['shopee', 'tiktok'] })])).toBeNull();
    expect(pick([promo({ channels: ['shopee', 'facebook'] })])).not.toBeNull();
    expect(pickSuggestions(base({ platform: 'shopee', promos: [promo({ channels: [] })] })).promo).toBeNull();
    expect(pick([promo({ stores: [normStore('cua hang khac')] })])).toBeNull();
    expect(pick([promo({ stores: [normStore('Cuahang-A')] })])).not.toBeNull();
    expect(pick([promo({ stores: [normStore('gian mot')] })])).not.toBeNull();
  });

  it('giới hạn theo sản phẩm: hợp khi có sản phẩm trong đơn hoặc sản phẩm đang được gợi ý; để trống là mọi sản phẩm', () => {
    expect(pick([promo({ variant_ids: ['1'] })])).not.toBeNull();
    expect(pick([promo({ variant_ids: ['3'] })])).not.toBeNull();
    expect(pick([promo({ variant_ids: ['5'] })])).toBeNull();
  });

  it('nhiều CTKM thì lấy cái sắp hết hạn trước; chỉ một CTKM', () => {
    const p = pick([promo({ id: 2, name: 'B', date_to: '2026-12-31' }), promo({ id: 3, name: 'C', date_to: '2026-12-20' }), promo({ id: 1, name: 'A', date_to: '2026-12-20' })]);
    expect(p?.id).toBe(1);
  });

  it('có CTKM mà không có gợi ý sản phẩm thì vẫn trả CTKM', () => {
    const r = pickSuggestions(base({ pairs: [], promos: [promo()] }));
    expect(r.items).toEqual([]);
    expect(r.promo?.name).toBe('Xả kho');
  });
});
