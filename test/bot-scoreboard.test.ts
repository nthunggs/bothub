// Bảng điểm bot theo tuần: mốc tuần theo giờ Việt Nam và phép gộp 6 số đo.
import { describe, expect, it } from 'vitest';
import { scoreWeeks, weekKeys, weekStart, type TurnRow } from '../src/server/pk-statistics/bot-scoreboard.js';

const at = (s: string): number => Date.parse(`${s}+07:00`);
const turn = (over: Partial<TurnRow>): TurnRow => ({
  week: '2026-11-30',
  outcome: 'sent',
  outcome_reason: null,
  draft_text: 'Dạ còn hàng ạ.',
  customer_message: 'Còn whey không shop',
  tools: [],
  customer_texts: [],
  replied: false,
  settled: true,
  ...over,
});

describe('mốc tuần', () => {
  it('tuần bắt đầu 00:00 thứ Hai giờ Việt Nam', () => {
    // 07/12/2026 là thứ Hai
    expect(weekStart(at('2026-12-07T00:00:00'))).toBe(at('2026-12-07T00:00:00'));
    expect(weekStart(at('2026-12-07T08:30:00'))).toBe(at('2026-12-07T00:00:00'));
    expect(weekStart(at('2026-12-13T23:59:59'))).toBe(at('2026-12-07T00:00:00'));
    // Chủ nhật 23:59 vẫn thuộc tuần trước
    expect(weekStart(at('2026-12-06T23:59:59'))).toBe(at('2026-11-30T00:00:00'));
  });
  it('01:00 sáng thứ Hai giờ Việt Nam (còn là Chủ nhật theo UTC) đã thuộc tuần mới', () => {
    expect(weekStart(at('2026-12-07T01:00:00'))).toBe(at('2026-12-07T00:00:00'));
  });
  it('liệt kê các tuần từ cũ tới mới, tuần cuối là tuần hiện tại', () => {
    expect(weekKeys(at('2026-12-09T10:00:00'), 3)).toEqual(['2026-11-23', '2026-11-30', '2026-12-07']);
  });
});

describe('gộp số đo theo tuần', () => {
  const keys = ['2026-11-23', '2026-11-30'];

  it('tuần không có lượt nào vẫn có dòng số 0', () => {
    expect(scoreWeeks(keys, [], [])).toEqual([
      { week: '2026-11-23', turns: 0, sent: 0, handoff: 0, drafted: 0, held: 0, price_unasked: 0, replied: 0, replied_base: 0, order_convs: 0, order_approved: 0, handoff_reasons: [] },
      { week: '2026-11-30', turns: 0, sent: 0, handoff: 0, drafted: 0, held: 0, price_unasked: 0, replied: 0, replied_base: 0, order_convs: 0, order_approved: 0, handoff_reasons: [] },
    ]);
  });

  it('đếm lượt gửi, chuyển nhân viên, soạn nháp và khách nhắn tiếp', () => {
    const [, w] = scoreWeeks(
      keys,
      [
        turn({ replied: true }),
        turn({}),
        turn({ outcome: 'handoff', draft_text: null }),
        turn({ outcome: 'drafted' }),
        // Nháp không gửi nên "khách nhắn tiếp" không tính dù cờ bật
        turn({ outcome: 'drafted', replied: true }),
        turn({ week: '2026-11-16' }),
      ],
      [],
    );
    expect(w).toMatchObject({ turns: 5, sent: 2, handoff: 1, drafted: 2, replied: 1, replied_base: 2 });
  });

  it('khách nhắn tiếp chỉ tính trên câu bot gửi đã qua đủ 24 giờ: câu mới gửi chưa vào mẫu số dù khách đã nhắn lại', () => {
    const [, w] = scoreWeeks(keys, [turn({ replied: true }), turn({}), turn({ settled: false, replied: true }), turn({ settled: false })], []);
    expect(w).toMatchObject({ sent: 4, replied: 1, replied_base: 2 });
  });

  it('lượt giữ nháp cần kiểm: lý do "Cần kiểm" và "giữ nháp", không tính nháp thường và nháp do luật nền tảng', () => {
    const [, w] = scoreWeeks(
      keys,
      [
        turn({ outcome: 'drafted', outcome_reason: 'Cần kiểm: giá 1.500.000đ không có trong kết quả công cụ' }),
        turn({ outcome: 'drafted', outcome_reason: 'giữ nháp: bot đề xuất gửi thẻ sản phẩm, nhân viên xem nháp và bấm gửi' }),
        turn({ outcome: 'drafted', outcome_reason: null }),
        turn({ outcome: 'drafted', outcome_reason: 'chỉ soạn nháp: ngoài khung 24 giờ' }),
      ],
      [],
    );
    expect(w).toMatchObject({ drafted: 4, held: 2 });
  });

  it('nêu giá khi khách không hỏi: tính câu có giá mà 3 câu gần nhất của khách không hỏi giá', () => {
    const priced = 'Dạ Whey Gold 5 Lbs giá 1.650.000đ ạ.';
    const [, w] = scoreWeeks(
      keys,
      [
        turn({ draft_text: priced, customer_message: 'Mình mới tập, nên uống gì' }),
        // Khách hỏi giá ở câu hiện tại
        turn({ draft_text: priced, customer_message: 'Whey Gold giá bao nhiêu' }),
        // Khách hỏi giá ở câu trước đó
        turn({ draft_text: priced, customer_message: 'loại 5 lbs nhé', customer_texts: ['giá sao shop', 'loại 5 lbs nhé'] }),
        // Lượt chốt giỏ được nêu giá
        turn({ draft_text: priced, customer_message: 'lấy 1 hộp', tools: ['them_vao_gio'] }),
        // Câu không có giá
        turn({ customer_message: 'Mình mới tập, nên uống gì' }),
        // Nháp cũng đo (bot đã soạn câu đó)
        turn({ outcome: 'drafted', draft_text: priced, customer_message: 'tư vấn giúp mình' }),
      ],
      [],
    );
    expect(w.price_unasked).toBe(2);
  });

  it('lý do chuyển nhân viên: 5 lý do nhiều nhất, lượt không ghi lý do gom một nhóm', () => {
    const handoffs = (reason: string | null, count: number): TurnRow[] => Array.from({ length: count }, () => turn({ outcome: 'handoff', outcome_reason: reason, draft_text: null }));
    const [, w] = scoreWeeks(keys, [...handoffs('khách hỏi khuyến mãi', 4), ...handoffs('khách gửi ảnh', 3), ...handoffs(null, 2), ...handoffs('a', 1), ...handoffs('b', 1), ...handoffs('c', 1)], []);
    expect(w.handoff).toBe(12);
    expect(w.handoff_reasons).toEqual([
      { reason: 'khách hỏi khuyến mãi', count: 4 },
      { reason: 'khách gửi ảnh', count: 3 },
      { reason: 'không ghi lý do', count: 2 },
      { reason: 'a', count: 1 },
      { reason: 'b', count: 1 },
    ]);
  });

  it('đơn nháp của bot vào đúng tuần', () => {
    const [a, b] = scoreWeeks(keys, [], [{ week: '2026-11-23', convs: 3, approved: 1 }, { week: '2026-11-30', convs: 2, approved: 2 }, { week: '2026-11-09', convs: 9, approved: 9 }]);
    expect(a).toMatchObject({ order_convs: 3, order_approved: 1 });
    expect(b).toMatchObject({ order_convs: 2, order_approved: 2 });
  });
});
