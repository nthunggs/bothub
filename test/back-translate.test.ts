// Bot tự gửi câu bằng ngôn ngữ khác tiếng Việt và tiếng Anh: dịch ngược sang tiếng Việt rồi kiểm cụm cấm trên bản dịch.
// Sạch thì đi tiếp như câu tiếng Việt; có cụm cấm hoặc dịch ngược lỗi thì giữ nháp kèm lý do; tiếng Việt, tiếng Anh, công tắc tắt không gọi dịch ngược.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { decideOrderAnswer } from '../src/inbox/order-bot/decide.js';
import { backTranslateReply, checkForeignReply, type BackTranslateFn } from '../src/lib/translate/back-translate.js';
import type { RouterResult } from '../src/lib/ai-providers/router.js';
import type { AiReply, KbItem } from '../src/shared/types.js';
import { decideAnswer, type AiRunner } from '../src/worker/pipeline.js';
import { loadSeedKb, routerResult } from './helpers/fakes.js';
import { fakeCatalog, MemStore } from './helpers/order-bot-fakes.js';

const tr = (lang: string, translation: string, costVnd = 1.5): RouterResult<unknown> => ({
  reply: { lang, translation }, usage: { input: 50, output: 20, cacheRead: 0 }, raw: {}, model: 'm', provider: { id: 1, name: 'AI dịch', kind: 'anthropic', model: 'm' }, costVnd, attempts: [],
});
const fakeAi = (lang: string, translation: string, costVnd?: number) => vi.fn(async () => tr(lang, translation, costVnd)) as never;

describe('backTranslateReply', () => {
  it('một lượt gọi bộ dịch chung, trả bản tiếng Việt và tiền của lượt', async () => {
    const ai = fakeAi('zh', 'Còn hàng ạ.', 2.5);
    expect(await backTranslateReply('有货。', { ai })).toEqual({ vi: 'Còn hàng ạ.', failure: null, costVnd: 2.5 });
    expect(vi.mocked(ai)).toHaveBeenCalledOnce();
  });
  it('AI báo câu là tiếng Việt: kiểm thẳng câu gốc; không nhận ra ngôn ngữ và không có bản dịch: lỗi', async () => {
    expect((await backTranslateReply('Con co hang a', { ai: fakeAi('vi', '') })).vi).toBe('Con co hang a');
    const none = await backTranslateReply('??', { ai: fakeAi('und', '') });
    expect(none.vi).toBeNull();
    expect(none.failure).toMatch(/rỗng/);
  });
  it('AI lỗi hoặc quá giờ: không ném lỗi, trả lý do', async () => {
    const boom = await backTranslateReply('有货', { ai: vi.fn(async () => { throw new Error('mạng đứt'); }) as never });
    expect(boom).toMatchObject({ vi: null, failure: expect.stringContaining('mạng đứt') });
    const slow = await backTranslateReply('有货', { ai: vi.fn(() => new Promise(() => undefined)) as never, timeoutMs: 20 });
    expect(slow).toMatchObject({ vi: null, failure: expect.stringContaining('quá giờ') });
  });
});

describe('checkForeignReply', () => {
  const bt = (viText: string | null): BackTranslateFn => async () => ({ vi: viText, failure: viText === null ? 'lỗi' : null, costVnd: 1 });
  it('bản dịch sạch: không có việc cần kiểm', async () => {
    expect(await checkForeignReply('有货', [], bt('Còn hàng ạ.'))).toMatchObject({ vi: 'Còn hàng ạ.', notes: [] });
  });
  it('bản dịch có cụm cấm cứng hoặc cụm cấm của sổ tay: giữ nháp kèm lý do nói rõ cụm nào', async () => {
    const r = await checkForeignReply('这个产品可以治疗糖尿病', [], bt('Sản phẩm này chữa bệnh tiểu đường.'));
    expect(r.notes).toEqual([expect.stringMatching(/bản dịch ngược.*cụm cấm.*"chữa"/)]);
    expect((await checkForeignReply('x', ['kem trắng da'], bt('Có kem trắng da ạ'))).notes[0]).toContain('"kem trắng da"');
  });
  it('câu pha tiếng Anh có cụm cấm: bắt trên câu gốc dù bản dịch sạch', async () => {
    expect((await checkForeignReply('我们有 wholesale price', [], bt('Chúng tôi có giá tốt'))).notes).toHaveLength(1);
  });
  it('dịch ngược lỗi: giữ nháp, lý do bằng lời thường', async () => {
    const r = await checkForeignReply('有货', [], bt(null));
    expect(r.vi).toBeNull();
    expect(r.notes).toEqual([expect.stringMatching(/chưa dịch ngược được.*nhân viên xem nháp/)]);
  });
});

