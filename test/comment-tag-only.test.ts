// Bình luận Facebook chỉ tag bạn bè ở gian bật "Tự động bỏ qua bình luận tag bạn bè": chỉ lưu, không luật bình luận, không AI, không đổi trạng thái.
// Phần ghi cờ và đếm chưa đọc trên Postgres thật: test/db/comment-hide.int.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { metaCommentTags } from '../src/channels/meta/comment-actions.js';
import { isTagOnly } from '../src/inbox/comment-classify.js';
import { processInboxEvent, type InboxDeps } from '../src/inbox/responder.js';
import type { ConversationRow, InboxRepo } from '../src/inbox/repo.js';
import type { InboundMessage } from '../src/inbox/types.js';
import type { PageRow } from '../src/worker/repo.js';
import { aiRunner, makeFakes, PAGES } from './helpers/fakes.js';

const AT = '2026-12-06T10:00:00.000Z';
const comment: InboundMessage = {
  channel: 'meta', account: 'page-1', platform: 'facebook', source: 'comment', conversationId: 'c:1_2', messageId: '1_2', sender: 'customer',
  text: 'Trần Văn An Lê Thị Bình', attachments: [], customerId: 'u-1', customerName: 'Khách', at: AT, meta: { post_id: '352_119' }, dedupeKey: 'meta:facebook:c:1_2',
} as InboundMessage;

function run(tagOnly: boolean, over: Partial<InboundMessage> = {}, platform = 'facebook') {
  const page: PageRow = { ...PAGES.fb_auto!, platform, channel_kind: 'meta', mode_comment: 'auto', bot: { id: 1, name: 'Bot', brand: 'Cửa hàng', price_source: 'none', price_config_enc: null } };
  const f = makeFakes({ pages: [page] });
  const calls: string[] = [];
  const conv: ConversationRow = { id: 60, page_id: 1, external_id: 'c:1_2', source: 'comment', customer_name: 'Khách', status: 'bot', draft_turn_id: null, customer_avatar_at: AT };
  const rec = <T>(fn: string, ret: T) => async () => (calls.push(fn), ret);
  const inbox = {
    ingest: rec('ingest', { conv, inserted: true, messageId: 9 }), context: rec('context', [{ id: '9', from: 'customer', text: comment.text, at: AT }]),
    setStatus: rec('setStatus', true), botHandoff: rec('botHandoff', true), setDraft: rec('setDraft', undefined), flagCheck: rec('flagCheck', undefined),
    insertOutgoing: rec('insertOutgoing', 70), markOutgoing: rec('markOutgoing', undefined), outgoingByKey: rec('outgoingByKey', null),
    customerMessageHandled: rec('customerMessageHandled', false), stillBotOwned: rec('stillBotOwned', true), setAccountLogo: rec('setAccountLogo', undefined),
    setCustomerProfile: rec('setCustomerProfile', undefined), startWaiting: rec('startWaiting', undefined), reopenByCustomer: rec('reopenByCustomer', 'bot'),
  } as unknown as InboxRepo;
  const commentRules = vi.fn(async () => ({ status: 'none' as const }));
  const tagOnlyDep = vi.fn(async () => tagOnly);
  const autoHide = vi.fn(async () => ({ outcome: 'not_matched' as const }));
  const runAi = vi.fn(aiRunner('price_ok'));
  const d: InboxDeps = {
    repo: f.deps.repo, inbox, send: vi.fn(async () => ({ ok: true as const, messageId: 'o' })), runAi, priceSourceFor: f.deps.priceSourceFor, now: () => new Date(AT), log: () => undefined,
    commentRules: commentRules as never, tagOnly: tagOnlyDep, autoHide,
  };
  const ev = { id: 1, dedupe_key: 'k', pancake_page_id: page.pancake_page_id, event_type: 'inbox', attempts: 1, payload: { ...comment, ...over } };
  return { result: processInboxEvent(ev, d), calls, commentRules, tagOnlyDep, autoHide, runAi };
}

describe('bình luận chỉ tag bạn bè trong luồng nhận tin', () => {
  it('đúng là chỉ tag: chỉ lưu, không tự ẩn, không luật bình luận, không AI, không đổi trạng thái', async () => {
    const s = run(true);
    expect(await s.result).toMatchObject({ status: 'done', reason: 'bình luận chỉ tag bạn bè, chỉ lưu' });
    expect(s.tagOnlyDep).toHaveBeenCalledWith({ pageId: 1, account: 'page-1', commentId: '1_2', messageRowId: 9, text: comment.text });
    expect(s.autoHide).not.toHaveBeenCalled();
    expect(s.commentRules).not.toHaveBeenCalled();
    expect(s.runAi).not.toHaveBeenCalled();
    expect(s.calls).toEqual(['ingest']);
  });
  it('không phải chỉ tag: xử lý như thường', async () => {
    const s = run(false);
    await s.result;
    expect(s.tagOnlyDep).toHaveBeenCalledOnce();
    expect(s.commentRules).toHaveBeenCalledOnce();
  });
  it('bình luận kèm ảnh, bình luận Instagram, tin nhắn, tin của page: không hỏi tag', async () => {
    for (const s of [
      run(true, { attachments: [{ type: 'image', url: 'https://x/a.png' }] } as Partial<InboundMessage>),
      run(true, { platform: 'instagram' } as Partial<InboundMessage>, 'instagram'),
      run(true, { source: 'inbox', conversationId: 'm:9' } as Partial<InboundMessage>),
      run(true, { sender: 'staff' } as Partial<InboundMessage>),
    ]) {
      await s.result;
      expect(s.tagOnlyDep).not.toHaveBeenCalled();
    }
  });
  it('bước hỏi tag ném lỗi: bình luận vẫn được xử lý như thường', async () => {
    const s = run(false);
    s.tagOnlyDep.mockRejectedValueOnce(new Error('meta down'));
    await s.result;
    expect(s.commentRules).toHaveBeenCalledOnce();
  });
});

