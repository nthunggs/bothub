import { describe, expect, it } from 'vitest';
import { detectBirthday, latestBirthday } from '../src/server/pk-conversation/birthday-detect.js';

const NOW = new Date('2026-12-08T03:00:00Z');
const d = (t: string): string | null => detectBirthday(t, NOW);

describe('detectBirthday: dạng nhận', () => {
  it.each([
    ['sinh nhật mình 12/03/1995 nha', '12/03/1995'],
    ['Ngày sinh: 5-7-1988', '05/07/1988'],
    ['sn 1.2.95', '01/02/1995'],
    ['sn 12.03.05', '12/03/2005'],
    ['sinh nhật 20/10', '20/10'],
    ['sinh nhat cua em 3/9/2000', '03/09/2000'],
    ['mình sinh ngày 12 tháng 3 năm 1995', '12/03/1995'],
    ['ngày sinh của mình là ngày 7 tháng 11', '07/11'],
    ['DOB 01/01/1990', '01/01/1990'],
    ['Birthday: 29/02/2000', '29/02/2000'],
    ['29/02/2000 là sinh nhật mình', '29/02/2000'],
    ['SINH NHẬT 09 / 08 / 1999', '09/08/1999'],
    ['giao ngày 12/03, sinh nhật mình 05/06/1990', '05/06/1990'],
  ])('%s -> %s', (text, want) => {
    expect(d(text)).toBe(want);
  });
});

describe('detectBirthday: dạng không nhận', () => {
  it.each([
    'giao ngày 12/03',
    'đơn 12/03/2026',
    'sinh nhật mình sắp tới nhỉ',
    'sn 12',
    'sinh nhật 31/02/1995',
    'sinh nhật 12/03/2027',
    'sinh nhật 12/13/1995',
    'sinh nhật 00/05',
    'sinh nhật 29/02/2001',
    'sinh nhật 12/03/1850',
    'sdt 0912345678 sinh nhật nha',
    'sinh nhật 0912.345.678',
    'snack 12/03/1995',
    'ngày 12 tháng 3 năm 1995 mình đặt hàng',
    'sinh nhật 12/03/19950',
    '',
  ])('%s', (text) => {
    expect(d(text)).toBeNull();
  });

  it('năm hai chữ số lớn hơn năm hiện tại hiểu là thế kỷ trước', () => {
    expect(d('sn 1/1/27')).toBe('01/01/1927');
  });
});

describe('latestBirthday', () => {
  it('lấy ngày sinh ở tin mới nhất có ngày sinh', () => {
    expect(latestBirthday(['sinh nhật 1/1/1990', 'ok', 'à nhầm, sinh nhật 2/2/1991', 'giao 3/3'], NOW)).toBe('02/02/1991');
  });
  it('không có tin nào nhận được thì null', () => {
    expect(latestBirthday(['giao ngày 3/3', 'alo'], NOW)).toBeNull();
  });
});
