// Luật "bình luận → nhắn riêng": khớp từ khoá tiếng Việt (dấu, hoa thường, nguyên từ), chọn luật theo ưu tiên, lọc bài viết,
// dựng câu, kiểm câu chữ khi lưu, gọi Meta đúng địa chỉ, và chỗ nối vào xử lý tin (tin lịch sử, tạm dừng, gửi lại webhook).
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { metaHideComment, metaPrivateReply, metaPublicReply } from '../src/channels/meta/comment-actions.js';
import { autoInboxMatches, cleanKeywords, keywordMatches, parseLimits, type EnqueueResult } from '../src/inbox/comment-rules.js';
import { processInboxEvent, type InboxDeps } from '../src/inbox/responder.js';
import type { ConversationRow, InboxRepo } from '../src/inbox/repo.js';
import type { InboundMessage } from '../src/inbox/types.js';
import { handoffNote, pausedReason } from '../src/worker/comment-rule-sender.js';
import { makeFakes, PAGES, routerResult } from './helpers/fakes.js';
import { applyDisclosure } from '../src/worker/pipeline.js';
import { buildSystemPrompt, DEFAULT_COMMENT_RULES, disclosure, hasCommentRules, introLine, stripDisclosure, TIKTOK_COMMENT_CHARS } from '../src/worker/prompt.js';
import { TIKTOK_COMMENT_MAX } from '../src/inbox/send.js';
import type { AiReply, KbItem } from '../src/shared/types.js';

describe('khớp từ khoá tiếng Việt', () => {
  it('không phân biệt hoa thường và dấu, khớp nguyên từ', () => {
    expect(keywordMatches('Giá bao nhiêu vậy shop?', 'giá')).toBe(true);
    expect(keywordMatches('GIA SAO SHOP', 'giá')).toBe(true);
    expect(keywordMatches('gia sao', 'GIÁ')).toBe(true);
    expect(keywordMatches('giá:', 'gia')).toBe(true);
    expect(keywordMatches('áo giáp đẹp', 'giá')).toBe(false);
    expect(keywordMatches('giaaa', 'gia')).toBe(false);
    expect(keywordMatches('xin giá', '')).toBe(false);
    expect(keywordMatches('', 'giá')).toBe(false);
  });

  it('chữ đ và chuỗi tổ hợp (NFD) cũng khớp', () => {
    expect(keywordMatches('Đổi size được không', 'doi')).toBe(true);
    expect(keywordMatches('doi size duoc ko', 'đổi')).toBe(true);
    expect(keywordMatches('Giá'.normalize('NFD'), 'giá'.normalize('NFC'))).toBe(true);
  });

  it('cụm nhiều từ phải liền nhau, khoảng trắng và dấu câu ở giữa không tính', () => {
    expect(keywordMatches('Shop còn   hàng không?', 'còn hàng')).toBe(true);
    expect(keywordMatches('con hang ko shop', 'còn hàng')).toBe(true);
    expect(keywordMatches('còn, hàng', 'còn hàng')).toBe(true);
    expect(keywordMatches('còn size M hàng', 'còn hàng')).toBe(false);
  });

  it('mặc định không phân biệt dấu (giá khớp cả giả, già); bật "khớp đúng dấu" thì phải đúng dấu, vẫn không phân biệt hoa thường', () => {
    expect(keywordMatches('hàng giả à?', 'giá')).toBe(true);
    expect(keywordMatches('hàng giả à?', 'giá', true)).toBe(false);
    expect(keywordMatches('GIÁ bao nhiêu', 'giá', true)).toBe(true);
    expect(keywordMatches('Giá'.normalize('NFD'), 'giá', true)).toBe(true);
    expect(keywordMatches('gia bao nhieu', 'giá', true)).toBe(false);
    expect(autoInboxMatches({ match_all: false, keywords: ['giá'], match_accents: true }, 'hàng già rồi')).toBe(false);
    expect(autoInboxMatches({ match_all: false, keywords: ['giá'], match_accents: false }, 'hàng già rồi')).toBe(true);
    expect(autoInboxMatches({ match_all: true, keywords: [], match_accents: false }, 'bất kỳ')).toBe(true);
  });

  it('chuẩn hoá từ khoá khi lưu: bỏ trống, bỏ trùng theo bản không dấu', () => {
    expect(cleanKeywords([' giá ', 'Giá', 'gia', '', '  ', '!!', 'còn  hàng'])).toEqual(['giá', 'còn hàng']);
  });
});

