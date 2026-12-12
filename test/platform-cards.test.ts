// Bot và trợ lý soạn trả lời đọc thẻ sản phẩm, thẻ đơn của sàn (Shopee, TikTok Shop).
import { describe, expect, it, vi } from 'vitest';
import { assistUserMessage } from '../src/inbox/ai-assist.js';
import { buildOrderUserMessage } from '../src/inbox/order-bot/decide.js';
import { ASSIST_CARD_NOTE, CARD_NOTE, cardRefOf, describeCard, MAX_CARD_LOOKUPS, renderContextCards, type CardLookup } from '../src/inbox/platform-cards.js';
import { processInboxEvent, type InboxDeps } from '../src/inbox/responder.js';
import type { ConversationRow, InboxRepo } from '../src/inbox/repo.js';
import type { InboundMessage } from '../src/inbox/types.js';
import { cardLookupFor } from '../src/server/card-lookup.js';
import type { CardStore } from '../src/server/bridge-card.js';
import { resolveTryExtras } from '../src/server/try-extras.js';
import { tryContext } from '../src/server/try-context.js';
import type { ChatMessage } from '../src/shared/types.js';
import { earlyDecision, type AiRunner } from '../src/worker/pipeline.js';
import { buildUserMessage } from '../src/worker/prompt.js';
import type { PageRow } from '../src/worker/repo.js';
import { aiRunner, makeFakes, PAGES } from './helpers/fakes.js';

const AT = '2026-12-09T01:27:28.000Z';
const TITLE = 'Sữa tăng cơ PVL ISO GOLD Whey Protein Isolate';
const lookupOf = (): CardLookup => vi.fn(async (kind, id) => (kind === 'item' ? (id === '111' ? { title: TITLE } : null) : { status: 'Đang giao', lines: ['Creatine 300g ×2'] }));
const msg = (over: Partial<ChatMessage>): ChatMessage => ({ id: '1', from: 'customer', text: '', at: AT, ...over });

describe('nhận ra thẻ của sàn', () => {
  it('tin thẻ không có chữ thì có thẻ; tin có chữ, nhãn dán, ảnh thì không', () => {
    expect(cardRefOf({ message_type: 'item', product_id: '111' }, '')).toEqual({ kind: 'item', product_id: '111', order_id: undefined });
    expect(cardRefOf({ message_type: 'order', order_id: '2612ABC' }, '  ')).toMatchObject({ kind: 'order', order_id: '2612ABC' });
    expect(cardRefOf({ message_type: 'item', product_id: '111' }, 'giá nhiêu shop')).toBeNull();
    expect(cardRefOf({ message_type: 'sticker' }, '')).toBeNull();
    expect(cardRefOf({ message_type: 'image' }, '')).toBeNull();
    expect(cardRefOf({}, '')).toBeNull();
  });
  it('mã sai dạng bị bỏ, không đưa vào truy vấn', () => {
    expect(cardRefOf({ message_type: 'item', product_id: '1; drop' }, '')?.product_id).toBeUndefined();
  });
});

