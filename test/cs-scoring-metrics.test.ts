// Số liệu chấm điểm CS phải khớp từng số với script của skill cham-diem-cs (tinh-so-lieu-cs.py).
// Bộ tin mẫu là dữ liệu giả; kết quả kỳ vọng do chính script Python tính trên đúng bộ tin đó (test/fixtures/cs-scoring/).
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BOT_LABEL, CS_CONFIG, PLATFORM_LABEL } from '../src/server/cs-scoring/config.js';
import { PyRandom } from '../src/server/cs-scoring/py-shuffle.js';
import {
  composite, computeMetrics, mask, maskForAi, normName, pickSamples, round1, shortId, speedScore, transcript, type CsMsg,
} from '../src/server/cs-scoring/metrics.js';

interface Row { conversation_id: string; shop: string; platform: string; sender: 'customer' | 'bot' | 'staff'; staff: string; text: string; at: string }
const fx = (f: string): string => new URL(`./fixtures/cs-scoring/${f}`, import.meta.url).pathname;
const rows = JSON.parse(readFileSync(fx('messages.json'), 'utf8')) as Row[];
const expected = JSON.parse(readFileSync(fx('expected-python.json'), 'utf8')) as {
  so_lieu: Record<string, any>;
  mau: Record<string, string[]>;
  chat_luong_dau_vao: Record<string, number>;
  voi_chat_luong: Record<string, any>;
};

/** Script gọi tin trả lời thẳng trên app sàn là "Nhân viên (trả lời trên sàn)"; ở đây là PLATFORM_LABEL. */
const PY_PLATFORM = 'Nhân viên (trả lời trên sàn)';
const toOurs = (name: string): string => (name === PY_PLATFORM ? PLATFORM_LABEL : name);

const msgs: CsMsg[] = rows.map((r) => ({
  conversation: r.conversation_id, shop: r.shop, platform: r.platform, sender: r.sender,
  who: r.sender === 'customer' ? '' : r.sender === 'bot' ? BOT_LABEL : normName(r.staff) || PLATFORM_LABEL,
  at: Date.parse(r.at.replace(/\+00$/, '+00:00')), text: r.text,
}));
const run = (quality?: Record<string, number>) => computeMetrics({ msgs, from: '2026-12-01', to: '2026-12-07', quality });
const MEASURE_KEYS = [
  'hoi_thoai', 'luot_tra_loi', 'tin_gui', 'luot_ngoai_gio_truc', 'phan_hoi_trung_vi_phut', 'phan_hoi_p90_phut',
  'phan_hoi_dau_trung_vi_phut', 'ti_le_dat_muc_tieu', 'diem_toc_do',
] as const;
const pick = <T extends object>(o: T, keys: readonly string[]): Record<string, unknown> => Object.fromEntries(keys.map((k) => [k, (o as Record<string, unknown>)[k]]));

