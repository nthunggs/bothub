// Tải xuống từ bảng Thống kê: đúng cột, đúng thứ tự, đúng chữ hiển thị; chặn công thức trong CSV.
import { describe, expect, it } from 'vitest';
import { fmtBucket, fmtCell, fmtChange, fmtDuration, fmtRatio, pctChange } from '../web/src/pk/statistics/format.js';
import { buildOverviewDownload } from '../web/src/pk/statistics/overview-download.js';
import { buildCsv, buildExcelHtml, type ExportSpec } from '../web/src/pk/statistics/table-export.js';

const spec: ExportSpec = {
  name: 'thong-ke-trang',
  columns: [
    { key: 'key', title: 'Thời gian', kind: 'date' },
    { key: 'newCust', title: 'Khách mới', kind: 'num' },
    { key: 'avg', title: 'Th.gian ph.hồi TB', kind: 'dur' },
    { key: 'ratio', title: 'T.lệ ph.hồi', kind: 'pct' },
    { key: 'orders', title: 'Số đơn chốt', kind: 'num' },
    { key: 'note', title: 'Ghi chú', kind: 'text' },
  ],
  rows: [
    { key: '2026-11-10', newCust: 1234.5, avg: 126_000, ratio: 0.0714, orders: null, note: 'a,b' },
    { key: '2026-11-11', newCust: 0, avg: null, ratio: null, orders: null, note: '=HYPERLINK("x")' },
  ],
  total: { key: 'Tổng', newCust: 1234.5, avg: null, ratio: null, orders: null, note: '' },
};

describe('định dạng', () => {
  it('thời lượng, tỉ lệ, ngày, so kỳ trước', () => {
    expect(fmtDuration(11_000)).toBe('11s');
    expect(fmtDuration(126_000)).toBe('2m6s');
    expect(fmtDuration(833_000)).toBe('13m53s');
    expect(fmtDuration(3_900_000)).toBe('1h05m');
    expect(fmtRatio(0.0714)).toBe('7,14%');
    expect(fmtBucket('2026-11-10')).toBe('10/11/2026');
    expect(fmtBucket('09')).toBe('09:00 - 09:59');
    expect(fmtChange(pctChange(1, 3))).toBe('giảm 66,67%');
    expect(fmtChange(pctChange(5, 0))).toBe('—');
    expect(fmtCell('num', null)).toBe('—');
  });
});

describe('xuất CSV và Excel từ bảng', () => {
  it('CSV: BOM, tiêu đề đúng thứ tự cột, dòng Tổng cuối, ô chưa có dữ liệu là "—", chặn công thức', () => {
    const csv = buildCsv(spec);
    expect(csv.startsWith('﻿')).toBe(true);
    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines[0]).toBe('Thời gian,Khách mới,Th.gian ph.hồi TB,T.lệ ph.hồi,Số đơn chốt,Ghi chú');
    expect(lines[1]).toBe('10/11/2026,"1.234,5",2m6s,"7,14%",—,"a,b"');
    expect(lines[2]).toContain("'=HYPERLINK");
    expect(lines).toHaveLength(4);
    expect(lines[3]!.startsWith('Tổng,')).toBe(true);
  });
  it('Excel: bảng HTML cùng cột, thoát ký tự đặc biệt', () => {
    const html = buildExcelHtml({ ...spec, rows: [{ ...spec.rows[0]!, note: '<b>&' }] });
    expect(html).toContain('<th>Khách mới</th>');
    expect(html).toContain('<td>&lt;b&gt;&amp;</td>');
    expect(html.match(/<tr>/g)).toHaveLength(3); // tiêu đề, một dòng, Tổng
  });
  it('Tổng quan tải số liệu theo ngày kèm dòng Tổng', () => {
    const s = buildOverviewDownload({
      keys: ['2026-11-10'],
      series: { totalInter: [2], newCust: [1], msgs: [2], comments: [1], newMsgConv: [1], custMessages: [3], custComments: [1] },
      totals: { totalInter: 2, messages: 2, comments: 1, newMsgConv: 1, newCust: 1, custMessages: 3, custComments: 1 },
      prev: { totalInter: 0, messages: 0, comments: 0, newMsgConv: 0, newCust: 0 },
      care: { avgRespMs: null, within5Rate: null, sessions: 0, prevAvgRespMs: null },
      byHour: [],
      topLabels: [],
    });
    expect(s.columns.map((c) => c.title)).toEqual(['Thời gian', 'Tổng tương tác', 'Tin nhắn', 'Bình luận', 'Khách hàng mới', 'HT tin nhắn mới', 'Tin nhắn tới trang', 'Bình luận tới trang']);
    expect(buildCsv(s).split('\r\n')[1]).toBe('10/11/2026,2,2,1,1,1,3,1');
  });
});
