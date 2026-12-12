// Hộp thư riêng: đọc sự kiện cầu nối, chữ ký, xử lý tin (nháp, tự gửi, nhường nhân viên, lỗi gửi), webhook.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { query } from '../src/db/index.js';
import { parseBridgeEvents } from '../src/channels/bridge/parse.js';
import { signBridge, verifyBridge } from '../src/channels/bridge/signature.js';
import { bridgeReply } from '../src/channels/bridge/client.js';
import { OLD_SHOP_MESSAGE_MS, processInboxEvent, RetryableSendError, type InboxDeps } from '../src/inbox/responder.js';
import type { InboundMessage } from '../src/inbox/types.js';
import type { ConversationRow, InboxRepo } from '../src/inbox/repo.js';
import type { ReplyResult } from '../src/channels/bridge/client.js';
import { hookRoutes } from '../src/server/hooks.js';
import { aiRunner, makeFakes, PAGES } from './helpers/fakes.js';

const SECRET = 'test-bridge-secret-0123456789';
const T = 1_795_000_000;
const ev = (over: Record<string, unknown> = {}) => ({ source: 'shopee', account: 'gymplaza-viet-nam', conversation_id: 'c-1', message_id: 'm-1', sender: 'customer', text: 'Whey gold giá bao nhiêu', attachments: [], created_at: T, meta: { buyer_name: 'Lan' }, ...over });

describe('đọc sự kiện cầu nối', () => {
  it('đọc tin khách, nhân viên, bot; bỏ tin thiếu trường hoặc sai nguồn', () => {
    const out = parseBridgeEvents('shopee', { events: [ev(), ev({ message_id: 'm-2', sender: 'shop_staff' }), ev({ message_id: 'm-3', sender: 'bot' }), ev({ source: 'tiktok_shop' }), ev({ conversation_id: '' }), ev({ sender: 'la' })] });
    expect(out.map((m) => [m.messageId, m.sender])).toEqual([['m-1', 'customer'], ['m-2', 'staff'], ['m-3', 'bot']]);
    expect(out[0]).toMatchObject({ channel: 'shopee', platform: 'shopee', source: 'inbox', customerName: 'Lan', at: new Date(T * 1000).toISOString(), dedupeKey: 'bridge:shopee:gymplaza-viet-nam:m-1' });
  });
  it('bình luận TikTok là kênh tiktok, nguồn comment; ảnh chỉ giữ link https', () => {
    const [m] = parseBridgeEvents('tiktok_comment', { events: [ev({ source: 'tiktok_comment', account: 'comment:gymplaza', attachments: [{ type: 'image', url: 'http://x' }, { type: 'image', url: 'https://cdn/x.jpg' }] })] });
    expect(m).toMatchObject({ channel: 'tiktok', platform: 'tiktok', source: 'comment', attachments: [{ type: 'image' }, { type: 'image', url: 'https://cdn/x.jpg' }] });
  });
  it('cầu nối nhận customerAvatar và accountLogo (https, CDN cho phép); địa chỉ lạ hoặc http thì bỏ, tin vẫn nhận', () => {
    const [a] = parseBridgeEvents('shopee', { events: [ev({ customerAvatar: 'https://cf.shopee.vn/file/ava_tn', accountLogo: 'https://cf.shopee.vn/file/logo' })] });
    expect(a).toMatchObject({ customerAvatar: 'https://cf.shopee.vn/file/ava_tn', accountLogo: 'https://cf.shopee.vn/file/logo' });
    const [b] = parseBridgeEvents('shopee', { events: [ev({ customerAvatar: 'https://evil.example/a.jpg', accountLogo: 'http://cf.shopee.vn/x' })] });
    expect(b!.messageId).toBe('m-1');
    expect(b).not.toHaveProperty('customerAvatar');
    expect(b).not.toHaveProperty('accountLogo');
  });
  it('dạng lạ thì rỗng', () => {
    for (const bad of [null, {}, { events: 'x' }, { events: [null, 1] }]) expect(parseBridgeEvents('shopee', bad)).toEqual([]);
  });
});