describe('khớp script Python: số đo', () => {
  const got = run();

  it('theo nhân viên: lượt, thời gian chờ trong giờ trực, điểm tốc độ', () => {
    const exp = expected.so_lieu.theo_nhan_vien as Record<string, any>;
    expect(got.thu_tu).toEqual(Object.keys(exp).map(toOurs));
    for (const [name, e] of Object.entries(exp)) {
      const g = got.theo_nhan_vien[toOurs(name)]!;
      expect(pick(g, MEASURE_KEYS), name).toEqual(pick(e, MEASURE_KEYS));
      expect(g.ngay_co_lam, name).toBe(e.ngay_co_lam);
      expect(g.diem_tong, name).toBe(e.diem_tong);
      expect(g.chua_cham, name).toEqual(e.chua_cham);
      expect(g.thanh_phan, name).toEqual(e.thanh_phan);
    }
  });

  it('theo ngày và theo giờ', () => {
    const day = got.theo_ngay.map((r) => ({ ...pick(r, MEASURE_KEYS), nhan_vien: r.nhan_vien, ngay: r.ngay }));
    const expDay = (expected.so_lieu.theo_ngay as any[]).map((r) => ({ ...pick(r, MEASURE_KEYS), nhan_vien: toOurs(r.nhan_vien), ngay: r.ngay }));
    expect(day).toEqual(expDay);
    const hour = got.theo_gio_nhan_vien.map((r) => ({ ...pick(r, MEASURE_KEYS), nhan_vien: r.nhan_vien, gio: r.gio }));
    const expHour = (expected.so_lieu.theo_gio_nhan_vien as any[]).map((r) => ({ ...pick(r, MEASURE_KEYS), nhan_vien: toOurs(r.nhan_vien), gio: r.gio }));
    expect(hour).toEqual(expHour);
    expect(got.theo_gio_ca_nhom).toEqual(expected.so_lieu.theo_gio_ca_nhom);
  });

  it('khách chưa được trả lời', () => {
    const g = got.chua_tra_loi.map((u) => ({ hoi_thoai: u.hoi_thoai, ma_ngan: u.ma_ngan, gian: u.gian, tu: new Date(u.tu).toISOString(), da_cho_phut: u.da_cho_phut }));
    const e = (expected.so_lieu.chua_tra_loi as any[]).map((u) => ({ hoi_thoai: u.hoi_thoai, ma_ngan: u.ma_ngan, gian: u.gian, tu: new Date(u.tu).toISOString(), da_cho_phut: u.da_cho_phut }));
    expect(g).toEqual(e);
    expect(g.length).toBeGreaterThan(0);
  });

  it('điểm tổng khi có điểm chất lượng: chia lại trọng số 30/40 cho phần có điểm', () => {
    const q = run(expected.chat_luong_dau_vao);
    for (const [name, e] of Object.entries(expected.voi_chat_luong)) {
      const g = q.theo_nhan_vien[toOurs(name)]!;
      expect({ thanh_phan: g.thanh_phan, diem_tong: g.diem_tong, chua_cham: g.chua_cham }, name).toEqual(e);
    }
  });
});

describe('khớp script Python: hội thoại mẫu', () => {
  const m = run();
  it('chọn cùng hội thoại, cùng thứ tự, cùng nội dung đã che', () => {
    for (const [name, blocks] of Object.entries(expected.mau)) {
      const who = toOurs(name);
      const ids = pickSamples(m, who, 8);
      expect(ids.length, name).toBe(blocks.length);
      const got = ids.map((cid, i) => transcript(m.scoped.get(cid)!, `Mẫu ${i + 1} · hội thoại ${shortId(cid)}`).replace(/\n$/, ''));
      expect(got, name).toEqual(blocks.map((b) => b.replaceAll(PY_PLATFORM, PLATFORM_LABEL)));
    }
  });
  it('người có hơn 8 hội thoại bị cắt còn 8 (Lan)', () => {
    expect(pickSamples(m, 'Lan', 8)).toHaveLength(8);
    expect(pickSamples(m, 'Lan', 3)).toHaveLength(3);
    expect(pickSamples(m, 'Không có ai', 8)).toEqual([]);
  });
});