const kb: KbItem[] = [];
const base = { kb, pageName: 'Gian thử', platform: 'facebook' as const, source: 'inbox' as const, now: new Date('2026-12-11T10:00:00Z'), isFirstBotMessage: false, priceSource: null, recentOrders: [], budgetExceeded: false };
const ctx = (text: string) => [{ id: '1', from: 'customer' as const, text, at: '' }];
const aiReply = (tra_loi: string, gia: number[] = []): AiRunner => vi.fn(async () => routerResult({ tra_loi, gia_nhac_toi: gia.map((g) => ({ san_pham: 'x', gia_vnd: g })), do_chac: 'cao', can_nhan_vien: false, ly_do: '' } as AiReply)) as unknown as AiRunner;
const btOf = (viText: string | null, costVnd = 2) => vi.fn<BackTranslateFn>(async () => ({ vi: viText, failure: viText === null ? 'quá giờ' : null, costVnd }));

describe('bot tư vấn: câu trả lời tiếng Trung, Hàn, Thái', () => {
  const run = (q: string, a: string, bt: BackTranslateFn, over: Partial<Parameters<typeof decideAnswer>[0]> = {}) =>
    decideAnswer({ ...base, context: ctx(q), customerText: q, runAi: aiReply(a), replyInCustomerLanguage: true, backTranslate: bt, ...over });
  it.each([
    ['这个有货吗', '有货，欢迎下单。', 'Còn hàng, mời anh đặt ạ.'],
    ['이거 재고 있어요?', '네, 재고 있습니다.', 'Vâng, còn hàng ạ.'],
    ['สินค้ามีไหม', 'มีสินค้าค่ะ', 'Dạ còn hàng ạ.'],
  ])('sạch (%s): tự gửi được (route ai, không ghi chú), lưu bản dịch ngược, ghi tiền', async (q, a, vi_) => {
    const bt = btOf(vi_);
    const d = await run(q, a, bt);
    expect(d).toMatchObject({ route: 'ai', draftVi: vi_, backTranslateCostVnd: 2 });
    expect(d.languageNotes).toBeUndefined();
    expect(bt).toHaveBeenCalledWith(a);
  });
  it('bản dịch ngược có cụm cấm: giữ nháp kèm lý do', async () => {
    const d = await run('这个能治糖尿病吗', '可以治疗糖尿病。', btOf('Có thể chữa bệnh tiểu đường.'));
    expect(d.route).toBe('ai');
    expect(d.languageNotes).toEqual([expect.stringMatching(/cụm cấm.*"chữa"/)]);
    expect(d.draftVi).toBe('Có thể chữa bệnh tiểu đường.');
  });
  it('dịch ngược lỗi: giữ nháp, không có bản dịch lưu', async () => {
    const d = await run('这个有货吗', '有货。', btOf(null));
    expect(d.languageNotes).toEqual([expect.stringMatching(/chưa dịch ngược được/)]);
    expect(d.draftVi).toBeNull();
  });
  it('giá viết kiểu chữ nước ngoài lộ ra ở bản dịch: chặn như giá sai', async () => {
    const d = await run('多少钱', '有货，价格是165万越南盾', btOf('Giá là 1.650.000 đồng.'));
    expect(d.route).toBe('blocked');
    expect(d.handoffReason).toMatch(/1650000/);
  });
  it('lần đầu của hội thoại: bản dịch lưu có lời tự giới thiệu bản tiếng Việt', async () => {
    const d = await run('这个有货吗', '有货。', btOf('Còn hàng ạ.'), { isFirstBotMessage: true });
    expect(d.draftVi).toMatch(/^Em là nhân viên tư vấn tự động của Gian thử[\s\S]*\n\nCòn hàng ạ\.$/);
  });
  it('tiếng Việt, tiếng Anh: không gọi dịch ngược; công tắc tắt: không gọi, không đổi gì', async () => {
    const bt = btOf('x');
    expect((await run('phí ship', 'Dạ ship toàn quốc ạ', bt)).draftVi).toBeUndefined();
    expect((await run('Do you ship?', 'Yes, we ship nationwide.', bt)).draftVi).toBeUndefined();
    const off = await run('这个有货吗', '有货。', bt, { replyInCustomerLanguage: false });
    expect(off).toMatchObject({ route: 'ai' });
    expect(off.languageNotes).toBeUndefined();
    expect(off.draftVi).toBeUndefined();
    expect(bt).not.toHaveBeenCalled();
  });
  it('AI xin chuyển nhân viên: không tốn lượt dịch ngược', async () => {
    const bt = btOf('x');
    const d = await run('这个有货吗', '有货。', bt, { runAi: vi.fn(async () => routerResult({ tra_loi: '稍等', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: true, ly_do: 'hỏi sức khỏe' })) as unknown as AiRunner });
    expect(d.route).toBe('handoff');
    expect(bt).not.toHaveBeenCalled();
  });
});