describe('chữ ký cầu nối', () => {
  const now = T * 1000;
  it('đúng thì nhận; sai khoá, sai thân, lệch giờ quá 300 giây thì từ chối', () => {
    const sig = signBridge(SECRET, String(T), '{"a":1}');
    expect(verifyBridge(SECRET, String(T), sig, '{"a":1}', now)).toBe(true);
    expect(verifyBridge(SECRET, String(T), sig, '{"a":2}', now)).toBe(false);
    expect(verifyBridge('khac', String(T), sig, '{"a":1}', now)).toBe(false);
    expect(verifyBridge(SECRET, String(T), sig, '{"a":1}', now + 301_000)).toBe(false);
    expect(verifyBridge(SECRET, undefined, sig, '{"a":1}', now)).toBe(false);
  });
});

describe('gửi qua cầu nối', () => {
  const resp = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const req = { source: 'shopee' as const, account: 'a', conversationId: 'c', replyToMessageId: null, text: 'x', idempotencyKey: 'k', sentBy: 'bot' as const };
  beforeEach(() => {
    process.env.BRIDGE_SHOPEE_SECRET = SECRET;
  });
  it('đọc thân cả khi 200: ok, lỗi nghiệp vụ, không rõ kết quả', async () => {
    expect(await bridgeReply(req, resp(200, { ok: true, message_id: 'sp-9' }))).toEqual({ ok: true, messageId: 'sp-9' });
    expect(await bridgeReply(req, resp(200, { ok: false, error: 'platform_policy', retryable: false }))).toMatchObject({ ok: false, error: 'platform_policy', retryable: false, unknownOutcome: false });
    expect(await bridgeReply(req, resp(200, { ok: false, error: 'outcome_unknown', retryable: false }))).toMatchObject({ unknownOutcome: true });
    expect(await bridgeReply(req, resp(503, { ok: false, error: 'bridge_disabled' }))).toMatchObject({ error: 'bridge_disabled', retryable: false });
    expect(await bridgeReply(req, resp(401, {}))).toMatchObject({ error: 'unauthorized', retryable: false });
  });
});

// ---- Xử lý tin ----
type Conv = ConversationRow;
function fakeInbox(conv: Partial<Conv> = {}, inserted = true, opts: { handled?: boolean; owned?: boolean } = {}) {
  const calls: { fn: string; args: unknown[] }[] = [];
  const c: Conv = { id: 50, page_id: 1, external_id: 'c-1', source: 'inbox', customer_name: 'Lan', status: 'bot', draft_turn_id: null, ...conv };
  const rec = <T>(fn: string, ret: T) => async (...args: unknown[]) => (calls.push({ fn, args }), ret);
  const inbox = {
    pageKeyFor: rec('pageKeyFor', '100001'),
    ingest: rec('ingest', { conv: c, inserted, messageId: inserted ? 7 : null }),
    context: rec('context', [{ id: '7', from: 'customer', text: 'Whey gold giá bao nhiêu', at: new Date(T * 1000).toISOString() }]),
    setStatus: rec('setStatus', undefined),
    botHandoff: rec('botHandoff', true),
    setDraft: rec('setDraft', undefined),
    flagCheck: rec('flagCheck', undefined),
    insertOutgoing: rec('insertOutgoing', 70),
    markOutgoing: rec('markOutgoing', undefined),
    outgoingByKey: rec('outgoingByKey', null),
    customerMessageHandled: rec('customerMessageHandled', opts.handled ?? true),
    stillBotOwned: rec('stillBotOwned', opts.owned ?? true),
    handoffByExternal: rec('handoffByExternal', true),
    setCustomerName: rec('setCustomerName', undefined),
    setCustomerProfile: rec('setCustomerProfile', undefined),
    setAccountLogo: rec('setAccountLogo', undefined),
    startWaiting: rec('startWaiting', undefined),
    reopenByCustomer: rec('reopenByCustomer', conv.closed_from === 'staff' ? 'staff' : 'bot'),
  } as unknown as InboxRepo;
  return { inbox, calls, count: (fn: string) => calls.filter((x) => x.fn === fn).length, find: (fn: string) => calls.find((x) => x.fn === fn) };
}
function deps(inbox: InboxRepo, send: (r: unknown) => Promise<ReplyResult>, page = PAGES.fb_auto!, ai: Parameters<typeof aiRunner>[0] = 'price_ok'): { d: InboxDeps; f: ReturnType<typeof makeFakes> } {
  const f = makeFakes({ ai, pages: [{ ...page, platform: 'shopee' }] });
  return { d: { repo: f.deps.repo, inbox, send: send as InboxDeps['send'], runAi: f.deps.runAi, priceSourceFor: f.deps.priceSourceFor, now: () => new Date(T * 1000 + 5000), log: () => undefined }, f };
}
const row = (m: Partial<InboundMessage> = {}) => ({ id: 1, dedupe_key: 'k', pancake_page_id: PAGES.fb_auto!.pancake_page_id, event_type: 'inbox', attempts: 1, payload: { ...parseBridgeEvents('shopee', { events: [ev()] })[0]!, ...m } });

