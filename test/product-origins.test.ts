import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { originMatcher, parseOriginKind, parseOriginTable } from '../src/lib/product-origins.js';
import { parseCsv, parseXlsx } from '../web/src/read-sheet.js';

describe('đọc bảng tính trên trình duyệt', () => {
  it('CSV: ngoặc kép, dấu chấm phẩy, BOM, dòng trống', () => {
    expect(parseCsv('﻿SKU,Tên,Loại\n"A,1","Whey ""ON""",tem phụ\n\n')).toEqual([['SKU', 'Tên', 'Loại'], ['A,1', 'Whey "ON"', 'tem phụ']]);
    expect(parseCsv('SKU;Loại\r\nB2;xách tay')).toEqual([['SKU', 'Loại'], ['B2', 'xách tay']]);
  });
  it('.xlsx: chuỗi dùng chung, chữ định dạng nhiều đoạn, chữ trong ô, số, ô trống giữa dòng', async () => {
    const buf = readFileSync(new URL('./fixtures/origins-sample.xlsx', import.meta.url));
    const rows = await parseXlsx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    expect(rows).toEqual([
      ['SKU', 'Tên sản phẩm', 'Loại', 'Ghi chú'],
      ['', 'ON Gold Standard & Co', 'tem phụ'],
      ['12345', '', 'xách tay', 'đợt 11'],
      ['X-1', '', 'lung tung'],
    ]);
  });
});

describe('danh sách nguồn gốc hàng', () => {
  it('hiểu loại người nhập', () => {
    expect(parseOriginKind('Xách tay')).toBe('xach_tay');
    expect(parseOriginKind('XT')).toBe('xach_tay');
    expect(parseOriginKind('Chính ngạch')).toBe('tem_phu');
    expect(parseOriginKind('tem phụ TV')).toBe('tem_phu');
    expect(parseOriginKind('hàng đẹp')).toBeNull();
  });
  it('file 3 dòng: nhận 2, báo 1 dòng lỗi kèm số dòng; thiếu cột thì báo ngay', () => {
    const r = parseOriginTable([['SKU', 'Tên sản phẩm', 'Loại', 'Ghi chú'], ['', 'ON Gold Standard', 'tem phụ', ''], ['12345', '', 'xách tay', 'đợt 11'], ['X-1', '', 'lung tung', '']]);
    expect(r.items).toEqual([
      { sku: null, name: 'ON Gold Standard', kind: 'tem_phu', note: null },
      { sku: '12345', name: null, kind: 'xach_tay', note: 'đợt 11' },
    ]);
    expect(r.errors).toEqual([{ row: 4, reason: expect.stringContaining('lung tung') }]);
    expect(parseOriginTable([['Tên'], ['abc']]).errors[0]!.reason).toContain('thiếu cột');
  });
  it('khớp SKU trước, rồi tên nằm trong tên sản phẩm (bỏ dấu, tên dài trước)', () => {
    const m = originMatcher([
      { sku: 'NB-1', name: null, kind: 'xach_tay', note: null },
      { sku: null, name: 'ON Gold Standard', kind: 'tem_phu', note: null },
      { sku: null, name: 'ON Gold Standard 100% Whey 5.64 Lbs', kind: 'xach_tay', note: 'lô riêng' },
    ]);
    expect(m({ sku: 'nb-1', title: 'NutraBio Whey' })?.kind).toBe('xach_tay');
    expect(m({ sku: null, title: 'ON Gold Standard 100% Whey 5.64 Lbs (2,56kg) - Chocolate' })?.note).toBe('lô riêng');
    expect(m({ sku: null, title: 'ON Gold Standard 100% Whey 10 Lbs' })?.kind).toBe('tem_phu');
    expect(m({ sku: 'zz', title: 'Labrada Mass' })).toBeNull();
  });
});
