// Tin tự động của Meta (lời chào và câu trả lời soạn sẵn của quảng cáo nhắn tin, tin trả lời tự động của Page): nhận diện theo mẫu câu và
// thời điểm; không làm hội thoại thành "nhân viên đã trả lời"; đọc lại từ Meta để hiện đủ trong khung chat (yêu cầu 06/12/2026).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ one: vi.fn(), query: vi.fn() }));
vi.mock('../src/db/index.js', () => ({ one: db.one, query: db.query, getSetting: vi.fn(), setSetting: vi.fn(), withTx: vi.fn() }));
vi.mock('../src/config.js', () => ({ env: () => ({ META_GRAPH_VERSION: 'v21.0' }) }));

import { createAutoSync } from '../src/channels/meta/auto-sync.js';
import { classifyAuto, isMetaAutoText, patternHash } from '../src/inbox/meta-auto.js';
import { processInboxEvent, type InboxDeps, type MetaAutoDeps } from '../src/inbox/responder.js';
import type { ConversationRow, InboxRepo } from '../src/inbox/repo.js';
import type { InboundMessage } from '../src/inbox/types.js';
import type { PageRow } from '../src/worker/repo.js';
import { aiRunner, makeFakes, PAGES } from './helpers/fakes.js';

const NOTICE = 'Ngô Quốc Dũng đã trả lời tin nhắn chào mừng tự động của bạn. Để thay đổi hoặc gỡ lời chào này, hãy truy cập phần Cài đặt tin nhắn.';
const FOLLOW = 'Xin chào Dũng! Bạn có thắc mắc nào cần trao đổi thêm với chúng tôi không?';
const GREETING = 'Dạ Gymplaza gửi giá PVL ISO Gold: hũ 340 g 720.000 đ, 840 g 1.640.000 đ, 1,81 kg 3.100.000 đ. Anh/chị muốn lấy size nào ạ?';
const ANSWER = 'Dạ hũ 840 g 1.640.000 đ, còn vị Vanilla Milkshake. Anh/chị chọn vị và gửi số điện thoại, địa chỉ ạ.';

describe('nhận diện tin tự động của Meta', () => {
  it('hai dòng do Meta viết khớp mẫu; câu nhân viên thường thì không', () => {
    expect(isMetaAutoText(NOTICE)).toBe(true);
    expect(isMetaAutoText(FOLLOW)).toBe(true);
    expect(isMetaAutoText('Dạ anh ở khu vực nào để em báo vị cho mình ạ?')).toBe(false);
    expect(isMetaAutoText(GREETING)).toBe(false);
  });
  it('một lượt khách bấm nút quảng cáo: lời chào, dòng của Meta và câu trả lời soạn sẵn là tự động; nhân viên trả lời 35 phút sau thì không', () => {
    const at = (s: string): string => `2026-12-06T01:${s}.000Z`;
    const auto = classifyAuto([
      { id: 'notice', at: at('29:58'), fromPage: true, text: NOTICE },
      { id: 'greet', at: at('29:58'), fromPage: true, text: GREETING },
      { id: 'follow', at: at('29:59'), fromPage: true, text: FOLLOW },
      { id: 'tap', at: at('29:59'), fromPage: false, text: 'Mình lấy hũ 840 g' },
      { id: 'answer', at: at('30:01'), fromPage: true, text: ANSWER },
      { id: 'human', at: '2026-12-06T02:04:53.000Z', fromPage: true, text: 'Dạ anh ở khu vực nào để em báo vị cho mình ạ?' },
    ]);
    expect([...auto].sort()).toEqual(['answer', 'follow', 'greet', 'notice']);
  });
  it('tin botHub tự gửi ngay sau tin khách (câu mẫu của bot) không bị coi là tin tự động của Meta', () => {
    const auto = classifyAuto([
      { id: 'c', at: '2026-12-06T01:00:00.000Z', fromPage: false, text: 'shop ở đâu' },
      { id: 'bot', at: '2026-12-06T01:00:02.000Z', fromPage: true, text: 'Dạ shop ở 12 Tôn Thất Tùng ạ', own: true },
    ]);
    expect(auto.size).toBe(0);
  });
});

