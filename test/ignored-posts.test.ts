// Bài đã đặt "Bỏ qua bình luận": bình luận mới của bài chỉ lưu, bot và luật bình luận không xử lý, hội thoại không vào Chờ nhân viên.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { notIgnoredPostSql } from '../src/inbox/ignored-posts.js';
import { processInboxEvent, type InboxDeps } from '../src/inbox/responder.js';
import type { ConversationRow, InboxRepo } from '../src/inbox/repo.js';
import type { InboundMessage } from '../src/inbox/types.js';
import { buildFilters, listQuery } from '../src/server/pk-conversation/list-filters.js';
import type { PageRow } from '../src/worker/repo.js';
import { aiRunner, makeFakes, PAGES } from './helpers/fakes.js';

const AT = '2026-12-06T10:00:00.000Z';
const comment: InboundMessage = {
  channel: 'meta', account: 'page-gvdd', platform: 'facebook', source: 'comment', conversationId: 'c:1_2', messageId: '1_2', sender: 'customer',
  text: 'Nhìn nó công nghiệp nghỉ', attachments: [], customerId: 'u-1', customerName: 'Gtaaa', at: AT, meta: { post_id: '352_119' }, dedupeKey: 'meta:facebook:c:1_2',
} as InboundMessage;

function run(ignored: boolean) {
  const page: PageRow = { ...PAGES.fb_auto!, channel_kind: 'meta', mode_comment: 'auto', bot: { id: 1, name: 'Bot', brand: 'Gymplaza', price_source: 'none', price_config_enc: null } };
  const f = makeFakes({ pages: [page] });
  const calls: string[] = [];
  const conv: ConversationRow = { id: 60, page_id: 1, external_id: 'c:1_2', source: 'comment', customer_name: 'Gtaaa', status: 'bot', draft_turn_id: null, customer_avatar_at: AT };
  const rec = <T>(fn: string, ret: T) => async () => (calls.push(fn), ret);
  const inbox = {
    ingest: rec('ingest', { conv, inserted: true, messageId: 9 }), context: rec('context', [{ id: '9', from: 'customer', text: comment.text, at: AT }]),
    setStatus: rec('setStatus', true), botHandoff: rec('botHandoff', true), setDraft: rec('setDraft', undefined), flagCheck: rec('flagCheck', undefined),
    insertOutgoing: rec('insertOutgoing', 70), markOutgoing: rec('markOutgoing', undefined), outgoingByKey: rec('outgoingByKey', null),
    customerMessageHandled: rec('customerMessageHandled', false), stillBotOwned: rec('stillBotOwned', true), setAccountLogo: rec('setAccountLogo', undefined),
    setCustomerProfile: rec('setCustomerProfile', undefined), startWaiting: rec('startWaiting', undefined), reopenByCustomer: rec('reopenByCustomer', 'bot'),
  } as unknown as InboxRepo;
  const commentRules = vi.fn(async () => ({ status: 'none' as const }));
  const postIgnored = vi.fn(async () => ignored);
  const runAi = vi.fn(aiRunner('price_ok'));
  const d: InboxDeps = {
    repo: f.deps.repo, inbox, send: vi.fn(async () => ({ ok: true as const, messageId: 'o' })), runAi, priceSourceFor: f.deps.priceSourceFor, now: () => new Date(AT), log: () => undefined,
    commentRules: commentRules as never, postIgnored,
  };
  const ev = { id: 1, dedupe_key: 'k', pancake_page_id: page.pancake_page_id, event_type: 'inbox', attempts: 1, payload: comment };
  return { result: processInboxEvent(ev, d), calls, commentRules, postIgnored, runAi };
}

describe('bài đã đặt bỏ qua bình luận', () => {
  it('bình luận mới của bài: chỉ lưu, không chạy luật bình luận, không gọi AI, không đổi trạng thái', async () => {
    const s = run(true);
    expect(await s.result).toMatchObject({ status: 'done', reason: 'bài đã đặt bỏ qua bình luận, chỉ lưu' });
    expect(s.postIgnored).toHaveBeenCalledWith(1, '352_119');
    expect(s.commentRules).not.toHaveBeenCalled();
    expect(s.runAi).not.toHaveBeenCalled();
    expect(s.calls).toEqual(['ingest']);
  });
  it('bài không bỏ qua: xử lý như thường', async () => {
    const s = run(false);
    await s.result;
    expect(s.commentRules).toHaveBeenCalledOnce();
  });
  it('danh sách hội thoại loại bình luận của bài bỏ qua, trừ khi đang lọc đích danh theo bài viết', () => {
    const base = { params: [1], me: 1, scopeSql: 'TRUE', unreadExpr: '0', starredExpr: 'FALSE' };
    expect(buildFilters(listQuery.parse({}), base).where).toContain(notIgnoredPostSql('c'));
    expect(buildFilters(listQuery.parse({ kind: 'comment', source: 'post' }), base).where).toContain(notIgnoredPostSql('c'));
    expect(buildFilters(listQuery.parse({ source: 'post', source_ids: '352_119' }), base).where).not.toContain('post_prefs');
  });
});
