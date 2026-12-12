// Kênh WhatsApp Business: đọc webhook, gửi Cloud API, cửa sổ 24 giờ, trạng thái gửi, tải ảnh, Embedded Signup, CSP.
import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { one, query } from '../src/db/index.js';
import { fetchWhatsappMedia } from '../src/channels/whatsapp/media.js';
import { parseWhatsappWebhook } from '../src/channels/whatsapp/parse.js';
import { classifyWhatsappError, whatsappReply } from '../src/channels/whatsapp/send.js';
import { applyWhatsappContacts, applyWhatsappStatus } from '../src/channels/whatsapp/status.js';
import { completeWhatsappSignup } from '../src/channels/whatsapp/signup.js';
import { sendErrorNote, sendToChannel, attachmentsRefusal } from '../src/inbox/send.js';
import { WHATSAPP_OUTSIDE_WINDOW_NOTE, whatsappWindowOpen } from '../src/inbox/reply-window.js';
import { asInbound } from '../src/inbox/responder.js';
import { encrypt } from '../src/lib/crypto.js';
import { checkPlatformRules } from '../src/worker/platform-rules.js';
import { adminCsp } from '../src/server/csp.js';
import { channelRoutes } from '../src/server/api/channels.js';
import { hookRoutes } from '../src/server/hooks.js';
import type { AppEnv } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';
import { parseSignupMessage } from '../web/src/pk/bot/whatsapp-signup.js';

const SECRET = 'test-meta-app-secret-0123456789';
const PHONE_ID = '110000000000001';
const WABA = '220000000000002';
const WA = '84901234567';
const TS = '1795000000'; // giây
const ISO = new Date(Number(TS) * 1000).toISOString();
const sign = (raw: string) => `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`;

const payload = (field: string, value: Record<string, unknown>) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: WABA, changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '84850000001', phone_number_id: PHONE_ID }, ...value } }] }],
});
const inbound = (msg: Record<string, unknown>, name = 'Lan Nguyễn') =>
  payload('messages', { contacts: [{ profile: { name }, wa_id: WA }], messages: [{ from: WA, id: 'wamid.IN1', timestamp: TS, ...msg }] });

