// Hàm thuần của thống kê kiểu Pancake: giờ VN, giờ làm việc, tương tác, phiên, khách mới, số điện thoại, thẻ.
import { describe, expect, it } from 'vitest';
import {
  AUTO_STAFF,
  avgResp,
  buildSessions,
  engagement,
  interactions,
  labelStats,
  lastHumanStaff,
  markAuto,
  normalizePhone,
  overview,
  pageTable,
  pctChange,
  staffTable,
  TOP_FASTEST_MIN_SESSIONS,
  type Inputs,
  type Msg,
  NO_STAFF,
  UNKNOWN_STAFF,
} from '../src/server/pk-statistics/metrics.js';
import { bucketKey, bucketKeys, businessMs, DEFAULT_WORK_HOURS, dayKey, hourOf, parseWorkHours, previousRange } from '../src/server/pk-statistics/time.js';
import { csvCell, csvLine, fmtVn } from '../src/server/pk-statistics/export.js';

/** Mốc theo giờ VN: vn('2026-11-10 09:03') */
const vn = (s: string): number => Date.parse(`${s.replace(' ', 'T')}:00+07:00`);
const MIN = 60_000;

describe('giờ VN và giờ làm việc', () => {
  it('chia ngày và giờ theo Asia/Ho_Chi_Minh', () => {
    const t = Date.parse('2026-11-10T18:30:00Z'); // 01:30 ngày 11 theo giờ VN
    expect(dayKey(t)).toBe('2026-11-11');
    expect(hourOf(t)).toBe(1);
    expect(bucketKey(t, 'hour')).toBe('01');
    expect(bucketKeys({ from: vn('2026-11-10 00:00'), to: vn('2026-11-13 00:00') }, 'day')).toEqual(['2026-11-10', '2026-11-11', '2026-11-12']);
    expect(bucketKeys({ from: 0, to: 1 }, 'hour')).toHaveLength(24);
    const r = { from: vn('2026-11-10 00:00'), to: vn('2026-11-12 00:00') };
    expect(previousRange(r)).toEqual({ from: vn('2026-11-08 00:00'), to: vn('2026-11-10 00:00') });
  });

  it('chỉ đếm phần nằm trong giờ làm việc (mặc định 08:00–22:00)', () => {
    expect(businessMs(vn('2026-11-10 09:00'), vn('2026-11-10 09:20'), DEFAULT_WORK_HOURS)).toBe(20 * MIN);
    // 21:50 hôm trước tới 08:10 hôm sau: 10 phút + 10 phút
    expect(businessMs(vn('2026-11-10 21:50'), vn('2026-11-11 08:10'), DEFAULT_WORK_HOURS)).toBe(20 * MIN);
    expect(businessMs(vn('2026-11-10 23:00'), vn('2026-11-11 07:00'), DEFAULT_WORK_HOURS)).toBe(0);
    expect(businessMs(5, 5, DEFAULT_WORK_HOURS)).toBe(0);
  });

  it('giờ làm việc riêng của gian đọc từ cài đặt: Thứ Hai … Chủ nhật, chủ nhật nghỉ', () => {
    const day = { start: 480, end: 1020 };
    const wh = parseWorkHours([day, day, day, day, day, { start: 480, end: 720 }, null])!;
    expect(wh[0]).toEqual([]);
    expect(wh[1]).toEqual([[480, 1020]]);
    expect(wh[6]).toEqual([[480, 720]]);
    // 2026-11-15 là Chủ nhật
    expect(businessMs(vn('2026-11-15 09:00'), vn('2026-11-15 10:00'), wh)).toBe(0);
    expect(businessMs(vn('2026-11-16 16:30'), vn('2026-11-16 18:00'), wh)).toBe(30 * MIN);
    expect(businessMs(vn('2026-11-14 11:30'), vn('2026-11-14 13:00'), wh)).toBe(30 * MIN);
  });

  it('parseWorkHours trả null khi sai dạng', () => {
    expect(parseWorkHours(null)).toBeNull();
    expect(parseWorkHours('abc')).toBeNull();
    expect(parseWorkHours([{ start: 1, end: 2 }])).toBeNull();
    expect(parseWorkHours(Array.from({ length: 7 }, () => ({ start: 600, end: 500 })))).toBeNull();
  });
});

describe('số điện thoại và phần trăm', () => {
  it('chuẩn hoá số di động Việt Nam', () => {
    expect(normalizePhone('0912 345 678')).toBe('0912345678');
    expect(normalizePhone('+84 912.345.678')).toBe('0912345678');
    expect(normalizePhone('84987654321')).toBe('0987654321');
    expect(normalizePhone('0212345678')).toBeNull();
    expect(normalizePhone('12345')).toBeNull();
  });
  it('so với kỳ trước', () => {
    expect(pctChange(1, 3)).toBe(-66.67);
    expect(pctChange(32, 88)).toBe(-63.64);
    expect(pctChange(5, 0)).toBeNull();
  });
});