describe('hàm nhỏ', () => {
  it('điểm tốc độ: 100 trong mục tiêu, giảm đều về 0 ở trần', () => {
    const { targetMin: t, ceilingMin: c } = CS_CONFIG;
    expect(speedScore(0, t, c)).toBe(100);
    expect(speedScore(5, t, c)).toBe(100);
    expect(speedScore(32.5, t, c)).toBe(50);
    expect(speedScore(60, t, c)).toBe(0);
    expect(speedScore(500, t, c)).toBe(0);
  });
  it('làm tròn một chữ số như round của Python', () => {
    expect(round1(2.25)).toBe(2.2);
    expect(round1(2.75)).toBe(2.8);
    expect(round1(1.15)).toBe(1.1);
    expect(round1(82.66)).toBe(82.7);
    expect(round1(0)).toBe(0);
  });
  it('xáo trộn giống random.Random(chuỗi).shuffle của Python', () => {
    // Python 3: r = random.Random('2026-12-012026-12-07Lan'); x = list(range(10)); r.shuffle(x)
    const x = Array.from({ length: 10 }, (_, i) => i);
    new PyRandom('2026-12-012026-12-07Lan').shuffle(x);
    expect(x).toEqual(JSON.parse(readFileSync(fx('shuffle-python.json'), 'utf8')) as number[]);
  });
  it('che số điện thoại, email, dãy số dài; che thêm địa chỉ cho AI', () => {
    expect(mask('Gọi 0912 345 678 hoặc a.b@mail.vn, CCCD 123456789012')).toBe('Gọi [số điện thoại] hoặc [email], CCCD [dãy số]');
    expect(mask('+84912-345-678')).toBe('[số điện thoại]');
    const a = maskForAi('Ship về 12/3 đường Lê Lợi, phường 3, quận Gò Vấp giúp em');
    expect(a).not.toMatch(/Lê Lợi|Gò Vấp/);
    expect(a).toContain('[địa chỉ]');
    expect(maskForAi('Whey 2kg giá 1.200.000đ còn không')).toBe('Whey 2kg giá 1.200.000đ còn không');
  });
  it('mã hội thoại dài hoặc chứa số điện thoại hiện mã băm', () => {
    expect(shortId('C001')).toBe('C001');
    expect(shortId('84912345678-abc')).toMatch(/^#[0-9a-f]{6}$/);
  });
  it('điểm tổng bỏ phần chưa có và chia lại trọng số', () => {
    expect(composite(80, null).score).toBe(80);
    expect(composite(80, 60).score).toBe(68.6); // (80*30 + 60*40) / 70
    expect(composite(null, null).score).toBeNull();
    expect(composite(80, 60).missing).toEqual(['doanh_thu']);
  });
  it('giờ trực riêng của gian: gian nghỉ chủ nhật thì lượt chủ nhật không chờ', () => {
    const wh = Array.from({ length: 7 }, (_, d) => (d === 0 ? [] : [[8 * 60, 22 * 60]])) as [number, number][][];
    const at = (s: string): number => Date.parse(`${s}:00+07:00`);
    const mk = (sender: CsMsg['sender'], who: string, t: string): CsMsg => ({ conversation: 'x', shop: 'g', platform: 'facebook', sender, who, at: at(t), text: 'a' });
    // 2026-12-06 là Chủ nhật; khách nhắn 10:00, trả lời 10:40: ngày nghỉ nên không tính phút chờ nào
    const r = computeMetrics({ msgs: [mk('customer', '', '2026-12-06T10:00'), mk('staff', '7', '2026-12-06T10:40')], from: '2026-12-06', to: '2026-12-06', workHoursOf: () => wh });
    expect(r.theo_nhan_vien['7']!.phan_hoi_trung_vi_phut).toBe(0);
    expect(r.theo_nhan_vien['7']!.luot_ngoai_gio_truc).toBe(1);
  });
});

describe('ngưỡng đã duyệt', () => {
  const skill = path.join(os.homedir(), '.claude/skills/cham-diem-cs/cau-hinh-mac-dinh.json');
  it.skipIf(!existsSync(skill))('khớp cau-hinh-mac-dinh.json của skill cham-diem-cs (duyệt 01/12/2026)', () => {
    const j = JSON.parse(readFileSync(skill, 'utf8'));
    const hm = (s: string): number => Number(s.split(':')[0]) * 60 + Number(s.split(':')[1]);
    expect(CS_CONFIG).toEqual({
      shift: { startMin: hm(j.gio_truc.bat_dau), endMin: hm(j.gio_truc.ket_thuc) },
      targetMin: j.muc_tieu_phan_hoi_phut,
      ceilingMin: j.tran_phan_hoi_phut,
      weights: { revenue: j.trong_so.doanh_thu, speed: j.trong_so.toc_do, quality: j.trong_so.chat_luong },
      revenueTargetPerDay: j.muc_tieu_doanh_thu_ngay,
    });
  });
});

describe('mốc bắt đầu tính của gian và bình luận', () => {
  const T = (hhmm: string): number => Date.parse(`2026-12-04T${hhmm}:00+07:00`);
  const m = (conversation: string, sender: CsMsg['sender'], at: string, who = '', src: CsMsg['src'] = 'inbox'): CsMsg => ({ conversation, shop: 'G', platform: 'facebook', src, sender, who, at: T(at), text: 'x' });
  const data: CsMsg[] = [
    m('a', 'customer', '09:00'), m('a', 'staff', '09:20', '7'),
    m('b', 'customer', '13:00'), m('b', 'staff', '13:02', '7'),
    m('c', 'customer', '14:00', '', 'comment'),
    m('d', 'customer', '15:00'),
  ];
  const base = { msgs: data, from: '2026-12-04', to: '2026-12-04', dataEnd: T('16:00') };

  it('lượt bắt đầu trước mốc của gian không tính, từ mốc trở đi tính như thường', () => {
    const r = computeMetrics({ ...base, startOf: () => T('12:00') });
    expect(r.theo_nhan_vien['7']!.luot_tra_loi).toBe(1);
    expect(r.theo_nhan_vien['7']!.phan_hoi_tb_phut).toBe(2);
    expect(computeMetrics(base).theo_nhan_vien['7']!.luot_tra_loi).toBe(2);
  });

  it('gian chưa nhận tin trực tiếp nào (mốc vô cực) thì không có lượt nào', () => {
    const r = computeMetrics({ ...base, startOf: () => Number.POSITIVE_INFINITY });
    expect(r.turns).toHaveLength(0);
    expect(r.chua_tra_loi).toHaveLength(0);
  });

  it('bình luận chưa ai trả lời đếm riêng, không vào lượt khách nhắn và danh sách chưa trả lời', () => {
    const r = computeMetrics(base);
    expect(r.binh_luan_chua_tra_loi).toBe(1);
    expect(r.chua_tra_loi.map((u) => u.hoi_thoai)).toEqual(['d']);
    expect(r.turns).toHaveLength(3);
  });
});

describe('điểm doanh thu', () => {
  const T = (d: string, hhmm: string): number => Date.parse(`2026-12-0${d}T${hhmm}:00+07:00`);
  const msg = (c: string, sender: CsMsg['sender'], d: string, hhmm: string, who = ''): CsMsg => ({ conversation: c, shop: 'G', platform: 'facebook', sender, who, at: T(d, hhmm), text: 'x' });
  const msgs = [msg('a', 'customer', '4', '09:00'), msg('a', 'staff', '4', '09:02', '1'), msg('b', 'customer', '4', '10:00'), msg('b', 'staff', '4', '10:02', '2'), msg('c', 'customer', '4', '11:00'), msg('c', 'staff', '4', '11:01', '3')];
  const base = { msgs, from: '2026-12-04', to: '2026-12-05', dataEnd: T('5', '12:00') };

  it('100 × doanh thu của người / người bán nhiều nhất; người không có đơn 0 điểm; cộng theo ngày duyệt', () => {
    const r = computeMetrics({
      ...base,
      orders: [
        { who: '1', at: T('4', '14:00'), amount: 2_000_000 }, { who: '1', at: T('5', '09:00'), amount: 1_000_000 },
        { who: '2', at: T('4', '15:00'), amount: 1_500_000 },
        { who: '1', at: T('6', '09:00'), amount: 9_000_000 }, // ngoài kỳ
      ],
    });
    const s = r.theo_nhan_vien;
    expect([s['1']!.doanh_thu_vnd, s['1']!.so_don, s['1']!.diem_doanh_thu]).toEqual([3_000_000, 2, 100]);
    expect([s['2']!.doanh_thu_vnd, s['2']!.diem_doanh_thu]).toEqual([1_500_000, 50]);
    expect([s['3']!.so_don, s['3']!.diem_doanh_thu]).toEqual([0, 0]);
    expect(s['3']!.chua_cham).not.toContain('doanh_thu');
    expect(r.theo_ngay.filter((d) => d.nhan_vien === '1').map((d) => [d.ngay, d.doanh_thu_vnd, d.so_don])).toEqual([['2026-12-04', 2_000_000, 1], ['2026-12-05', 1_000_000, 1]]);
  });

  it('kỳ không có đơn nào thì để trống và không tính trọng số; điểm tổng bằng khi chưa có phần doanh thu', () => {
    const r = computeMetrics({ ...base, quality: { '1': 80 } });
    expect(r.theo_nhan_vien['1']!.diem_doanh_thu).toBeNull();
    expect(r.theo_nhan_vien['1']!.chua_cham).toContain('doanh_thu');
    expect(r.theo_nhan_vien['1']!.diem_tong).toBe(composite(100, 80).score);
  });

  it('có điểm doanh thu thì vào điểm tổng theo trọng số 30/30/40', () => {
    expect(composite(100, 50, CS_CONFIG, 100).score).toBe(round1((100 * 30 + 50 * 40 + 100 * 30) / 100));
  });
});
