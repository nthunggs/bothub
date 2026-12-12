// File mẫu Up AOV: .xlsx hai trang tính đủ cột kèm trang Hướng dẫn, đọc lại được bằng chính bộ đọc và bộ kiểm của nguồn.
import { describe, expect, it } from 'vitest';
import { PAIR_COLS, PAIR_TABLE, PROMO_COLS, PROMO_TABLE } from '../src/lib/upsell/columns.js';
import { tableToRows } from '../src/lib/upsell/google-sheet.js';
import { EXAMPLE_SKUS, GUIDE_SHEET, upsellTemplateSheets } from '../src/lib/upsell/template.js';
import { buildKnownProducts, normStore, validatePairs, validatePromos } from '../src/lib/upsell/validate.js';
import { buildXlsx } from '../web/src/pk/bot/xlsx-write.js';
import { readSheetFile } from '../web/src/read-sheet.js';

/** Đọc zip không nén (phương thức store) do zipStore dựng: tên phần → chữ */
function unzipStored(bytes: Uint8Array): Map<string, string> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, string>();
  let at = 0;
  while (dv.getUint32(at, true) === 0x04034b50) {
    expect(dv.getUint16(at + 8, true)).toBe(0);
    const size = dv.getUint32(at + 18, true);
    const nameLen = dv.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLen));
    out.set(name, new TextDecoder().decode(bytes.subarray(at + 30 + nameLen, at + 30 + nameLen + size)));
    at += 30 + nameLen + size;
  }
  return out;
}
const unxml = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
/** Bảng chữ của một phần sheet XML (ô inline string) */
const sheetRows = (xml: string): string[][] =>
  [...xml.matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)].map((r) => [...r[1]!.matchAll(/<c [^>]*>(?:<is><t[^>]*>([\s\S]*?)<\/t><\/is>)?<\/c>/g)].map((c) => unxml(c[1] ?? '')));

const sheets = upsellTemplateSheets();
const xlsx = unzipStored(buildXlsx(sheets));

describe('file mẫu Up AOV', () => {
  it('ba trang tính theo thứ tự: Gợi ý bán thêm, CTKM, Hướng dẫn; hàng đầu đúng từng tên cột', () => {
    expect(sheets.map((s) => s.name)).toEqual([PAIR_TABLE, PROMO_TABLE, GUIDE_SHEET]);
    expect(sheets[0]!.rows[0]).toEqual(Object.values(PAIR_COLS));
    expect(sheets[1]!.rows[0]).toEqual(Object.values(PROMO_COLS));
    expect(sheets[0]!.rows.length).toBeGreaterThanOrEqual(2);
    expect(sheets[1]!.rows.length).toBeGreaterThanOrEqual(2);
    // Ví dụ trung tính: không gắn bật, không tên công ty hay sản phẩm thật
    expect(sheets[0]!.rows.slice(1).every((r) => r[5] === 'FALSE')).toBe(true);
    expect(sheets[1]!.rows.slice(1).every((r) => r[8] === 'FALSE')).toBe(true);
  });

  it('.xlsx hợp lệ: đủ các phần, tên trang tính và nội dung ô giữ nguyên tiếng Việt', () => {
    expect([...xlsx.keys()]).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml']);
    const wb = xlsx.get('xl/workbook.xml')!;
    expect([...wb.matchAll(/<sheet name="([^"]+)"/g)].map((m) => unxml(m[1]!))).toEqual([PAIR_TABLE, PROMO_TABLE, GUIDE_SHEET]);
    for (const [i, s] of sheets.entries()) expect(sheetRows(xlsx.get(`xl/worksheets/sheet${i + 1}.xml`)!)).toEqual(s.rows);
    for (const xml of xlsx.values()) expect(xml.startsWith('<?xml')).toBe(true);
  });

  it('bộ đọc tệp của trình duyệt đọc được trang đầu của file mẫu', async () => {
    const file = new File([buildXlsx(sheets) as BlobPart], 'mau-up-aov.xlsx');
    expect(await readSheetFile(file)).toEqual(sheets[0]!.rows);
  });

  it('đọc lại bằng bộ đọc cột và bộ kiểm chung: không dòng lỗi, ví dụ đang tắt', () => {
    const ctx = { products: buildKnownProducts(EXAMPLE_SKUS.map((sku, i) => ({ variant_id: String(9001 + i), sku }))), stores: new Set([normStore('gian')]) };
    const pairs = validatePairs(tableToRows(sheetRows(xlsx.get('xl/worksheets/sheet1.xml')!), PAIR_TABLE, Object.values(PAIR_COLS)), ctx);
    const promos = validatePromos(tableToRows(sheetRows(xlsx.get('xl/worksheets/sheet2.xml')!), PROMO_TABLE, Object.values(PROMO_COLS)), ctx);
    expect(pairs.errors).toEqual([]);
    expect(promos.errors).toEqual([]);
    expect(pairs.ok).toHaveLength(sheets[0]!.rows.length - 1);
    expect(pairs.ok.map((p) => p.kind)).toEqual(['upsell', 'cross_sell']);
    expect(promos.ok[0]).toMatchObject({ dateFrom: '2026-01-01', dateTo: '2026-01-31', channels: ['facebook', 'zalo'], variantIds: ['9001', '9002'], stores: [] });
    expect([...pairs.ok, ...promos.ok].every((r) => r.enabled === false)).toBe(true);
  });

  it('trang Hướng dẫn nhắc đủ các cột, quy ước ngày, ô tích và kênh', () => {
    const text = sheets[2]!.rows.map((r) => r.join(' ')).join('\n');
    for (const col of [...Object.values(PAIR_COLS), ...Object.values(PROMO_COLS)]) expect(text).toContain(col);
    expect(text).toContain('dd/mm/yyyy');
    expect(text).toContain('yyyy-mm-dd');
    expect(text).toContain('Bất kỳ ai có đường liên kết');
    expect(text).toContain('TikTok Shop');
    expect(text).not.toContain('Bot áp dụng');
  });
});