describe('đọc webhook WhatsApp', () => {
  const first = (body: unknown) => parseWhatsappWebhook(body).messages[0]!;

  it('tin chữ: gian theo phone_number_id, khách là wa_id, tên từ contacts', () => {
    expect(first(inbound({ type: 'text', text: { body: 'Whey giá bao nhiêu' } }))).toEqual({
      channel: 'meta', account: PHONE_ID, platform: 'whatsapp', source: 'inbox', conversationId: `m:${WA}`, messageId: 'wamid.IN1', sender: 'customer',
      text: 'Whey giá bao nhiêu', attachments: [], customerId: WA, customerName: 'Lan Nguyễn', at: ISO, meta: {}, dedupeKey: 'wa:wamid.IN1',
    });
  });
  it('ảnh: lưu media id, không có địa chỉ; kèm chú thích làm chữ; nhãn dán hiện như ảnh', () => {
    expect(first(inbound({ type: 'image', image: { id: '555', caption: 'Hộp này', mime_type: 'image/jpeg' } }))).toMatchObject({ text: 'Hộp này', attachments: [{ type: 'image', mediaId: '555' }] });
    expect(first(inbound({ type: 'sticker', sticker: { id: '556' } }))).toMatchObject({ text: '', attachments: [{ type: 'image', mediaId: '556' }] });
    expect(JSON.stringify(first(inbound({ type: 'image', image: { id: '555' } })))).not.toContain('http');
  });
  it('tệp, thoại, video, vị trí, danh thiếp, nút bấm, trả lời nhanh đều ra chữ đọc được', () => {
    expect(first(inbound({ type: 'document', document: { id: '1', filename: 'don.pdf' } }))).toMatchObject({ text: '[Tệp: don.pdf]', attachments: [{ type: 'file', mediaId: '1', name: 'don.pdf' }] });
    expect(first(inbound({ type: 'audio', audio: { id: '2' } }))).toMatchObject({ text: '[Tin nhắn thoại]', attachments: [{ type: 'audio', mediaId: '2' }] });
    expect(first(inbound({ type: 'video', video: { id: '3' } })).text).toBe('[Video]');
    expect(first(inbound({ type: 'location', location: { latitude: 10.77, longitude: 106.7, name: 'Gymplaza', address: 'Q1' } })).text).toBe('[Vị trí] Gymplaza, Q1 (10.77, 106.7)');
    expect(first(inbound({ type: 'contacts', contacts: [{ name: { formatted_name: 'Anh Ba' } }] })).text).toBe('[Danh thiếp: Anh Ba]');
    expect(first(inbound({ type: 'button', button: { text: 'Đặt hàng', payload: 'x' } })).text).toBe('Đặt hàng');
    expect(first(inbound({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'a', title: 'Còn hàng' } } })).text).toBe('Còn hàng');
    expect(first(inbound({ type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'b', title: 'Vị socola' } } })).text).toBe('Vị socola');
    expect(first(inbound({ type: 'unsupported' })).text).toContain('chưa hỗ trợ');
  });
  it('thả cảm xúc, thông báo hệ thống, payload lạ: không ra tin, không ném lỗi', () => {
    expect(parseWhatsappWebhook(inbound({ type: 'reaction', reaction: { emoji: '👍' } })).messages).toEqual([]);
    expect(parseWhatsappWebhook(inbound({ type: 'system' })).messages).toEqual([]);
    for (const bad of [null, 'x', {}, { object: 'page' }, { object: 'whatsapp_business_account', entry: 'x' }, payload('messages', { messages: [{ type: 'text' }] })]) {
      expect(parseWhatsappWebhook(bad)).toEqual({ messages: [], statuses: [], contacts: [], accountUpdates: [] });
    }
  });
  it('trạng thái gửi: sent, delivered, read, failed kèm mã lỗi', () => {
    const p = parseWhatsappWebhook(payload('messages', { statuses: [
      { id: 'w1', status: 'sent', timestamp: TS, recipient_id: WA },
      { id: 'w2', status: 'delivered', timestamp: TS },
      { id: 'w3', status: 'read', timestamp: TS },
      { id: 'w4', status: 'failed', timestamp: TS, errors: [{ code: 131047, title: 'Re-engagement message' }] },
      { id: 'w5', status: 'deleted', timestamp: TS },
    ] }));
    expect(p.messages).toEqual([]);
    expect(p.statuses).toEqual([
      { account: PHONE_ID, messageId: 'w1', status: 'sent' }, { account: PHONE_ID, messageId: 'w2', status: 'delivered' },
      { account: PHONE_ID, messageId: 'w3', status: 'read' }, { account: PHONE_ID, messageId: 'w4', status: 'failed', errorCode: 131047 },
    ]);
  });
  it('smb_message_echoes: tin nhân viên gõ trên điện thoại là staff, hội thoại theo số khách nhận', () => {
    const m = first(payload('smb_message_echoes', { message_echoes: [{ from: '84850000001', to: WA, id: 'wamid.ECHO', timestamp: TS, type: 'text', text: { body: 'Dạ còn ạ' } }] }));
    expect(m).toMatchObject({ sender: 'staff', conversationId: `m:${WA}`, text: 'Dạ còn ạ', customerId: null, customerName: null, dedupeKey: 'wa:wamid.ECHO', account: PHONE_ID });
    expect(m.history).toBeUndefined();
  });
  it('history: tin cũ đánh dấu history; from khác khách của luồng là staff', () => {
    const p = parseWhatsappWebhook(payload('history', { history: [{ metadata: { phase: 0, chunk_order: 1, progress: 10 }, threads: [{ id: WA, messages: [
      { from: WA, id: 'wamid.H1', timestamp: TS, type: 'text', text: { body: 'chào shop' }, history_context: { status: 'READ' } },
      { from: '84850000001', id: 'wamid.H2', timestamp: TS, type: 'text', text: { body: 'dạ chào anh' } },
    ] }] }] }));
    expect(p.messages.map((m) => [m.messageId, m.sender, m.history, m.conversationId])).toEqual([['wamid.H1', 'customer', true, `m:${WA}`], ['wamid.H2', 'staff', true, `m:${WA}`]]);
    expect(p.messages[0]!.customerId).toBe(WA);
    expect(parseWhatsappWebhook(payload('history', { history: [{ errors: [{ code: 2593109 }] }] })).messages).toEqual([]);
  });
  it('smb_app_state_sync: lấy tên danh bạ, bỏ bản xoá', () => {
    const p = parseWhatsappWebhook(payload('smb_app_state_sync', { state_sync: [
      { type: 'contact', contact: { full_name: 'Chị Lan', phone_number: '+84 901 234 567' }, action: 'add' },
      { type: 'contact', contact: { full_name: 'Đã xoá', phone_number: '84900000000' }, action: 'remove' },
    ] }));
    expect(p.contacts).toEqual([{ account: PHONE_ID, waId: WA, name: 'Chị Lan' }]);
  });
  it('tin chuẩn đi qua asInbound của hàng chờ', () => {
    expect(asInbound(first(inbound({ type: 'text', text: { body: 'x' } })))).not.toBeNull();
  });
});