describe('giới hạn gian và ghi chú chuyển nhân viên', () => {
  it('ghi chú chuyển nhân viên khi Auto inbox không gửi được', () => {
    expect(handoffNote({ status: 'failed', error: 'nhắn riêng lỗi: x' })).toBe('Auto inbox không gửi được: nhắn riêng lỗi: x');
    expect(handoffNote({ status: 'skipped', error: null })).toContain('bỏ qua');
  });
  it('giới hạn gian: giá trị hỏng về mặc định 1 giây, 5.000 lượt', () => {
    expect(parseLimits(undefined)).toEqual({ gap_seconds: 1, daily_cap: 5000 });
    expect(parseLimits({ gap_seconds: 10, daily_cap: 50 })).toEqual({ gap_seconds: 10, daily_cap: 50 });
    expect(parseLimits({ gap_seconds: 0, daily_cap: 99999 })).toEqual({ gap_seconds: 1, daily_cap: 5000 });
    expect(parseLimits({ gap_seconds: 30, daily_cap: 20000 })).toEqual({ gap_seconds: 30, daily_cap: 20000 });
  });
  it('tạm dừng: chỉ nút khẩn cấp; bot của gian tắt hay dữ liệu cũ global_paused=true không làm dừng', () => {
    expect(pausedReason({ global_kill: false })).toBeNull();
    expect(pausedReason({ global_kill: true })).toContain('khẩn');
    expect(pausedReason({ global_kill: false, global_paused: true } as never)).toBeNull();
  });
});

describe('gọi Meta cho bình luận', () => {
  const ok = (body: unknown) => vi.fn(async (_u: unknown, _i?: unknown) => new Response(JSON.stringify(body), { status: 200 }));
  const deps = (fetchFn: ReturnType<typeof ok>) => ({ credentialFor: async () => ({ token: 'tok', facebookPageId: 'fbpage' }), fetchFn: fetchFn as unknown as typeof fetch });
  const callOf = (f: ReturnType<typeof ok>) => ({ url: String(f.mock.calls[0]![0]), body: JSON.parse(String((f.mock.calls[0]![1] as RequestInit).body)) });

  it('nhắn riêng: POST /{page}/messages, recipient.comment_id, trả mã tin và mã khách trên Messenger/Instagram', async () => {
    const f = ok({ recipient_id: 'psid', message_id: 'm_1' });
    expect(await metaPrivateReply('igacc', 'c_9', 'chào', deps(f))).toEqual({ ok: true, messageId: 'm_1', recipientId: 'psid' });
    const c = callOf(f);
    expect(c.url).toMatch(/\/fbpage\/messages$/);
    expect(c.body).toEqual({ recipient: { comment_id: 'c_9' }, message: { text: 'chào' } });
    expect((f.mock.calls[0]![1] as RequestInit & { headers: Record<string, string> }).headers.Authorization).toBe('Bearer tok');
  });
  it('trả lời công khai: Facebook vào chính bình luận, Instagram vào bình luận cấp 1', async () => {
    const fb = ok({ id: 'r1' });
    await metaPublicReply('facebook', 'acc', '1_2', '1_1', 'đã inbox', deps(fb));
    expect(callOf(fb).url).toMatch(/\/1_2\/comments$/);
    const ig = ok({ id: 'r2' });
    await metaPublicReply('instagram', 'acc', '77', '70', 'đã inbox', deps(ig));
    expect(callOf(ig).url).toMatch(/\/70\/replies$/);
    expect(callOf(ig).body).toEqual({ message: 'đã inbox' });
  });
  it('ẩn: Facebook is_hidden, Instagram hide', async () => {
    const fb = ok({ success: true });
    await metaHideComment('facebook', 'acc', '1_2', deps(fb));
    expect(callOf(fb).body).toEqual({ is_hidden: true });
    const ig = ok({ success: true });
    await metaHideComment('instagram', 'acc', '77', deps(ig));
    expect(callOf(ig).body).toEqual({ hide: true });
  });
  it('lỗi Meta phân loại như gửi tin: quá giới hạn thử lại được, đã nhắn riêng rồi thì không', async () => {
    const err = (code: number, sub?: number) => vi.fn(async () => new Response(JSON.stringify({ error: { code, error_subcode: sub } }), { status: 400 }));
    expect(await metaPrivateReply('a', 'c', 't', deps(err(4) as never))).toMatchObject({ ok: false, error: 'meta_rate_limit', retryable: true });
    expect(await metaPrivateReply('a', 'c', 't', deps(err(10, 2018278) as never))).toMatchObject({ ok: false, error: 'meta_outside_window', retryable: false });
    expect(await metaPrivateReply('a', 'c', 't', { credentialFor: async () => null })).toMatchObject({ ok: false, error: 'meta_not_connected' });
  });
});