describe('bot tạo đơn: câu trả lời bằng ngôn ngữ khác', () => {
  const run = (q: string, a: string, bt: BackTranslateFn, gia: number[] = [], on = true) => decideOrderAnswer({
    kb: loadSeedKb(), context: ctx(q), customerText: q, pageName: 'Gymplaza.vn', platform: 'facebook', source: 'inbox', now: new Date('2026-12-11T10:00:00Z'), isFirstBotMessage: false,
    budgetExceeded: false, replyInCustomerLanguage: on, backTranslate: bt,
    runAi: async (i) => {
      await i.toolHandler('tim_san_pham', { q: 'whey' });
      return routerResult({ tra_loi: a, gia_nhac_toi: gia.map((g) => ({ san_pham: 'x', gia_vnd: g })), do_chac: 'cao', can_nhan_vien: false, ly_do: '' } as AiReply);
    },
    tools: { convId: 50, pageId: 1, catalog: fakeCatalog(), sapo: null, store: new MemStore() },
  });
  it('sạch: không ghi chú ngôn ngữ, lưu bản dịch ngược và tiền', async () => {
    const bt = btOf('Còn hàng ạ.');
    const d = await run('이거 재고 있어요?', '네, 재고 있습니다.', bt);
    expect(d).toMatchObject({ route: 'ai', checkNotes: [], draftVi: 'Còn hàng ạ.', backTranslateCostVnd: 2 });
  });
  it('bản dịch ngược có cụm cấm hoặc dịch ngược lỗi: thành việc nhân viên cần kiểm, vẫn giữ nháp', async () => {
    const bad = await run('这个有货吗', '我们有批发价。', btOf('Có giá sỉ cho đại lý.'));
    expect(bad.route).toBe('ai');
    expect(bad.checkNotes).toEqual([expect.stringMatching(/cụm cấm.*"giá sỉ"/)]);
    const fail = await run('这个有货吗', '有货。', btOf(null));
    expect(fail.checkNotes).toEqual([expect.stringMatching(/chưa dịch ngược được/)]);
  });
  it('tiếng Việt, tiếng Anh, công tắc tắt: không gọi dịch ngược', async () => {
    const bt = btOf('x');
    await run('còn hàng không', 'Dạ còn hàng ạ.', bt);
    await run('in stock?', 'Yes, it is in stock.', bt);
    await run('这个有货吗', '有货。', bt, [], false);
    expect(bt).not.toHaveBeenCalled();
  });
});