describe('dòng mô tả thẻ', () => {
  it('thẻ sản phẩm đọc được tên', async () => {
    expect(await describeCard({ kind: 'item', product_id: '111' }, lookupOf())).toEqual({ resolved: true, text: `Khách gửi thẻ sản phẩm: ${TITLE}` });
    expect(await describeCard({ kind: 'item', product_id: '111' }, lookupOf(), true)).toMatchObject({ text: `Shop gửi thẻ sản phẩm: ${TITLE}` });
  });
  it('thẻ sản phẩm không đọc được tên (sàn lỗi, không có mã): chưa biết, chỉ ghi mã', async () => {
    expect(await describeCard({ kind: 'item', product_id: '999' }, lookupOf())).toMatchObject({ resolved: false, text: expect.stringContaining('mã 999') });
    expect(await describeCard({ kind: 'item' }, lookupOf())).toMatchObject({ resolved: false });
    const boom: CardLookup = async () => {
      throw new Error('mạng');
    };
    expect(await describeCard({ kind: 'item', product_id: '111' }, boom)).toMatchObject({ resolved: false });
  });
  it('thẻ chọn phân loại: có tên sản phẩm, không bịa phân loại', async () => {
    const r = await describeCard({ kind: 'variation_card', product_id: '111' }, lookupOf());
    expect(r?.text).toContain(TITLE);
    expect(r?.text).toContain('không báo phân loại nào');
  });
  it('thẻ đơn: có mã; có thẻ từ sàn thì thêm trạng thái và dòng hàng; sàn lỗi vẫn có mã', async () => {
    expect(await describeCard({ kind: 'order', order_id: '2612ABC' }, lookupOf())).toEqual({ resolved: true, text: 'Khách gửi thẻ đơn hàng 2612ABC (trạng thái: Đang giao, gồm: Creatine 300g ×2)' });
    expect(await describeCard({ kind: 'order', order_id: '2612ABC' }, async () => null)).toEqual({ resolved: true, text: 'Khách gửi thẻ đơn hàng 2612ABC' });
    expect(await describeCard({ kind: 'order' }, lookupOf())).toMatchObject({ resolved: true, text: expect.stringContaining('không kèm mã đơn') });
  });
  it('thẻ nhắc hết hàng, trả hàng hoàn tiền, đánh giá: chỉ nói đúng loại thẻ; cửa hàng gửi thì bỏ', async () => {
    for (const kind of ['out_of_stock_reminder_card', 'return_refund_card', 'rating_card']) {
      const r = await describeCard({ kind }, lookupOf());
      expect(r).toMatchObject({ resolved: true, text: expect.stringMatching(/^Khách gửi thẻ/) });
      expect(await describeCard({ kind }, lookupOf(), true)).toBeNull();
    }
    expect(await describeCard({ kind: 'sticker' }, lookupOf())).toBeNull();
  });
});

describe('đổi thẻ trong hội thoại thành chữ', () => {
  it('thẻ rồi câu hỏi: thẻ thành dòng chữ, tin thường giữ nguyên, trường card bị bỏ', async () => {
    const ctx = [msg({ id: '1', card: { kind: 'item', product_id: '111' } }), msg({ id: '2', text: 'còn vị chocolate không shop' })];
    const r = await renderContextCards(ctx, lookupOf());
    expect(r.rendered).toBe(true);
    expect(r.context.map((m) => m.text)).toEqual([`Khách gửi thẻ sản phẩm: ${TITLE}`, 'còn vị chocolate không shop']);
    expect(r.context.every((m) => !('card' in m))).toBe(true);
  });
  it('hội thoại không có thẻ: trả nguyên, không gọi tra', async () => {
    const lookup = lookupOf();
    const ctx = [msg({ text: 'alo' })];
    expect(await renderContextCards(ctx, lookup)).toEqual({ context: ctx, rendered: false });
    expect(lookup).not.toHaveBeenCalled();
  });
  it('cùng một sản phẩm gửi nhiều lần chỉ tra một lần; chỉ tra thẻ mới nhất, thẻ cũ hơn giới hạn chỉ ghi mã', async () => {
    const lookup = lookupOf();
    const same = [msg({ id: 'a', card: { kind: 'item', product_id: '111' } }), msg({ id: 'b', card: { kind: 'item', product_id: '111' } })];
    await renderContextCards(same, lookup);
    expect(lookup).toHaveBeenCalledTimes(1);
    const many = Array.from({ length: MAX_CARD_LOOKUPS + 2 }, (_, i) => msg({ id: String(i), card: { kind: 'item', product_id: String(500 + i) } }));
    const lookup2 = vi.fn(async () => ({ title: 'Sản phẩm' }));
    const r = await renderContextCards(many, lookup2);
    expect(lookup2).toHaveBeenCalledTimes(MAX_CARD_LOOKUPS);
    expect(r.context[0]!.text).toContain('mã 500');
    expect(r.context.at(-1)!.text).toBe('Khách gửi thẻ sản phẩm: Sản phẩm');
  });
  it('thẻ cửa hàng gửi ghi "Shop gửi"', async () => {
    const r = await renderContextCards([msg({ from: 'staff', card: { kind: 'item', product_id: '111' } })], lookupOf());
    expect(r.context[0]!.text).toBe(`Shop gửi thẻ sản phẩm: ${TITLE}`);
  });
  it('tin "Hỏi - Đáp" của Shopee ghi [Sản phẩm <mã>]: thay mã bằng tên; không đọc được tên thì giữ nguyên chữ', async () => {
    const text = 'Lịch sử Hỏi - Đáp:\n- Khách: [Sản phẩm 111]\n- Khách: còn hàng không';
    const ok = await renderContextCards([msg({ text, card: { kind: 'bundle_message', product_id: '111' } })], lookupOf());
    expect(ok.context[0]!.text).toContain(`[Sản phẩm: ${TITLE}]`);
    expect(ok.rendered).toBe(false);
    const miss = await renderContextCards([msg({ text, card: { kind: 'bundle_message', product_id: '999' } })], lookupOf());
    expect(miss.context[0]!.text).toBe(text);
  });
});

