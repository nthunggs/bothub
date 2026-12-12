// Bot trả lời theo ngôn ngữ của khách (Cài đặt › Translator, mặc định tắt): tắt thì lời nhắc giống hệt cũ; bật thì luật mới ở cả hai bot;
// lưới chặn kiểm câu tiếng Anh (giá, cụm cấm), ngôn ngữ khác thì giữ nháp; câu mẫu và lời tự giới thiệu cho khách nước ngoài.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { processInboxEvent, type InboxDeps } from '../src/inbox/responder.js';
import { CUSTOMER_LANGUAGE_RULE, customerWritesForeign, disclosureEn, replyLangOf } from '../src/lib/translate/bot-language.js';
import type { BackTranslateFn } from '../src/lib/translate/back-translate.js';
import { translatorSchema, DEFAULT_TRANSLATOR } from '../src/lib/translate/translator.js';
import { orderRulesFor, ORDER_RULES, FACTS_RULE } from '../src/inbox/order-bot/decide.js';
import { checkReply, extractPrices, findBanned } from '../src/worker/guardrails.js';
import { buildSystemPrompt, rulesFor } from '../src/worker/prompt.js';
import { decideAnswer, type AiRunner } from '../src/worker/pipeline.js';
import type { InboundMessage } from '../src/inbox/types.js';
import type { ConversationRow, InboxRepo } from '../src/inbox/repo.js';
import type { PageRow } from '../src/worker/repo.js';
import type { KbItem } from '../src/shared/types.js';
import { makeFakes, PAGES, routerResult } from './helpers/fakes.js';

describe('lời nhắc', () => {
  it('công tắc tắt: lời nhắc của hai bot giống hệt lời nhắc gốc, câu mở đầu vẫn "bằng tiếng Việt"', () => {
    expect(buildSystemPrompt([], rulesFor(false))).toBe(buildSystemPrompt([]));
    expect(buildSystemPrompt([])).toMatch(/^Bạn là trợ lý chăm sóc khách hàng của cửa hàng, trả lời tin nhắn và bình luận của khách bằng tiếng Việt\.\n/);
    expect(orderRulesFor(false)).toBe(ORDER_RULES);
    expect(orderRulesFor(true === false)).toBe(ORDER_RULES);
    expect(ORDER_RULES.startsWith('Bạn là trợ lý bán hàng của cửa hàng: tư vấn sản phẩm, trả lời giá, tồn kho, chính sách và giúp khách lên đơn, bằng tiếng Việt.\n')).toBe(true);
    expect(orderRulesFor(false)).not.toContain(CUSTOMER_LANGUAGE_RULE);
  });
  it('công tắc bật: cả hai bot có luật ngôn ngữ mới, không còn ép "bằng tiếng Việt" ở câu mở đầu', () => {
    const consult = rulesFor(true);
    expect(consult).toContain(CUSTOMER_LANGUAGE_RULE);
    expect(consult.split('\n')[0]).toBe('Bạn là trợ lý chăm sóc khách hàng của cửa hàng, trả lời tin nhắn và bình luận của khách.');
    expect(consult).toMatch(/\n12\. Ngôn ngữ trả lời: trả lời bằng đúng ngôn ngữ khách đang viết/);
    const order = orderRulesFor(false, true);
    expect(order).toContain(CUSTOMER_LANGUAGE_RULE);
    expect(order.split('\n')[0]).toBe('Bạn là trợ lý bán hàng của cửa hàng: tư vấn sản phẩm, trả lời giá, tồn kho, chính sách và giúp khách lên đơn.');
    expect(order).toMatch(/\n20\. Ngôn ngữ trả lời/);
    expect(orderRulesFor(true, true)).toMatch(new RegExp(`${FACTS_RULE.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*\\n21\\. Ngôn ngữ trả lời`));
    expect(CUSTOMER_LANGUAGE_RULE).toMatch(/tiếng Việt \(có dấu hay không dấu\) thì trả lời tiếng Việt; không chắc thì tiếng Việt/);
    expect(CUSTOMER_LANGUAGE_RULE).toMatch(/đồng \(VND\)/);
  });
  it('cài đặt: công tắc bot mặc định tắt, độc lập với công tắc tổng', () => {
    expect(DEFAULT_TRANSLATOR).toMatchObject({ enabled: false, bot_reply_in_customer_language: false });
    expect(translatorSchema.parse({})).toMatchObject({ enabled: false, model_mode: 'fast', bot_reply_in_customer_language: false });
    expect(translatorSchema.parse({ bot_reply_in_customer_language: true })).toMatchObject({ enabled: false, bot_reply_in_customer_language: true });
  });
});

