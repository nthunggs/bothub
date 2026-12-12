import { describe, expect, it, vi } from 'vitest';
import { catalogOverview, groupOf, similarProducts } from '../src/inbox/order-bot/catalog-overview.js';
import { sapoCatalog } from '../src/inbox/order-bot/catalog.js';
import { createToolbox } from '../src/inbox/order-bot/tools.js';
import type { SapoClient, SapoVariant } from '../src/lib/sapo/client.js';

const v = (id: string, pid: string, title: string, price: number, stock: number | null): SapoVariant => ({ variant_id: id, product_id: pid, title, sku: id === '1' ? 'GS-CHOC' : null, price_vnd: price, stock });
const items = [
  v('1', 'p1', 'ON Gold Standard 100% Whey 5.64 Lbs - Chocolate', 2850000, 10),
  v('2', 'p1', 'ON Gold Standard 100% Whey 5.64 Lbs - Vanilla', 2850000, 0),
  v('3', 'p2', 'Labrada Muscle Mass Gainer 12 Lbs - Chocolate', 2190000, 5),
  v('4', 'p3', 'NutraBio Whey Protein Isolate, 50 Servings - Gourmet Chocolate Peanut Butter', 3090000, 13),
  v('5', 'p4', 'Quest Protein Cookie - Chocolate Chip', 690000, 0),
  v('6', 'p5', 'Raw Nutrition CBUM Essential Pre Workout - Blue Raspberry', 650000, 76),
];

describe('xem danh mục theo nhóm', () => {
  it('nhóm theo tên sản phẩm, không theo vị', () => {
    expect(groupOf('NutraBio Whey Protein Isolate, 50 Servings').key).toBe('isolate');
    expect(groupOf('Quest Protein Cookie').key).toBe('food');
    expect(groupOf('Labrada Muscle Mass Gainer 12 Lbs').key).toBe('mass');
    expect(groupOf('ON Gold Standard 100% Whey 5.64 Lbs').key).toBe('whey');
  });
  it('không có nhóm: đếm sản phẩm; có nhóm: gộp biến thể, còn hàng trước, ghi giá vào danh sách giá đã đưa', () => {
    const seen: number[] = [];
    const top = catalogOverview(items, null, (...n) => seen.push(...n)) as { cac_nhom: { nhom: string; so_san_pham: number; con_hang: number }[] };
    expect(top.cac_nhom.find((g) => g.nhom === 'food')).toMatchObject({ so_san_pham: 1, con_hang: 0 });
    const whey = catalogOverview(items, 'whey', (...n) => seen.push(...n)) as { san_pham: unknown[] };
    expect(whey.san_pham).toEqual([{ ten: 'ON Gold Standard 100% Whey 5.64 Lbs', gia_tu_vnd: 2850000, con_hang: true, so_bien_the_con: 1 }]);
    expect(seen).toContain(2850000);
    expect((catalogOverview(items, 'abc', () => {}) as { ghi_chu: string }).ghi_chu).toContain('Không có nhóm');
  });
  it('gợi ý gần đúng khi khách gõ sai, viết liền', () => {
    expect(similarProducts(items, 'goldstandart')[0]).toBe('ON Gold Standard 100% Whey 5.64 Lbs');
    expect(similarProducts(items, 'labradaa mas')[0]).toBe('Labrada Muscle Mass Gainer 12 Lbs');
    expect(similarProducts(items, 'thảm yoga')).toEqual([]);
  });
});

describe('công cụ của bot với danh mục Sapo', () => {
  const client = { searchVariants: vi.fn(async () => [] as SapoVariant[]), listCatalog: vi.fn(async () => items), getVariant: vi.fn() } as unknown as SapoClient;
  const store = { rememberSeen: vi.fn(async () => {}), getSeen: vi.fn(async () => null) } as never;
  it('có xem_danh_muc; tìm ra 0 thì kèm tên gần đúng; tìm ra thì kèm nguồn gốc hàng', async () => {
    const catalog = sapoCatalog(client, async () => [{ sku: 'GS-CHOC', name: null, kind: 'tem_phu', note: null }]);
    const tb = createToolbox({ convId: 1, pageId: 1, catalog, sapo: null, store, kb: [] });
    expect(tb.defs.map((d) => d.name)).toContain('xem_danh_muc');
    const none = (await tb.handler('tim_san_pham', { q: 'goldstandart' })) as { goi_y_gan_dung?: string[] };
    expect(none.goi_y_gan_dung?.[0]).toBe('ON Gold Standard 100% Whey 5.64 Lbs');
    (client.searchVariants as ReturnType<typeof vi.fn>).mockResolvedValueOnce([items[0]!, items[2]!]);
    const found = (await tb.handler('tim_san_pham', { q: 'gold' })) as { ket_qua: { nguon_hang?: string }[] };
    expect(found.ket_qua[0]!.nguon_hang).toContain('tem phụ');
    expect(found.ket_qua[1]!.nguon_hang).toBeUndefined();
    const groups = (await tb.handler('xem_danh_muc', { nhom: null })) as { cac_nhom: unknown[] };
    expect(groups.cac_nhom.length).toBeGreaterThan(3);
  });
});