describe('webhook /hooks/meta với WhatsApp', () => {
  const app = new Hono().route('/hooks', hookRoutes);
  beforeEach(() => vi.mocked(query).mockReset().mockResolvedValue([{ status: 'queued', pancake_page_id: `meta:${PHONE_ID}` }] as never));
  const post = (body: unknown, sig?: string) => {
    const raw = JSON.stringify(body);
    return app.request('/hooks/meta', { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': sig ?? sign(raw) } });
  };

  it('sai chữ ký thì 401, không ghi gì', async () => {
    expect((await post(inbound({ type: 'text', text: { body: 'x' } }), sign('giả'))).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
  it('tin khách xếp vào hàng chờ theo kênh meta + phone_number_id', async () => {
    expect((await post(inbound({ type: 'text', text: { body: 'x' } }))).status).toBe(200);
    const [sql, params] = vi.mocked(query).mock.calls[0]!;
    expect(String(sql)).toContain('channel_kind=$2 AND external_id=$3');
    expect((params as unknown[]).slice(0, 3)).toEqual(['wa:wamid.IN1', 'meta', PHONE_ID]);
    expect(JSON.parse(String((params as unknown[])[3]))).toMatchObject({ platform: 'whatsapp', conversationId: `m:${WA}`, sender: 'customer', customerName: 'Lan Nguyễn' });
  });
  it('history xếp hàng với cờ history (worker không kích bot)', async () => {
    await post(payload('history', { history: [{ threads: [{ id: WA, messages: [{ from: WA, id: 'wamid.H1', timestamp: TS, type: 'text', text: { body: 'cũ' } }] }] }] }));
    expect(JSON.parse(String((vi.mocked(query).mock.calls[0]![1] as unknown[])[3]))).toMatchObject({ history: true, sender: 'customer' });
  });
  it('statuses cập nhật send_status theo mã tin, giới hạn trong gian WhatsApp đó', async () => {
    await post(payload('messages', { statuses: [{ id: 'wamid.OUT1', status: 'delivered', timestamp: TS }] }));
    const [sql, params] = vi.mocked(query).mock.calls[0]!;
    expect(String(sql)).toContain('UPDATE messages');
    expect(String(sql)).toContain("p.platform='whatsapp' AND p.external_id=$2");
    expect(params).toEqual(['wamid.OUT1', PHONE_ID, 'sent', null, false]);
  });
  it('lỗi DB thì 500 để Meta gửi lại', async () => {
    vi.mocked(query).mockImplementationOnce(() => Promise.reject(new Error('db')));
    expect((await post(inbound({ type: 'text', text: { body: 'x' } }))).status).toBe(500);
  });
});

describe('trạng thái gửi và tên danh bạ', () => {
  beforeEach(() => vi.mocked(query).mockReset());
  it('failed: ghi lỗi theo mã và báo nhân viên kiểm', async () => {
    vi.mocked(query).mockResolvedValueOnce([{ conversation_id: 7 }] as never).mockResolvedValue([] as never);
    await applyWhatsappStatus({ account: PHONE_ID, messageId: 'w', status: 'failed', errorCode: 131047 });
    expect(vi.mocked(query).mock.calls[0]![1]).toEqual(['w', PHONE_ID, 'failed', 'whatsapp_outside_window', true]);
    expect(String(vi.mocked(query).mock.calls[1]![0])).toContain('needs_check=true');
  });
  it('sent/read: xoá cờ cần kiểm khi hết tin không rõ; không có dòng khớp thì không làm gì thêm', async () => {
    vi.mocked(query).mockResolvedValueOnce([{ conversation_id: 7 }] as never).mockResolvedValue([] as never);
    await applyWhatsappStatus({ account: PHONE_ID, messageId: 'w', status: 'read' });
    expect(String(vi.mocked(query).mock.calls[1]![0])).toContain('needs_check=false');
    vi.mocked(query).mockReset().mockResolvedValue([] as never);
    await applyWhatsappStatus({ account: PHONE_ID, messageId: 'lạ', status: 'sent' });
    expect(query).toHaveBeenCalledTimes(1);
  });
  it('tên danh bạ chỉ điền hội thoại chưa có tên', async () => {
    vi.mocked(query).mockResolvedValue([] as never);
    await applyWhatsappContacts([{ account: PHONE_ID, waId: WA, name: 'Chị Lan' }]);
    const [sql, params] = vi.mocked(query).mock.calls[0]!;
    expect(String(sql)).toContain('c.customer_name IS NULL');
    expect(params).toEqual([PHONE_ID, [WA], ['Chị Lan']]);
  });
});

describe('gửi qua WhatsApp Cloud API', () => {
  const cred = { token: 'biz-token', facebookPageId: PHONE_ID };
  const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  const req = (over: Record<string, unknown> = {}) => ({ account: PHONE_ID, conversationExternalId: `m:${WA}`, text: 'Dạ còn ạ', ...over });
  const file = (over: Record<string, unknown> = {}) => ({ kind: 'image' as const, name: 'a.jpg', mime: 'image/jpeg', size: 4, stream: () => Readable.from([Buffer.from('abcd')]), ...over });

  it('tin chữ: đúng URL, thân JSON, token ở header không ở URL, lấy id từ messages[0]', async () => {
    const f = reply({ messaging_product: 'whatsapp', contacts: [{ input: WA, wa_id: WA }], messages: [{ id: 'wamid.OUT' }] });
    expect(await whatsappReply(req(), { credentialFor: async () => cred, fetchFn: f })).toEqual({ ok: true, messageId: 'wamid.OUT' });
    const [url, init] = f.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(`https://graph.facebook.com/v23.0/${PHONE_ID}/messages`);
    expect(url).not.toContain('biz-token');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer biz-token');
    expect(JSON.parse(String(init.body))).toEqual({ messaging_product: 'whatsapp', recipient_type: 'individual', to: WA, type: 'text', text: { preview_url: false, body: 'Dạ còn ạ' } });
  });
  it('ảnh: tải lên /media rồi gửi theo media id; ảnh webp hoặc tệp gửi dạng document kèm tên', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'media-1' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ messages: [{ id: 'wamid.IMG' }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'media-2' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ messages: [{ id: 'wamid.DOC' }] })));
    const res = await whatsappReply(req({ text: '', files: [file(), file({ kind: 'file', name: 'bang-gia.pdf', mime: 'application/pdf' })] }), { credentialFor: async () => cred, fetchFn: f as unknown as typeof fetch });
    expect(res).toEqual({ ok: true, messageId: 'wamid.IMG', extraIds: ['wamid.DOC'] });
    const calls = f.mock.calls as [string, RequestInit][];
    expect(calls[0]![0]).toBe(`https://graph.facebook.com/v23.0/${PHONE_ID}/media`);
    expect(String((calls[0]![1].headers as Record<string, string>)['Content-Type'])).toContain('multipart/form-data');
    expect(JSON.parse(String(calls[1]![1].body))).toMatchObject({ type: 'image', image: { id: 'media-1' }, to: WA });
    expect(JSON.parse(String(calls[3]![1].body))).toMatchObject({ type: 'document', document: { id: 'media-2', filename: 'bang-gia.pdf' } });
  });
  it('Meta báo ngoài cửa sổ (131047), người nhận lỗi, giới hạn, lỗi tạm thời', async () => {
    const err = (code: number, status = 400) => whatsappReply(req(), { credentialFor: async () => cred, fetchFn: reply({ error: { code, message: 'x' } }, status) });
    expect(await err(131047)).toMatchObject({ ok: false, error: 'whatsapp_outside_window', retryable: false, unknownOutcome: false });
    expect(await err(131026)).toMatchObject({ error: 'meta_user_unavailable' });
    expect(await err(130429)).toMatchObject({ error: 'meta_rate_limit', retryable: true });
    expect(await err(131000, 500)).toMatchObject({ error: 'meta_temporary', unknownOutcome: true });
    expect(await err(190)).toMatchObject({ error: 'meta_token_invalid' });
    expect(classifyWhatsappError(400, 999999, undefined).error).toBe('meta_999999');
    expect(sendErrorNote('whatsapp_outside_window')).toBe(WHATSAPP_OUTSIDE_WINDOW_NOTE);
  });
  it('không gọi Meta khi: chưa nối, hội thoại lạ, số lạ, quá 4096 ký tự', async () => {
    const f = reply({});
    expect(await whatsappReply(req(), { credentialFor: async () => null, fetchFn: f })).toMatchObject({ error: 'meta_not_connected' });
    expect(await whatsappReply(req({ conversationExternalId: 'c:1' }), { credentialFor: async () => cred, fetchFn: f })).toMatchObject({ error: 'meta_bad_conversation' });
    expect(await whatsappReply(req({ conversationExternalId: 'm:12ab' }), { credentialFor: async () => cred, fetchFn: f })).toMatchObject({ error: 'meta_bad_conversation' });
    expect(await whatsappReply(req({ text: 'a'.repeat(4097) }), { credentialFor: async () => cred, fetchFn: f })).toMatchObject({ error: 'meta_too_long' });
    expect(await whatsappReply(req(), { credentialFor: async () => { throw new Error('db'); }, fetchFn: f })).toMatchObject({ error: 'meta_internal', retryable: true });
    expect(f).not.toHaveBeenCalled();
  });
  it('đứt giữa chừng thì không rõ kết quả, không thử lại', async () => {
    const f = (async () => { throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } }); }) as unknown as typeof fetch;
    expect(await whatsappReply(req(), { credentialFor: async () => cred, fetchFn: f })).toMatchObject({ error: 'outcome_unknown', retryable: false, unknownOutcome: true });
  });
});