describe('lời nhắc cho AI', () => {
  const base = { pageName: 'Gymplaza Việt Nam', platform: 'shopee' as const, source: 'inbox' as const, now: new Date(AT), isFirstBotMessage: false, context: [msg({ text: `Khách gửi thẻ sản phẩm: ${TITLE}` })] };
  it('bot thường, bot tạo đơn, trợ lý soạn: có lời dặn khi hội thoại có thẻ, không có thì không thêm', () => {
    expect(buildUserMessage({ ...base, cardNote: true })).toContain(CARD_NOTE.trim().slice(0, 40));
    expect(buildUserMessage(base)).not.toContain('Khách gửi thẻ" hoặc');
    expect(buildOrderUserMessage({ ...base, canOrder: false, canSendCard: true, cardNote: true })).toContain('thẻ của sàn');
    expect(buildOrderUserMessage({ ...base, canOrder: false, canSendCard: true })).not.toContain('thẻ của sàn');
    expect(assistUserMessage({ ...base, comment: false, cardNote: true })).toContain(ASSIST_CARD_NOTE.trim().slice(0, 40));
    expect(assistUserMessage({ ...base, comment: false })).not.toContain('thẻ của sàn');
  });
});

describe('quyết định sớm với tin thẻ', () => {
  const early = { kb: [], pageName: 'Gymplaza', isFirstBotMessage: false };
  it('thẻ đã đọc được thì gọi AI; chưa đọc được thì chuyển nhân viên như cũ', () => {
    expect(earlyDecision({ ...early, customerText: '', cardText: `Khách gửi thẻ sản phẩm: ${TITLE}` })).toBeNull();
    expect(earlyDecision({ ...early, customerText: '' })).toMatchObject({ route: 'handoff', handoffReason: 'khách chỉ gửi ảnh, icon hoặc tin không có chữ' });
  });
});

describe('tra thẻ qua app sàn', () => {
  const memStore = (): CardStore => ({ get: async () => null, put: async () => undefined, putError: async () => undefined });
  const bridgeOk = (): typeof fetch => (async () => new Response(JSON.stringify({ ok: true, card: { kind: 'item', id: '111', title: TITLE, price_min: 1, price_max: 2, currency: 'VND', stock: 3, status: 'NORMAL' } }), { status: 200 })) as unknown as typeof fetch;
  it('chỉ gian sàn có thẻ mới có hàm tra', () => {
    expect(cardLookupFor('meta', 'facebook', 'x')).toBeNull();
    expect(cardLookupFor('zalo', 'zalo_oa', 'x')).toBeNull();
    expect(cardLookupFor('shopee', 'shopee', '')).toBeNull();
    expect(cardLookupFor('shopee', 'shopee', 'gymplaza-viet-nam')).toBeTypeOf('function');
  });
  it('thẻ bridge không cấu hình thì không đọc được, không ném lỗi', async () => {
    const lookup = cardLookupFor('shopee', 'shopee', 'gymplaza-viet-nam', { fetchFn: bridgeOk(), store: memStore() })!;
    // Test không có cấu hình cầu nối: getCard trả lỗi, hàm tra trả null
    expect(await lookup('item', '111')).toBeNull();
  });
});