describe('csv', () => {
  it('thoát dấu, chặn công thức, giờ VN', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('nói "ok"')).toBe('"nói ""ok"""');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell(null)).toBe('');
    expect(csvLine(['x', 1, null])).toBe('x,1,');
    expect(fmtVn(vn('2026-11-10 09:03'))).toBe('10/11/2026 09:03:00');
  });
});

const D = '2026-11-10';
const range = { from: vn(`${D} 00:00`), to: vn('2026-11-11 00:00') };
const msg = (conv: number, key: string, src: Msg['src'], sender: Msg['sender'], at: string, staff: number | null = null): Msg => ({ conv, page: 1, key, src, sender, staff, at: vn(at), });

/** Một ngày mẫu: khách A mới (hộp thư + bình luận), khách B cũ, hai nhân viên, một bot. */
function sample(): Inputs {
  const msgs: Msg[] = [
    msg(1, '1:A', 'inbox', 'customer', `${D} 09:00`),
    msg(1, '1:A', 'inbox', 'staff', `${D} 09:03`, 11),
    msg(1, '1:A', 'inbox', 'customer', `${D} 09:10`),
    msg(1, '1:A', 'inbox', 'staff', `${D} 09:30`, 11),
    msg(2, '1:B', 'inbox', 'customer', `${D} 10:00`),
    msg(2, '1:B', 'inbox', 'bot', `${D} 10:01`),
    msg(2, '1:B', 'inbox', 'staff', `${D} 10:20`, 12),
    msg(3, '1:A', 'comment', 'customer', `${D} 11:00`),
    msg(3, '1:A', 'comment', 'staff', `${D} 11:10`, 11),
    // Khách C nhắn tối hôm trước 21:50, nhân viên trả lời 08:10 sáng ngày xem
    msg(4, '1:C', 'inbox', 'customer', '2026-11-09 21:50'),
    msg(4, '1:C', 'inbox', 'staff', `${D} 08:10`, 12),
  ];
  return {
    msgs,
    firstSeen: new Map([
      ['1:A', vn(`${D} 09:00`)],
      ['1:C', vn('2026-11-09 21:50')],
    ]),
    newConvs: [
      { conv: 1, page: 1, src: 'inbox', firstAt: vn(`${D} 09:00`) },
      { conv: 3, page: 1, src: 'comment', firstAt: vn(`${D} 11:00`) },
      { conv: 4, page: 1, src: 'inbox', firstAt: vn('2026-11-09 21:50') },
    ],
    phones: [
      { conv: 2, page: 1, phone: '0987654321', at: vn('2026-11-01 10:00') },
      { conv: 1, page: 1, phone: '0912345678', at: vn(`${D} 09:10`) },
      { conv: 2, page: 1, phone: '0987654321', at: vn(`${D} 10:00`) },
    ],
    workHours: new Map(),
    labels: [
      { id: 1, name: 'Mua hàng', tone: 1 },
      { id: 2, name: 'Câu hỏi', tone: 2 },
    ],
    labelEvents: [
      { label: 1, at: vn(`${D} 09:05`), delta: 1 },
      { label: 1, at: vn(`${D} 09:06`), delta: 1 },
      { label: 1, at: vn(`${D} 10:30`), delta: 1 },
      { label: 1, at: vn(`${D} 14:00`), delta: -1 },
      { label: 2, at: vn(`${D} 09:07`), delta: 1 },
      { label: 2, at: vn('2026-11-08 09:07'), delta: 1 },
    ],
  };
}

describe('phiên trả lời', () => {
  it('một lượt qua lại là một phiên, tin bot bỏ qua, phản hồi tính trong giờ làm việc', () => {
    const s = buildSessions(sample()).sort((a, b) => a.start - b.start);
    expect(s).toHaveLength(5);
    const byConv = (c: number) => s.filter((x) => x.conv === c).map((x) => (x.respMs as number) / MIN);
    expect(byConv(1)).toEqual([3, 20]);
    expect(byConv(2)).toEqual([20]); // bot trả lời 10:01 không đóng phiên
    expect(byConv(3)).toEqual([10]);
    expect(byConv(4)).toEqual([20]); // 10 phút cuối tối + 10 phút sáng
    expect(s.find((x) => x.conv === 2)!.staff).toBe(12);
  });
});