// ---- Chỗ nối vào xử lý tin ----
function fakeInbox() {
  const c: ConversationRow = { id: 60, page_id: 1, external_id: 'c:1_9', source: 'comment', customer_name: 'Lan', status: 'bot', draft_turn_id: null };
  const calls: string[] = [];
  const rec = <T>(fn: string, ret: T) => async () => (calls.push(fn), ret);
  const inbox = {
    ingest: rec('ingest', { conv: c, inserted: true, messageId: 7 }), applyBackfillState: rec('applyBackfillState', true), setAccountLogo: rec('setAccountLogo', undefined),
    customerMessageHandled: rec('customerMessageHandled', false), setStatus: rec('setStatus', true), startWaiting: rec('startWaiting', undefined),
    reopenByCustomer: rec('reopenByCustomer', 'bot'), outgoingByKey: rec('outgoingByKey', null), context: rec('context', []), setDraft: rec('setDraft', undefined),
    stillBotOwned: rec('stillBotOwned', true), insertOutgoing: rec('insertOutgoing', 70), markOutgoing: rec('markOutgoing', undefined), flagCheck: rec('flagCheck', undefined),
    setCustomerProfile: rec('setCustomerProfile', undefined),
  } as unknown as InboxRepo;
  return { inbox, calls };
}
const comment = (over: Partial<InboundMessage> = {}): InboundMessage => ({
  channel: 'meta', account: 'fbpage', platform: 'facebook', source: 'comment', conversationId: 'c:1_9', messageId: '1_9', sender: 'customer', text: 'giá bao nhiêu shop',
  attachments: [], customerId: 'u1', customerName: 'Lan', at: '2026-11-23T09:59:00.000Z', meta: { post_id: '1_1' }, dedupeKey: 'meta:facebook:c:1_9', ...over,
});
function run(m: InboundMessage, rules: (r: EnqueueResult) => EnqueueResult, settings: Record<string, unknown> = {}, page = PAGES.fb_auto!) {
  const ib = fakeInbox();
  const f = makeFakes({ ai: 'price_ok', pages: [page], settings });
  const send = vi.fn(async () => ({ ok: true as const, messageId: 'x' }));
  const commentRules = vi.fn(async () => rules({ status: 'queued', rule: { id: null, name: 'Auto inbox' } }));
  const deps: InboxDeps = { repo: f.deps.repo, inbox: ib.inbox, send, runAi: f.deps.runAi, priceSourceFor: f.deps.priceSourceFor, now: () => new Date('2026-11-23T10:00:00Z'), log: () => undefined, commentRules };
  const ev = { id: 1, dedupe_key: m.dedupeKey, pancake_page_id: page.pancake_page_id, event_type: 'inbox', attempts: 1, payload: m };
  return { result: processInboxEvent(ev, deps), commentRules, send, f };
}

