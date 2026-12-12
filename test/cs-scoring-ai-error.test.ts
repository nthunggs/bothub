// Lý do lỗi AI của mẫu chấm: nhận ra lỗi cổng AI, cắt 200 ký tự, không lộ nội dung ngoài câu lỗi của cổng.
import { describe, expect, it } from 'vitest';
import { describeFailure, summarizeFailures, failText } from '../src/server/cs-scoring/ai-error.js';
import { costVnd } from '../src/lib/ai-providers/router.js';
import { AllProvidersFailed, AiSchemaInvalid } from '../src/lib/ai-providers/types.js';

const gw = (...errors: string[]) => new AllProvidersFailed(errors.map((error) => ({ providerId: 1, name: '9router', error })));

describe('describeFailure', () => {
  it('nhận ra hết lượt, hết tiền, không thấy model, cổng sập', () => {
    expect(describeFailure(gw('Error: 429 usage limit')).reason).toBe('cổng AI hết lượt (429)');
    expect(describeFailure(gw('Error: 402 no credit')).code).toBe('het_tien');
    expect(describeFailure(gw('Error: 404 model not found')).code).toBe('khong_thay_model');
    expect(describeFailure(gw('Error: fetch failed')).code).toBe('cong_loi');
    expect(describeFailure(new AiSchemaInvalid()).code).toBe('sai_mau');
    expect(describeFailure(new Error('lạ')).code).toBe('khac');
  });
  it('ghi tên nhà cung cấp, cắt 200 ký tự', () => {
    const f = describeFailure(gw(`Error: 429 ${'x'.repeat(500)}`));
    expect(f.detail.startsWith('9router: Error: 429')).toBe(true);
    expect(f.detail.length).toBe(200);
  });
  it('gom theo lý do, nhiều nhất trước, và nói rõ lỗi do cổng AI', () => {
    const s = summarizeFailures([describeFailure(gw('429')), describeFailure(gw('500 oops')), describeFailure(gw('429'))])!;
    expect(s.total).toBe(3);
    expect(s.reasons[0]).toMatchObject({ code: 'het_luot', n: 2 });
    expect(failText(s)).toBe('AI lỗi: cổng AI hết lượt (429); cổng AI lỗi hoặc không phản hồi');
    expect(summarizeFailures([])).toBeNull();
  });
});

describe('giá theo model chạy nền', () => {
  it('tên có tiền tố của cổng tính theo giá model gốc; tên lạ tính giá mặc định', () => {
    const u = { input: 1_000_000, output: 0, cacheRead: 0 };
    expect(costVnd('cc/claude-haiku-5-5', u)).toBe(costVnd('claude-haiku-5-5', u));
    expect(costVnd('cc/claude-haiku-5-5', u)).toBeLessThan(costVnd('SmartCombo', u));
  });
});