const AT = '2026-12-06T01:29:59.000Z';
const base: InboundMessage = {
  channel: 'meta', account: 'page-gvdd', platform: 'facebook', source: 'inbox', conversationId: 'm:psid-1', messageId: 'mid-1', sender: 'customer',
  text: 'Mình lấy hũ 840 g', attachments: [], customerId: 'psid-1', customerName: 'Dũng', at: AT, meta: {}, dedupeKey: 'meta:mid-1',
} as InboundMessage;

function setup(payload: InboundMessage, opts: { status?: ConversationRow['status']; timing?: boolean; learning?: boolean; release?: boolean; wanted?: boolean } = {}) {
  const page: PageRow = { ...PAGES.fb_auto!, channel_kind: 'meta', bot: { id: 1, name: 'Bot Gymplaza', brand: 'Gymplaza', price_source: 'none', price_config_enc: null } };
  const f = makeFakes({ pages: [page] });
  const calls: string[] = [];
  const conv: ConversationRow = { id: 50, page_id: 1, external_id: 'm:psid-1', source: 'inbox', customer_name: 'Dũng', status: opts.status ?? 'bot', draft_turn_id: null, customer_avatar_at: AT };
  const rec = <T>(fn: string, ret: T) => async () => (calls.push(fn), ret);
  const inbox = {
    ingest: rec('ingest', { conv, inserted: true, messageId: 7 }), context: rec('context', [{ id: '7', from: 'customer', text: payload.text, at: AT }]),
    setStatus: rec('setStatus', true), botHandoff: rec('botHandoff', true), setDraft: rec('setDraft', undefined), flagCheck: rec('flagCheck', undefined),
    insertOutgoing: rec('insertOutgoing', 70), markOutgoing: rec('markOutgoing', undefined), outgoingByKey: rec('outgoingByKey', null),
    customerMessageHandled: rec('customerMessageHandled', false), stillBotOwned: rec('stillBotOwned', true), setAccountLogo: rec('setAccountLogo', undefined),
    setCustomerProfile: rec('setCustomerProfile', undefined), startWaiting: rec('startWaiting', undefined), reopenByCustomer: rec('reopenByCustomer', 'bot'),
  } as unknown as InboxRepo;
  const metaAuto: MetaAutoDeps = {
    flagAuto: vi.fn(async () => undefined), isAutoByTiming: vi.fn(async () => opts.timing === true), isAutoByLearning: vi.fn(async () => opts.learning === true), flagNeighbours: vi.fn(async () => 0), recomputeMarks: vi.fn(async () => undefined),
    releaseAutoTakeover: vi.fn(async () => opts.release === true), autoSyncWanted: vi.fn(async () => opts.wanted === true), requestSync: vi.fn(),
  };
  const send = vi.fn(async () => ({ ok: true as const, messageId: 'out-1' }));
  const d: InboxDeps = { repo: f.deps.repo, inbox, send, runAi: aiRunner('price_ok'), priceSourceFor: f.deps.priceSourceFor, now: () => new Date(AT), log: () => undefined, metaAuto };
  const ev = { id: 1, dedupe_key: 'k', pancake_page_id: page.pancake_page_id, event_type: 'inbox', attempts: 1, payload };
  return { run: () => processInboxEvent(ev, d), calls, metaAuto, send };
}