describe('lượt tương tác', () => {
  it('mỗi khách một lượt mỗi ngày; tin nhắn và bình luận đếm riêng; khách mới theo ngày đầu tiên', () => {
    const r = interactions(sample(), range);
    // A (mới, hộp thư 09:03 + bình luận 11:10 cùng ngày) = 1; B (cũ) = 1; C (cũ, nhắn từ hôm trước) = 1
    expect(r.total).toHaveLength(3);
    expect(r.total.filter((i) => i.isNew)).toHaveLength(1);
    expect(r.bySrc.filter((i) => i.src === 'inbox')).toHaveLength(3);
    expect(r.bySrc.filter((i) => i.src === 'comment')).toHaveLength(1);
    // Nhân viên 11 nhắn khách A lúc 09:03 trước, nên lượt thuộc nhân viên 11
    expect(r.total.find((i) => i.isNew)!.staff).toBe(11);
  });

  it('hội thoại mới chưa có nhân viên nào nhắn được đếm riêng, để bảng theo nhân viên cộng lại bằng tổng', () => {
    const inp = sample();
    inp.msgs.push(msg(9, '1:M', 'inbox', 'customer', `${D} 20:00`));
    inp.newConvs.push({ conv: 9, page: 1, src: 'inbox', firstAt: vn(`${D} 20:00`) });
    const e = engagement(inp, range, 'day', null);
    expect(e.noStaffNewMsgConv).toBe(1);
    expect(e.byStaff.reduce((s, r) => s + r.newMsgConv, 0) + e.noStaffNewMsgConv).toBe(e.total.newMsgConv);
    expect(engagement(inp, range, 'day', new Set([11])).noStaffNewMsgConv).toBe(0); // đang lọc theo người
  });
  it('bảng tương tác theo nhân viên và theo giờ', () => {
    const e = engagement(sample(), range, 'day', null);
    expect(e.block).toMatchObject({ total: 3, newCust: 1, oldCust: 2, messages: 3, comments: 1 });
    expect(e.byStaff.find((s) => s.staff === 11)).toMatchObject({ total: 1, messages: 1, comments: 1, newCust: 1 });
    expect(e.byStaff.find((s) => s.staff === 12)).toMatchObject({ total: 2, messages: 2, oldCust: 2 });
    const only12 = engagement(sample(), range, 'day', new Set([12]));
    expect(only12.block.total).toBe(2);
    const hourly = engagement(sample(), range, 'hour', null);
    expect(hourly.byTime).toHaveLength(24);
    expect(hourly.byTime.find((r) => r.key === '09')!.total).toBe(1);
    expect(hourly.byTime.find((r) => r.key === '08')!.total).toBe(1);
  });
});

describe('tab Trang', () => {
  it('khách mới, khách cũ nhắn lại, hội thoại mới, tin theo bên, số điện thoại', () => {
    const { rows, total } = pageTable(sample(), range, 'day');
    expect(rows).toHaveLength(1);
    expect(total).toMatchObject({
      newCust: 1, // A
      custMessages: 3, // A 09:00, A 09:10, B 10:00
      custComments: 1,
      pageMessages: 5, // 09:03, 09:30, 10:01 (bot), 10:20, 08:10
      pageComments: 1,
      newMsgConv: 1, // hội thoại 1; hội thoại 4 mở từ hôm trước
      returning: 1, // B (khách cũ nhắn tin trong ngày); A mới, C không nhắn hôm nay
      phoneDay: 2,
      phoneNew: 1, // 0987654321 đã có từ 01/11
    });
  });
  it('số điện thoại trong ngày: xem theo giờ và theo ngày ra cùng một tổng', () => {
    // Cùng một số gửi 09 giờ ngày 10 và 09 giờ ngày 11: hai ngày nên tính hai lần, dù cùng khung giờ
    const inp = sample();
    inp.phones.push({ conv: 1, page: 1, phone: '0912345678', at: vn('2026-11-11 09:30') });
    const two = { from: range.from, to: vn('2026-11-12 00:00') };
    const day = pageTable(inp, two, 'day');
    const hour = pageTable(inp, two, 'hour');
    expect(day.total.phoneDay).toBe(3);
    expect(hour.total.phoneDay).toBe(day.total.phoneDay);
    expect(hour.rows.find((r) => r.key === '09')!.phoneDay).toBe(2);
  });
  it('tách theo giờ', () => {
    const { rows } = pageTable(sample(), range, 'hour');
    expect(rows.find((r) => r.key === '09')).toMatchObject({ custMessages: 2, newCust: 1, phoneNew: 1 });
    expect(rows.find((r) => r.key === '10')).toMatchObject({ custMessages: 1, returning: 1 });
  });
});