describe('hồ sơ khách và logo gian trong lúc xử lý tin', () => {
  const profile = vi.fn(async () => ({ name: 'Lan Meta', avatarUrl: 'https://platform-lookaside.fbsbx.com/a.jpg' }));
  const run = async (conv: Partial<ConversationRow>, extra: Partial<InboundMessage> = {}, withProfile = true) => {
    profile.mockClear();
    const ib = fakeInbox(conv);
    const { d } = deps(ib.inbox, vi.fn(async () => ({ ok: true as const, messageId: 'sp-9' })));
    await processInboxEvent(row(extra), withProfile ? { ...d, profile } : d);
    return ib;
  };
  it('chưa có tên và ảnh: một lượt hỏi nền tảng lấy cả hai', async () => {
    const ib = await run({ customer_name: null }, { customerName: null, customerId: 'psid-1' });
    expect(profile).toHaveBeenCalledTimes(1);
    expect(ib.find('setCustomerProfile')!.args).toEqual([50, 'Lan Meta', 'https://platform-lookaside.fbsbx.com/a.jpg']);
  });
  it('có tên, ảnh lấy cách đây 1 ngày: không hỏi lại', async () => {
    const ib = await run({ customer_avatar_at: new Date(T * 1000 + 5000 - 86_400_000) }, { customerId: 'psid-1' });
    expect(profile).not.toHaveBeenCalled();
    expect(ib.count('setCustomerProfile')).toBe(0);
  });
  it('ảnh quá 3 ngày hoặc chưa từng lấy: hỏi lại, giữ tên cũ', async () => {
    const old = await run({ customer_avatar_at: new Date(T * 1000 + 5000 - 4 * 86_400_000) }, { customerId: 'psid-1' });
    expect(profile).toHaveBeenCalledTimes(1);
    expect(old.count('setCustomerProfile')).toBe(1);
    await run({ customer_avatar_at: null }, { customerId: 'psid-1' });
    expect(profile).toHaveBeenCalledTimes(1);
  });
  it('kênh không có hàm hồ sơ (cầu nối) thì bỏ qua; tin nhân viên không kích hoạt hỏi', async () => {
    const ib = await run({ customer_avatar_at: null }, { customerId: 'b-1' }, false);
    expect(ib.count('setCustomerProfile')).toBe(0);
    await run({ customer_avatar_at: null }, { customerId: 'b-1', sender: 'staff' });
    expect(profile).not.toHaveBeenCalled();
  });
  it('sự kiện kèm accountLogo thì ghi logo gian', async () => {
    const ib = await run({}, { accountLogo: 'https://cf.shopee.vn/file/logo' });
    expect(ib.find('setAccountLogo')!.args).toEqual([1, 'https://cf.shopee.vn/file/logo']);
  });
});

