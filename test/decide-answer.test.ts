// Quyết định câu trả lời của bot (câu mẫu, AI, lưới chặn, chuyển nhân viên) ở mức hàm thuần, không qua kênh nào.
// Hộp thư, bot tạo đơn và màn Thử bot đều đi qua hàm này.
import { describe, expect, it, vi } from 'vitest';
import type { KbItem } from '../src/shared/types.js';
import { decideAnswer, type DecideInput } from '../src/worker/pipeline.js';
import { extractPrices, findBanned } from '../src/worker/guardrails.js';
import { NOW, aiRunner, cust, loadSeedKb, stubPriceSource, type AiPreset } from './helpers/fakes.js';

function decide(text: string, over: Partial<DecideInput> & { ai?: AiPreset } = {}) {
  const { ai, ...rest } = over;
  return decideAnswer({
    kb: loadSeedKb(),
    context: [cust('m-1', text)],
    customerText: text,
    pageName: 'Gymplaza',
    platform: 'facebook',
    source: 'inbox',
    now: NOW,
    isFirstBotMessage: true,
    priceSource: stubPriceSource,
    recentOrders: [],
    budgetExceeded: false,
    runAi: aiRunner(ai ?? 'none'),
    ...rest,
  });
}

describe('câu mẫu', () => {
  it('khớp câu mẫu thì trả luôn, không gọi AI, gắn lời giới thiệu ở tin bot đầu tiên', async () => {
    const d = await decide('shop mấy giờ mở cửa vậy');
    expect(d).toMatchObject({ route: 'template', ai: null });
    // Lời mở đầu đứng riêng một đoạn, sau một dòng trống mới tới câu trả lời
    expect(d.replyText).toMatch(/^Em là nhân viên tư vấn tự động của .+\. Cần gặp nhân viên, anh\/chị cứ nhắn "gặp nhân viên" ạ\.\n\n\S/);
  });
  it('tin bot thứ hai không giới thiệu lại', async () => {
    const d = await decide('shop mấy giờ mở cửa vậy', { isFirstBotMessage: false });
    expect(d.route).toBe('template');
    expect(d.replyText).not.toContain('tư vấn tự động');
  });

  const tpl = (body: string): KbItem[] => [{ id: 1, bot_id: 1, section: 'template', title: 'giá creatine', body, keywords: ['giá', 'creatine'], status: 'active' }];
  it('câu mẫu có giá: không dùng, chuyển nhân viên "câu mẫu có giá, cần kiểm"', async () => {
    const d = await decide('giá creatine', { kb: tpl('Creatine giá 450.000đ ạ') });
    expect(d).toMatchObject({ route: 'handoff', replyText: null, handoffReason: 'câu mẫu có giá, cần kiểm' });
  });
  it('câu mẫu có cụm cấm: không dùng', async () => {
    const d = await decide('giá creatine', { kb: tpl('Creatine giúp điều trị mệt mỏi') });
    expect(d).toMatchObject({ route: 'handoff', replyText: null });
    expect(d.handoffReason).toContain('câu mẫu có cụm cấm');
  });
  it('câu mẫu sạch vẫn dùng', async () => {
    expect(await decide('giá creatine', { kb: tpl('Dạ để em báo giá chi tiết ạ') })).toMatchObject({ route: 'template' });
  });
  it('mọi câu mẫu trong sổ tay mẫu đều sạch', () => {
    for (const it of loadSeedKb().filter((i) => i.section === 'template')) {
      expect(extractPrices(it.body), it.title).toEqual([]);
      expect(findBanned(it.body), it.title).toEqual([]);
    }
  });
});

describe('AI và lưới chặn', () => {
  it('giá AI nói đúng với công cụ tra giá thì trả lời, có lời giới thiệu', async () => {
    const d = await decide('whey gold standard 5 lbs giá bao nhiêu', { ai: 'price_ok' });
    expect(d).toMatchObject({ route: 'ai', guard: { ok: true }, confidence: 'high' });
    expect(d.replyText).toContain('1.650.000đ');
    expect(d.replyText).toContain('tư vấn tự động');
    expect(d.toolsUsed).toEqual([expect.objectContaining({ name: 'tra_gia_ton_kho' })]);
  });
  it('giá AI nói sai bị chặn, không có câu trả lời', async () => {
    const d = await decide('whey gold standard 5 lbs giá bao nhiêu', { ai: 'price_wrong' });
    expect(d).toMatchObject({ route: 'blocked', replyText: null, guard: { ok: false } });
    expect(d.handoffReason).toContain('lưới chặn');
  });
  it('câu cấm bị chặn', async () => {
    expect((await decide('sản phẩm này tốt cho lưng không', { ai: 'banned' })).route).toBe('blocked');
  });
  it('AI đề nghị nhân viên thì chuyển', async () => {
    expect(await decide('em đang mang thai dùng được không', { ai: 'handoff' })).toMatchObject({ route: 'handoff', replyText: null, handoffNote: 'Bot AI đề nghị nhân viên xử lý' });
  });
  it('AI lỗi hết thì chuyển nhân viên; ghi chú không chứa lỗi thô, lý do chi tiết ở handoffReason', async () => {
    const d = await decide('whey giá bao nhiêu', { ai: 'fail' });
    expect(d).toMatchObject({ route: 'handoff', replyText: null, handoffNote: 'AI tạm thời lỗi' });
    expect(d.handoffReason).toContain('AI lỗi');
  });
  it('hết hạn mức AI thì không gọi AI', async () => {
    const runAi = vi.fn(aiRunner('price_ok'));
    const d = await decide('whey giá bao nhiêu', { budgetExceeded: true, runAi });
    expect(d).toMatchObject({ route: 'handoff', handoffReason: 'hết hạn mức AI' });
    expect(runAi).not.toHaveBeenCalled();
  });
  it('tin chỉ có icon thì chuyển nhân viên, không gọi AI', async () => {
    const runAi = vi.fn(aiRunner('price_ok'));
    expect(await decide('👍', { runAi })).toMatchObject({ route: 'handoff', replyText: null });
    expect(runAi).not.toHaveBeenCalled();
  });
  it('bình luận công khai không có lời giới thiệu', async () => {
    const d = await decide('whey gold standard 5 lbs giá bao nhiêu', { ai: 'price_ok', source: 'comment' });
    expect(d.route).toBe('ai');
    expect(d.replyText).not.toContain('tư vấn tự động');
  });
});
