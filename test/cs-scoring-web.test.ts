// Phần thuần của màn Chấm điểm CS: kỳ theo giờ Việt Nam, thứ tự xếp hạng, file tải xuống, nối tuyến.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dayCount, fmtPeriod, periodFor, samePeriod, todayVn } from '../web/src/pk/scoring/period';
import { buildCsv, buildExcelHtml, EXPORT_HEADERS, exportRows, fmtScore, splitRanking } from '../web/src/pk/scoring/rank';
import { fmtRunAt, historyPeriod, historyRows } from '../web/src/pk/scoring/history-rows';
import type { RunListItem, ScoreRow } from '../web/src/pk/scoring/types';

describe('kỳ chấm điểm', () => {
  // 2026-12-03 là thứ Năm
  it('tuần này từ thứ Hai tới hôm nay; tuần trước đủ thứ Hai tới Chủ nhật; tháng này từ mùng 1', () => {
    expect(periodFor('this-week', '2026-12-03')).toEqual({ from: '2026-11-30', to: '2026-12-03' });
    expect(periodFor('last-week', '2026-12-03')).toEqual({ from: '2026-11-23', to: '2026-11-29' });
    expect(periodFor('this-month', '2026-12-03')).toEqual({ from: '2026-12-01', to: '2026-12-03' });
  });
  it('Chủ nhật vẫn thuộc tuần của thứ Hai trước đó; thứ Hai là ngày đầu tuần', () => {
    expect(periodFor('this-week', '2026-12-06')).toEqual({ from: '2026-11-30', to: '2026-12-06' });
    expect(periodFor('this-week', '2026-12-07')).toEqual({ from: '2026-12-07', to: '2026-12-07' });
  });
  it('hôm nay theo giờ Việt Nam, không theo giờ máy', () => {
    expect(todayVn(Date.parse('2026-12-02T18:30:00Z'))).toBe('2026-12-03');
    expect(todayVn(Date.parse('2026-12-02T16:59:00Z'))).toBe('2026-12-02');
  });
  it('đếm ngày, in kỳ, so kỳ', () => {
    expect(dayCount({ from: '2026-11-30', to: '2026-12-06' })).toBe(7);
    expect(dayCount({ from: '2026-12-01', to: '2026-12-01' })).toBe(1);
    expect(fmtPeriod({ from: '2026-12-01', to: '2026-12-07' })).toBe('01/12/2026 - 07/12/2026');
    expect(fmtPeriod({ from: '2026-12-01', to: '2026-12-01' })).toBe('01/12/2026');
    expect(samePeriod({ from: 'a', to: 'b' }, { from: 'a', to: 'b' })).toBe(true);
  });
});

const row = (id: number, label: string, o: Partial<ScoreRow> = {}): ScoreRow => ({
  id, kind: 'staff', user_id: id, label, turns: 30, speed_score: 80, quality_score: 70, revenue_score: null, total_score: 74.3, sample_count: 8, ranked: true,
  measures: { hoi_thoai: 10, luot_tra_loi: 30, tin_gui: 40, luot_ngoai_gio_truc: 0, phan_hoi_tb_phut: 9.2, phan_hoi_trung_vi_phut: 7, phan_hoi_p90_phut: 30, phan_hoi_dau_trung_vi_phut: 6, ti_le_dat_muc_tieu: 40, diem_toc_do: 80 },
  quality: { so_mau: 8, so_mau_chon: 8, loi_nang: 0 }, ...o,
});

describe('bảng xếp hạng', () => {
  const rows = [
    row(1, 'An', { total_score: 70 }),
    row(2, 'Bình', { total_score: 90 }),
    row(3, 'Chi', { ranked: false, turns: 5, total_score: 99 }),
    row(4, 'Bot', { kind: 'bot', user_id: null, total_score: null, ranked: false }),
    row(5, 'Trả lời trên sàn', { kind: 'platform', user_id: null, total_score: null, ranked: false }),
  ];
  it('xếp người đủ lượt và mẫu theo điểm tổng; người chưa đủ không xếp hạng dù điểm cao; Bot và sàn để riêng', () => {
    const r = splitRanking(rows);
    expect(r.ranked.map((x) => x.label)).toEqual(['Bình', 'An']);
    expect(r.unranked.map((x) => x.label)).toEqual(['Chi']);
    expect(r.others.map((x) => x.label)).toEqual(['Bot', 'Trả lời trên sàn']);
  });
  it('số kiểu Việt, trống thì dấu gạch', () => {
    expect(fmtScore(82.66)).toBe('82,7');
    expect(fmtScore(null)).toBe('—');
    expect(fmtScore(0)).toBe('0');
  });
  it('file tải xuống: đúng thứ tự, ghi lý do chưa xếp hạng, doanh thu ghi đủ số đơn và tiền', () => {
    const out = exportRows(rows, 20, 5);
    expect(out.map((l) => l[1])).toEqual(['Bình', 'An', 'Chi', 'Bot', 'Trả lời trên sàn']);
    expect(out[0]![0]).toBe('1');
    expect(out[2]![0]).toBe('');
    expect(out[2]![13]).toBe('Chưa xếp hạng: dưới 20 lượt hoặc dưới 5 mẫu');
    expect(out[0]![11]).toBe('—');
    expect(out[3]![12]).toBe('—');
    const withSales = exportRows([{ ...rows[0]!, revenue_score: 100, measures: { ...rows[0]!.measures!, so_don: 3, doanh_thu_vnd: 4500000 } }], 20, 5);
    expect(withSales[0]!.slice(9, 12)).toEqual(['3', '4500000', '100']);
    const csv = buildCsv(EXPORT_HEADERS, out);
    expect(csv.startsWith('﻿Hạng,Nhân viên')).toBe(true);
    expect(csv.split('\r\n')).toHaveLength(7);
  });
  it('tên người bắt đầu bằng dấu công thức không chạy như công thức trong Excel; HTML được thoát', () => {
    const evil = [row(9, '=HYPERLINK("http://x")'), row(10, '<b>Tên</b> & "x"')];
    const csv = buildCsv(EXPORT_HEADERS, exportRows(evil, 20, 5));
    expect(csv).toContain('"\'=HYPERLINK(""http://x"")"');
    const xls = buildExcelHtml(EXPORT_HEADERS, exportRows(evil, 20, 5));
    expect(xls).toContain('&lt;b&gt;Tên&lt;/b&gt; &amp; &quot;x&quot;');
    expect(xls).not.toContain('<b>');
  });
});