describe('cửa sổ 24 giờ của WhatsApp', () => {
  const now = new Date('2026-12-03T10:00:00Z');
  const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  it('luật thuần', () => {
    expect(whatsappWindowOpen(ago(23.9), now)).toBe(true);
    expect(whatsappWindowOpen(ago(24.1), now)).toBe(false);
    expect(whatsappWindowOpen(null, now)).toBe(false);
    expect(whatsappWindowOpen('không phải ngày', now)).toBe(false);
  });
  it('bot chỉ soạn nháp khi ngoài cửa sổ', () => {
    const base = { platform: 'whatsapp' as const, source: 'inbox' as const, now, botMessagesInConv: 0, privateReplyAlreadySent: false };
    expect(checkPlatformRules({ ...base, lastCustomerAt: new Date(ago(25)) })).toMatchObject({ allowed: false, hardBlock: false });
    expect(checkPlatformRules({ ...base, lastCustomerAt: new Date(ago(2)) }).allowed).toBe(true);
  });
  describe('sendToChannel', () => {
    const fetchMock = vi.fn();
    const send = () => sendToChannel({ channel: 'meta', platform: 'whatsapp', account: PHONE_ID, conversationExternalId: `m:${WA}`, replyToMessageId: null, text: 'Dạ còn ạ', idempotencyKey: 'k', sentBy: 'staff' });
    beforeEach(() => {
      vi.mocked(one).mockReset();
      fetchMock.mockReset().mockResolvedValue(new Response(JSON.stringify({ messages: [{ id: 'wamid.OK' }] })));
      vi.stubGlobal('fetch', fetchMock);
    });
    it('quá 24 giờ: không gọi Meta, báo rõ', async () => {
      vi.mocked(one).mockResolvedValueOnce({ last: new Date(Date.now() - 25 * 3_600_000).toISOString() } as never);
      expect(await send()).toEqual({ ok: false, error: 'whatsapp_outside_window', retryable: false, unknownOutcome: false });
      expect(fetchMock).not.toHaveBeenCalled();
    });
    it('hội thoại chưa có tin khách: coi như ngoài cửa sổ', async () => {
      vi.mocked(one).mockResolvedValueOnce(null as never);
      expect(await send()).toMatchObject({ error: 'whatsapp_outside_window' });
    });
    it('trong cửa sổ: gửi bằng token đã lưu', async () => {
      vi.mocked(one).mockResolvedValueOnce({ last: new Date(Date.now() - 3_600_000).toISOString() } as never).mockResolvedValueOnce({ token_enc: encrypt('biz-token'), fb: null } as never);
      expect(await send()).toEqual({ ok: true, messageId: 'wamid.OK' });
      expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer biz-token' });
    });
    it('lỗi DB khi kiểm cửa sổ: chưa gửi gì, thử lại được', async () => {
      vi.mocked(one).mockRejectedValueOnce(new Error('db'));
      expect(await send()).toMatchObject({ error: 'meta_internal', retryable: true });
    });
    it('WhatsApp nhận ảnh, tệp; Instagram thì không', () => {
      expect(attachmentsRefusal('meta', 'whatsapp', `m:${WA}`)).toBeNull();
      expect(attachmentsRefusal('meta', 'instagram', 'm:1')).not.toBeNull();
    });
  });
});

