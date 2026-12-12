// Cờ bot tạo đơn trong hộp thư: tắt (hoặc không nối) thì bot chạy y như cũ; bật thì dùng công cụ cho cả tin nhắn và bình luận,
// soạn nháp hoặc tự gửi theo cột của gian, giữ nháp và gắn "Cần kiểm" khi câu có vấn đề, có đơn nháp thì giao nhân viên duyệt.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { ORDER_DRAFT_NOTE, processInboxEvent, type InboxDeps } from '../src/inbox/responder.js';
import type { OrderBotEnv } from '../src/inbox/order-bot/index.js';
import type { ConversationRow, InboxRepo } from '../src/inbox/repo.js';
import type { InboundMessage } from '../src/inbox/types.js';
import type { SapoClient } from '../src/lib/sapo/client.js';
import type { AiRunner } from '../src/worker/pipeline.js';
import type { PageRow } from '../src/worker/repo.js';
import { aiRunner, makeFakes, PAGES, routerResult } from './helpers/fakes.js';
import { ITEMS, MemStore } from './helpers/order-bot-fakes.js';

const AT = '2026-12-03T10:00:00.000Z';
const msg: InboundMessage = {
  channel: 'meta', account: 'page-gvdd', platform: 'facebook', source: 'inbox', conversationId: 't-1', messageId: 'mid-1', sender: 'customer',
  text: 'Whey gold giá bao nhiêu', attachments: [], customerId: 'psid-1', customerName: 'Lan', at: AT, meta: {}, dedupeKey: 'meta:mid-1',
} as InboundMessage;

function fakeInbox() {
  const calls: { fn: string; args: unknown[] }[] = [];
  const conv: ConversationRow = { id: 50, page_id: 1, external_id: 't-1', source: 'inbox', customer_name: 'Lan', status: 'bot', draft_turn_id: null, customer_avatar_at: AT };
  const rec = <T>(fn: string, ret: T) => async (...args: unknown[]) => (calls.push({ fn, args }), ret);
  const inbox = {
    ingest: rec('ingest', { conv, inserted: true, messageId: 7 }),
    context: rec('context', [{ id: '7', from: 'customer', text: msg.text, at: AT }]),
    setStatus: rec('setStatus', undefined), botHandoff: rec('botHandoff', true), setDraft: rec('setDraft', undefined), flagCheck: rec('flagCheck', undefined), draftOrderTouchedSince: rec('draftOrderTouchedSince', false),
    insertOutgoing: rec('insertOutgoing', 70), markOutgoing: rec('markOutgoing', undefined), outgoingByKey: rec('outgoingByKey', null),
    customerMessageHandled: rec('customerMessageHandled', false), stillBotOwned: rec('stillBotOwned', true), setAccountLogo: rec('setAccountLogo', undefined),
    setCustomerProfile: rec('setCustomerProfile', undefined), startWaiting: rec('startWaiting', undefined), reopenByCustomer: rec('reopenByCustomer', 'bot'),
  } as unknown as InboxRepo;
  return { inbox, calls, find: (fn: string) => calls.filter((c) => c.fn === fn) };
}

const sapo = (): SapoClient => ({
  searchVariants: vi.fn(async () => ITEMS.map((i) => ({ variant_id: i.id, product_id: i.product_id, title: i.title, sku: i.sku, price_vnd: i.price_vnd!, stock: i.stock }))),
  getVariant: vi.fn(async () => null), findCustomerByPhone: vi.fn(), createCustomer: vi.fn(), listLocations: vi.fn(), getOrder: vi.fn(), findOrdersByName: vi.fn(), createOrder: vi.fn(),
});