describe('nối tuyến', () => {
  it('API gắn ở /scoring trong nhóm /api/pk; màn chấm điểm là một tab của Thống kê (không còn tuyến đứng riêng)', () => {
    expect(readFileSync('src/server/api/pk/index.ts', 'utf8')).toMatch(/pkRoutes\.route\('\/scoring', pkScoringRoutes\)/);
    expect(readFileSync('web/src/app.tsx', 'utf8')).not.toContain('statistic/scoring');
    const stat = readFileSync('web/src/pk/statistics/statistics-page.tsx', 'utf8');
    expect(stat).toMatch(/key: 'scoring'.*<ScoringView \/>/);
    // Tab đứng ngay sau "Nhân viên"
    expect(stat.indexOf("key: 'scoring'")).toBeGreaterThan(stat.indexOf("key: 'user'"));
    expect(stat.indexOf("key: 'scoring'")).toBeLessThan(stat.indexOf("key: 'engagement'"));
  });
  it('worker bật vòng chấm điểm nền và không đặt lịch tự động', () => {
    expect(readFileSync('src/worker/index.ts', 'utf8')).toMatch(/startScoringLoop\(\)/);
    const loop = readFileSync('src/worker/cs-scoring.ts', 'utf8');
    expect(loop).not.toMatch(/learningDue|weekday|cron/i);
  });
});

const histRun = (id: number, from: string, to: string, createdAt: string): RunListItem => ({
  id, page_ids: [1], period_from: from, period_to: to, sample_per_staff: 8, status: 'done', progress_done: 0, progress_total: 0, est_tokens: 0, tokens_in: 0, tokens_out: 0,
  cost_vnd: 0, ai_calls: 0, ai_errors: 0, error: null, created_at: createdAt, started_at: null, finished_at: null, requested_by: 1, requested_by_name: 'Quản lý',
  staff_count: 2, avg_total: 70, top: null,
});

describe('lịch sử chấm', () => {
  const runs = [
    histRun(1, '2026-12-01', '2026-12-01', '2026-12-02T01:00:00Z'),
    histRun(2, '2026-12-07', '2026-12-08', '2026-12-09T01:00:00Z'),
    histRun(3, '2026-12-01', '2026-12-01', '2026-12-02T09:00:00Z'),
    histRun(4, '2026-12-01', '2026-12-07', '2026-12-09T02:00:00Z'),
  ];
  it('kỳ mới hơn lên trước, cùng kỳ thì lần chạy sau lên trước', () => {
    expect(historyRows(runs).map((h) => h.run.id)).toEqual([2, 4, 3, 1]);
  });
  it('chỉ lần chạy mới nhất của mỗi kỳ có nhãn mới nhất, các lần cũ vẫn có mặt', () => {
    expect(historyRows(runs).map((h) => h.latest)).toEqual([true, true, true, false]);
  });
  it('không đổi mảng đầu vào và chịu được danh sách rỗng', () => {
    const before = runs.map((r) => r.id);
    historyRows(runs);
    expect(runs.map((r) => r.id)).toEqual(before);
    expect(historyRows([])).toEqual([]);
  });
  it('kỳ một ngày ghi một ngày, nhiều ngày ghi khoảng', () => {
    expect(historyPeriod(runs[0]!)).toBe('01/12/2026');
    expect(historyPeriod(runs[1]!)).toBe('07/12/2026 - 08/12/2026');
  });
  it('giờ chạy theo giờ Việt Nam', () => {
    expect(fmtRunAt('2026-12-09T17:30:00Z')).toBe('10/12 00:30');
    expect(fmtRunAt('không phải ngày')).toBe('—');
  });
});