describe('tải ảnh khách bằng media id', () => {
  const cred = { token: 'biz-token', facebookPageId: PHONE_ID };
  const png = new Uint8Array([137, 80, 78, 71]);
  it('hỏi Graph địa chỉ tạm rồi tải bằng token; token chỉ ở lần gọi đầu của CDN', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1', mime_type: 'image/png' })))
      .mockResolvedValueOnce(new Response(png, { headers: { 'content-type': 'image/png' } }));
    const r = await fetchWhatsappMedia(PHONE_ID, '555', { credentialFor: async () => cred, fetchFn: f as unknown as typeof fetch });
    expect(r).toMatchObject({ ok: true, contentType: 'image/png' });
    const calls = f.mock.calls as [unknown, RequestInit][];
    expect(String(calls[0]![0])).toBe('https://graph.facebook.com/v23.0/555');
    expect(calls[0]![1].headers).toMatchObject({ Authorization: 'Bearer biz-token' });
    expect(calls[1]![1].headers).toMatchObject({ Authorization: 'Bearer biz-token' });
  });
  it('địa chỉ ngoài CDN cho phép, id lạ, chưa nối, Graph lỗi: không tải', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ url: 'https://evil.example/x.png' })));
    expect(await fetchWhatsappMedia(PHONE_ID, '555', { credentialFor: async () => cred, fetchFn: f as unknown as typeof fetch })).toEqual({ ok: false, reason: 'not_allowed' });
    expect(f).toHaveBeenCalledTimes(1);
    expect(await fetchWhatsappMedia(PHONE_ID, '../x', { credentialFor: async () => cred, fetchFn: f as unknown as typeof fetch })).toEqual({ ok: false, reason: 'not_allowed' });
    expect(await fetchWhatsappMedia(PHONE_ID, '555', { credentialFor: async () => null })).toEqual({ ok: false, reason: 'upstream' });
    const bad = vi.fn().mockResolvedValue(new Response('{}', { status: 400 }));
    expect(await fetchWhatsappMedia(PHONE_ID, '555', { credentialFor: async () => cred, fetchFn: bad as unknown as typeof fetch })).toEqual({ ok: false, reason: 'upstream' });
  });
});