describe('lưới chặn với câu trả lời tiếng Anh', () => {
  const reply = (text: string, prices: number[]) => ({ tra_loi: text, gia_nhac_toi: prices.map((p) => ({ san_pham: 'Whey', gia_vnd: p })), do_chac: 'cao' as const, can_nhan_vien: false, ly_do: '' });
  it('nhận số tiền viết kiểu "1,250,000 VND", "VND 1.250.000", "1.25 million"', () => {
    expect(extractPrices('The price is 1,250,000 VND.')).toEqual([1250000]);
    expect(extractPrices('Price: VND 1.250.000 per box')).toEqual([1250000]);
    expect(extractPrices('About 1.25 million VND')).toEqual([1250000]);
    expect(extractPrices('450 thousand')).toEqual([450000]);
  });
  it('giá đúng thì qua, giá sai hoặc không có trong công cụ thì chặn', () => {
    expect(checkReply(reply('The price is 1,250,000 VND, in stock.', [1250000]), { toolPrices: [1250000], bannedPhrases: [], lang: 'en' }).ok).toBe(true);
    const bad = checkReply(reply('The price is 1,200,000 VND, in stock.', [1200000]), { toolPrices: [1250000], bannedPhrases: [], lang: 'en' });
    expect(bad.ok).toBe(false);
    expect(bad.reasons.join(' ')).toMatch(/1200000/);
  });
  it('cụm cấm tiếng Anh bị chặn khi bật; câu khuyến cáo "not a medicine" được bỏ ra; tiếng Việt vẫn như cũ', () => {
    expect(findBanned('This product cures diabetes', [], 'en').length).toBeGreaterThan(0);
    expect(findBanned('We offer the wholesale price for agents', [], 'en')).toContain('wholesale price');
    expect(findBanned('This product is not a medicine and cannot replace medicine.', [], 'en')).toEqual([]);
    // tắt (mặc định 'vi'): không dùng bộ cụm tiếng Anh, giữ hành vi cũ
    expect(findBanned('This product cures diabetes')).toEqual([]);
    expect(findBanned('Sản phẩm giúp chữa đau lưng')).toContain('chữa');
  });
  it('nhận ngôn ngữ của câu trả lời: Việt, Anh, ngôn ngữ khác', () => {
    expect(replyLangOf('Dạ Whey Gold giá 1.650.000đ, còn hàng ạ.')).toBe('vi');
    expect(replyLangOf('Hello! Yes, this product is in stock and the price is 1,650,000 VND.')).toBe('en');
    expect(replyLangOf('有货，价格是1,650,000越南盾')).toBe('other');
    expect(replyLangOf('Bonjour, le produit est disponible')).toBe('other');
    // chữ Hán dính số, không dấu cách: vẫn là ngôn ngữ khác, không lọt thành tiếng Việt
    expect(replyLangOf('价格是165万越南盾')).toBe('other');
    expect(replyLangOf('Dạ giá 1.650.000đ ạ, còn hàng')).toBe('vi');
  });
  it('đoán khách viết tiếng nước ngoài theo tin chữ gần nhất', () => {
    expect(customerWritesForeign(['Hello', 'Cho mình hỏi giá'])).toBe(false);
    expect(customerWritesForeign(['Cho mình hỏi giá', 'Hello, is it in stock?'])).toBe(true);
    expect(customerWritesForeign(['Hello, is it in stock?', '👍'])).toBe(true);
    expect(customerWritesForeign([])).toBe(false);
  });
});