describe('số đơn chốt', () => {
  const base = (): Inputs => ({ msgs: [], firstSeen: new Map(), newConvs: [], phones: [], workHours: new Map(), labels: [], labelEvents: [] });
  const order = (staff: number | null, at: string, page = 1) => ({ page, staff, at: vn(at) });

  it('cộng đúng theo người, theo ngày, theo giờ; dòng Tổng bằng tổng các dòng', () => {
    const inp = sample();
    inp.orders = [order(11, `${D} 09:40`), order(11, `${D} 14:00`), order(12, `${D} 14:30`), order(11, '2026-11-11 00:30')];
    const wide = { from: range.from, to: vn('2026-11-12 00:00') };
    const day = staffTable(inp, wide, 'day', null);
    expect(day.byStaff.find((s) => s.staff === 11)!.orders).toBe(3);
    expect(day.byStaff.find((s) => s.staff === 12)!.orders).toBe(1);
    expect(day.byTime.map((r) => r.orders)).toEqual([3, 1]);
    expect(day.total.orders).toBe(4);
    const hour = staffTable(inp, range, 'hour', null);
    expect(hour.byTime.find((r) => r.key === '09')!.orders).toBe(1);
    expect(hour.byTime.find((r) => r.key === '14')!.orders).toBe(2);
    expect(hour.byTime.reduce((s, r) => s + r.orders, 0)).toBe(hour.total.orders);
    // Không có đơn thì mọi ô là 0, không phải trống
    expect(staffTable(sample(), range, 'day', null).total.orders).toBe(0);
  });
  it('người chỉ có đơn chốt, không có tin trong kỳ, vẫn có dòng', () => {
    const inp = base();
    inp.orders = [order(21, `${D} 10:00`)];
    const t = staffTable(inp, range, 'day', null);
    expect(t.byStaff).toHaveLength(1);
    expect(t.byStaff[0]).toMatchObject({ staff: 21, messages: 0, orders: 1 });
    expect(t.total.orders).toBe(1);
  });
  it('đơn ngoài kỳ không tính; lọc tài khoản chỉ giữ đơn của người được chọn, ở cả dòng, tổng và bảng thời gian', () => {
    const inp = sample();
    inp.orders = [order(11, `${D} 09:40`), order(12, `${D} 10:40`), order(12, '2026-11-09 23:59'), order(12, '2026-11-11 00:00')];
    const only12 = staffTable(inp, range, 'hour', new Set([12]));
    expect(only12.byStaff.map((s) => [s.staff, s.orders])).toEqual([[12, 1]]);
    expect(only12.total.orders).toBe(1);
    expect(only12.byTime.find((r) => r.key === '09')!.orders).toBe(0);
    expect(only12.byTime.find((r) => r.key === '10')!.orders).toBe(1);
    expect(staffTable(inp, range, 'day', null).total.orders).toBe(2);
  });
  it('người duyệt đã bị xoá gom vào một dòng riêng, không lẫn vào tin trả lời ngoài botHub', () => {
    const inp = sample();
    inp.orders = [order(null, `${D} 09:40`), order(null, `${D} 10:40`), order(11, `${D} 11:40`)];
    const t = staffTable(inp, range, 'day', null);
    expect(t.byStaff.find((s) => s.staff === UNKNOWN_STAFF)).toMatchObject({ orders: 2, messages: 0 });
    expect(t.byStaff.find((s) => s.staff === NO_STAFF)).toBeUndefined();
    expect(t.total.orders).toBe(3);
  });
  it('tab Trang: theo ngày, theo giờ và dòng Tổng; Tổng quan có chuỗi theo ngày', () => {
    const inp = sample();
    inp.orders = [order(11, `${D} 09:40`), order(null, `${D} 14:00`), order(12, '2026-11-12 09:00')];
    const day = pageTable(inp, range, 'day');
    expect(day.rows.map((r) => r.orders)).toEqual([2]);
    expect(day.total.orders).toBe(2);
    const hour = pageTable(inp, range, 'hour');
    expect(hour.rows.find((r) => r.key === '09')!.orders).toBe(1);
    expect(hour.rows.find((r) => r.key === '14')!.orders).toBe(1);
    const ov = overview(inp, { from: range.from, to: vn('2026-11-13 00:00') }, null);
    expect(ov.series.orders).toEqual([2, 0, 1]);
    expect(ov.totals.orders).toBe(3);
    // Đang lọc theo người thì Tổng quan chỉ giữ đơn của họ
    expect(overview(inp, range, new Set([11])).totals.orders).toBe(1);
  });
});