describe('xử lý tin hộp thư', () => {
  it('Tự gửi: gửi qua kênh đúng một lần với khoá ổn định, ghi đã gửi', async () => {
    const ib = fakeInbox();
    const send = vi.fn(async () => ({ ok: true as const, messageId: 'sp-9' }));
    const { d, f } = deps(ib.inbox, send);
    const res = await processInboxEvent(row(), d);
    expect(res).toMatchObject({ status: 'done', outcome: 'sent' });
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0]).toMatchObject({ channel: 'shopee', account: 'gymplaza-viet-nam', conversationExternalId: 'c-1', replyToMessageId: 'm-1', idempotencyKey: 'bot:1:m-1', sentBy: 'bot' });
    expect(ib.find('markOutgoing')!.args).toEqual([70, 'sent', 'sp-9', null]);
    expect(f.turns.at(-1)).toMatchObject({ outcome: 'sent', conversation_id: '50' });
  });
  it('Nháp: không gửi, hội thoại sang chờ duyệt', async () => {
    const ib = fakeInbox();
    const send = vi.fn();
    const { d } = deps(ib.inbox, send, PAGES.fb_draft!);
    expect((await processInboxEvent({ ...row(), pancake_page_id: PAGES.fb_draft!.pancake_page_id }, d)).outcome).toBe('drafted');
    expect(send).not.toHaveBeenCalled();
    expect(ib.count('setDraft')).toBe(1);
  });
  it('nhân viên đang xử lý thì bot im, tin vẫn được lưu, giờ chờ bắt đầu tính nếu chưa ai nhận', async () => {
    const ib = fakeInbox({ status: 'staff' });
    const send = vi.fn();
    const { d } = deps(ib.inbox, send);
    expect((await processInboxEvent(row(), d)).reason).toBe('nhân viên đang xử lý hội thoại này');
    expect(ib.count('ingest')).toBe(1);
    expect(ib.count('startWaiting')).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });
  it('bot tự chuyển cho nhân viên (AI đề nghị): đi qua botHandoff để hội thoại nổi lên và có dòng báo trong khung chat', async () => {
    const ib = fakeInbox();
    const send = vi.fn();
    const { d } = deps(ib.inbox, send, PAGES.fb_auto!, 'handoff');
    expect((await processInboxEvent(row(), d)).outcome).toBe('handoff');
    expect(ib.find('botHandoff')!.args[0]).toBe(50);
    expect(String(ib.find('botHandoff')!.args[1])).not.toBe('');
    expect(ib.count('setStatus')).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });
  it('gian vừa bật bot (bot_takes_next): nhân viên còn giữ hội thoại thì tin tiếp theo của khách bot nhận lại và trả lời', async () => {
    const ib = fakeInbox({ status: 'staff', bot_takes_next: true });
    const send = vi.fn(async () => ({ ok: true as const, messageId: 'sp-9' }));
    const { d } = deps(ib.inbox, send);
    expect((await processInboxEvent(row(), d)).outcome).toBe('sent');
    expect(ib.find('setStatus')!.args).toEqual([50, 'bot']);
    expect(ib.count('startWaiting')).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('có cờ bot_takes_next nhưng bot đang không chạy được (gian tắt): nhân viên giữ tiếp, không đổi trạng thái', async () => {
    const ib = fakeInbox({ status: 'staff', bot_takes_next: true });
    const send = vi.fn();
    const { d } = deps(ib.inbox, send, { ...PAGES.fb_auto!, enabled: false });
    expect((await processInboxEvent(row(), d)).reason).toBe('nhân viên đang xử lý hội thoại này');
    expect(ib.count('setStatus')).toBe(0);
    expect(ib.count('startWaiting')).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });
  it('hội thoại nhân viên đã xong, gian vừa bật bot: khách nhắn lại thì bot trả lời', async () => {
    const ib = fakeInbox({ status: 'closed', closed_from: 'staff', bot_takes_next: true });
    (ib.inbox as unknown as { reopenByCustomer: unknown }).reopenByCustomer = async () => 'bot';
    const send = vi.fn(async () => ({ ok: true as const, messageId: 'sp-9' }));
    const { d } = deps(ib.inbox, send);
    expect((await processInboxEvent(row(), d)).outcome).toBe('sent');
  });
  it('khách nhắn lại hội thoại đã xong sau khi nhân viên xử lý: về "Chờ nhân viên", bot không trả lời dù đang tự gửi', async () => {
    const ib = fakeInbox({ status: 'closed', closed_from: 'staff' });
    const send = vi.fn();
    const { d } = deps(ib.inbox, send);
    const res = await processInboxEvent(row(), d);
    expect(res.reason).toBe('khách nhắn lại hội thoại đã xong: chờ nhân viên');
    expect(ib.count('reopenByCustomer')).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });
  it('khách nhắn lại hội thoại đã xong khi chỉ có bot xử lý: mở lại cho bot rồi bot trả lời', async () => {
    const ib = fakeInbox({ status: 'closed', closed_from: 'bot' });
    const send = vi.fn(async () => ({ ok: true as const, messageId: 'sp-9' }));
    const { d } = deps(ib.inbox, send);
    expect((await processInboxEvent(row(), d)).outcome).toBe('sent');
    expect(ib.count('reopenByCustomer')).toBe(1);
    expect(send).toHaveBeenCalledOnce();
  });
  it('nhân viên trả lời trên sàn: hội thoại sang nhân viên, nháp được ghi là bỏ', async () => {
    const ib = fakeInbox({ draft_turn_id: 9 });
    const { d, f } = deps(ib.inbox, vi.fn());
    const res = await processInboxEvent(row({ sender: 'staff', text: 'Dạ shop gửi ạ' }), d);
    expect(res.reason).toBe('nhân viên đã nhắn, bot nhường');
    expect(ib.find('setStatus')!.args[1]).toBe('staff');
    expect(ib.find('setStatus')!.args[2]).toMatchObject({ noWait: true });
    expect(f.staffActions).toEqual([{ turnId: 9, action: 'discarded', text: 'Dạ shop gửi ạ' }]);
  });
  it('tin cũ của cửa hàng do sàn đẩy về khi khách nhắn lại: chỉ lưu, hội thoại giữ nguyên, nháp không bị ghi là bỏ', async () => {
    const now = T * 1000 + 5000;
    const old = (ms: number) => new Date(now - ms).toISOString();
    // Tin gửi từ 38 ngày trước, giờ mới về: bot không nhường
    const ib = fakeInbox({ draft_turn_id: 9 });
    const { d, f } = deps(ib.inbox, vi.fn());
    const res = await processInboxEvent(row({ sender: 'staff', text: 'mk tham khảo sp này nha', at: old(38 * 86_400_000) }), d);
    expect(res).toMatchObject({ status: 'done', reason: 'tin cũ của cửa hàng do nền tảng đẩy về, chỉ lưu' });
    expect(ib.count('setStatus')).toBe(0);
    expect(f.staffActions).toEqual([]);
    // Vừa quá mốc 6 giờ cũng là tin cũ; trong mốc (kể cả về chậm cả tiếng) vẫn là nhân viên trả lời
    const justOver = fakeInbox();
    expect((await processInboxEvent(row({ sender: 'staff', at: old(OLD_SHOP_MESSAGE_MS + 1000) }), deps(justOver.inbox, vi.fn()).d)).reason).toBe('tin cũ của cửa hàng do nền tảng đẩy về, chỉ lưu');
    expect(justOver.count('setStatus')).toBe(0);
    const late = fakeInbox();
    expect((await processInboxEvent(row({ sender: 'staff', at: old(OLD_SHOP_MESSAGE_MS - 60_000) }), deps(late.inbox, vi.fn()).d)).reason).toBe('nhân viên đã nhắn, bot nhường');
    expect(late.find('setStatus')!.args[1]).toBe('staff');
    // Giờ gửi không đọc được: xử lý như tin nhân viên thường
    const bad = fakeInbox();
    expect((await processInboxEvent(row({ sender: 'staff', at: 'không rõ' }), deps(bad.inbox, vi.fn()).d)).reason).toBe('nhân viên đã nhắn, bot nhường');
  });
  it('tin "bot" Meta không khớp tin nào hộp thư đã gửi (app dùng chung gửi) thì coi như nhân viên, bot nhường', async () => {
    const ib = fakeInbox({}, true);
    const { d } = deps(ib.inbox, vi.fn());
    expect((await processInboxEvent(row({ channel: 'meta', sender: 'bot', text: 'Tin từ app khác' }), d)).reason).toBe('nhân viên đã nhắn, bot nhường');
    expect(ib.find('setStatus')!.args[1]).toBe('staff');
    // Tin bot của kênh cầu nối hoặc tin đã có thì vẫn chỉ xác nhận
    expect((await processInboxEvent(row({ sender: 'bot' }), deps(fakeInbox({}, true).inbox, vi.fn()).d)).reason).toBe('tin bot đã gửi, xác nhận');
  });
  it('sự kiện thử lại sau lỗi giữa chừng (tin đã lưu nhưng chưa có kết quả) thì vẫn trả lời', async () => {
    const ib = fakeInbox({}, false, { handled: false });
    const send = vi.fn(async () => ({ ok: true as const, messageId: 'sp-9' }));
    const { d } = deps(ib.inbox, send);
    expect((await processInboxEvent(row(), d)).outcome).toBe('sent');
    expect(send).toHaveBeenCalledOnce();
  });
  it('nhân viên nhận hội thoại trong lúc bot soạn thì bot không gửi chen', async () => {
    const ib = fakeInbox({}, true, { owned: false });
    const send = vi.fn();
    const { d, f } = deps(ib.inbox, send);
    expect((await processInboxEvent(row(), d)).reason).toBe('nhân viên đã nhận hội thoại');
    expect(send).not.toHaveBeenCalled();
    expect(f.turns.at(-1)).toMatchObject({ outcome: 'skipped' });
  });
  it('nhân viên gửi nguyên văn nháp trên sàn thì ghi là giữ nguyên', async () => {
    const ib = fakeInbox({ draft_turn_id: 9 });
    const { d, f } = deps(ib.inbox, vi.fn());
    d.draftTextOf = async () => 'Dạ shop gửi ạ';
    await processInboxEvent(row({ sender: 'staff', text: 'Dạ shop gửi ạ' }), d);
    expect(f.staffActions[0]).toMatchObject({ turnId: 9, action: 'verbatim' });
  });
  it('tin trùng thì không xử lý lại', async () => {
    const ib = fakeInbox({}, false);
    const send = vi.fn();
    const { d } = deps(ib.inbox, send);
    expect((await processInboxEvent(row(), d)).reason).toBe('tin đã có');
    expect(send).not.toHaveBeenCalled();
  });
  it('không rõ khách đã nhận chưa: không gửi lại, gắn cờ kiểm tay', async () => {
    const ib = fakeInbox();
    const { d } = deps(ib.inbox, async () => ({ ok: false, error: 'outcome_unknown', retryable: false, unknownOutcome: true }));
    expect((await processInboxEvent(row(), d)).outcome).toBe('error');
    expect(ib.count('flagCheck')).toBe(1);
    expect(ib.find('markOutgoing')!.args[1]).toBe('unknown');
  });
  it('lỗi tạm (mạng, cầu nối tắt): ném để thử lại; lần sau dùng lại tin gửi cũ cùng khoá', async () => {
    const ib = fakeInbox();
    const { d } = deps(ib.inbox, async () => ({ ok: false, error: 'network', retryable: true, unknownOutcome: false }));
    await expect(processInboxEvent(row(), d)).rejects.toBeInstanceOf(RetryableSendError);
    // Lần thử lại: tin đã lưu, chưa có kết quả, có tin gửi dở → gửi lại đúng câu cũ, không gọi AI (AI giả 'none' ném lỗi nếu bị gọi)
    const ib2 = fakeInbox({}, false, { handled: false });
    (ib2.inbox as unknown as { outgoingByKey: unknown }).outgoingByKey = async () => ({ id: 70, send_status: 'sending', external_id: null, text: 'Dạ giá 1.650.000đ ạ' });
    const send = vi.fn(async () => ({ ok: true as const, messageId: 'sp-9' }));
    const { d: d2 } = deps(ib2.inbox, send, PAGES.fb_auto!, 'none');
    expect((await processInboxEvent(row(), d2)).outcome).toBe('sent');
    expect(ib2.count('insertOutgoing')).toBe(0);
    expect(send.mock.calls[0]![0]).toMatchObject({ idempotencyKey: 'bot:1:m-1', text: 'Dạ giá 1.650.000đ ạ' });
  });
  it('sàn từ chối (vd chặn nội dung): chuyển nhân viên kèm lý do dễ hiểu', async () => {
    const ib = fakeInbox();
    const { d } = deps(ib.inbox, async () => ({ ok: false, error: 'platform_policy', retryable: false, unknownOutcome: false }));
    expect((await processInboxEvent(row(), d)).outcome).toBe('handoff');
    expect(ib.find('botHandoff')!.args).toEqual([50, 'sàn chặn nội dung (số điện thoại, link ngoài sàn…)']);
    expect(ib.count('setStatus')).toBe(0);
  });
  it('đã gửi trước đó cùng khoá thì bỏ qua', async () => {
    const ib = fakeInbox();
    (ib.inbox as unknown as { outgoingByKey: unknown }).outgoingByKey = async () => ({ id: 70, send_status: 'sent', external_id: 'sp-9', text: 'x' });
    const send = vi.fn();
    const { d } = deps(ib.inbox, send);
    expect((await processInboxEvent(row(), d)).reason).toBe('tin này đã gửi');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('webhook /hooks/shopee', () => {
  const app = new Hono().route('/hooks', hookRoutes);
  beforeEach(() => {
    vi.mocked(query).mockReset();
    process.env.BRIDGE_SHOPEE_SECRET = SECRET;
  });
  const post = (raw: string, sig?: string) => {
    const ts = String(Math.floor(Date.now() / 1000));
    return app.request('/hooks/shopee', { method: 'POST', body: raw, headers: { 'X-Bot-Timestamp': ts, 'X-Bot-Signature': sig ?? signBridge(SECRET, ts, raw) } });
  };
  it('sai chữ ký thì 401, không ghi', async () => {
    expect((await post(JSON.stringify({ events: [ev()] }), 'deadbeef')).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
  it('đúng chữ ký thì xếp hàng theo gian, gian chưa thêm thì bỏ chữ của khách', async () => {
    vi.mocked(query).mockResolvedValue([{ status: 'queued', pancake_page_id: 'shopee:gymplaza-viet-nam' }] as never);
    expect((await post(JSON.stringify({ events: [ev()] }))).status).toBe(200);
    const [sql, params] = vi.mocked(query).mock.calls[0]!;
    expect(sql).toContain("'inbox'");
    expect(sql).toContain("- 'text' - 'attachments' - 'customerName' - 'customerAvatar' - 'accountLogo' - 'customerId' - 'meta' - 'conversationId'");
    expect((params as unknown[]).slice(0, 3)).toEqual(['bridge:shopee:gymplaza-viet-nam:m-1', 'shopee', 'gymplaza-viet-nam']);
  });
  it('lỗi DB thì 500 để app sàn gửi lại', async () => {
    vi.mocked(query).mockImplementationOnce(() => Promise.reject({ message: 'db' }));
    expect((await post(JSON.stringify({ events: [ev()] }))).status).toBe(500);
  });
});

// ---- Zalo qua zalo-agent (bổ sung hợp đồng 02/12): OA bot chạy như kênh thường; nick cá nhân chỉ nhân viên trả lời ----
describe('cầu nối Zalo', () => {
  it('đọc sự kiện zalo_oa và zalo_personal: kênh zalo, bí danh trần, người ẩn danh giữ nguyên mã hội thoại', () => {
    const [oa] = parseBridgeEvents('zalo_oa', { events: [ev({ source: 'zalo_oa', account: 'oa_gymplaza', conversation_id: 'anon:123:456', meta: { buyer_name: 'Minh', message_type: 'text' } })] });
    expect(oa).toMatchObject({ channel: 'zalo', platform: 'zalo_oa', source: 'inbox', account: 'oa_gymplaza', conversationId: 'anon:123:456', customerName: 'Minh', dedupeKey: 'bridge:zalo_oa:oa_gymplaza:m-1' });
    const [me] = parseBridgeEvents('zalo_personal', { events: [ev({ source: 'zalo_personal', account: 'zalo_spl', attachments: [{ type: 'image', url: 'http://zalo.example/a.jpg' }] })] });
    expect(me).toMatchObject({ channel: 'zalo', platform: 'zalo_personal', account: 'zalo_spl', attachments: [{ type: 'image' }] });
    // Sự kiện ghi nguồn khác với đường dẫn thì bỏ
    expect(parseBridgeEvents('zalo_personal', { events: [ev({ source: 'zalo_oa', account: 'oa_gymplaza' })] })).toEqual([]);
  });

  it('gửi Zalo dùng khoá và địa chỉ zalo-agent; lỗi riêng của nick cá nhân có lời nhắn dễ hiểu', async () => {
    const { bridgeTarget } = await import('../src/channels/bridge/client.js');
    const { bridgeSourceOf, sendErrorNote } = await import('../src/inbox/send.js');
    expect(bridgeTarget('zalo_oa')).toEqual({ base: 'https://zalo.example', secret: SECRET });
    expect(bridgeTarget('zalo_personal')).toEqual({ base: 'https://zalo.example', secret: SECRET });
    expect(bridgeSourceOf('zalo', 'zalo_oa')).toBe('zalo_oa');
    expect(bridgeSourceOf('zalo', 'zalo_personal')).toBe('zalo_personal');
    for (const code of ['staff_only', 'daily_limit_reached', 'rate_limited']) expect(sendErrorNote(code)).not.toContain('gửi lỗi:');
    const seen: string[] = [];
    const fetchFn = (async (url: URL, init: RequestInit) => {
      seen.push(`${String(url)} ${JSON.parse(String(init.body)).sent_by}`);
      return new Response(JSON.stringify({ ok: false, error: 'rate_limited', retryable: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await bridgeReply({ source: 'zalo_personal', account: 'zalo_spl', conversationId: 'u-1', replyToMessageId: null, text: 'Dạ', idempotencyKey: 'k1', sentBy: 'staff' }, fetchFn);
    expect(r).toMatchObject({ ok: false, error: 'rate_limited', retryable: true });
    expect(seen).toEqual(['https://zalo.example/internal/bot/reply staff']);
  });

  function zaloDeps(ib: ReturnType<typeof fakeInbox>, send: (r: unknown) => Promise<ReplyResult>, mode: 'auto' | 'draft' = 'auto', enabled = true) {
    const zpage = { ...PAGES.fb_auto!, platform: 'zalo_personal' as const, mode_inbox: mode, enabled };
    const f = makeFakes({ ai: 'price_ok', pages: [zpage] });
    return { repo: f.deps.repo, inbox: ib.inbox, send: send as InboxDeps['send'], runAi: f.deps.runAi, priceSourceFor: f.deps.priceSourceFor, now: () => new Date(T * 1000 + 5000), log: () => undefined };
  }

  it('nick Zalo cá nhân: bot không soạn, không gửi; tin khách vào "Chờ nhân viên" kể cả khi gian bật Tự gửi hay đang tắt', async () => {
    for (const [mode, enabled] of [['auto', true], ['draft', true], ['auto', false]] as const) {
      const ib = fakeInbox();
      const send = vi.fn();
      const res = await processInboxEvent(row(), zaloDeps(ib, send, mode, enabled));
      expect(res.reason).toBe('Zalo cá nhân: chỉ nhân viên trả lời');
      expect(send).not.toHaveBeenCalled();
      expect(ib.count('setDraft')).toBe(0);
      expect(ib.find('setStatus')!.args).toEqual([50, 'staff', { handoffNote: 'Zalo cá nhân: nhân viên trả lời' }]);
    }
  });

  it('nick Zalo cá nhân: đang chờ thì tính giờ chờ; đã xong thì mở lại cho nhân viên', async () => {
    let ib = fakeInbox({ status: 'staff' });
    await processInboxEvent(row(), zaloDeps(ib, vi.fn()));
    expect(ib.count('startWaiting')).toBe(1);
    ib = fakeInbox({ status: 'closed', closed_from: 'bot' });
    await processInboxEvent(row(), zaloDeps(ib, vi.fn()));
    expect(ib.find('reopenByCustomer')!.args).toEqual([50, true]);
    expect(ib.count('setStatus')).toBe(0);
  });

  it('gian đang tắt (vd Zalo OA mới thêm): tin khách không để "bot đang trả lời" mà chuyển "Chờ nhân viên"', async () => {
    const ib = fakeInbox();
    const send = vi.fn();
    const deps = zaloDeps(ib, send, 'auto', false);
    const oa = { ...PAGES.fb_auto!, platform: 'zalo_oa' as const, enabled: false };
    const f = makeFakes({ ai: 'price_ok', pages: [oa] });
    const res = await processInboxEvent(row(), { ...deps, repo: f.deps.repo });
    expect(res.reason).toBe('page đang tắt');
    expect(send).not.toHaveBeenCalled();
    expect(ib.find('setStatus')!.args).toEqual([50, 'staff', { handoffNote: 'Bot không trả lời: page đang tắt' }]);
  });
});