describe('decideAnswer khi bật', () => {
  const kb: KbItem[] = [{ id: 1, bot_id: 1, section: 'template', title: 'Giá ship', body: 'Dạ shop ship toàn quốc ạ', keywords: ['ship', 'shipping', 'phí ship'], status: 'active' } as KbItem];
  const base = {
    kb, pageName: 'Gian thử', platform: 'facebook' as const, source: 'inbox' as const, now: new Date('2026-12-11T10:00:00Z'), isFirstBotMessage: true,
    priceSource: null, recentOrders: [], budgetExceeded: false,
  };
  const ctx = (text: string) => [{ id: '1', from: 'customer' as const, text, at: '' }];
  const run = (text: string, ai: AiRunner, on = true) => decideAnswer({ ...base, context: ctx(text), customerText: text, runAi: ai, replyInCustomerLanguage: on });
  const aiReply = (tra_loi: string): AiRunner => vi.fn(async () => routerResult({ tra_loi, gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '' })) as unknown as AiRunner;

  it('khách tiếng Anh, câu trả lời tiếng Anh: gửi được, lời tự giới thiệu bản tiếng Anh; lời nhắc gửi cho AI có luật ngôn ngữ', async () => {
    const ai = aiReply('Hi! Yes, we ship nationwide.');
    const d = await run('Do you ship to Hanoi?', ai);
    expect(d.route).toBe('ai');
    expect(d.replyText).toBe(`${disclosureEn('Gian thử')}\n\nHi! Yes, we ship nationwide.`);
    expect(d.languageNotes).toBeUndefined();
    expect((vi.mocked(ai).mock.calls[0]![0] as { system: string }).system).toContain(CUSTOMER_LANGUAGE_RULE);
  });
  it('câu mẫu tiếng Việt không gửi cho khách nước ngoài (khớp từ khoá "ship" cũng bỏ qua), để AI trả lời', async () => {
    // Cùng tin này, công tắc tắt thì khớp câu mẫu (hành vi cũ)
    expect((await run('ship shipping', aiReply('x'), false)).route).toBe('template');
    const ai = aiReply('We ship within 2 days.');
    const d = await run('ship shipping', ai);
    expect(d.route).toBe('ai');
    expect(d.templateId).toBeNull();
    expect(vi.mocked(ai)).toHaveBeenCalledOnce();
  });
  it('khách nói tiếng Việt: câu mẫu vẫn dùng, không gọi AI', async () => {
    const ai = aiReply('x');
    const d = await run('phí ship', ai);
    expect(d.route).toBe('template');
    expect(vi.mocked(ai)).not.toHaveBeenCalled();
  });
  it('câu trả lời tiếng Anh có cụm cấm: chặn như tiếng Việt', async () => {
    const d = await run('Does it help with diabetes?', aiReply('Yes, this product cures diabetes.'));
    expect(d.route).toBe('blocked');
    expect(d.handoffReason).toMatch(/cure/);
  });
  it('câu trả lời bằng ngôn ngữ khác: dịch ngược rồi kiểm; sạch thì không có ghi chú, lưu bản dịch ngược', async () => {
    const backTranslate = vi.fn(async () => ({ vi: 'Còn hàng, mời anh đặt ạ.', failure: null, costVnd: 3 }));
    const d = await decideAnswer({ ...base, context: ctx('这个有货吗'), customerText: '这个有货吗', runAi: aiReply('有货，欢迎下单。'), replyInCustomerLanguage: true, backTranslate });
    expect(d.route).toBe('ai');
    expect(d.languageNotes).toBeUndefined();
    expect(d.draftVi).toContain('Còn hàng, mời anh đặt ạ.');
    expect(d.backTranslateCostVnd).toBe(3);
    expect(backTranslate).toHaveBeenCalledOnce();
  });
  it('công tắc tắt: khách tiếng Anh vẫn nhận lời nhắc cũ, lời tự giới thiệu tiếng Việt, không ghi chú ngôn ngữ', async () => {
    const ai = aiReply('Hi! Yes, we ship nationwide.');
    const d = await run('Do you ship to Hanoi?', ai, false);
    expect(d.replyText).toContain('Em là nhân viên tư vấn tự động của Gian thử');
    expect(d.languageNotes).toBeUndefined();
    expect((vi.mocked(ai).mock.calls[0]![0] as { system: string }).system).toBe(buildSystemPrompt(kb));
  });
});

