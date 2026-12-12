// Gộp kết quả tìm sản phẩm theo sản phẩm cha (hộp Gửi sản phẩm, ô tìm của màn tạo đơn): nhóm, tổng tồn, khoảng giá, quy tắc tự mở, dòng hiển thị.
import { describe, expect, it } from 'vitest';
import { autoOpenKeys, flattenGroups, groupProducts, type GroupableProduct } from '../web/src/pk/conversation/product-group-logic.js';

const v = (id: string, product: string, price: number, stock: number | null, o: Partial<GroupableProduct> = {}): GroupableProduct => ({
  id, title: `SP ${product} - ${id}`, sku: `SKU${id}`, variant: id, price_vnd: price, image_url: null, stock_at_location: stock, product_id: product, product_title: `SP ${product}`, ...o,
});

describe('gộp kết quả tìm theo sản phẩm', () => {
  it('nhóm theo sản phẩm, giữ thứ tự; tổng tồn chỉ cộng số dương; khoảng giá; không có số tồn thì null', () => {
    const g = groupProducts([v('1', 'A', 500, 4), v('2', 'A', 700, 0), v('3', 'A', 600, 9), v('4', 'B', 100, null)]);
    expect(g.map((x) => x.key)).toEqual(['A', 'B']);
    expect(g[0]).toMatchObject({ title: 'SP A', minPrice: 500, maxPrice: 700, stock: 13 });
    expect(g[0]!.variants.map((x) => x.id)).toEqual(['1', '2', '3']);
    expect(g[1]!.stock).toBeNull();
  });

  it('máy chủ cũ không trả product_id: mỗi biến thể là một sản phẩm, hiện phẳng', () => {
    const g = groupProducts([v('1', 'A', 1, 1, { product_id: undefined }), v('2', 'A', 1, 1, { product_id: undefined })]);
    expect(g).toHaveLength(2);
    expect(flattenGroups(g, new Set()).every((r) => r.kind === 'variant' && !r.child)).toBe(true);
  });

  it('tự mở: kết quả 1–2 sản phẩm mở hết nhóm nhiều biến thể; nhiều hơn thì chỉ mở nhóm có biến thể khớp riêng', () => {
    const two = groupProducts([v('1', 'A', 1, 1), v('2', 'A', 1, 1), v('3', 'B', 1, 1)]);
    expect([...autoOpenKeys(two)]).toEqual(['A']);
    const many = groupProducts([v('1', 'A', 1, 1), v('2', 'A', 1, 1), v('3', 'B', 1, 1), v('4', 'B', 1, 1, { hit: true }), v('5', 'C', 1, 1), v('6', 'C', 1, 1)]);
    expect([...autoOpenKeys(many)]).toEqual(['B']);
  });

  it('dòng hiển thị: nhóm đóng chỉ có dòng sản phẩm; nhóm mở có dòng sản phẩm rồi các biến thể; sản phẩm một biến thể hiện phẳng', () => {
    const g = groupProducts([v('1', 'A', 1, 1), v('2', 'A', 1, 1), v('3', 'B', 1, 1)]);
    expect(flattenGroups(g, new Set()).map((r) => (r.kind === 'group' ? `g:${r.group.key}` : `v:${r.product.id}`))).toEqual(['g:A', 'v:3']);
    const rows = flattenGroups(g, new Set(['A']));
    expect(rows.map((r) => (r.kind === 'group' ? `g:${r.group.key}` : `v:${r.product.id}${r.child ? '*' : ''}`))).toEqual(['g:A', 'v:1*', 'v:2*', 'v:3']);
  });
});