describe('bot trả lời bình luận công khai', () => {
  /** Chạy một bình luận với câu trả lời AI cho sẵn; trả kết quả, lệnh gửi và các lượt đã ghi */
  const withAi = (m: InboundMessage, reply: Partial<AiReply>, isFirst = true) => {
    const ib = fakeInbox();
    Object.assign(ib.inbox, { botHandoff: async () => void ib.calls.push('botHandoff') });
    const f = makeFakes({ ai: 'none', pages: [PAGES.fb_auto!], settings: {} });
    const send = vi.fn(async () => ({ ok: true as const, messageId: 'x' }));
    const prompts: string[] = [];
    const runAi: InboxDeps['runAi'] = async (input) => {
      prompts.push(JSON.stringify(input.messages));
      return routerResult({ tra_loi: '', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '', ...reply });
    };
    const repo = { ...f.deps.repo, hasPriorBotTurn: async () => !isFirst };
    const deps: InboxDeps = { repo, inbox: ib.inbox, send, runAi, priceSourceFor: f.deps.priceSourceFor, now: () => new Date('2026-11-23T10:00:00Z'), log: () => undefined };
    const ev = { id: 1, dedupe_key: m.dedupeKey, pancake_page_id: PAGES.fb_auto!.pancake_page_id, event_type: 'inbox', attempts: 1, payload: m };
    return { result: processInboxEvent(ev, deps), send, f, ib, prompts };
  };

  it('bình luận không hỏi gì, AI để trống câu trả lời: bot im lặng, không gửi, không soạn nháp, không chuyển nhân viên', async () => {
    const r = withAi(comment({ text: 'moá nó đã' }), { tra_loi: '', ly_do: 'bình luận không cần trả lời' });
    expect(await r.result).toMatchObject({ status: 'done', outcome: 'skipped', reason: 'bình luận không cần trả lời' });
    expect(r.send).not.toHaveBeenCalled();
    expect(r.f.turns).toHaveLength(1);
    expect(r.f.turns[0]).toMatchObject({ outcome: 'skipped', outcome_reason: 'bình luận không cần trả lời' });
    expect(r.ib.calls).not.toContain('setDraft');
    expect(r.ib.calls).not.toContain('insertOutgoing');
  });

  it('AI chỉ chép câu tự giới thiệu: coi như không có gì để nói, bot im lặng (không đăng câu giới thiệu dưới bài)', async () => {
    const r = withAi(comment({ text: 'moá nó đã' }), { tra_loi: 'Em là trợ lý tự động của Gymplaza Mẫu. Cần gặp nhân viên, anh/chị cứ nhắn "gặp nhân viên" ạ.' });
    expect(await r.result).toMatchObject({ outcome: 'skipped' });
    expect(r.send).not.toHaveBeenCalled();
  });

  it('bình luận có hỏi: trả lời thẳng, lượt đầu cũng không gắn câu tự giới thiệu; lời dặn AI nêu luật bình luận, không bảo mở đầu bằng câu giới thiệu', async () => {
    const r = withAi(comment({ text: 'shop ở đâu vậy' }), { tra_loi: 'Dạ cửa hàng ở 12 Phố Mẫu, mở 8:00 đến 21:00 ạ.' });
    expect(await r.result).toMatchObject({ outcome: 'sent' });
    expect(r.f.turns[0]!.draft_text).toBe('Dạ cửa hàng ở 12 Phố Mẫu, mở 8:00 đến 21:00 ạ.');
    expect(r.prompts[0]).toContain('bình luận công khai dưới bài đăng');
    expect(r.prompts[0]).not.toContain('mở đầu bằng câu');
  });

  it('bình luận phàn nàn, AI đề nghị nhân viên: chuyển nhân viên, không tự trả lời', async () => {
    const r = withAi(comment({ text: 'mua hàng lỗi không ai trả lời' }), { tra_loi: '', can_nhan_vien: true, ly_do: 'khách phàn nàn' });
    expect(await r.result).toMatchObject({ outcome: 'handoff' });
    expect(r.send).not.toHaveBeenCalled();
    expect(r.ib.calls).toContain('botHandoff');
  });
});