describe('hộp thư: khách nước ngoài khi bật', () => {
  const AT = '2026-12-11T10:00:00.000Z';
  const msg = { channel: 'meta', account: 'page-gvdd', platform: 'facebook', source: 'inbox', conversationId: 't-1', messageId: 'mid-1', sender: 'customer', text: 'Is this in stock?', attachments: [], customerId: 'psid-1', customerName: 'Lan', at: AT, meta: {}, dedupeKey: 'meta:mid-1' } as InboundMessage;
  function setup(on: boolean, ai: AiRunner, mode: 'auto' | 'draft' = 'auto', backTranslate?: BackTranslateFn) {
    const page: PageRow = { ...PAGES.fb_auto!, channel_kind: 'meta', mode_inbox: mode, bot: { id: 1, name: 'Bot', brand: 'Gym', price_source: 'sapo', price_config_enc: 'enc' } } as PageRow;
    const f = makeFakes({ pages: [page], settings: { bot_reply_in_customer_language: on } });
    const conv: ConversationRow = { id: 50, page_id: 1, external_id: 't-1', source: 'inbox', customer_name: 'Lan', status: 'bot', draft_turn_id: null, customer_avatar_at: AT };
    const calls: string[] = [];
    const rec = <T>(fn: string, ret: T) => async () => (calls.push(fn), ret);
    const inbox = {
      ingest: rec('ingest', { conv, inserted: true, messageId: 7 }), context: rec('context', [{ id: '7', from: 'customer', text: msg.text, at: AT }]),
      setStatus: rec('setStatus', undefined), botHandoff: rec('botHandoff', true), setDraft: rec('setDraft', undefined), flagCheck: rec('flagCheck', undefined), draftOrderTouchedSince: rec('d', false),
      insertOutgoing: rec('insertOutgoing', 70), markOutgoing: rec('markOutgoing', undefined), outgoingByKey: rec('outgoingByKey', null), customerMessageHandled: rec('c', false),
      stillBotOwned: rec('stillBotOwned', true), setAccountLogo: rec('s', undefined), setCustomerProfile: rec('s2', undefined), startWaiting: rec('s3', undefined), reopenByCustomer: rec('r', 'bot'),
    } as unknown as InboxRepo;
    const send = vi.fn(async () => ({ ok: true as const, messageId: 'out-1' }));
    const d: InboxDeps = { repo: f.deps.repo, inbox, send, runAi: ai, ...(backTranslate ? { backTranslate } : {}), priceSourceFor: f.deps.priceSourceFor, now: () => new Date(AT), log: () => undefined };
    return { run: () => processInboxEvent({ id: 1, dedupe_key: 'k', pancake_page_id: page.pancake_page_id, event_type: 'inbox', attempts: 1, payload: msg }, d), send, calls, turns: f.turns };
  }
  const ai = (text: string): AiRunner => async () => routerResult({ tra_loi: text, gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '' });
  it('câu tiếng Anh sạch, gian Tự gửi: tự gửi', async () => {
    const s = setup(true, ai('Yes, it is in stock.'));
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    expect(s.send).toHaveBeenCalledOnce();
  });
  it('câu bằng ngôn ngữ khác, bản dịch ngược sạch, gian Tự gửi: tự gửi, lưu bản dịch ngược ở draft_vi', async () => {
    const s = setup(true, ai('Oui, le produit est disponible.'), 'auto', async () => ({ vi: 'Vâng, sản phẩm còn hàng.', failure: null, costVnd: 2 }));
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    expect(s.send).toHaveBeenCalledOnce();
    expect(s.turns.at(-1)).toMatchObject({ draft_vi: expect.stringContaining('Vâng, sản phẩm còn hàng.') });
  });
  it('câu bằng ngôn ngữ khác, bản dịch ngược có cụm cấm, gian Tự gửi: giữ nháp, gắn Cần kiểm, không gửi', async () => {
    const s = setup(true, ai('Ce produit guérit le diabète.'), 'auto', async () => ({ vi: 'Sản phẩm này chữa bệnh tiểu đường.', failure: null, costVnd: 2 }));
    expect(await s.run()).toMatchObject({ outcome: 'drafted' });
    expect(s.send).not.toHaveBeenCalled();
    expect(s.calls).toContain('flagCheck');
    expect(s.calls).toContain('setDraft');
  });
  it('dịch ngược lỗi, gian Tự gửi: giữ nháp, gắn Cần kiểm, không gửi', async () => {
    const s = setup(true, ai('Oui, le produit est disponible.'), 'auto', async () => ({ vi: null, failure: 'quá giờ', costVnd: 0 }));
    expect(await s.run()).toMatchObject({ outcome: 'drafted' });
    expect(s.send).not.toHaveBeenCalled();
    expect(s.calls).toContain('flagCheck');
  });
  it('câu tiếng Anh sạch: không gọi dịch ngược', async () => {
    const bt = vi.fn(async () => ({ vi: 'x', failure: null, costVnd: 0 }));
    const s = setup(true, ai('Yes, it is in stock.'), 'auto', bt);
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    expect(bt).not.toHaveBeenCalled();
  });
  it('công tắc tắt: câu ngôn ngữ khác không dịch ngược, hành vi như cũ', async () => {
    const bt = vi.fn(async () => ({ vi: 'x', failure: null, costVnd: 0 }));
    const s = setup(false, ai('Oui, le produit est disponible.'), 'auto', bt);
    await s.run();
    expect(bt).not.toHaveBeenCalled();
  });
});