describe('Thử bot: thẻ và ảnh', () => {
  const shopeePage = { channel_kind: 'shopee', platform: 'shopee', external_id: 'gymplaza-viet-nam' };
  it('thẻ đọc được thì có dòng mô tả; chưa đọc được thì có dòng nhưng không có cardText', async () => {
    const ok = await resolveTryExtras(shopeePage, { card: { product_id: '111' } }, { cardLookup: lookupOf() });
    expect(ok).toMatchObject({ cardLine: `Khách gửi thẻ sản phẩm: ${TITLE}`, cardText: `Khách gửi thẻ sản phẩm: ${TITLE}`, images: [] });
    const miss = await resolveTryExtras(shopeePage, { card: { product_id: '999' } }, { cardLookup: lookupOf() });
    expect(miss.cardLine).toContain('mã 999');
    expect(miss.cardText).toBeUndefined();
  });
  it('không chọn gian sàn thì không thử được thẻ (báo 400)', async () => {
    await expect(resolveTryExtras(null, { card: { product_id: '111' } })).rejects.toMatchObject({ status: 400 });
    await expect(resolveTryExtras({ channel_kind: 'meta', platform: 'facebook', external_id: 'p' }, { card: { product_id: '111' } })).rejects.toMatchObject({ status: 400 });
  });
  it('ảnh hợp lệ thành ảnh của AI; ảnh sai dạng hoặc quá lớn bị từ chối', async () => {
    expect((await resolveTryExtras(null, { image: { media_type: 'image/jpeg', data: 'QUJD' } })).images).toEqual([{ mediaType: 'image/jpeg', base64: 'QUJD' }]);
    await expect(resolveTryExtras(null, { image: { media_type: 'image/jpeg', data: 'không phải base64!' } })).rejects.toMatchObject({ status: 400 });
    await expect(resolveTryExtras(null, { image: { media_type: 'image/jpeg', data: 'A'.repeat(800_001) } })).rejects.toMatchObject({ status: 400 });
  });
  it('hội thoại thử: tin cuối là dòng thẻ, có ảnh thì đánh dấu có tệp', () => {
    const { context } = tryContext([], `Khách gửi thẻ sản phẩm: ${TITLE}`, new Date(AT));
    expect(context.at(-1)!.text).toContain('thẻ sản phẩm');
    expect(tryContext([], '', new Date(AT), 1).context.at(-1)).toMatchObject({ text: '', attachments: 1 });
  });
});