describe('tin tự động của Meta không tính là nhân viên trả lời', () => {
  it('dòng "Bạn có thắc mắc nào…" của Meta: chỉ lưu và gắn cờ, hội thoại không thành nhân viên giữ, hẹn đọc lại từ Meta', async () => {
    const s = setup({ ...base, sender: 'staff', messageId: 'mid-2', text: FOLLOW, customerId: null, meta: { app_id: '263902037430900' } } as InboundMessage);
    expect(await s.run()).toMatchObject({ status: 'done', reason: 'tin tự động của Meta, chỉ lưu' });
    expect(s.metaAuto.flagAuto).toHaveBeenCalledWith(7);
    expect(s.metaAuto.recomputeMarks).toHaveBeenCalledWith(50);
    expect(s.metaAuto.requestSync).toHaveBeenCalledWith(50);
    expect(s.calls).not.toContain('setStatus');
  });
  it('tin của Page về trong 3 giây ngay sau tin khách (câu trả lời soạn sẵn): cũng chỉ lưu', async () => {
    const s = setup({ ...base, sender: 'staff', messageId: 'mid-3', text: ANSWER, customerId: null } as InboundMessage, { timing: true });
    expect(await s.run()).toMatchObject({ reason: 'tin tự động của Meta, chỉ lưu' });
    expect(s.calls).not.toContain('setStatus');
  });
  it('nhân viên trả lời qua công cụ khác (Sapo Chat, Pancake) chỉ vài giây sau tin khách: vẫn là nhân viên trả lời, không gắn tự động', async () => {
    const s = setup({ ...base, sender: 'staff', messageId: 'mid-5', text: 'Dạ em cảm ơn anh ạ', customerId: null, meta: { app_id: '1786900588087828' } } as InboundMessage, { timing: true });
    expect(await s.run()).toMatchObject({ reason: 'nhân viên đã nhắn, bot nhường' });
    expect(s.metaAuto.flagAuto).not.toHaveBeenCalled();
    expect(s.metaAuto.isAutoByTiming).not.toHaveBeenCalled();
  });
  it('tin qua app hộp thư của Meta về trong 3 giây sau tin khách: vẫn là tin tự động', async () => {
    const s = setup({ ...base, sender: 'staff', messageId: 'mid-6', text: ANSWER, customerId: null, meta: { app_id: '263902037430900' } } as InboundMessage, { timing: true });
    expect(await s.run()).toMatchObject({ reason: 'tin tự động của Meta, chỉ lưu' });
  });
  it('nhân viên trả lời thật trên Facebook: hội thoại về nhân viên như cũ', async () => {
    const s = setup({ ...base, sender: 'staff', messageId: 'mid-4', text: 'Dạ anh ở khu vực nào ạ?', customerId: null } as InboundMessage);
    expect(await s.run()).toMatchObject({ reason: 'nhân viên đã nhắn, bot nhường' });
    expect(s.calls).toContain('setStatus');
    expect(s.metaAuto.flagAuto).not.toHaveBeenCalled();
  });
  it('khách bấm nút sau lời chào tự động (hội thoại bị ghi nhầm là nhân viên giữ): trả về bot, bot trả lời khách', async () => {
    const s = setup(base, { status: 'staff', release: true, wanted: true });
    expect(await s.run()).toMatchObject({ status: 'done', outcome: 'sent' });
    expect(s.metaAuto.requestSync).toHaveBeenCalledWith(50);
    expect(s.send).toHaveBeenCalledOnce();
  });
  it('hội thoại nhân viên giữ thật: khách nhắn thì vẫn chờ nhân viên, bot không chen', async () => {
    const s = setup(base, { status: 'staff', release: false });
    expect(await s.run()).toMatchObject({ reason: 'nhân viên đang xử lý hội thoại này' });
    expect(s.send).not.toHaveBeenCalled();
    expect(s.metaAuto.requestSync).not.toHaveBeenCalled();
  });
  it('kênh không phải Messenger/Instagram thì không đụng phần này', async () => {
    const s = setup({ ...base, channel: 'bridge', platform: 'shopee', sender: 'staff', text: FOLLOW } as InboundMessage);
    await s.run();
    expect(s.metaAuto.flagAuto).not.toHaveBeenCalled();
    expect(s.calls).toContain('setStatus');
  });
});

const GREET_PAGE = (name: string): string => `Chào ${name}! Cảm ơn bạn đã nhắn tin cho Gymplaza. Bạn cần tư vấn sản phẩm nào, shop hỗ trợ ngay nhé.`;