describe('Embedded Signup', () => {
  const graph = (over: Record<string, unknown> = {}) => vi.fn(async (u: URL | string) => {
    const url = String(u);
    const body = Object.entries({
      'oauth/access_token': { access_token: 'biz-token' },
      [`${WABA}/phone_numbers`]: { data: [{ id: PHONE_ID, display_phone_number: '+84 850 000 001', verified_name: 'Gymplaza' }] },
      [`${WABA}/subscribed_apps`]: { success: true },
      [`${PHONE_ID}/smb_app_data`]: { success: true },
      ...over,
    }).find(([k]) => url.includes(k))?.[1];
    return new Response(JSON.stringify(body ?? { error: { code: 100, message: 'lạ' } }), { status: body ? 200 : 400 });
  });

  it('đổi mã, kiểm số thuộc tài khoản, đăng ký webhook, xin đồng bộ lịch sử và danh bạ', async () => {
    const f = graph();
    const warn = vi.fn();
    expect(await completeWhatsappSignup({ code: 'c1', wabaId: WABA, phoneNumberId: PHONE_ID }, f as unknown as typeof fetch, warn)).toEqual({ token: 'biz-token', name: 'Gymplaza', displayPhone: '+84 850 000 001' });
    const urls = f.mock.calls.map((c) => String(c[0]));
    expect(urls[0]).toContain('oauth/access_token');
    expect(urls[0]).toContain('code=c1');
    expect(urls.some((u) => u.includes(`${WABA}/subscribed_apps`))).toBe(true);
    const sync = f.mock.calls.filter((c) => String(c[0]).includes('smb_app_data')).map((c) => String(((c[1] as RequestInit).body as URLSearchParams).get('sync_type')));
    expect(sync).toEqual(['smb_app_state_sync', 'history']);
    expect(warn).not.toHaveBeenCalled();
  });
  it('số không thuộc tài khoản thì từ chối, không đăng ký webhook', async () => {
    const f = graph({ [`${WABA}/phone_numbers`]: { data: [{ id: '999999999' }] } });
    await expect(completeWhatsappSignup({ code: 'c1', wabaId: WABA, phoneNumberId: PHONE_ID }, f as unknown as typeof fetch)).rejects.toThrow('không thuộc');
    expect(f.mock.calls.some((c) => String(c[0]).includes('subscribed_apps'))).toBe(false);
  });
  it('xin đồng bộ lỗi chỉ cảnh báo, vẫn nối được', async () => {
    const f = graph({ [`${PHONE_ID}/smb_app_data`]: undefined });
    const warn = vi.fn();
    await expect(completeWhatsappSignup({ code: 'c1', wabaId: WABA, phoneNumberId: PHONE_ID }, f as unknown as typeof fetch, warn)).resolves.toMatchObject({ token: 'biz-token' });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  describe('POST /api/channels/whatsapp/signup', () => {
    const app = new Hono<AppEnv>();
    app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
    let role = 'admin';
    app.use('*', async (c, next) => {
      c.set('user', { id: 1, username: 'admin', display_name: 'Admin', role } as never);
      await next();
    });
    app.route('/channels', channelRoutes);
    const body = { code: 'c1', waba_id: WABA, phone_number_id: PHONE_ID };
    const call = (b: unknown = body) => app.request('/channels/whatsapp/signup', { method: 'POST', body: JSON.stringify(b), headers: { 'Content-Type': 'application/json' } });
    beforeEach(() => {
      role = 'admin';
      vi.mocked(one).mockReset();
      vi.mocked(query).mockReset().mockResolvedValue([] as never);
      vi.stubGlobal('fetch', graph());
    });

    it('lưu token mã hoá và tạo gian meta/whatsapp theo phone_number_id', async () => {
      vi.mocked(one).mockResolvedValueOnce(null as never).mockResolvedValueOnce({ id: 9 } as never);
      const res = await call();
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, id: 9, name: 'Gymplaza', refreshed: false });
      const cred = vi.mocked(query).mock.calls.find((c) => String(c[0]).includes('channel_credentials'))!;
      expect((cred[1] as string[])[0]).toBe(PHONE_ID);
      expect((cred[1] as string[])[1]).not.toContain('biz-token');
      expect(JSON.parse((cred[1] as string[])[2]!)).toMatchObject({ platform: 'whatsapp', waba_id: WABA });
      const ins = vi.mocked(one).mock.calls[1]!;
      expect(String(ins[0])).toContain("'whatsapp'");
      expect(ins[1]).toEqual([`meta:${PHONE_ID}`, 'Gymplaza', null, PHONE_ID, null]);
    });
    it('gian đã có thì chỉ làm mới token', async () => {
      vi.mocked(one).mockResolvedValueOnce({ id: 4, channel_kind: 'meta' } as never);
      expect(await (await call()).json()).toEqual({ ok: true, id: 4, name: 'Gymplaza', refreshed: true });
    });
    it('số đã gắn kênh khác thì 409; id không phải số thì 400; Meta lỗi thì 502; không phải Quản trị thì bị chặn', async () => {
      vi.mocked(one).mockResolvedValueOnce({ id: 4, channel_kind: 'pancake' } as never);
      expect((await call()).status).toBe(409);
      expect((await call({ ...body, phone_number_id: 'abc' })).status).toBe(400);
      vi.mocked(one).mockResolvedValueOnce(null as never);
      vi.stubGlobal('fetch', graph({ 'oauth/access_token': undefined }));
      expect((await call()).status).toBe(502);
      role = 'agent';
      expect([401, 403]).toContain((await call()).status);
    });
    it('config: bật khi có META_WA_CONFIG_ID, trả thông số khởi tạo SDK', async () => {
      const res = await app.request('/channels/whatsapp/config');
      expect(await res.json()).toEqual({ enabled: true, app_id: process.env.META_APP_ID, config_id: '1234500001', graph_version: 'v23.0' });
    });
  });

  it('trình duyệt: chỉ nhận sự kiện từ facebook.com, đọc đủ id, bỏ loại lạ', () => {
    const fin = JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', data: { phone_number_id: PHONE_ID, waba_id: WABA } });
    expect(parseSignupMessage('https://www.facebook.com', fin)).toEqual({ kind: 'finish', wabaId: WABA, phoneNumberId: PHONE_ID });
    expect(parseSignupMessage('https://web.facebook.com', JSON.parse(fin))).toMatchObject({ kind: 'finish' });
    expect(parseSignupMessage('https://evil.example', fin)).toBeNull();
    expect(parseSignupMessage('https://www.facebook.com', JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: { current_step: 'x' } }))).toEqual({ kind: 'cancel' });
    expect(parseSignupMessage('https://www.facebook.com', JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { waba_id: 'x' } }))).toMatchObject({ kind: 'error' });
    expect(parseSignupMessage('https://www.facebook.com', 'không phải json')).toBeNull();
    expect(parseSignupMessage('https://www.facebook.com', JSON.stringify({ type: 'khác', event: 'FINISH' }))).toBeNull();
  });
});