describe('câu tự giới thiệu của bot theo kênh', () => {
  it('tin nhắn riêng: lượt đầu mở bằng lời giới thiệu đứng riêng một đoạn rồi mới tới câu trả lời; bình luận công khai: không gắn, và gỡ nếu AI lỡ chép', () => {
    const intro = disclosure('Gian Mẫu');
    expect(intro).toBe('Em là nhân viên tư vấn tự động của Gian Mẫu. Cần gặp nhân viên, anh/chị cứ nhắn "gặp nhân viên" ạ.');
    expect(applyDisclosure('Dạ còn hàng ạ.', 'Gian Mẫu', true, 'inbox')).toBe(`${intro}\n\nDạ còn hàng ạ.`);
    expect(applyDisclosure('Dạ còn hàng ạ.', 'Gian Mẫu', true)).toBe(`${intro}\n\nDạ còn hàng ạ.`);
    expect(applyDisclosure('Dạ còn hàng ạ.', 'Gian Mẫu', true, 'private_reply')).toBe(`${intro}\n\nDạ còn hàng ạ.`);
    // AI lỡ chép lời giới thiệu (cách viết mới hoặc cũ) dính liền câu trả lời: gỡ ra, lời mở đầu chỉ xuất hiện một lần, đúng câu chữ
    expect(applyDisclosure(`${intro} Dạ còn hàng ạ.`, 'Gian Mẫu', true)).toBe(`${intro}\n\nDạ còn hàng ạ.`);
    expect(applyDisclosure('Em là trợ lý tự động của Gian Mẫu. Cần gặp nhân viên, anh/chị cứ nhắn "gặp nhân viên" ạ. Dạ còn hàng ạ.', 'Gian Mẫu', true)).toBe(`${intro}\n\nDạ còn hàng ạ.`);
    // Tên gian có dấu chấm: gỡ trọn câu, không để sót nửa tên
    const dotted = disclosure('Ten.vn - Dinh Dưỡng');
    expect(applyDisclosure(`${dotted} Dạ còn hàng ạ.`, 'Ten.vn - Dinh Dưỡng', true)).toBe(`${dotted}\n\nDạ còn hàng ạ.`);
    expect(applyDisclosure(`${dotted} Dạ còn hàng ạ.`, 'Ten.vn - Dinh Dưỡng', true, 'comment')).toBe('Dạ còn hàng ạ.');
    // Không phải lượt đầu: giữ nguyên
    expect(applyDisclosure('Dạ còn hàng ạ.', 'Gian Mẫu', false)).toBe('Dạ còn hàng ạ.');
    expect(applyDisclosure('Dạ còn hàng ạ.', 'Gian Mẫu', true, 'comment')).toBe('Dạ còn hàng ạ.');
    expect(applyDisclosure(`${intro} Dạ còn hàng ạ.`, 'Gian Mẫu', true, 'comment')).toBe('Dạ còn hàng ạ.');
    expect(stripDisclosure(disclosure('Gymplaza Offical'))).toBe('');
  });
  it('sổ tay có mục Bình luận: lượt bình luận làm theo sổ tay, không dùng cách phân loại mặc định; chưa có thì dùng mặc định', () => {
    const kbItem = (over: Partial<KbItem>): KbItem => ({ id: 1, bot_id: 1, section: 'comment', title: 'Phân loại bình luận', body: 'Bình luận khoe thành tích: khen lại một câu.', keywords: [], status: 'active', ...over } as KbItem);
    expect(hasCommentRules([kbItem({})])).toBe(true);
    expect(hasCommentRules([kbItem({ status: 'disabled' })])).toBe(false);
    expect(hasCommentRules([kbItem({ section: 'tone' })])).toBe(false);
    const fromKb = introLine('comment', 'tiktok', 'Gian Mẫu', true, true);
    expect(fromKb).toContain('mục BÌNH LUẬN CÔNG KHAI của sổ tay');
    expect(fromKb).not.toContain(DEFAULT_COMMENT_RULES);
    // Phần cố định vẫn còn: cách báo im lặng, không tự giới thiệu, giới hạn ký tự của TikTok
    expect(fromKb).toContain('tra_loi là chuỗi rỗng');
    expect(fromKb).toContain('Không tự giới thiệu');
    expect(fromKb).toContain(`tối đa ${TIKTOK_COMMENT_MAX} ký tự`);
    expect(introLine('comment', 'facebook', 'Gian Mẫu', true)).toContain(DEFAULT_COMMENT_RULES);
    // Mục Bình luận nằm trong phần sổ tay gửi cho AI, đúng tên mục mà lời dặn nhắc tới
    const sys = buildSystemPrompt([kbItem({})]);
    expect(sys).toContain('# BÌNH LUẬN CÔNG KHAI');
    expect(sys).toContain('Bình luận khoe thành tích: khen lại một câu.');
  });

  it('lời dặn cho bình luận TikTok nêu giới hạn ký tự, khớp giới hạn của kênh gửi', () => {
    expect(TIKTOK_COMMENT_CHARS).toBe(TIKTOK_COMMENT_MAX);
    expect(introLine('comment', 'tiktok', 'Gian Mẫu', true)).toContain(`tối đa ${TIKTOK_COMMENT_MAX} ký tự`);
    expect(introLine('comment', 'facebook', 'Gian Mẫu', true)).not.toContain('ký tự');
    // Lời mở đầu do hệ thống gắn: AI được dặn không tự viết
    expect(introLine('inbox', 'facebook', 'Gian Mẫu', true)).toContain('Không viết câu tự giới thiệu');
    expect(introLine('inbox', 'facebook', 'Gian Mẫu', false)).toContain('không cần giới thiệu lại');
  });
});

