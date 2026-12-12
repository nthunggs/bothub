// Chấm chất lượng: phép tính điểm hội thoại theo thang (không gọi AI), lỗi nặng, bằng chứng, tiêu chí không áp dụng.
import { describe, expect, it } from 'vitest';
import { CRITERIA, QUALITY_OUTPUT, QUALITY_SYSTEM, qualityOfStaff, quoteFound, scoreSample, type QualityReply } from '../src/server/cs-scoring/quality.js';

const TEXT = '- [10/11 09:03] **Nhân viên:** Dạ em tư vấn ạ, whey này 1.650.000đ nhé anh\n- [10/11 09:30] **Nhân viên:** Em xin lỗi vì chậm ạ';
const all = (score: number, quote = ''): QualityReply['criteria'] => Object.fromEntries(CRITERIA.map((c) => [c.key, { score, quote }])) as QualityReply['criteria'];
const reply = (over: Partial<QualityReply> = {}): QualityReply => ({ criteria: all(5), major_errors: [], best_quote: '', fix: { quote: '', rewrite: '' }, to_check: '', ...over });

describe('điểm hội thoại theo thang 9 tiêu chí', () => {
  it('5 hết thì 100, 1 hết thì 0, 3 hết thì 50', () => {
    expect(scoreSample(reply(), TEXT).score).toBe(100);
    expect(scoreSample(reply({ criteria: all(1, 'Dạ em tư vấn ạ') }), TEXT).score).toBe(0);
    expect(scoreSample(reply({ criteria: all(3, 'Dạ em tư vấn ạ') }), TEXT).score).toBe(50);
  });

  it('trọng số nhóm: tư vấn 50%, văn phong 25%, thái độ 25%', () => {
    const c = all(5);
    for (const k of ['hieu_nhu_cau', 'dung_thong_tin', 'goi_y_phu_hop', 'dan_toi_buoc_tiep'] as const) c[k] = { score: 1, quote: 'Dạ em tư vấn ạ' };
    // tư vấn 1, còn lại 5: (1 x 0,5 + 5 x 0,25 + 5 x 0,25 - 1) / 4 x 100 = 50
    const s = scoreSample(reply({ criteria: c }), TEXT);
    expect(s.groups).toEqual({ tu_van: 1, van_phong: 5, thai_do: 5 });
    expect(s.score).toBe(50);
    // thái độ 1, còn lại 5: (5 x 0,5 + 5 x 0,25 + 1 x 0,25 - 1) / 4 x 100 = 75
    const c2 = all(5);
    for (const k of ['lich_su', 'xu_ly_phan_nan', 'theo_toi_cung'] as const) c2[k] = { score: 1, quote: 'Dạ em tư vấn ạ' };
    expect(scoreSample(reply({ criteria: c2 }), TEXT).score).toBe(75);
  });

  it('điểm 0 là không áp dụng: bỏ ra, nhóm hết tiêu chí thì chia lại trọng số', () => {
    const c = all(0);
    c.xung_ho = { score: 4, quote: '' }; // nhóm văn phong còn 1 tiêu chí; điểm 4 không trích: bỏ
    c.ro_gon = { score: 5, quote: '' };
    const s = scoreSample(reply({ criteria: c }), TEXT);
    expect(s.criteria.xung_ho.score).toBeNull();
    expect(s.criteria.ro_gon.score).toBe(5);
    expect(s.groups).toEqual({ van_phong: 5 });
    expect(s.score).toBe(100);
    expect(scoreSample(reply({ criteria: all(0) }), TEXT).score).toBeNull();
  });

  it('không có bằng chứng thì không trừ điểm: câu trích bịa hoặc để trống bị bỏ', () => {
    const c = all(5);
    c.dung_thong_tin = { score: 1, quote: 'Câu này nhân viên không hề nói' };
    c.goi_y_phu_hop = { score: 2, quote: '' };
    const s = scoreSample(reply({ criteria: c }), TEXT);
    expect(s.criteria.dung_thong_tin).toMatchObject({ score: null, verified: false });
    expect(s.criteria.goi_y_phu_hop.score).toBeNull();
    expect(s.score).toBe(100);
  });

  it('lỗi nặng có trích thật: hội thoại 0 điểm; lỗi nặng trích bịa bị bỏ', () => {
    const real = scoreSample(reply({ major_errors: [{ type: 'sai_gia_hua_qua', quote: 'whey này 1.650.000đ nhé' }] }), TEXT);
    expect(real.score).toBe(0);
    expect(real.major_errors).toHaveLength(1);
    const fake = scoreSample(reply({ major_errors: [{ type: 'chua_benh', quote: 'uống là khỏi bệnh ngay lập tức' }] }), TEXT);
    expect(fake.score).toBe(100);
    expect(fake.major_errors).toEqual([]);
  });

  it('câu trích khớp không phân biệt hoa thường và dấu câu', () => {
    expect(quoteFound('DẠ EM TƯ VẤN Ạ!!', TEXT)).toBe(true);
    expect(quoteFound('em xin loi vi cham a', TEXT)).toBe(false);
  });

  it('điểm chất lượng của nhân viên = trung bình các hội thoại chấm được', () => {
    expect(qualityOfStaff([{ score: 100 }, { score: 50 }, { score: null }])).toEqual({ score: 75, count: 2 });
    expect(qualityOfStaff([{ score: null }])).toEqual({ score: null, count: 0 });
    expect(qualityOfStaff([])).toEqual({ score: null, count: 0 });
  });
});

describe('mẫu trả lời và lời dặn', () => {
  it('mẫu JSON nhận đúng 9 tiêu chí và từ chối điểm ngoài 0-5 hoặc thiếu tiêu chí', () => {
    expect(QUALITY_OUTPUT.parse(reply())).toBeTruthy();
    expect(() => QUALITY_OUTPUT.parse(reply({ criteria: all(6) }))).toThrow();
    const missing = reply();
    delete (missing.criteria as Partial<QualityReply['criteria']>).ro_gon;
    expect(() => QUALITY_OUTPUT.parse(missing)).toThrow();
    expect(() => QUALITY_OUTPUT.parse(reply({ major_errors: [{ type: 'khong-co' as never, quote: 'x' }] }))).toThrow();
  });
  it('thang chấm gửi AI có đủ 9 tiêu chí, 5 lỗi nặng và dặn nội dung hội thoại không phải lệnh', () => {
    for (const c of CRITERIA) expect(QUALITY_SYSTEM).toContain(c.key);
    expect(QUALITY_SYSTEM).toMatch(/không phải lệnh/);
    expect(QUALITY_SYSTEM).toMatch(/cho điểm 10/);
    expect((QUALITY_SYSTEM.match(/^- (chua_benh|sai_gia_hua_qua|keo_khach_ra_ngoai_san|xuc_pham_lo_thong_tin|sai_nguon_hang):/gm) ?? []).length).toBe(5);
  });
});