describe('tab Nhân viên', () => {
  it('số tin, phiên, thời gian phản hồi trung bình, số điện thoại mang về, tỉ lệ phản hồi', () => {
    const t = staffTable(sample(), range, 'day', null);
    const s11 = t.byStaff.find((s) => s.staff === 11)!;
    const s12 = t.byStaff.find((s) => s.staff === 12)!;
    expect(s11).toMatchObject({ messages: 2, comments: 1, messageSessions: 2, commentSessions: 1, phonesBrought: 1 });
    expect(s11.avgRespMs).toBeCloseTo((3 + 20 + 10) * MIN / 3, 0);
    expect(s12).toMatchObject({ messages: 2, comments: 0, messageSessions: 2, phonesBrought: 0 });
    expect(s12.avgRespMs).toBe(20 * MIN);
    // Tổng tin của nhân viên 5; nhân viên 11 gửi 3
    expect(s11.replyRatio).toBeCloseTo(3 / 5);
    expect(s12.replyRatio).toBeCloseTo(2 / 5);
    expect(t.top5Fastest).toEqual([]); // mỗi người mới có vài phiên, chưa đủ ngưỡng xếp hạng
    expect(t.total.messages).toBe(4);
    expect(t.byTime).toHaveLength(1);
  });
  it('bảng theo thời gian có số điện thoại mang về, cộng lại bằng dòng tổng', () => {
    const day = staffTable(sample(), range, 'day', null);
    expect(day.total.phonesBrought).toBe(1);
    expect(day.byTime.map((r) => r.phonesBrought)).toEqual([1]);
    // Khách gửi số lúc 09:10 sau khi nhân viên 11 nhắn 09:03: nằm ở khung 09 giờ
    const hour = staffTable(sample(), range, 'hour', null);
    expect(hour.byTime.find((r) => r.key === '09')!.phonesBrought).toBe(1);
    expect(hour.byTime.reduce((s, r) => s + r.phonesBrought, 0)).toBe(hour.total.phonesBrought);
    // Lọc theo nhân viên 12 (không mang về số nào): mọi khung đều 0
    expect(staffTable(sample(), range, 'hour', new Set([12])).byTime.every((r) => r.phonesBrought === 0)).toBe(true);
  });
  it('số điện thoại mang về không đổi theo kỳ xem: người nhắn trước nằm ngoài phần đã nạp vẫn được tính, mỗi số một lần mỗi ngày', () => {
    const base = (): Inputs => ({ msgs: [], firstSeen: new Map(), newConvs: [], phones: [], workHours: new Map(), labels: [], labelEvents: [] });
    // Nhân viên 12 nhắn từ ba hôm trước (ngoài phần đã nạp khi xem một ngày), hôm nay khách mới gửi số
    const inp = base();
    inp.msgs = [msg(1, '1:A', 'inbox', 'customer', `${D} 08:00`)];
    inp.phones = [{ conv: 1, page: 1, phone: '0912345678', at: vn(`${D} 08:00`) }];
    expect(staffTable(inp, range, 'day', null).total.phonesBrought).toBe(0); // không biết ai nhắn trước thì coi như khách tự gửi
    inp.priorStaff = new Map([[1, { staff: 12, at: vn('2026-11-07 10:00') }]]);
    const t = staffTable(inp, range, 'day', null);
    expect(t.total.phonesBrought).toBe(1);
    expect(t.byTime[0]!.phonesBrought).toBe(1);
    // Nhân viên 12 không có tin nào trong ngày nhưng vẫn có dòng, để cộng các dòng bằng tổng
    expect(t.byStaff.find((s) => s.staff === 12)).toMatchObject({ messages: 0, phonesBrought: 1 });
    // Tin "trước đó" mà lại sau lúc khách gửi số thì không tính
    inp.priorStaff = new Map([[1, { staff: 12, at: vn(`${D} 09:00`) }]]);
    expect(staffTable(inp, range, 'day', null).total.phonesBrought).toBe(0);

    // Cùng một số gửi hai lần trong ngày 10 và một lần ngày 11, đều sau khi nhân viên 11 nhắn
    const two = base();
    two.msgs = [msg(2, '1:B', 'inbox', 'staff', '2026-11-09 09:00', 11)];
    two.phones = ['2026-11-10 09:00', '2026-11-10 15:00', '2026-11-11 10:00'].map((at) => ({ conv: 2, page: 1, phone: '0987654321', at: vn(at) }));
    const day10 = staffTable(two, range, 'day', null);
    const both = staffTable(two, { from: range.from, to: vn('2026-11-12 00:00') }, 'day', null);
    expect(day10.total.phonesBrought).toBe(1);
    expect(both.byTime.map((r) => r.phonesBrought)).toEqual([1, 1]); // ngày 10 vẫn là 1 dù xem một hay hai ngày
    expect(both.total.phonesBrought).toBe(2); // tổng kỳ bằng tổng các ngày
    expect(both.byStaff.find((s) => s.staff === 11)!.phonesBrought).toBe(2);
  });

  it('tin của người gần nhất trước khoảng tải: bỏ tin máy trả lời và lời chào', () => {
    const at = (s: string): number => vn(s);
    const m = lastHumanStaff([
      { conv: 1, sender: 'staff', staff: null, at: at('2026-11-01 09:00'), greeting: true }, // lời chào quảng cáo
      { conv: 1, sender: 'customer', staff: null, at: at('2026-11-01 09:05') },
      { conv: 1, sender: 'staff', staff: 12, at: at('2026-11-01 09:30') },
      { conv: 1, sender: 'customer', staff: null, at: at('2026-11-02 10:00') },
      { conv: 1, sender: 'staff', staff: null, at: at('2026-11-02 10:00') + 3000 }, // máy trả lời sau 3 giây
      { conv: 2, sender: 'customer', staff: null, at: at('2026-11-03 08:00') },
      { conv: 2, sender: 'staff', staff: null, at: at('2026-11-03 08:20') }, // trả lời ngoài botHub
      { conv: 3, sender: 'customer', staff: null, at: at('2026-11-03 08:00') },
    ]);
    expect(m.get(1)).toEqual({ staff: 12, at: at('2026-11-01 09:30') });
    expect(m.get(2)).toEqual({ staff: 0, at: at('2026-11-03 08:20') });
    expect(m.has(3)).toBe(false);
  });

  it('Top 5 phản hồi nhanh nhất chỉ xếp người có đủ số phiên tối thiểu', () => {
    // Nhân viên 21 đủ ngưỡng, trả lời sau 4 phút; nhân viên 22 chỉ một phiên trả lời sau 1 phút: nhanh hơn nhưng chưa đủ để xếp hạng
    const msgs: Msg[] = [];
    for (let i = 0; i < TOP_FASTEST_MIN_SESSIONS; i++) {
      const t0 = vn(`${D} 09:00`) + i * 10 * MIN;
      msgs.push({ conv: 100 + i, page: 1, key: `1:T${i}`, src: 'inbox', sender: 'customer', staff: null, at: t0 });
      msgs.push({ conv: 100 + i, page: 1, key: `1:T${i}`, src: 'inbox', sender: 'staff', staff: 21, at: t0 + 4 * MIN });
    }
    msgs.push(msg(900, '1:Z', 'inbox', 'customer', `${D} 15:00`), msg(900, '1:Z', 'inbox', 'staff', `${D} 15:01`, 22));
    const t = staffTable({ msgs, firstSeen: new Map(), newConvs: [], phones: [], workHours: new Map(), labels: [], labelEvents: [] }, range, 'day', null);
    expect(t.byStaff.find((s) => s.staff === 22)!.avgRespMs).toBe(1 * MIN);
    expect(t.top5Fastest).toEqual([{ staff: 21, avgRespMs: 4 * MIN }]);
  });
  it('chỉ một nhân viên: tổng chỉ tính người đó nhưng tỉ lệ vẫn so với cả đội', () => {
    const t = staffTable(sample(), range, 'day', new Set([12]));
    expect(t.byStaff.map((s) => s.staff)).toEqual([12]);
    expect(t.total.messages).toBe(2);
    expect(t.byStaff[0]!.replyRatio).toBeCloseTo(2 / 5);
  });
});

