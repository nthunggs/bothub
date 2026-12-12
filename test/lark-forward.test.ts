// Chuyển tin WhatsApp về Lark và trả lời từ Lark: đọc sự kiện Lark (giải mã, token, chat riêng), chọn hội thoại đích, chống trùng,
// khung 24 giờ, không chuyển tin lịch sử / tin nhân viên, route nhận sự kiện.
import { createCipheriv, createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { classifyCallback, decryptLarkPayload, parseMessageEvent, safeEqual, type LarkChatMessage } from '../src/inbox/lark-forward/events.js';
import { forwardCustomerMessage, forwardParts, shouldForward, type ForwardDeps } from '../src/inbox/lark-forward/forward.js';
import { handleLarkMessage, type EnabledPage, type ReplyDeps, type TargetConv } from '../src/inbox/lark-forward/reply.js';
import { DEFAULT_LARK_FORWARD, larkForwardSchema, parseLarkForward } from '../src/inbox/lark-forward/settings.js';
import { processInboxEvent, type InboxDeps } from '../src/inbox/responder.js';
import type { ConversationRow, InboxRepo } from '../src/inbox/repo.js';
import type { InboundMessage } from '../src/inbox/types.js';
import { larkEventRoutes } from '../src/server/lark-events.js';
import { aiRunner, makeFakes, PAGES } from './helpers/fakes.js';

const TOKEN = process.env.LARK_EVENT_VERIFICATION_TOKEN!;
const KEY = process.env.LARK_EVENT_ENCRYPT_KEY!;
const OPEN_ID = 'ou_recipient1';

/** Mã hoá như Lark: AES-256-CBC, khoá sha256(key), IV 16 byte đầu */
function encryptLark(payload: unknown, key: string): string {
  const iv = Buffer.from('0123456789abcdef');
  const c = createCipheriv('aes-256-cbc', createHash('sha256').update(key).digest(), iv);
  return Buffer.concat([iv, c.update(JSON.stringify(payload), 'utf8'), c.final()]).toString('base64');
}

const msgEvent = (over: { message?: Record<string, unknown>; sender?: Record<string, unknown>; token?: string; eventId?: string } = {}) => ({
  schema: '2.0',
  header: { event_id: over.eventId ?? 'ev-1', event_type: 'im.message.receive_v1', token: over.token ?? TOKEN },
  event: {
    sender: { sender_id: { open_id: OPEN_ID }, sender_type: 'user', ...over.sender },
    message: { message_id: 'om_in_1', chat_type: 'p2p', message_type: 'text', content: JSON.stringify({ text: 'Dạ còn hàng ạ' }), ...over.message },
  },
});

describe('đọc sự kiện Lark', () => {
  it('giải mã đúng khoá, sai khoá thì ném lỗi', () => {
    const enc = encryptLark({ a: 1 }, KEY);
    expect(decryptLarkPayload(enc, KEY)).toEqual({ a: 1 });
    expect(() => decryptLarkPayload(enc, 'khoa-khac')).toThrow();
    expect(() => decryptLarkPayload('YWJj', KEY)).toThrow();
  });
  it('xác minh URL và sự kiện v2', () => {
    expect(classifyCallback({ type: 'url_verification', challenge: 'c1', token: 't' })).toEqual({ kind: 'verification', challenge: 'c1', token: 't' });
    expect(classifyCallback(msgEvent())).toMatchObject({ kind: 'event', eventType: 'im.message.receive_v1', eventId: 'ev-1', token: TOKEN });
    expect(classifyCallback({ x: 1 })).toEqual({ kind: 'unknown' });
    expect(classifyCallback(null)).toEqual({ kind: 'unknown' });
  });
  it('rút tin chữ chat riêng; reply mang parent_id và root_id', () => {
    const cb = classifyCallback(msgEvent({ message: { parent_id: 'om_p', root_id: 'om_r' } }));
    expect(cb.kind === 'event' && parseMessageEvent(cb)).toEqual({
      eventId: 'ev-1', messageId: 'om_in_1', openId: OPEN_ID, chatType: 'p2p', messageType: 'text', text: 'Dạ còn hàng ạ', parentId: 'om_p', rootId: 'om_r',
    });
  });
  it('bỏ tin của bot, tin thiếu mã, sự kiện loại khác; tin không phải chữ không có chữ', () => {
    const parse = (o: Parameters<typeof msgEvent>[0]) => {
      const cb = classifyCallback(msgEvent(o));
      return cb.kind === 'event' ? parseMessageEvent(cb) : null;
    };
    expect(parse({ sender: { sender_type: 'app' } })).toBeNull();
    expect(parse({ message: { message_id: '' } })).toBeNull();
    expect(parse({ message: { message_type: 'image', content: '{"image_key":"k"}' } })).toMatchObject({ messageType: 'image', text: '' });
    expect(parse({ message: { content: 'khong-phai-json' } })).toMatchObject({ text: '' });
    const other = classifyCallback({ ...msgEvent(), header: { event_id: 'e', event_type: 'im.message.read_v1', token: TOKEN } });
    expect(other.kind === 'event' && parseMessageEvent(other)).toBeNull();
  });
  it('so token không lộ độ dài', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('cài đặt gian', () => {
  it('mặc định tắt; bật mà thiếu người nhận hoặc open_id sai thì không hợp lệ', () => {
    expect(DEFAULT_LARK_FORWARD).toEqual({ enabled: false, recipient_open_id: '', default_lang: 'en', translate_quality: 'fast', tone: '' });
    expect(larkForwardSchema.safeParse({ enabled: true, recipient_open_id: '', default_lang: 'en' }).success).toBe(false);
    expect(larkForwardSchema.safeParse({ enabled: false, recipient_open_id: 'abc', default_lang: 'en' }).success).toBe(false);
    expect(larkForwardSchema.safeParse({ enabled: true, recipient_open_id: ' ou_abcd1234 ', default_lang: 'zh' })).toMatchObject({ success: true, data: { recipient_open_id: 'ou_abcd1234' } });
    expect(larkForwardSchema.safeParse({ enabled: false, recipient_open_id: '', default_lang: 'xx' }).success).toBe(false);
  });
  it('giá trị lưu hỏng hoặc thiếu thì coi như tắt', () => {
    expect(parseLarkForward(undefined)).toEqual(DEFAULT_LARK_FORWARD);
    expect(parseLarkForward({ enabled: true })).toEqual(DEFAULT_LARK_FORWARD);
  });
});

const base = { sender: 'customer', source: 'inbox', meta: {} } as const;

describe('WhatsApp → Lark: tin nào được chuyển', () => {
  it('chỉ tin khách mới ở gian WhatsApp; không chuyển lịch sử, tin nhân viên, tin bot, bình luận, backfill, gian khác', () => {
    expect(shouldForward(base, 'whatsapp')).toBe(true);
    expect(shouldForward({ ...base, history: true }, 'whatsapp')).toBe(false);
    expect(shouldForward({ ...base, sender: 'staff' }, 'whatsapp')).toBe(false);
    expect(shouldForward({ ...base, sender: 'bot' }, 'whatsapp')).toBe(false);
    expect(shouldForward({ ...base, source: 'comment' }, 'whatsapp')).toBe(false);
    expect(shouldForward({ ...base, meta: { backfill: true } }, 'whatsapp')).toBe(false);
    expect(shouldForward(base, 'facebook')).toBe(false);
  });
  it('ảnh, file, thoại ghi nhãn kèm chú thích; chữ do hệ thống thêm không tính là lời khách', () => {
    expect(forwardParts({ text: 'Còn size M không?', attachments: [{ type: 'image' }] })).toEqual({ caption: 'Còn size M không?', label: '[ảnh]' });
    expect(forwardParts({ text: '', attachments: [{ type: 'image' }] })).toEqual({ caption: '', label: '[ảnh]' });
    expect(forwardParts({ text: '[Tin nhắn thoại]', attachments: [{ type: 'audio' }] })).toEqual({ caption: '', label: '[tin thoại]' });
    expect(forwardParts({ text: '[Tệp: bao-gia.pdf]', attachments: [{ type: 'file', name: 'bao-gia.pdf' }] })).toEqual({ caption: '', label: '[file: bao-gia.pdf]' });
    expect(forwardParts({ text: 'Hello', attachments: [] })).toEqual({ caption: 'Hello', label: '' });
  });
});

describe('WhatsApp → Lark: gửi và lưu liên kết', () => {
  const page = { id: 1, name: 'Cửa hàng A', platform: 'whatsapp' };
  const conv = { id: 50, customer_name: 'John' };
  const m = { channel: 'meta', account: 'p1', conversationId: 'm:84901234567', messageId: 'wamid.1', sender: 'customer', at: 'x', source: 'inbox', platform: 'whatsapp', text: 'How much?', attachments: [], customerId: '84901234567', customerName: 'John', meta: {}, dedupeKey: 'wa:1' } as unknown as InboundMessage;
  const mk = (over: Partial<ForwardDeps> = {}) => {
    const d: ForwardDeps = {
      loadSettings: vi.fn(async () => ({ enabled: true, recipient_open_id: OPEN_ID, default_lang: 'en' as const })),
      translate: vi.fn(async () => ({ lang: 'en', vietnamese: 'Giá bao nhiêu?' })),
      send: vi.fn(async () => 'om_out_1'),
      saveLink: vi.fn(async () => undefined),
      saveTranslation: vi.fn(async () => undefined),
      ...over,
    };
    return d;
  };
  it('bật: gửi cho người nhận đã chọn kèm bản dịch và lưu liên kết tin Lark ↔ hội thoại', async () => {
    const d = mk();
    expect(await forwardCustomerMessage({ page, conv, m }, d)).toBe(true);
    const card = vi.mocked(d.send).mock.calls[0]![1];
    expect(JSON.stringify(card)).toContain('Giá bao nhiêu?');
    expect(d.send).toHaveBeenCalledWith(OPEN_ID, expect.objectContaining({ schema: '2.0' }));
    expect(d.saveLink).toHaveBeenCalledWith('om_out_1', 50);
  });
  it('tắt (mặc định): không dịch, không gửi, không lưu gì', async () => {
    const d = mk({ loadSettings: vi.fn(async () => DEFAULT_LARK_FORWARD) });
    expect(await forwardCustomerMessage({ page, conv, m }, d)).toBe(false);
    expect(d.translate).not.toHaveBeenCalled();
    expect(d.send).not.toHaveBeenCalled();
    expect(d.saveLink).not.toHaveBeenCalled();
  });
  it('tin lịch sử và tin nhân viên: không chuyển dù gian đang bật', async () => {
    for (const x of [{ ...m, history: true }, { ...m, sender: 'staff' }] as InboundMessage[]) {
      const d = mk();
      expect(await forwardCustomerMessage({ page, conv, m: x }, d)).toBe(false);
      expect(d.send).not.toHaveBeenCalled();
    }
  });
  it('AI dịch hỏng: vẫn chuyển tin gốc và ghi rõ chưa dịch được; không dịch tin chỉ có tệp', async () => {
    const d = mk({ translate: vi.fn(async () => { throw new Error('ai down'); }) });
    expect(await forwardCustomerMessage({ page, conv, m }, d)).toBe(true);
    expect(JSON.stringify(vi.mocked(d.send).mock.calls[0]![1])).toContain('Chưa dịch được');
    const d2 = mk();
    expect(await forwardCustomerMessage({ page, conv, m: { ...m, text: '', attachments: [{ type: 'image' }] } as InboundMessage }, d2)).toBe(true);
    expect(d2.translate).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(d2.send).mock.calls[0]![1])).toContain('&#91;ảnh&#93;');
  });
  it('Lark từ chối hoặc lỗi lạ: trả false, không ném, không lưu liên kết', async () => {
    const d = mk({ send: vi.fn(async () => null) });
    expect(await forwardCustomerMessage({ page, conv, m }, d)).toBe(false);
    expect(d.saveLink).not.toHaveBeenCalled();
    const d2 = mk({ loadSettings: vi.fn(async () => { throw new Error('db'); }) });
    expect(await forwardCustomerMessage({ page, conv, m }, d2)).toBe(false);
  });
});

describe('responder chỉ gọi chuyển tiếp cho tin khách mới ở gian WhatsApp', () => {
  const T = 1_795_000_000;
  const conv: ConversationRow = { id: 50, page_id: 1, external_id: 'm:84901234567', source: 'inbox', customer_name: 'John', status: 'closed', closed_from: 'staff', draft_turn_id: null };
  const run = async (patch: Partial<InboundMessage>, opts: { inserted?: boolean; platform?: string } = {}) => {
    const inbox = {
      ingest: async () => ({ conv, inserted: opts.inserted ?? true, messageId: 7 }),
      reopenByCustomer: async () => 'staff', applyBackfillState: async () => true, customerMessageHandled: async () => true, setStatus: async () => undefined, setAccountLogo: async () => undefined,
    } as unknown as InboxRepo;
    const page = { ...PAGES.fb_auto!, platform: (opts.platform ?? 'whatsapp') as never };
    const f = makeFakes({ ai: aiRunner('price_ok'), pages: [page] });
    const larkForward = vi.fn(async () => true);
    const d: InboxDeps = { repo: f.deps.repo, inbox, send: vi.fn() as never, runAi: f.deps.runAi, priceSourceFor: f.deps.priceSourceFor, now: () => new Date(T * 1000), log: () => undefined, larkForward };
    const m = { channel: 'meta', account: 'p1', platform: 'whatsapp', source: 'inbox', conversationId: conv.external_id, messageId: 'wamid.1', sender: 'customer', text: 'Hi', attachments: [], customerId: '84901234567', customerName: 'John', at: new Date(T * 1000).toISOString(), meta: {}, dedupeKey: 'wa:1', ...patch } as InboundMessage;
    await processInboxEvent({ id: 1, dedupe_key: 'k', pancake_page_id: page.pancake_page_id, event_type: 'inbox', attempts: 1, payload: m } as never, d);
    return larkForward;
  };
  it('tin khách mới: chuyển một lần', async () => {
    const fwd = await run({});
    expect(fwd).toHaveBeenCalledTimes(1);
    expect(fwd).toHaveBeenCalledWith(expect.objectContaining({ page: expect.objectContaining({ platform: 'whatsapp' }), conv: expect.objectContaining({ id: 50 }) }));
  });
  it('tin lịch sử, tin nhân viên, tin xử lý lại (đã lưu), gian khác: không chuyển', async () => {
    expect(await run({ history: true })).not.toHaveBeenCalled();
    expect(await run({ sender: 'staff' })).not.toHaveBeenCalled();
    // Tin kéo về từ điện thoại theo yêu cầu (meta.backfill): chỉ lưu, không sinh thẻ Lark, không gọi AI dịch
    expect(await run({ meta: { backfill: true } }, { platform: 'whatsapp_qr' })).not.toHaveBeenCalled();
    expect(await run({}, { inserted: false })).not.toHaveBeenCalled();
    expect(await run({}, { platform: 'facebook' })).not.toHaveBeenCalled();
  });
});

// ---- Lark → WhatsApp ----
const NOW = new Date('2026-12-10T12:00:00Z');
const conv = (over: Partial<TargetConv> = {}): TargetConv => ({ id: 50, page_id: 1, external_id: 'm:84901234567', customer_name: 'John', last_customer_at: new Date(NOW.getTime() - 3_600_000), account: 'p1', channel_kind: 'meta', platform: 'whatsapp', ...over });
const inMsg = (over: Partial<LarkChatMessage> = {}): LarkChatMessage => ({ eventId: 'ev-1', messageId: 'om_in_1', openId: OPEN_ID, chatType: 'p2p', messageType: 'text', text: 'Dạ còn hàng ạ', parentId: '', rootId: '', ...over });

function replyDeps(over: Partial<ReplyDeps> = {}) {
  const told: string[] = [];
  const seen = new Set<string>();
  const d: ReplyDeps = {
    now: () => NOW,
    enabledPages: vi.fn(async (openId: string): Promise<EnabledPage[]> => (openId === OPEN_ID ? [{ id: 1, name: 'A', defaultLang: 'en' }] : [])),
    claim: vi.fn(async (keys: string[]) => {
      const dup = keys.some((k) => seen.has(k));
      keys.forEach((k) => seen.add(k));
      return !dup;
    }),
    linkedConversation: vi.fn(async (ids: string[]) => (ids.includes('om_fwd_1') ? 50 : ids.includes('om_fwd_2') ? 51 : null)),
    latestConversation: vi.fn(async () => conv({ id: 99, customer_name: 'Gần nhất' })),
    conversationById: vi.fn(async (id: number) => conv({ id, customer_name: id === 50 ? 'John' : 'Mary' })),
    customerTexts: vi.fn(async () => ['How much?']),
    translate: vi.fn(async () => ({ lang: 'en', text: 'Yes, in stock' })),
    deliver: vi.fn(async () => ({ ok: true as const })),
    tell: vi.fn(async (_o: string, t: string) => void told.push(t)),
    ...over,
  };
  return { d, told };
}

describe('Lark → WhatsApp: chọn hội thoại đích', () => {
  it('reply tin chuyển tiếp: gửi đúng khách đó, báo "Đã gửi cho <tên>: <câu dịch>"', async () => {
    const { d, told } = replyDeps();
    expect(await handleLarkMessage(inMsg({ parentId: 'om_fwd_2' }), d)).toBe('sent');
    expect(d.deliver).toHaveBeenCalledWith(expect.objectContaining({ id: 51 }), 'Yes, in stock', 'lark:om_in_1');
    expect(d.latestConversation).not.toHaveBeenCalled();
    expect(told).toEqual(['Đã gửi cho Mary: Yes, in stock']);
  });
  it('không reply: gửi cho khách nhắn gần nhất, báo lại chỉ gồm người nhận và câu đã gửi', async () => {
    const { d, told } = replyDeps();
    expect(await handleLarkMessage(inMsg(), d)).toBe('sent');
    expect(d.deliver).toHaveBeenCalledWith(expect.objectContaining({ id: 99 }), 'Yes, in stock', 'lark:om_in_1');
    expect(told[0]).toContain('Đã gửi cho Gần nhất');
    expect(told[0]).toBe('Đã gửi cho Gần nhất: Yes, in stock');
  });
  it('reply tin không tìm ra liên kết: không đoán, không gửi', async () => {
    const { d, told } = replyDeps();
    expect(await handleLarkMessage(inMsg({ parentId: 'om_khac' }), d)).toBe('refused');
    expect(d.deliver).not.toHaveBeenCalled();
    expect(d.latestConversation).not.toHaveBeenCalled();
    expect(told[0]).toContain('Chưa gửi');
  });
  it('dịch sang ngôn ngữ của khách theo tin gần nhất, mặc định theo cài đặt gian', async () => {
    const { d } = replyDeps();
    await handleLarkMessage(inMsg(), d);
    expect(d.translate).toHaveBeenCalledWith('Dạ còn hàng ạ', ['How much?'], 'en', expect.any(Object));
  });
  it('khách ở gian đã tắt chuyển tin: không gửi', async () => {
    const { d, told } = replyDeps({ latestConversation: vi.fn(async () => conv({ page_id: 7 })) });
    expect(await handleLarkMessage(inMsg(), d)).toBe('refused');
    expect(d.deliver).not.toHaveBeenCalled();
    expect(told[0]).toContain('đã tắt');
  });
  it('chưa có khách nào nhắn: báo lý do', async () => {
    const { d, told } = replyDeps({ latestConversation: vi.fn(async () => null) });
    expect(await handleLarkMessage(inMsg(), d)).toBe('refused');
    expect(told[0]).toContain('chưa có khách');
  });
});

describe('Lark → WhatsApp: chặn và báo lý do', () => {
  it('chỉ chat riêng từ đúng người nhận đã cài; tin khác bỏ qua, không trả lời, không giữ chỗ', async () => {
    const { d, told } = replyDeps();
    expect(await handleLarkMessage(inMsg({ chatType: 'group' }), d)).toBe('ignored');
    expect(await handleLarkMessage(inMsg({ openId: 'ou_nguoila1' }), d)).toBe('ignored');
    expect(told).toEqual([]);
    expect(d.claim).not.toHaveBeenCalled();
    expect(d.deliver).not.toHaveBeenCalled();
  });
  it('Lark gửi lại sự kiện (cùng event_id hoặc cùng message_id): chỉ gửi một lần', async () => {
    const { d } = replyDeps();
    expect(await handleLarkMessage(inMsg(), d)).toBe('sent');
    expect(await handleLarkMessage(inMsg(), d)).toBe('duplicate');
    expect(await handleLarkMessage(inMsg({ eventId: 'ev-khac' }), d)).toBe('duplicate');
    expect(await handleLarkMessage(inMsg({ messageId: 'om_khac' }), d)).toBe('duplicate');
    expect(d.deliver).toHaveBeenCalledTimes(1);
  });
  it('ngoài khung 24 giờ: không dịch, không gửi, báo lý do bằng lời thường', async () => {
    const { d, told } = replyDeps({ latestConversation: vi.fn(async () => conv({ last_customer_at: new Date(NOW.getTime() - 25 * 3_600_000) })) });
    expect(await handleLarkMessage(inMsg(), d)).toBe('refused');
    expect(d.translate).not.toHaveBeenCalled();
    expect(d.deliver).not.toHaveBeenCalled();
    expect(told[0]).toContain('quá 24 giờ');
  });
  it('đúng mép 24 giờ vẫn gửi được', async () => {
    const { d } = replyDeps({ latestConversation: vi.fn(async () => conv({ last_customer_at: new Date(NOW.getTime() - 24 * 3_600_000) })) });
    expect(await handleLarkMessage(inMsg(), d)).toBe('sent');
  });
  it('chưa dịch được: không gửi', async () => {
    const { d, told } = replyDeps({ translate: vi.fn(async () => { throw new Error('ai down'); }) });
    expect(await handleLarkMessage(inMsg(), d)).toBe('refused');
    expect(d.deliver).not.toHaveBeenCalled();
    expect(told[0]).toContain('chưa dịch được');
  });
  it('gửi WhatsApp lỗi: báo lý do, không báo "Đã gửi"', async () => {
    const { d, told } = replyDeps({ deliver: vi.fn(async () => ({ ok: false as const, note: 'Meta đang giới hạn số lần gửi.' })) });
    expect(await handleLarkMessage(inMsg(), d)).toBe('refused');
    expect(told[0]).toBe('Chưa gửi cho Gần nhất: Meta đang giới hạn số lần gửi.');
    expect(told.some((t) => t.startsWith('Đã gửi'))).toBe(false);
  });
  it('ảnh, file, tin trống, tin quá dài: không gửi', async () => {
    for (const x of [inMsg({ messageType: 'image', text: '' }), inMsg({ text: '' }), inMsg({ text: 'a'.repeat(1001) })]) {
      const { d, told } = replyDeps();
      expect(await handleLarkMessage(x, d)).toBe('refused');
      expect(d.deliver).not.toHaveBeenCalled();
      expect(told).toHaveLength(1);
    }
  });
});

describe('route nhận sự kiện Lark', () => {
  const post = async (body: unknown, deps: ReplyDeps, raw?: string) => {
    const jobs: Promise<unknown>[] = [];
    const app = larkEventRoutes({ deps, background: (j) => void jobs.push(j) });
    const res = await app.request('/', { method: 'POST', body: raw ?? JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    await Promise.all(jobs);
    return res;
  };
  it('url_verification: trả challenge khi đúng token, 401 khi sai', async () => {
    const { d } = replyDeps();
    const ok = await post({ type: 'url_verification', challenge: 'abc', token: TOKEN }, d);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ challenge: 'abc' });
    expect((await post({ type: 'url_verification', challenge: 'abc', token: 'sai' }, d)).status).toBe(401);
  });
  it('sự kiện sai token: 401, không xử lý', async () => {
    const { d } = replyDeps();
    expect((await post(msgEvent({ token: 'sai' }), d)).status).toBe(401);
    expect(d.enabledPages).not.toHaveBeenCalled();
  });
  it('sự kiện hợp lệ (có mã hoá): trả ngay 200 và xử lý nền, gửi đúng một lần dù Lark gửi lại', async () => {
    const { d, told } = replyDeps();
    const body = { encrypt: encryptLark(msgEvent(), KEY) };
    expect((await post(body, d)).status).toBe(200);
    expect((await post(body, d)).status).toBe(200);
    expect(d.deliver).toHaveBeenCalledTimes(1);
    expect(told).toHaveLength(1);
  });
  it('thân hỏng, mã hoá sai khoá, dạng lạ: 400', async () => {
    const { d } = replyDeps();
    expect((await post(null, d, 'khong-phai-json')).status).toBe(400);
    expect((await post({ encrypt: encryptLark(msgEvent(), 'khoa-khac') }, d)).status).toBe(400);
    expect((await post({ x: 1 }, d)).status).toBe(400);
  });
  it('tin của người lạ: 200 nhưng không gửi gì', async () => {
    const { d, told } = replyDeps();
    expect((await post(msgEvent({ sender: { sender_id: { open_id: 'ou_nguoila1' } } }), d)).status).toBe(200);
    expect(d.deliver).not.toHaveBeenCalled();
    expect(told).toEqual([]);
  });
});