describe('hộp thư Shopee: công tắc đọc thẻ', () => {
  const m = (over: Partial<InboundMessage>): InboundMessage => ({
    channel: 'shopee', account: 'gymplaza-viet-nam', platform: 'shopee', source: 'inbox', conversationId: 'sp-1', messageId: 'mid-1', sender: 'customer',
    text: '', attachments: [], customerId: 'b1', customerName: 'Lan', at: AT, meta: {}, dedupeKey: 'bridge:shopee:gymplaza-viet-nam:mid-1', ...over,
  } as InboundMessage);
  const page: PageRow = { ...PAGES.fb_auto!, platform: 'shopee', channel_kind: 'shopee', order_bot: false, bot: { id: 1, name: 'Bot Shopee GS', brand: 'Gymplaza', price_source: 'sapo', price_config_enc: 'enc' } };
  const CARD_MSG = (): InboundMessage => m({ meta: { message_type: 'item', product_id: '111' } });

  function setup(payload: InboundMessage, runAi: AiRunner, opts: { on: boolean; lookup?: CardLookup | null; stored?: ChatMessage[] }) {
    const f = makeFakes({ pages: [page], settings: { read_platform_cards: opts.on } });
    const conv: ConversationRow = { id: 50, page_id: 1, external_id: 'sp-1', source: 'inbox', customer_name: 'Lan', status: 'bot', draft_turn_id: null, customer_avatar_at: AT };
    const ctxCalls: unknown[] = [];
    const calls: string[] = [];
    const rec = <T>(fn: string, ret: T) => async () => (calls.push(fn), ret);
    const inbox = {
      pageKeyFor: () => page.pancake_page_id, ingest: async () => ({ conv, inserted: true, messageRowId: 9 }), customerMessageHandled: async () => false,
      context: async (_c: number, _n: number, o?: unknown) => (ctxCalls.push(o), opts.stored ?? [msg({ id: '9', ...(o && (o as { cards?: boolean }).cards ? { card: { kind: 'item', product_id: '111' } } : {}) })]),
      outgoingByKey: async () => null, stillBotOwned: async () => true, newerCustomerMessages: async () => [], setDraft: rec('setDraft', undefined), flagCheck: rec('flagCheck', undefined), botHandoff: rec('botHandoff', undefined),
      insertOutgoing: rec('insertOutgoing', 77), markOutgoing: rec('markOutgoing', undefined), draftOrderTouchedSince: async () => false, releaseToBotOnNext: rec('releaseToBotOnNext', undefined),
      setCustomerName: rec('setCustomerName', undefined), setCustomerProfile: rec('setCustomerProfile', undefined),
    } as unknown as InboxRepo;
    const send = vi.fn(async () => ({ ok: true as const, messageId: 'out-1' }));
    const cardLookup = opts.lookup === undefined ? () => lookupOf() : () => opts.lookup!;
    const d: InboxDeps = { repo: f.deps.repo, inbox, send, runAi, priceSourceFor: f.deps.priceSourceFor, now: () => new Date(AT), log: () => undefined, cardLookup };
    const ev = { id: 1, dedupe_key: 'k', pancake_page_id: page.pancake_page_id, event_type: 'inbox', attempts: 1, payload };
    return { run: () => processInboxEvent(ev, d), f, calls, send, ctxCalls };
  }

  it('công tắc tắt: thẻ sản phẩm vẫn chuyển nhân viên như trước, không gọi AI, không đọc thẻ', async () => {
    const runAi = vi.fn(aiRunner('price_ok'));
    const s = setup(CARD_MSG(), runAi, { on: false });
    expect(await s.run()).toMatchObject({ outcome: 'handoff' });
    expect(runAi).not.toHaveBeenCalled();
    expect(s.calls).toContain('botHandoff');
    expect(s.ctxCalls).toEqual([{ cards: false }]);
    expect(s.f.turns.at(-1)).toMatchObject({ customer_message: '', outcome_reason: 'khách chỉ gửi ảnh, icon hoặc tin không có chữ' });
  });
  it('công tắc bật, thẻ đọc được: AI nhận dòng thẻ và lời dặn, câu trả lời được gửi, lượt ghi dòng thẻ', async () => {
    const runAi = vi.fn(aiRunner('price_ok'));
    const s = setup(CARD_MSG(), runAi, { on: true });
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    const content = runAi.mock.calls[0]![0].messages[0]!.content;
    expect(content).toContain(`[Khách] Khách gửi thẻ sản phẩm: ${TITLE}`);
    expect(content).toContain('Dòng bắt đầu bằng "Khách gửi thẻ"');
    expect(s.send).toHaveBeenCalledTimes(1);
    expect(s.f.turns.at(-1)).toMatchObject({ customer_message: `Khách gửi thẻ sản phẩm: ${TITLE}` });
  });
  it('công tắc bật nhưng chưa đọc được tên sản phẩm: vẫn chuyển nhân viên như trước', async () => {
    const runAi = vi.fn(aiRunner('price_ok'));
    const s = setup(CARD_MSG(), runAi, { on: true, lookup: async () => null });
    expect(await s.run()).toMatchObject({ outcome: 'handoff' });
    expect(runAi).not.toHaveBeenCalled();
  });
  it('khách gửi thẻ rồi hỏi bằng chữ: AI thấy thẻ ở dòng trước câu hỏi, biết sản phẩm nào', async () => {
    const runAi = vi.fn(aiRunner('price_ok'));
    const stored = [msg({ id: '8', card: { kind: 'item', product_id: '111' } }), msg({ id: '9', text: 'còn vị chocolate không shop' })];
    const s = setup(m({ messageId: 'mid-2', text: 'còn vị chocolate không shop' }), runAi, { on: true, stored });
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    const content = runAi.mock.calls[0]![0].messages[0]!.content;
    expect(content.indexOf(`Khách gửi thẻ sản phẩm: ${TITLE}`)).toBeGreaterThan(-1);
    expect(content.indexOf(`Khách gửi thẻ sản phẩm: ${TITLE}`)).toBeLessThan(content.indexOf('còn vị chocolate'));
  });
  it('công tắc bật nhưng gian không phải sàn có thẻ: không đọc thẻ', async () => {
    const runAi = vi.fn(aiRunner('price_ok'));
    const s = setup(CARD_MSG(), runAi, { on: true, lookup: null });
    expect(await s.run()).toMatchObject({ outcome: 'handoff' });
    expect(s.ctxCalls).toEqual([{ cards: false }]);
  });
});