describe('bình luận mới vào hộp thư', () => {
  it('khớp luật: xếp nhắn riêng, bot AI không trả lời thêm bình luận này', async () => {
    const r = run(comment(), (x) => x);
    expect(await r.result).toMatchObject({ status: 'done', reason: expect.stringContaining('đã xếp nhắn riêng') });
    expect(r.commentRules).toHaveBeenCalledTimes(1);
    expect(r.send).not.toHaveBeenCalled();
    expect(r.f.turns).toHaveLength(0);
  });
  it('Meta gửi lại webhook của bình luận đã có việc: bỏ qua, không gửi gì', async () => {
    const r = run(comment(), () => ({ status: 'already' }));
    expect(await r.result).toMatchObject({ status: 'skipped' });
    expect(r.send).not.toHaveBeenCalled();
  });
  it('khách đã được nhắn trên bài này (chỉ nhắn 1 lần mỗi bài): không nhắn, bot xử lý bình luận như thường', async () => {
    const r = run(comment(), () => ({ status: 'repeat' }));
    await r.result;
    expect(r.commentRules).toHaveBeenCalledTimes(1);
    expect(r.send).toHaveBeenCalledTimes(1);
  });
  it('không khớp luật nào: bot xử lý như thường', async () => {
    const r = run(comment(), () => ({ status: 'none' }));
    await r.result;
    expect(r.commentRules).toHaveBeenCalledTimes(1);
    expect(r.send).toHaveBeenCalledTimes(1);
  });
  it('bình luận kéo lịch sử (meta.backfill) không chạy luật', async () => {
    const r = run(comment({ meta: { post_id: '1_1', backfill: true } }), (x) => x);
    expect(await r.result).toMatchObject({ status: 'done' });
    expect(r.commentRules).not.toHaveBeenCalled();
  });
  it('nút khẩn: không chạy Auto inbox; bot của gian tắt hay dữ liệu cũ global_paused=true thì vẫn chạy', async () => {
    const legacy = run(comment(), (x) => x, { global_paused: true });
    await legacy.result;
    expect(legacy.commentRules).toHaveBeenCalledTimes(1);
    expect((await run(comment(), (x) => x, { global_kill: true }).commentRules).mock.calls.length).toBe(0);
    // Auto inbox bật riêng theo bài: bot của gian đang tắt vẫn xếp nhắn riêng
    const off = run(comment(), (x) => x, {}, PAGES.fb_disabled!);
    await off.result;
    expect(off.commentRules).toHaveBeenCalledTimes(1);
  });
  it('tin nhắn (không phải bình luận) và bình luận của chính page không chạy luật', async () => {
    const a = run(comment({ source: 'inbox', conversationId: 'm:u1' }), (x) => x);
    await a.result;
    expect(a.commentRules).not.toHaveBeenCalled();
    const b = run(comment({ sender: 'staff', customerId: null }), (x) => x);
    await b.result;
    expect(b.commentRules).not.toHaveBeenCalled();
  });
});
