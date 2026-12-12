// Lý do không chốt (không cần DB): bản ghi gửi AI che số điện thoại, lời dặn có đủ danh sách lý do, lịch chạy mỗi ngày một lượt, mã lý do do máy chủ sinh.
import { describe, expect, it } from 'vitest';
import { cleanReasons, DEFAULT_CLOSE_REASONS } from '../src/lib/ads/close-reasons.js';
import { reasonKeyOf } from '../src/server/api/close-reasons.js';
import { adFlags, postKey } from '../src/server/pk-statistics/ads-dashboard.js';
import { dueToday, reasonOutput, reasonSystem, REASON_MAX_CHARS, REASON_MAX_MESSAGES, transcript } from '../src/server/close-reasons/runner.js';

describe('lý do không chốt', () => {
  it('bản ghi gửi AI: che số điện thoại, cắt tin dài, chỉ lấy các tin gần nhất, không có tên khách', () => {
    const msgs = [
      ...Array.from({ length: 40 }, (_, i) => ({ sender: 'customer', text: `tin ${i}` })),
      { sender: 'customer', text: 'Gọi mình số 0912 345 678 hoặc +84912345678 nhé' },
      { sender: 'staff', text: 'x'.repeat(1000) },
      { sender: 'bot', text: '' },
    ];
    const t = transcript(msgs, 'Ưu đãi tháng này');
    expect(t).toContain('Quảng cáo khách đã bấm: Ưu đãi tháng này');
    expect(t).not.toMatch(/0912|345 678|84912345678/);
    expect(t).toContain('[số điện thoại]');
    expect(t).toContain('Bot: [tệp đính kèm]');
    const lines = t.split('\n').slice(2);
    expect(lines).toHaveLength(REASON_MAX_MESSAGES);
    expect(lines[0]).toBe('Khách: tin 13');
    expect(lines.find((l) => l.startsWith('Nhân viên:'))!.length).toBe('Nhân viên: '.length + REASON_MAX_CHARS);
  });

  it('lời dặn AI liệt kê đủ mã lý do; mẫu trả lời chỉ nhận mã trong danh sách', () => {
    const sys = reasonSystem(DEFAULT_CLOSE_REASONS);
    for (const r of DEFAULT_CLOSE_REASONS) expect(sys).toContain(`- ${r.key}: ${r.label}`);
    const out = reasonOutput(['a', 'b']);
    expect((out.json.properties as { reason: { enum: string[] } }).reason.enum).toEqual(['a', 'b']);
    expect(out.parse({ reason: 'a', note: 'vì giá' })).toEqual({ reason: 'a', note: 'vì giá' });
    expect(() => out.parse({ reason: '', note: '' })).toThrow();
  });

  it('mỗi ngày đúng một lượt tự động, chỉ sau giờ hết ca (giờ Việt Nam) và khi đang bật', () => {
    const at = (iso: string): number => Date.parse(iso);
    const s = { enabled: true, runHour: 22 };
    expect(dueToday(at('2026-12-08T21:59:00+07:00'), s, '2026-12-07')).toBe(false);
    expect(dueToday(at('2026-12-08T22:00:00+07:00'), s, '2026-12-07')).toBe(true);
    expect(dueToday(at('2026-12-08T23:30:00+07:00'), s, '2026-12-08')).toBe(false);
    expect(dueToday(at('2026-12-08T23:30:00+07:00'), { ...s, enabled: false }, '2026-12-07')).toBe(false);
  });

  it('đánh dấu quảng cáo cần xem: tiêu tiền đủ số ngày liền mà không có đơn Sapo; đơn Meta báo gấp nhiều lần đơn Sapo', () => {
    const days = ['2026-12-05', '2026-12-06', '2026-12-07'];
    const spend = new Map(days.map((d) => [d, 100_000]));
    const base = { spendByDay: spend, ordersByDay: new Map<string, number>(), metaOrders: 0, sapoOrders: 0 };
    expect(adFlags(base, days, 3)).toEqual([{ key: 'no_order', text: 'Tiêu 300.000 đ trong 3 ngày gần nhất, chưa có đơn Sapo' }]);
    // Có một ngày không tiêu tiền, hoặc có đơn trong mấy ngày đó, hoặc kỳ xem ngắn hơn ngưỡng: không đánh dấu
    expect(adFlags({ ...base, spendByDay: new Map([['2026-12-05', 1], ['2026-12-07', 1]]) }, days, 3)).toEqual([]);
    expect(adFlags({ ...base, ordersByDay: new Map([['2026-12-06', 1]]), sapoOrders: 1 }, days, 3)).toEqual([]);
    expect(adFlags(base, [], 3)).toEqual([]);
    // Meta báo nhiều hơn hẳn Sapo: từ 3 đơn và gấp đủ số lần
    expect(adFlags({ ...base, ordersByDay: new Map([['2026-12-06', 2]]), metaOrders: 6, sapoOrders: 2 }, days, 3)).toEqual([{ key: 'meta_over', text: 'Meta báo 6 đơn, Sapo ghi nhận 2' }]);
    expect(adFlags({ ...base, ordersByDay: new Map([['2026-12-06', 2]]), metaOrders: 5, sapoOrders: 2 }, days, 3)).toEqual([]);
    expect(adFlags({ ...base, ordersByDay: new Map([['2026-12-06', 1]]), metaOrders: 2, sapoOrders: 0 }, days, 3)).toEqual([]);
    expect(adFlags({ ...base, metaOrders: null }, [], 3)).toEqual([]);
    expect(postKey('352349_116394')).toBe('116394');
    expect(postKey('116394')).toBe('116394');
    expect(postKey(null)).toBeNull();
  });

  it('danh sách lý do: bỏ mục sai và trùng mã, rỗng thì về mặc định; mã mới sinh từ nhãn, không dấu, không trùng', () => {
    expect(cleanReasons([{ key: 'price', label: ' Giá ' }, { key: 'price', label: 'Trùng' }, { key: 'Sai Mã', label: 'x' }, { key: 'ok_1', label: '' }])).toEqual([{ key: 'price', label: 'Giá' }]);
    expect(cleanReasons('hỏng')).toBe(DEFAULT_CLOSE_REASONS);
    expect(reasonKeyOf('Đổi ý vì phí giao hàng!', new Set())).toBe('doi_y_vi_phi_giao_hang');
    expect(reasonKeyOf('Giá', new Set(['gia']))).toBe('gia_2');
    expect(reasonKeyOf('!!!', new Set())).toBe('ly_do');
  });
});