describe('tab Thẻ hội thoại', () => {
  it('lượt gắn thực tế = gắn trừ gỡ; top 5 và tỉ lệ', () => {
    const l = labelStats(sample(), range, 'day');
    const mua = l.rows.find((x) => x.id === 1)!;
    expect(mua).toMatchObject({ attach: 3, detach: 1, net: 2 });
    expect(l.rows.find((x) => x.id === 2)).toMatchObject({ attach: 1, net: 1 }); // lần gắn ngày 08/11 ngoài kỳ
    expect(l.top5.map((x) => x.id)).toEqual([1, 2]);
    expect(l.totalNet).toBe(3);
    expect(l.share.find((s) => s.id === 1)!.share).toBeCloseTo(2 / 3);
    expect(mua.byBucket[D]).toBe(2);
    expect(labelStats(sample(), range, 'hour').rows.find((x) => x.id === 1)!.byBucket['09']).toBe(2);
  });
});

describe('tab Tổng quan', () => {
  it('gom đủ chỉ số: tương tác, phản hồi trung bình, trả lời trong 5 phút, giờ cao điểm, nhân viên đầu bảng', () => {
    const o = overview(sample(), range, null);
    expect(o.totals).toMatchObject({ totalInter: 3, messages: 3, comments: 1, newCust: 1, newMsgConv: 1, custMessages: 3, custComments: 1 });
    expect(o.care.sessions).toBe(5);
    expect(o.care.within5Rate).toBeCloseTo(1 / 5); // chỉ phiên 3 phút
    expect(o.care.avgRespMs).toBeCloseTo((3 + 20 + 20 + 10 + 20) * MIN / 5, 0);
    expect(o.byHour[9]).toBe(2);
    expect(o.byHour[10]).toBe(1);
    expect(o.byHour[11]).toBe(1);
    expect(o.topStaff[0]).toMatchObject({ staff: 11, messageSessions: 2, commentSessions: 1 }); // 3 phiên, nhiều hơn nhân viên 12 (2 phiên)
    expect(o.topLabels[0]).toMatchObject({ id: 1, net: 2 });
    expect(o.prev.totalInter).toBe(0);
  });
  it('Chăm sóc khách chỉ thấy số của mình', () => {
    const o = overview(sample(), range, new Set([12]));
    expect(o.totals.totalInter).toBe(2);
    expect(o.care.sessions).toBe(2);
    expect(o.topStaff.map((s) => s.staff)).toEqual([12]);
  });
});