describe('isTagOnly', () => {
  const tag = (message: string, name: string, from = 0) => ({ offset: message.indexOf(name, from), length: name.length, name });
  it('chỉ gồm tag, kèm biểu tượng cảm xúc, dấu câu, khoảng trắng: đúng', () => {
    const a = 'Trần Văn An';
    expect(isTagOnly(a, [tag(a, 'Trần Văn An')])).toBe(true);
    const b = 'Trần Văn An Lê Thị Bình 😍😍 !!!';
    expect(isTagOnly(b, [tag(b, 'Trần Văn An'), tag(b, 'Lê Thị Bình')])).toBe(true);
    const c = '😂 Nguyễn Đức, Lê Thị Bình\n';
    expect(isTagOnly(c, [tag(c, 'Lê Thị Bình'), tag(c, 'Nguyễn Đức')])).toBe(true);
  });
  it('còn chữ hoặc số ngoài tag: sai', () => {
    const a = 'Trần Văn An shop còn hàng không';
    expect(isTagOnly(a, [tag(a, 'Trần Văn An')])).toBe(false);
    const b = 'Trần Văn An 2 hộp';
    expect(isTagOnly(b, [tag(b, 'Trần Văn An')])).toBe(false);
    const c = 'Lê Thị Bình vào xem Trần Văn An';
    expect(isTagOnly(c, [tag(c, 'Lê Thị Bình'), tag(c, 'Trần Văn An')])).toBe(false);
  });
  it('không có tag, hoặc vị trí tag không khớp tên trong câu, hoặc tag chồng nhau: sai (không chắc thì không bỏ qua)', () => {
    expect(isTagOnly('Trần Văn An', [])).toBe(false);
    expect(isTagOnly('😍', [])).toBe(false);
    expect(isTagOnly('Trần Văn An', [{ offset: 1, length: 11, name: 'Trần Văn An' }])).toBe(false);
    expect(isTagOnly('Trần Văn An', [{ offset: 0, length: 11, name: 'Trần Văn An' }, { offset: 5, length: 6, name: 'Văn An' }])).toBe(false);
    expect(isTagOnly('Trần Văn An', [{ offset: Number.NaN, length: 11, name: 'Trần Văn An' }])).toBe(false);
  });
});

describe('metaCommentTags', () => {
  const cred = async () => ({ token: 'page-token', facebookPageId: '555' });
  it('một lượt GET tới bình luận với fields=message,message_tags, token nằm ở header', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ id: '1_2', message: 'Trần Văn An', message_tags: [{ id: '9', name: 'Trần Văn An', type: 'user', offset: 0, length: 11 }] })));
    expect(await metaCommentTags('555', '1_2', { credentialFor: cred, fetchFn: f as unknown as typeof fetch })).toEqual({ message: 'Trần Văn An', tags: [{ offset: 0, length: 11, name: 'Trần Văn An' }] });
    expect(f).toHaveBeenCalledOnce();
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/1_2\?fields=message,message_tags$/);
    expect(url).not.toContain('page-token');
    expect(init.method).toBeUndefined();
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer page-token');
  });
  it('bình luận không có tag: mảng rỗng; Meta lỗi, chưa nối app, đứt mạng: null', async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify({ id: '1_2', message: 'còn hàng không' })));
    expect(await metaCommentTags('555', '1_2', { credentialFor: cred, fetchFn: ok as unknown as typeof fetch })).toEqual({ message: 'còn hàng không', tags: [] });
    const bad = vi.fn(async () => new Response(JSON.stringify({ error: { code: 100 } }), { status: 400 }));
    expect(await metaCommentTags('555', '1_2', { credentialFor: cred, fetchFn: bad as unknown as typeof fetch })).toBeNull();
    expect(await metaCommentTags('555', '1_2', { credentialFor: async () => null, fetchFn: ok as unknown as typeof fetch })).toBeNull();
    const down = vi.fn(async () => { throw new Error('ECONNRESET'); });
    expect(await metaCommentTags('555', '1_2', { credentialFor: cred, fetchFn: down as unknown as typeof fetch })).toBeNull();
  });
});