describe('CSP trang quản trị', () => {
  it('mặc định giữ nguyên, không cho gì của Facebook', () => {
    expect(adminCsp(false)).toBe("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https://bizweb.dktcdn.net https://sapo.dktcdn.net https://social.dktcdn.net https://*.zdn.vn https://*.zadn.vn https://*.fbcdn.net https://*.cdninstagram.com https://*.susercontent.com https://*.shopeemobile.com https://*.sp.mms.shopee.sg https://*.tiktokcdn.com https://*.tiktokcdn-us.com https://*.ibyteimg.com https://*.byteimg.com; media-src 'self' https://*.fbcdn.net https://*.cdninstagram.com https://*.susercontent.com https://*.dlmd.me https://*.zdn.vn https://*.zadn.vn https://*.tiktokcdn.com https://*.tiktokcdn-us.com; connect-src 'self'; frame-ancestors 'none'");
  });
  it('bật nối WhatsApp: chỉ thêm SDK, khung đăng nhập và kết nối tới Facebook', () => {
    const csp = adminCsp(true);
    expect(csp).toContain("script-src 'self' https://connect.facebook.net;");
    expect(csp).toContain('frame-src https://www.facebook.com https://web.facebook.com https://staticxx.facebook.com');
    expect(csp).toContain("connect-src 'self' https://www.facebook.com https://graph.facebook.com;");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("frame-ancestors 'none'");
  });
});