describe('tin tự động', () => {
  const SEC = 1000;
  const at = (hm: string, sec = 0): number => vn(`${D} ${hm}`) + sec * SEC;
  const raw = (conv: number, sender: Msg['sender'], t: number, staff: number | null = null, type: string | null = null): Msg & { type: string | null } =>
    ({ conv, page: 1, key: `1:K${conv}`, src: 'inbox', sender, staff, at: t, type });

  /** Hội thoại 1: máy chào sau 4 giây, người trả lời sau 6 phút. Hội thoại 2: sàn tự gửi voucher mở đầu, khách hỏi, người trả lời ngoài botHub sau 2 phút. */
  function autoSample(): Inputs {
    const msgs = markAuto([
      raw(1, 'customer', at('09:00')),
      raw(1, 'staff', at('09:00', 4)),
      raw(1, 'staff', at('09:06'), 11),
      raw(2, 'staff', at('10:00'), null, 'voucher'),
      raw(2, 'customer', at('10:05')),
      raw(2, 'staff', at('10:07')),
    ]);
    return { msgs, firstSeen: new Map(), newConvs: [], phones: [{ conv: 1, page: 1, phone: '0912345678', at: at('09:01') }], workHours: new Map(), labels: [], labelEvents: [] };
  }

  it('đánh dấu: thẻ hệ thống của sàn và tin trang đến dưới 10 giây sau tin khách; tin gửi từ botHub không bao giờ là tự động', () => {
    expect(autoSample().msgs.map((m) => !!m.auto)).toEqual([false, true, false, true, false, false]);
    // Nhân viên botHub trả lời sau 3 giây vẫn là người; tin trang nối tin trang không tính theo tốc độ; sang hội thoại khác không so với tin khách của hội thoại trước
    const m = markAuto([raw(1, 'customer', at('09:00')), raw(1, 'staff', at('09:00', 3), 11), raw(1, 'staff', at('09:00', 5)), raw(2, 'staff', at('09:00', 6)), raw(3, 'customer', at('09:00')), raw(3, 'bot', at('09:00', 1)), raw(3, 'staff', at('09:00', 9))]);
    expect(m.map((x) => !!x.auto)).toEqual([false, false, false, false, false, false, true]);
  });

  it('không đóng phiên, không tính tương tác, không mang về số điện thoại; có dòng riêng chỉ đếm số tin', () => {
    const inp = autoSample();
    const s = buildSessions(inp).sort((a, b) => a.start - b.start);
    expect(s.map((x) => [x.conv, x.staff, (x.respMs as number) / MIN])).toEqual([[1, 11, 6], [2, 0, 2]]);
    expect(interactions(inp, range).total.map((i) => i.staff)).toEqual([11, 0]);
    const t = staffTable(inp, range, 'day', null);
    const row = (id: number) => t.byStaff.find((x) => x.staff === id)!;
    expect(row(AUTO_STAFF)).toMatchObject({ messages: 2, messageSessions: 0, avgRespMs: null, phonesBrought: 0 });
    expect(row(11)).toMatchObject({ messages: 1, messageSessions: 1, phonesBrought: 0 }); // khách gửi số trước khi có người trả lời
    expect(row(0)).toMatchObject({ messages: 1, messageSessions: 1 });
    expect(overview(inp, range, null).care).toMatchObject({ sessions: 2, avgRespMs: 4 * MIN });
  });

  it('cờ tự động của Meta và lời chào gửi trước khi khách nhắn là tin tự động; tin gửi từ công cụ khác là người gửi', () => {
    const m = markAuto([
      // Hội thoại 1: lời chào của quảng cáo trước khi khách nhắn; khách đáp; tin có cờ tự động của Meta sau 2 phút; người trả lời
      { ...raw(1, 'staff', at('09:00')), greeting: true },
      raw(1, 'customer', at('09:05')),
      { ...raw(1, 'staff', at('09:07')), flagged: true },
      raw(1, 'staff', at('09:20'), 11),
      // Hội thoại 2: nhân viên nhắn trước từ Pancake (có mã app của công cụ) là người; trả lời từ Pancake sau 4 giây cũng là người
      { ...raw(2, 'staff', at('10:00')), greeting: true, tool: true },
      raw(2, 'customer', at('10:05')),
      { ...raw(2, 'staff', at('10:05', 4)), tool: true },
      // Hội thoại 3: tin gửi từ botHub trước khi khách nhắn (nhân viên chủ động) không bao giờ là tự động
      { ...raw(3, 'staff', at('11:00'), 12), greeting: true },
    ]);
    expect(m.map((x) => !!x.auto)).toEqual([true, false, true, false, false, false, false, false]);
    const inp: Inputs = { msgs: m, firstSeen: new Map(), newConvs: [], phones: [], workHours: new Map(), labels: [], labelEvents: [] };
    // Lời chào và tin có cờ không đóng phiên: phiên của hội thoại 1 tính tới 09:20 (15 phút); hội thoại 2 trả lời sau 4 giây
    expect(buildSessions(inp).map((s) => [s.conv, s.staff, Math.round((s.respMs as number) / SEC)])).toEqual([[1, 11, 15 * 60], [2, 0, 4]]);
    // Lời chào không phải lượt tương tác: khách 1 tính cho nhân viên 11, không phải "ngoài botHub"
    expect(interactions(inp, range).total.map((i) => i.staff)).toEqual([11, 0, 12]);
  });

  it('tin nhắn riêng từ bình luận đã có ở hộp thư: bản bên bình luận vẫn đóng phiên nhưng không đếm thêm một tin', () => {
    const c = (sender: Msg['sender'], t: number, staff: number | null, src: Msg['src'], conv: number, dup = false): Msg => ({ conv, page: 1, key: '1:P', src, sender, staff, at: t, dup });
    const inp: Inputs = {
      msgs: [c('customer', at('09:00'), null, 'comment', 1), c('staff', at('09:10'), 11, 'comment', 1, true), c('staff', at('09:10'), 11, 'inbox', 2)],
      firstSeen: new Map(), newConvs: [], phones: [], workHours: new Map(), labels: [], labelEvents: [],
    };
    const t = staffTable(inp, range, 'day', null);
    expect(t.byStaff.find((s) => s.staff === 11)).toMatchObject({ comments: 0, commentSessions: 1, messages: 1 });
    expect(pageTable(inp, range, 'day').total).toMatchObject({ pageComments: 0, pageMessages: 1 });
  });
});

