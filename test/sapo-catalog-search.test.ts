import { describe, expect, it } from 'vitest';
import { queryGroups, searchCatalog } from '../src/lib/sapo/catalog-search.js';

const v = (id: string, pid: string, title: string, stock: number | null = 5) => ({ variant_id: id, product_id: pid, title, sku: null, stock });
const items = [
  v('1', 'p1', 'ON Gold Standard 100% Whey 5.64 Lbs (2,56kg) - 80 Servings - Extreme Milk Chocolate', 157),
  v('2', 'p2', 'Labrada Muscle Mass Gainer 12 Lbs (5443g) - Chocolate', 171),
  v('3', 'p2', 'Labrada Muscle Mass Gainer 12 Lbs (5443g) - Vanilla', 18),
  v('4', 'p3', 'Perfect Sports Essential BCAA (30 Servings) - VÓN NHẸ - Watermelon Candy', 32),
  v('5', 'p4', 'Bronson Vitamin D3 + K2 MK-7 Softgels - 120 Softgels', 56),
  v('6', 'p5', 'Biotech USA Ca D3 K2, 90 Capsules', 10),
  v('7', 'p6', 'Blackmores Omega Double High Strength Fish Oil - 90 Capsules', 26),
  v('8', 'p7', 'Refined Ultra Whey Protein Complex, 2 KG - Vanilla Ice Cream', 0),
  v('9', 'p8', 'Raw Nutrition CBUM Essential Pre Workout (20 Servings) - Blue Raspberry', 76),
  v('10', 'p9', 'Real Pharm Creatine Monohydrate, 500g - Orange', 0),
  v('11', 'p10', 'Dymatize ISO 100 Hydrolyzed, 5 Lbs (2.27 kg) - Gourmet Chocolate', 9),
];
const ids = (q: string) => searchCatalog(items, q, 8).map((x) => x.variant_id);

describe('tìm danh mục Sapo theo cách khách gõ', () => {
  it('không cần khớp đủ mọi từ, nhưng khớp nhiều từ xếp trước', () => {
    expect(ids('whey gold standard')[0]).toBe('1');
    expect(ids('ON gold standard 5lbs')[0]).toBe('1');
    expect(ids('Labrada Mass Gainer')).toEqual(['2', '3']);
  });
  it('đổi từ tiếng Việt, không dấu sang tên tiếng Anh', () => {
    expect(ids('Labrada Muscle Mass Gainer socola')[0]).toBe('2');
    expect(ids('BCAA dưa hấu')[0]).toBe('4');
    expect(ids('dầu cá omega 3')).toContain('7');
    expect(ids('sữa tăng cân')).toEqual(['2', '3']);
    expect(ids('sp pre wo nào ngon')).toEqual(['9']);
  });
  it('số viên, số lbs khớp đúng số', () => {
    expect(ids('vitamin D3 K2 120 viên')[0]).toBe('5');
    expect(ids('D3 K2')).toEqual(expect.arrayContaining(['5', '6']));
  });
  it('hàng còn xếp trước hàng hết khi điểm bằng nhau; không có thì rỗng', () => {
    expect(ids('whey')).toEqual(['1', '8']);
    expect(ids('thảm yoga')).toEqual([]);
    expect(ids('shop có không')).toEqual([]);
  });
  it('tên viết liền chữ và số vẫn khớp tên có khoảng trắng', () => {
    expect(ids('ISO100 5lbs')[0]).toBe('11');
  });
  it('từ hỏi han bị bỏ', () => {
    expect(queryGroups('shop co creatine khong, gia bao nhieu')).toEqual([['creatine', 'creatine'].filter((x, i, a) => a.indexOf(x) === i)]);
  });
});
