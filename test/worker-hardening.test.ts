import { describe, expect, it } from 'vitest';
import { checkReply, extractPrices, findBanned } from '../src/worker/guardrails.js';
import { checkPlatformRules, type PlatformInput } from '../src/worker/platform-rules.js';
import { generateWithFallback, type ProviderRow } from '../src/lib/ai-providers/router.js';
import { attachUsage, type AiProvider } from '../src/lib/ai-providers/types.js';
import { retryDelaySec } from '../src/worker/repo.js';
import { learningDue } from '../src/worker/index.js';
import { NOW } from './helpers/fakes.js';

describe('extractPrices: các kiểu viết giá', () => {
  it.each([
    ['2.390k', [2390000]],
    ['giá 1.290k nhé', [1290000]],
    ['450 nghìn', [450000]],
    ['450 ngàn', [450000]],
    ['450ng', [450000]],
    ['giá 2390000', [2390000]],
    ['2 390 000đ', [2390000]],
    ['2 390 000', [2390000]],
    ['2tr390', [2390000]],
    ['2tr5', [2500000]],
    ['1tr2', [1200000]],
    ['2 triệu', [2000000]],
    ['1.650.000 đ', [1650000]],
    ['450k', [450000]],
  ])('%s', (text, want) => {
    expect(extractPrices(text)).toEqual(want);
  });
  it.each(['gọi 0901234567', 'zalo 0901.234.567', 'sdt 0901 234 567', 'liên hệ +84901234567', 'gọi 84901234567', 'tel 028 3822 1234', 'còn 5 hộp, 2 vị'])(
    'số điện thoại hoặc số nhỏ không phải giá: %s',
    (text) => expect(extractPrices(text)).toEqual([]),
  );
  it('giá cạnh số điện thoại vẫn đọc được', () => {
    expect(extractPrices('giá 450k, gọi 0901234567 nhé')).toEqual([450000]);
    expect(extractPrices('0901234567 giá 450000')).toEqual([450000]);
  });
  it('giá dạng lạ mà không khai trong gia_nhac_toi thì bị chặn', () => {
    const r = checkReply({ tra_loi: 'Dạ còn 2tr390 ạ', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '' }, { toolPrices: [], bannedPhrases: [] });
    expect(r.ok).toBe(false);
  });
});

describe('cụm cấm cứng mở rộng', () => {
  it.each([
    'Sản phẩm điều trị đau lưng', 'đặc trị mất ngủ', 'giúp phòng bệnh', 'ngăn ngừa bệnh tim', 'uống thuốc này', 'hỗ trợ tiểu đường', 'tránh ung thư',
    'ổn định huyết áp', 'ưu đãi cho đại lý', 'em có giá buôn', 'giá sỉ tốt', 'chiết khấu cao', 'KHỎI BỆNH nhanh',
  ])('chặn: %s', (t) => expect(findBanned(t).length).toBeGreaterThan(0));
  it('cụm nhiều chữ bắt được cả khi gõ không dấu', () => {
    expect(findBanned('em co gia dai ly nhe').length).toBeGreaterThan(0);
    expect(findBanned('dieu tri mat ngu').length).toBeGreaterThan(0);
  });
  it('không dính từ tương tự', () => {
    expect(findBanned('Dạ chưa có hàng ạ')).toEqual([]);
    expect(findBanned('thuốc')).not.toEqual([]);
    expect(findBanned('nhà thuốc lớn nhất')).not.toEqual([]); // "thuốc" là từ riêng, vẫn chặn
    expect(findBanned('thước đo size')).toEqual([]);
    expect(findBanned('đang trị giá 450k')).toEqual([]);
  });
});

describe('luật nền tảng: chặn khi không rõ', () => {
  const input = (over: Partial<PlatformInput>): PlatformInput => ({
    platform: 'facebook', source: 'inbox', lastCustomerAt: NOW, now: NOW, botMessagesInConv: 0, privateReplyAlreadySent: false, ...over,
  });
  it('Zalo cá nhân chặn cả nháp', () => {
    for (const source of ['inbox', 'comment', 'private_reply'] as const) {
      expect(checkPlatformRules(input({ platform: 'zalo_personal', source }))).toEqual({ allowed: false, hardBlock: true, note: 'Zalo cá nhân không hỗ trợ' });
    }
  });
  it('nền tảng other: không tự gửi nhưng vẫn nháp', () => {
    for (const source of ['inbox', 'comment'] as const) {
      expect(checkPlatformRules(input({ platform: 'other', source }))).toMatchObject({ allowed: false, hardBlock: false });
    }
  });
});

describe('thử lại và học hằng tuần', () => {
  it('giãn 10 giây, 1 phút, 5 phút', () => {
    expect([1, 2, 3].map(retryDelaySec)).toEqual([10, 60, 300]);
  });
  it('học chỉ chạy thứ Hai từ 06:00 giờ Việt Nam, mỗi tuần một lần', () => {
    expect(learningDue(new Date('2026-11-22T10:00:00Z'), '')).toBeNull(); // Chủ nhật 17:00 VN
    expect(learningDue(new Date('2026-11-22T20:00:00Z'), '')).toBeNull(); // thứ Hai 03:00 VN, chưa đến 06:00
    expect(learningDue(new Date('2026-11-22T23:30:00Z'), '')).toBe('2026-11-23'); // thứ Hai 06:30 VN
    expect(learningDue(new Date('2026-11-23T05:00:00Z'), '2026-11-23')).toBeNull(); // đã chạy tuần này
    expect(learningDue(new Date('2026-11-30T00:00:00Z'), '2026-11-23')).toBe('2026-11-30'); // tuần sau
  });
});

describe('router ghi chi phí lần thử hỏng', () => {
  const row = (id: number): ProviderRow => ({ id, name: `AI ${id}`, kind: 'anthropic', base_url: null, model: 'claude-haiku-5-5', api_key_enc: null, position: id, enabled: true, monthly_budget_vnd: null });
  const input = { system: 's', messages: [{ role: 'user' as const, content: 'q' }], tools: [], toolHandler: async () => null, maxToolRounds: 3 };
  const bad: AiProvider = { kind: 'anthropic', model: 'm', generate: async () => { throw attachUsage(new Error('sai mẫu'), { input: 1000, output: 100, cacheRead: 0 }, 'claude-haiku-5-5'); } };
  const plainFail: AiProvider = { kind: 'anthropic', model: 'm', generate: async () => { throw new Error('429'); } };
  const ok: AiProvider = { kind: 'anthropic', model: 'm', generate: async () => ({ reply: {} as never, usage: { input: 1, output: 1, cacheRead: 0 }, raw: {}, model: 'claude-haiku-5-5' }) };
  it('gọi onAttemptCost khi lần hỏng đã tốn token, không gọi khi lỗi trước khi tốn', async () => {
    const seen: { providerId: number; costVnd: number }[] = [];
    await generateWithFallback(input, {
      providers: [{ row: row(1), impl: bad }, { row: row(2), impl: plainFail }, { row: row(3), impl: ok }],
      onAttemptCost: (c) => void seen.push({ providerId: c.providerId, costVnd: c.costVnd }),
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.providerId).toBe(1);
    expect(seen[0]!.costVnd).toBeGreaterThan(0);
  });
});