describe('thời gian phản hồi của tin nhập về làm lịch sử', () => {
  // Gian nối vào botHub lúc 17:35 ngày xem; đánh giá cũ của khách được nhập về lúc đó, giữ nguyên giờ gốc
  const imported = vn(`${D} 17:35`);
  const cust = (conv: number, at: string, known?: number): Msg => ({ ...msg(conv, `1:K${conv}`, 'comment', 'customer', at), ...(known === undefined ? {} : { known }) });
  const staff = (conv: number, at: string, id: number | null): Msg => msg(conv, `1:K${conv}`, 'comment', 'staff', at, id);
  const inp = (msgs: Msg[]): Inputs => ({ ...sample(), msgs });

  it('nhân viên trả lời sau lúc nhập: đồng hồ chạy từ lúc botHub nhận tin, không từ ngày khách viết', () => {
    const s = buildSessions(inp([cust(1, '2026-09-30 10:00', imported), staff(1, `${D} 21:31`, 11)]));
    expect(s).toHaveLength(1);
    expect(s[0]!.start).toBe(vn('2026-09-30 10:00'));
    expect((s[0]!.respMs as number) / MIN).toBe(3 * 60 + 56);
  });

  it('tin khách và câu trả lời đều có từ trước lúc nhập: phiên vẫn đếm, không đo thời gian phản hồi', () => {
    const s = buildSessions(inp([cust(1, '2026-10-31 12:59', imported), { ...staff(1, '2026-11-08 15:28', null), known: imported }]));
    expect(s.map((x) => [x.conv, x.respMs])).toEqual([[1, null]]);
    expect(avgResp(s)).toBeNull();
  });

  it('trung bình chỉ lấy các phiên đo được; tin nhận trực tiếp (trễ dưới 1 ngày) tính như cũ', () => {
    const live = vn(`${D} 09:00`);
    const s = buildSessions(inp([
      cust(1, '2026-10-31 12:59', imported), { ...staff(1, '2026-11-08 15:28', null), known: imported },
      cust(2, `${D} 09:00`, live + 5 * MIN), staff(2, `${D} 09:10`, 11),
      cust(3, `${D} 10:00`), staff(3, `${D} 10:04`, 11),
    ]));
    expect(s.map((x) => x.respMs === null ? null : x.respMs / MIN)).toEqual([null, 10, 4]);
    expect(avgResp(s)).toBe(7 * MIN);
    const t = staffTable(inp([
      cust(1, '2026-10-31 12:59', imported), { ...staff(1, `${D} 08:30`, null), known: imported + 1 },
      cust(3, `${D} 10:00`), staff(3, `${D} 10:04`, 11),
    ]), range, 'day', null);
    expect(t.byStaff.find((x) => x.staff === 11)!.avgRespMs).toBe(4 * MIN);
  });
});