function setup(page: PageRow, runAi: AiRunner, withEnv = true, payload: InboundMessage = msg) {
  const f = makeFakes({ pages: [page] });
  const ib = fakeInbox();
  const send = vi.fn(async () => ({ ok: true as const, messageId: 'out-1' }));
  const env: OrderBotEnv = { store: new MemStore(), sapoFor: () => sapo(), bridgeProducts: vi.fn() };
  const d: InboxDeps = {
    repo: f.deps.repo, inbox: ib.inbox, send, runAi, priceSourceFor: f.deps.priceSourceFor, now: () => new Date(AT), log: () => undefined,
    ...(withEnv ? { orderBot: env } : {}),
  };
  const ev = { id: 1, dedupe_key: 'k', pancake_page_id: page.pancake_page_id, event_type: 'inbox', attempts: 1, payload };
  return { run: () => processInboxEvent(ev, d), f, ib, send, env };
}

const metaPage = (over: Partial<PageRow>): PageRow => ({
  ...PAGES.fb_auto!, channel_kind: 'meta', ...over,
  bot: { id: 1, name: 'Bot Gymplaza', brand: 'Gymplaza', price_source: 'sapo', price_config_enc: 'enc' },
});

describe('cờ bot tạo đơn trong hộp thư', () => {
  it('cờ tắt: bot thường (công cụ tra_gia_ton_kho, tự gửi theo chế độ gian), không đụng giỏ hay Sapo', async () => {
    const runAi = vi.fn(aiRunner('price_ok'));
    const s = setup(metaPage({ order_bot: false }), runAi);
    expect(await s.run()).toMatchObject({ status: 'done', outcome: 'sent' });
    expect(runAi.mock.calls[0]![0].tools.map((t) => t.name)).toEqual(['tra_gia_ton_kho', 'xem_don_cu', 'tinh_bmi']);
    expect(runAi.mock.calls[0]![0].forceFinalRound).toBeUndefined();
    expect(runAi.mock.calls[0]![0].maxToolRounds).toBe(3);
    expect(s.send).toHaveBeenCalledOnce();
    expect(s.f.turns.at(-1)).toMatchObject({ outcome: 'sent', tool_calls: 1, tools_used: [{ name: 'tra_gia_ton_kho', count: 2 }] });
  });
  it('cờ bật nhưng worker không nối bot tạo đơn: vẫn là bot thường', async () => {
    const runAi = vi.fn(aiRunner('price_ok'));
    const s = setup(metaPage({ order_bot: true }), runAi, false);
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    expect(runAi.mock.calls[0]![0].tools.map((t) => t.name)).toEqual(['tra_gia_ton_kho', 'xem_don_cu', 'tinh_bmi']);
  });
  const priceReply = (text: string, price: number): AiRunner => async (i) => {
    await i.toolHandler('tim_san_pham', { q: 'whey' });
    return routerResult({ tra_loi: text, gia_nhac_toi: [{ san_pham: 'Whey', gia_vnd: price }], do_chac: 'cao', can_nhan_vien: false, ly_do: '' });
  };
  it('cờ bật, gian Nháp: công cụ tạo đơn, chỉ soạn nháp, không gửi; ghi số lần gọi công cụ và chi phí', async () => {
    const runAi = vi.fn(priceReply('Dạ Whey Gold Standard 5lbs giá 1.650.000đ, còn hàng ạ.', 1650000));
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'draft' }), runAi);
    expect(await s.run()).toMatchObject({ status: 'done', outcome: 'drafted' });
    const input = runAi.mock.calls[0]![0];
    expect(input.tools.map((t: { name: string }) => t.name)).toContain('dung_don_nhap');
    expect(input.forceFinalRound).toBe(true);
    expect(s.send).not.toHaveBeenCalled();
    expect(s.ib.find('setDraft')).toHaveLength(1);
    expect(s.ib.find('flagCheck')).toHaveLength(0);
    expect(s.f.turns.at(-1)).toMatchObject({ outcome: 'drafted', tool_calls: 1, cost_vnd: 3.2, usage: { input: 1000 }, draft_text: expect.stringContaining('1.650.000đ') });
  });
  it('cờ bật, gian Tự gửi, câu sạch: tự gửi cho khách, không để nháp, không giao nhân viên', async () => {
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto' }), priceReply('Dạ Whey Gold Standard 5lbs giá 1.650.000đ, còn hàng ạ.', 1650000));
    expect(await s.run()).toMatchObject({ status: 'done', outcome: 'sent' });
    expect(s.send).toHaveBeenCalledOnce();
    expect(s.send.mock.calls[0]![0]).toMatchObject({ text: expect.stringContaining('1.650.000đ'), sentBy: 'bot' });
    expect(s.ib.find('setDraft')).toHaveLength(0);
    expect(s.ib.find('botHandoff')).toHaveLength(0);
    expect(s.f.turns.at(-1)).toMatchObject({ outcome: 'sent', tool_calls: 1 });
  });
  it('cờ bật, giá trong nháp sai: giữ nháp, gắn Cần kiểm', async () => {
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'draft' }), priceReply('Dạ Whey Gold giá 1.500.000đ ạ.', 1500000));
    expect(await s.run()).toMatchObject({ outcome: 'drafted' });
    expect(s.ib.find('flagCheck')[0]!.args).toEqual([50, expect.stringMatching(/^Cần kiểm: giá 1\.500\.000đ/)]);
    expect(s.f.turns.at(-1)).toMatchObject({ outcome: 'drafted', outcome_reason: expect.stringMatching(/^Cần kiểm/) });
  });
  it('cờ bật, gian Tự gửi, giá trong câu sai: không gửi, giữ nháp và gắn Cần kiểm', async () => {
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto' }), priceReply('Dạ Whey Gold giá 1.500.000đ ạ.', 1500000));
    expect(await s.run()).toMatchObject({ outcome: 'drafted' });
    expect(s.send).not.toHaveBeenCalled();
    expect(s.ib.find('setDraft')).toHaveLength(1);
    expect(s.ib.find('flagCheck')[0]!.args).toEqual([50, expect.stringMatching(/^Cần kiểm: giá 1\.500\.000đ/)]);
  });
  it('cờ bật, gian Tự gửi, bot dựng đơn nháp: gửi câu trả lời rồi giao nhân viên duyệt đơn', async () => {
    const runAi: AiRunner = async (i) => {
      await i.toolHandler('tim_san_pham', { q: 'creatine' });
      await i.toolHandler('them_vao_gio', { id: '9003', so_luong: 1 });
      await i.toolHandler('dung_don_nhap', { ten: 'Lan', so_dien_thoai: '0901234567', dia_chi: '12 Lê Lợi, Q1, TP.HCM', ghi_chu: '' });
      return routerResult({ tra_loi: 'Dạ shop đã ghi nhận đơn, nhân viên sẽ xác nhận và báo phí ship ạ.', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '' });
    };
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto' }), runAi);
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    expect(s.send).toHaveBeenCalledOnce();
    expect((s.env.store as MemStore).drafts).toHaveLength(1);
    expect(s.ib.find('botHandoff')[0]!.args).toEqual([50, ORDER_DRAFT_NOTE]);
  });
  const orderReply: AiRunner = async (i) => {
    await i.toolHandler('tim_san_pham', { q: 'creatine' });
    await i.toolHandler('them_vao_gio', { id: '9003', so_luong: 1 });
    await i.toolHandler('dung_don_nhap', { ten: 'Lan', so_dien_thoai: '0901234567', dia_chi: '12 Lê Lợi, Q1, TP.HCM', ghi_chu: '' });
    return routerResult({ tra_loi: 'Dạ shop đã ghi nhận đơn, nhân viên sẽ xác nhận và báo phí ship ạ.', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '' });
  };
  const cleanReply: AiRunner = async () => routerResult({ tra_loi: 'Dạ shop có ship toàn quốc ạ.', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '' });
  const withInbox = (s: ReturnType<typeof setup>, over: Record<string, unknown>) => Object.assign(s.ib.inbox, over);
  it('cờ bật, Tự gửi, không rõ tin đã tới khách chưa mà lượt có đơn nháp: gắn Cần kiểm và vẫn giao nhân viên duyệt đơn', async () => {
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto' }), orderReply);
    s.send.mockResolvedValueOnce({ ok: false, unknownOutcome: true, error: 'timeout' } as never);
    expect(await s.run()).toMatchObject({ outcome: 'error' });
    expect(s.ib.find('flagCheck')).toHaveLength(1);
    expect(s.ib.find('botHandoff')[0]!.args).toEqual([50, ORDER_DRAFT_NOTE]);
  });
  it('cờ bật, Tự gửi, lần thử AI đầu đã ghi đơn nháp rồi hỏng (lượt không còn kết quả công cụ): hỏi DB, vẫn giao nhân viên', async () => {
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto' }), cleanReply);
    const touched = vi.fn(async () => true);
    withInbox(s, { draftOrderTouchedSince: touched });
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    expect(touched).toHaveBeenCalledWith(50, new Date(AT));
    expect(s.ib.find('botHandoff')[0]!.args).toEqual([50, ORDER_DRAFT_NOTE]);
  });
  it('cờ bật, Tự gửi, câu thường và không có đơn nháp mới (đơn nháp cũ của lượt trước không tính): không giao nhân viên', async () => {
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto' }), cleanReply);
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    expect(s.ib.find('draftOrderTouchedSince')).toHaveLength(1);
    expect(s.ib.find('botHandoff')).toHaveLength(0);
  });
  it('cờ bật, gửi lại câu đã soạn (lần trước lỗi tạm): không gọi AI, gửi xong hỏi DB về đơn nháp', async () => {
    const runAi = vi.fn(cleanReply);
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto' }), runAi);
    withInbox(s, { outgoingByKey: async () => ({ id: 70, text: 'Dạ shop đã ghi nhận đơn ạ.', send_status: 'failed' }), draftOrderTouchedSince: async () => true });
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    expect(runAi).not.toHaveBeenCalled();
    expect(s.send.mock.calls[0]![0]).toMatchObject({ text: 'Dạ shop đã ghi nhận đơn ạ.' });
    expect(s.ib.find('botHandoff')[0]!.args).toEqual([50, ORDER_DRAFT_NOTE]);
  });
  it('cờ bật, tin đã gửi ở lần trước nhưng dừng trước khi giao nhân viên: lần thử lại không gửi nữa, làm nốt việc giao', async () => {
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto' }), cleanReply);
    withInbox(s, { outgoingByKey: async () => ({ id: 70, text: 'x', send_status: 'sent' }), draftOrderTouchedSince: async () => true });
    expect(await s.run()).toMatchObject({ status: 'skipped' });
    expect(s.send).not.toHaveBeenCalled();
    expect(s.ib.find('botHandoff')[0]!.args).toEqual([50, ORDER_DRAFT_NOTE]);
  });
  it('cờ tắt (bot cũ): không bao giờ hỏi DB về đơn nháp, không giao nhân viên vì đơn nháp', async () => {
    const s = setup(metaPage({ order_bot: false, mode_inbox: 'auto' }), aiRunner('price_ok'));
    withInbox(s, { draftOrderTouchedSince: vi.fn(async () => true) });
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    expect(s.ib.find('botHandoff')).toHaveLength(0);
  });
  it('cờ bật, Tự gửi, nhân viên nhận hội thoại trong lúc bot soạn: không gửi chen', async () => {
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto' }), cleanReply);
    withInbox(s, { stillBotOwned: async () => false });
    expect(await s.run()).toMatchObject({ status: 'done' });
    expect(s.send).not.toHaveBeenCalled();
    expect(s.f.turns.at(-1)).toMatchObject({ outcome: 'skipped' });
  });
  it('cờ bật, Tự gửi, tin khách đã quá 24 giờ (ngoài cửa sổ Meta): chỉ soạn nháp', async () => {
    const old = { ...msg, messageId: 'mid-old', at: '2026-12-01T10:00:00.000Z' } as InboundMessage;
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto' }), cleanReply, true, old);
    expect(await s.run()).toMatchObject({ outcome: 'drafted' });
    expect(s.send).not.toHaveBeenCalled();
    expect(s.f.turns.at(-1)).toMatchObject({ outcome_reason: expect.stringContaining('chỉ soạn nháp') });
  });
  it('cờ bật, nhắn riêng theo bình luận (Comment tắt, nhắn riêng Tự gửi): bot mới, chỉ công cụ tra cứu, không mời "nhắn tin riêng cho shop"', async () => {
    const runAi = vi.fn(cleanReply);
    const s = setup(metaPage({ order_bot: true, mode_comment: 'off', mode_private_reply: 'auto' }), runAi, true, { ...msg, source: 'comment', messageId: 'cmt-3' } as InboundMessage);
    await s.run();
    const input = runAi.mock.calls[0]![0];
    const names = input.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('tim_san_pham');
    expect(names).not.toContain('dung_don_nhap');
    expect(String(input.messages[0]!.content)).toContain('tin nhắn riêng đầu tiên gửi cho khách vừa bình luận');
    expect(String(input.messages[0]!.content)).not.toContain('nhắn tin riêng cho shop');
  });
  it('cờ bật, Tự gửi, Sapo lỗi nên cả lượt không tra được sản phẩm nào: không gửi lời hứa "em báo lại sau", giữ nháp và gắn Cần kiểm', async () => {
    const runAi: AiRunner = async (i) => {
      await i.toolHandler('tim_san_pham', { q: 'whey' });
      return routerResult({ tra_loi: 'Dạ hệ thống kiểm tra hàng bên em đang lỗi, em xem lại rồi báo anh/chị ngay ạ.', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '' });
    };
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto' }), runAi);
    s.env.sapoFor = () => ({ ...sapo(), searchVariants: vi.fn(async () => { throw new Error('Sapo trả thân không đọc được'); }) });
    expect(await s.run()).toMatchObject({ outcome: 'drafted' });
    expect(s.send).not.toHaveBeenCalled();
    expect(s.ib.find('flagCheck')[0]!.args).toEqual([50, expect.stringContaining('công cụ tra cứu bị lỗi')]);
  });
  it('cờ bật, Tự gửi, công cụ lỗi một lần rồi tra lại được: vẫn tự gửi', async () => {
    let n = 0;
    const runAi: AiRunner = async (i) => {
      await i.toolHandler('tim_san_pham', { q: 'whey' });
      await i.toolHandler('tim_san_pham', { q: 'whey gold' });
      return routerResult({ tra_loi: 'Dạ Whey Gold Standard 5lbs đang còn hàng ạ.', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '' });
    };
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto' }), runAi);
    const good = sapo();
    s.env.sapoFor = () => ({ ...good, searchVariants: vi.fn(async (...a: Parameters<SapoClient['searchVariants']>) => { if (n++ === 0) throw new Error('lỗi tạm'); return good.searchVariants(...a); }) });
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    expect(s.ib.find('flagCheck')).toHaveLength(0);
  });
  it('gian sàn bật cờ, Tự gửi, bot đề xuất gửi thẻ sản phẩm: không gửi, giữ nháp, gắn Cần kiểm để chuông báo và ghi lý do vào lượt', async () => {
    const runAi: AiRunner = async (i) => {
      await i.toolHandler('tim_san_pham', { q: 'whey' });
      await i.toolHandler('gui_the_san_pham', { id: '880011' });
      return routerResult({ tra_loi: 'Dạ em gửi anh/chị sản phẩm Whey Gold ạ.', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '' });
    };
    const shopeeMsg = { ...msg, channel: 'bridge', platform: 'shopee', account: 'shop-1', messageId: 'sp-1' } as unknown as InboundMessage;
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'auto', channel_kind: 'shopee', platform: 'shopee' }), runAi, true, shopeeMsg);
    (s.env.bridgeProducts as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, supported: true, page: { products: [{ id: '880011', title: 'Whey Gold 5lbs', price_min: 1650000, price_max: 1650000, currency: 'VND', stock: 5 }] } });
    expect(await s.run()).toMatchObject({ outcome: 'drafted' });
    expect(s.send).not.toHaveBeenCalled();
    expect(s.ib.find('setDraft')).toHaveLength(1);
    expect(s.ib.find('flagCheck')[0]!.args).toEqual([50, expect.stringContaining('bot đề xuất gửi thẻ sản phẩm')]);
    expect(s.f.turns.at(-1)).toMatchObject({ outcome: 'drafted', outcome_reason: expect.stringContaining('giữ nháp: bot đề xuất gửi thẻ sản phẩm') });
  });
  it('gian sàn bật cờ, bình luận: không có công cụ gửi thẻ sản phẩm', async () => {
    const runAi = vi.fn(cleanReply);
    const shopeeCmt = { ...msg, channel: 'bridge', platform: 'shopee', account: 'shop-1', source: 'comment', messageId: 'sp-c1' } as unknown as InboundMessage;
    const s = setup(metaPage({ order_bot: true, mode_comment: 'draft', channel_kind: 'shopee', platform: 'shopee' }), runAi, true, shopeeCmt);
    await s.run();
    const names = runAi.mock.calls[0]![0].tools.map((t: { name: string }) => t.name);
    expect(names).toContain('tim_san_pham');
    expect(names).not.toContain('gui_the_san_pham');
  });
  it('cờ bật, tin là bình luận: bot tư vấn và tạo đơn trả lời, chỉ có công cụ tra cứu, tự gửi theo cột Comment', async () => {
    const runAi = vi.fn(priceReply('Dạ Whey Gold Standard 5lbs giá 1.650.000đ ạ, anh/chị nhắn riêng shop để em tư vấn kỹ hơn nhé.', 1650000));
    const s = setup(metaPage({ order_bot: true, mode_comment: 'auto' }), runAi, true, { ...msg, source: 'comment', messageId: 'cmt-1' } as InboundMessage);
    expect(await s.run()).toMatchObject({ outcome: 'sent' });
    const input = runAi.mock.calls[0]![0];
    const names = input.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(['tim_san_pham', 'chi_tiet_san_pham', 'tra_chinh_sach']));
    for (const banned of ['them_vao_gio', 'dung_don_nhap', 'tra_trang_thai_don', 'gui_the_san_pham', 'tra_gia_ton_kho']) expect(names).not.toContain(banned);
    expect(String(input.messages[0]!.content)).toContain('Trả lời bình luận');
    expect(s.send).toHaveBeenCalledOnce();
  });
  it('cờ bật, bình luận, cột Comment để Nháp: chỉ soạn nháp', async () => {
    const s = setup(metaPage({ order_bot: true, mode_comment: 'draft' }), priceReply('Dạ Whey Gold Standard 5lbs giá 1.650.000đ ạ.', 1650000), true, { ...msg, source: 'comment', messageId: 'cmt-2' } as InboundMessage);
    expect(await s.run()).toMatchObject({ outcome: 'drafted' });
    expect(s.send).not.toHaveBeenCalled();
  });
  it('cờ bật, nhân viên đã sửa đơn nháp mà khách bổ sung: không ghi đè, gắn Cần kiểm', async () => {
    const runAi: AiRunner = async (i) => {
      await i.toolHandler('tim_san_pham', { q: 'creatine' });
      await i.toolHandler('them_vao_gio', { id: '9003', so_luong: 1 });
      await i.toolHandler('dung_don_nhap', { ten: 'Lan', so_dien_thoai: '0901234567', dia_chi: '12 Lê Lợi, Q1, TP.HCM', ghi_chu: 'giao chiều' });
      return routerResult({ tra_loi: 'Dạ shop đã ghi nhận, nhân viên sẽ cập nhật đơn ạ.', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '' });
    };
    const s = setup(metaPage({ order_bot: true, mode_inbox: 'draft' }), runAi);
    const store = s.env.store as MemStore;
    store.drafts.push({ id: 7, convId: 50, customer: { name: 'Lan', phone: '0901234567', address: '12 Lê Lợi, Q1, TP.HCM', note: null }, lines: [] });
    store.staffEdited = true;
    expect(await s.run()).toMatchObject({ outcome: 'drafted' });
    expect(store.drafts[0]!.customer.note).toBeNull();
    expect(s.ib.find('flagCheck')[0]!.args).toEqual([50, expect.stringContaining('khách bổ sung thông tin đơn sau khi nhân viên đã sửa đơn nháp #7')]);
  });
});