describe('mẫu câu tự động học được của Trang', () => {
  it('cùng một câu chào khác tên khách (hoa thường, dấu câu, khoảng trắng) ra cùng một dấu vân tay; câu khác thì khác; câu quá ngắn không làm mẫu', () => {
    const a = patternHash(GREET_PAGE('Nguyễn Văn An'), 'Nguyễn Văn An');
    const b = patternHash(GREET_PAGE('Trần Thị Bình').toUpperCase().replace('!', ' !!'), 'Trần Thị Bình');
    expect(a).not.toBeNull();
    expect(a).toBe(b);
    expect(patternHash('Dạ anh ở khu vực nào ạ?', 'An')).not.toBe(a);
    expect(patternHash('Dạ ok', null)).toBeNull();
  });
  it('ca 3,26 giây: tin của app hộp thư Meta khớp mẫu đã học thì chỉ lưu và gắn cờ, dù ngoài cửa sổ 3 giây', async () => {
    const s = setup({ ...base, sender: 'staff', messageId: 'mid-8', text: GREET_PAGE('Dũng'), customerId: null, meta: { app_id: '263902037430900' } } as InboundMessage, { learning: true });
    expect(await s.run()).toMatchObject({ reason: 'tin tự động của Meta, chỉ lưu' });
    expect(s.metaAuto.isAutoByLearning).toHaveBeenCalledWith(expect.objectContaining({ pageId: 1, conversationId: 50, messageRowId: 7, text: GREET_PAGE('Dũng'), customerName: 'Dũng' }));
    expect(s.metaAuto.flagAuto).toHaveBeenCalledWith(7);
    expect(s.calls).not.toContain('setStatus');
  });
  it('mẫu chưa đủ ngưỡng, hoặc nhân viên gõ tay qua Business Suite: vẫn là nhân viên trả lời', async () => {
    const s = setup({ ...base, sender: 'staff', messageId: 'mid-9', text: 'Dạ anh ở khu vực nào ạ?', customerId: null, meta: { app_id: '263902037430900' } } as InboundMessage, { learning: false });
    expect(await s.run()).toMatchObject({ reason: 'nhân viên đã nhắn, bot nhường' });
    expect(s.metaAuto.flagAuto).not.toHaveBeenCalled();
  });
  it('tin từ công cụ khác (app id khác) hay không có app id: không xét theo mẫu đã học', async () => {
    for (const meta of [{ app_id: '1786900588087828' }, {}]) {
      const s = setup({ ...base, sender: 'staff', messageId: 'mid-10', text: GREET_PAGE('Dũng'), customerId: null, meta } as InboundMessage, { learning: true });
      expect(await s.run()).toMatchObject({ reason: 'nhân viên đã nhắn, bot nhường' });
      expect(s.metaAuto.isAutoByLearning).not.toHaveBeenCalled();
    }
  });
});

describe('đọc lại hội thoại từ Meta', () => {
  beforeEach(() => { db.one.mockReset(); db.query.mockReset(); });
  const now = new Date('2026-12-06T01:30:07.000Z');
  const graph = (rows: [string, string, string, string][]) => ({
    data: [{ messages: { data: rows.map(([id, from, t, message]) => ({ id, from: { id: from }, created_time: `2026-12-06T01:${t}+0000`, message })) } }],
  });
  const convRow = { id: 50, page_id: 1, customer_name: 'Dũng', external_id: 'm:psid-1', source: 'inbox', account: 'page-gvdd', platform: 'facebook', channel_kind: 'meta' };

  it('ghi câu trả lời soạn sẵn còn thiếu, gắn cờ lời chào đã có, không đụng tin khách và tin nhân viên; không gửi token ra log', async () => {
    db.one.mockResolvedValueOnce(convRow);
    const sql: string[] = [];
    db.query.mockImplementation(async (q: string) => {
      sql.push(q);
      if (q.includes('external_id = ANY')) return [
        { id: 1, external_id: 'greet', sender: 'staff', staff_user_id: null, auto: null },
        { id: 2, external_id: 'tap', sender: 'customer', staff_user_id: null, auto: null },
        { id: 3, external_id: 'follow', sender: 'staff', staff_user_id: null, auto: 'meta' },
      ];
      return q.startsWith('INSERT INTO messages') ? [{ id: 9 }] : [];
    });
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(graph([
      ['answer', 'fbpage', '30:01', ANSWER], ['tap', 'psid-1', '29:59', 'Mình lấy hũ 840 g'], ['follow', 'fbpage', '29:59', FOLLOW], ['greet', 'fbpage', '29:58', GREETING],
      ['old', 'fbpage', '00:00', 'Dạ em chào anh'],
    ])), { status: 200 })) as unknown as typeof fetch;
    const logs: unknown[] = [];
    const sync = createAutoSync({ credentialFor: async () => ({ token: 'tok-bi-mat', facebookPageId: 'fbpage' }) as never, fetchFn, now: () => now, log: (m, meta) => logs.push([m, meta]) });
    expect(await sync.run(50)).toEqual({ added: 1, flagged: 1 });
    expect(sql.filter((q) => q.startsWith('INSERT INTO messages'))).toHaveLength(1);
    expect(sql.filter((q) => q.startsWith('UPDATE messages SET meta'))).toHaveLength(1);
    expect(sql.some((q) => q.startsWith('UPDATE conversations c SET last_message_at'))).toBe(true);
    const url = String((fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0]);
    expect(url).toContain('/fbpage/conversations');
    expect(url).toContain('user_id=psid-1');
    expect(url).not.toContain('tok-bi-mat');
    expect(JSON.stringify(logs)).not.toContain('tok-bi-mat');
  });
  it('lời chào về sau tin khách 3,26 giây đã lưu như tin nhân viên: khớp mẫu đã học thì gắn cờ muộn và tính lại trạng thái hội thoại; tin gõ tay khác mẫu không bị gắn', async () => {
    db.one.mockResolvedValueOnce(convRow);
    const sql: string[] = [];
    const hash = patternHash(GREET_PAGE('Dũng'), 'Dũng');
    db.query.mockImplementation(async (q: string) => {
      sql.push(q);
      if (q.includes('external_id = ANY')) return [
        { id: 1, external_id: 'greet', sender: 'staff', staff_user_id: null, auto: null, app_id: '263902037430900' },
        { id: 2, external_id: 'tap', sender: 'customer', staff_user_id: null, auto: null, app_id: null },
        { id: 4, external_id: 'typed', sender: 'staff', staff_user_id: null, auto: null, app_id: '263902037430900' },
      ];
      if (q.includes('FROM meta_auto_patterns')) return [{ pattern_hash: hash }];
      if (q.includes('SELECT EXISTS')) return [{ hit: false }];
      if (q.startsWith('UPDATE messages SET meta')) return [{ conversation_id: 50, sender: 'staff', text: GREET_PAGE('Dũng'), app_id: '263902037430900' }];
      if (q.startsWith('SELECT page_id, customer_name')) return [{ page_id: 1, customer_name: 'Dũng' }];
      return [];
    });
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(graph([
      ['typed', 'fbpage', '30:20', 'Dạ anh ở khu vực nào ạ? Em báo giá liền cho mình.'], ['greet', 'fbpage', '30:03', GREET_PAGE('Dũng')], ['tap', 'psid-1', '29:59', 'Mình lấy hũ 840 g'],
    ])), { status: 200 })) as unknown as typeof fetch;
    const sync = createAutoSync({ credentialFor: async () => ({ token: 't', facebookPageId: 'fbpage' }) as never, fetchFn, now: () => new Date('2026-12-06T01:30:25.000Z') });
    expect(await sync.run(50)).toEqual({ added: 0, flagged: 1 });
    expect(sql.filter((q) => q.startsWith('UPDATE messages SET meta'))).toHaveLength(1);
    expect(db.query.mock.calls.find((c) => String(c[0]).startsWith('UPDATE messages SET meta'))![1]).toEqual([1, JSON.stringify({ auto: 'meta' })]);
    expect(sql.some((q) => q.includes('INSERT INTO meta_auto_patterns'))).toBe(true);
    expect(sql.some((q) => q.startsWith('UPDATE conversations c SET waiting_since'))).toBe(true);
  });
  it('câu trả lời soạn sẵn về sau tin khách 4 giây mà webhook không đẩy: lượt đầu (tin còn quá mới) chưa ghi, lượt sau ghi là tin tự động; tin nhân viên có webhook thì không đụng', async () => {
    const rows = [['answer', 'fbpage', '29:59', ANSWER], ['tap', 'psid-1', '29:55', 'Mình lấy hũ 20 lần']] as [string, string, string, string][];
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(graph(rows)), { status: 200 })) as unknown as typeof fetch;
    const have = [{ id: 2, external_id: 'tap', sender: 'customer', staff_user_id: null, auto: null }];
    const inserts = (): number => db.query.mock.calls.filter((c) => String(c[0]).startsWith('INSERT INTO messages')).length;
    db.one.mockResolvedValue(convRow);
    db.query.mockImplementation(async (q: string) => (q.includes('external_id = ANY') ? have : q.startsWith('INSERT INTO messages') ? [{ id: 9 }] : []));
    // Lượt đầu: tin mới 2 giây tuổi
    const early = createAutoSync({ credentialFor: async () => ({ token: 't', facebookPageId: 'fbpage' }) as never, fetchFn, now: () => new Date('2026-12-06T01:30:01.000Z') });
    expect(await early.run(50)).toEqual({ added: 0, flagged: 0 });
    expect(inserts()).toBe(0);
    // Lượt sau: tin đã 21 giây tuổi mà hộp thư vẫn chưa có
    const late = createAutoSync({ credentialFor: async () => ({ token: 't', facebookPageId: 'fbpage' }) as never, fetchFn, now: () => new Date('2026-12-06T01:30:20.000Z') });
    expect(await late.run(50)).toEqual({ added: 1, flagged: 0 });
    // Nhân viên trả lời sau 4 giây qua Pancake (đã có trong hộp thư nhờ webhook): không gắn cờ
    db.query.mockClear();
    db.query.mockImplementation(async (q: string) => (q.includes('external_id = ANY') ? [...have, { id: 3, external_id: 'answer', sender: 'staff', staff_user_id: null, auto: null }] : []));
    expect(await late.run(50)).toEqual({ added: 0, flagged: 0 });
  });
  it('mỗi lần hẹn đọc hai lượt, hẹn trùng trong lúc chờ không gọi thêm', async () => {
    db.one.mockResolvedValue(convRow);
    db.query.mockResolvedValue([]);
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch;
    const sync = createAutoSync({ credentialFor: async () => ({ token: 't', facebookPageId: 'fbpage' }) as never, fetchFn, now: () => now, delayMs: 5, followUpMs: 15 });
    sync.request(50);
    sync.request(50);
    expect(sync.pendingCount()).toBe(1);
    await new Promise((r) => setTimeout(r, 80));
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(sync.pendingCount()).toBe(0);
  });
  it('hội thoại bình luận hoặc kênh khác: không gọi Meta', async () => {
    db.one.mockResolvedValueOnce({ ...convRow, source: 'comment', external_id: 'c:1' });
    const fetchFn = vi.fn() as unknown as typeof fetch;
    const sync = createAutoSync({ credentialFor: async () => null, fetchFn, now: () => now });
    expect(await sync.run(50)).toMatchObject({ added: 0, skipped: 'kênh không hỗ trợ' });
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it('Meta lỗi: bỏ qua lượt này, không ném lỗi', async () => {
    db.one.mockResolvedValueOnce(convRow);
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ error: { code: 4 } }), { status: 400 })) as unknown as typeof fetch;
    const sync = createAutoSync({ credentialFor: async () => ({ token: 't', facebookPageId: 'fbpage' }) as never, fetchFn, now: () => now });
    expect(await sync.run(50)).toMatchObject({ added: 0, flagged: 0, skipped: 'Meta không trả tin' });
  });
  it('quá trần số lượt mỗi phút của một page: bỏ qua, không gọi Meta thêm', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch;
    const sync = createAutoSync({ credentialFor: async () => ({ token: 't', facebookPageId: 'fbpage' }) as never, fetchFn, now: () => now });
    db.one.mockResolvedValue(convRow);
    db.query.mockResolvedValue([]);
    for (let i = 0; i < 30; i++) await sync.run(50);
    expect(await sync.run(50)).toMatchObject({ skipped: 'quá trần mỗi phút' });
    expect(fetchFn).toHaveBeenCalledTimes(30);
  });
});
