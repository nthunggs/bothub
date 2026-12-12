// WhatsApp quét mã (thiết bị liên kết): tin từ cầu nối vào hộp thư, khách và nhân viên, khoá ký khớp dịch vụ cầu nối, đường gửi, khung 24 giờ không áp dụng,
// trạng thái phiên, phiên chờ quét. Không có kết nối WhatsApp thật: mọi lời gọi mạng là giả.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { bridgeTarget } from '../src/channels/bridge/client.js';
import { parseBridgeEvents } from '../src/channels/bridge/parse.js';
import { verifyBridge } from '../src/channels/bridge/signature.js';
import { cancelPairing, fetchQrFile, fetchQrMedia, pairingStatus, sessionState, startPairing, WhatsappQrError } from '../src/channels/whatsapp-qr/client.js';
import { applyWaQrStatus, parseWaQrStatus } from '../src/channels/whatsapp-qr/status.js';
import { one } from '../src/db/index.js';
import { attachmentsRefusal, bridgeSourceOf, sendToChannel } from '../src/inbox/send.js';
import { shouldForward } from '../src/inbox/lark-forward/forward.js';
import { handleLarkMessage, type ReplyDeps, type TargetConv } from '../src/inbox/lark-forward/reply.js';
import { bridgeSecret, sign, verify } from '../wa-bridge/src/security.js';

const ev = (over: Record<string, unknown> = {}) => ({
  source: 'whatsapp_qr', account: 'wa_84900000000', conversation_id: 'm:84901234567', message_id: 'ABC123DEF456', sender: 'customer', text: 'Hello',
  attachments: [], created_at: 1_800_000_000, meta: { customer_id: '84901234567', customer_name: 'Alice' }, ...over,
});

describe('tin từ cầu nối WhatsApp quét mã vào hộp thư', () => {
  it('tin khách: kênh whatsapp_qr, nền tảng whatsapp_qr, tên và số khách, khoá chống trùng theo gian', () => {
    const [m] = parseBridgeEvents('whatsapp_qr', { events: [ev()] });
    expect(m).toMatchObject({
      channel: 'whatsapp_qr', platform: 'whatsapp_qr', source: 'inbox', account: 'wa_84900000000', conversationId: 'm:84901234567', messageId: 'ABC123DEF456',
      sender: 'customer', text: 'Hello', customerId: '84901234567', customerName: 'Alice', dedupeKey: 'bridge:whatsapp_qr:wa_84900000000:ABC123DEF456',
    });
    expect(m!.at).toBe(new Date(1_800_000_000_000).toISOString());
  });

  it('tin anh tự gõ trên điện thoại là tin nhân viên, không phải khách', () => {
    const [m] = parseBridgeEvents('whatsapp_qr', { events: [ev({ sender: 'shop_staff', meta: { customer_id: '84901234567', customer_name: null } })] });
    expect(m!.sender).toBe('staff');
  });

  it('ảnh đi theo mã ảnh của kho tạm; mã lạ hoặc nguồn khác bị bỏ', () => {
    const [m] = parseBridgeEvents('whatsapp_qr', { events: [ev({ attachments: [{ type: 'image', media_id: 'ABC123DEF456' }, { type: 'image', media_id: '../x' }] })] });
    expect(m!.attachments).toEqual([{ type: 'image', mediaId: 'ABC123DEF456' }, { type: 'image' }]);
    const [z] = parseBridgeEvents('zalo_personal', { events: [{ ...ev({ attachments: [{ type: 'image', media_id: 'ABC123DEF456' }] }), source: 'zalo_personal' }] });
    expect(z!.attachments).toEqual([{ type: 'image' }]);
    expect(parseBridgeEvents('whatsapp_qr', { events: [{ ...ev(), source: 'shopee' }] })).toEqual([]);
  });

  it('tệp khách gửi (tài liệu, video, tin thoại) đi theo mã tệp kèm tên, loại, cỡ; tên và loại bẩn bị làm sạch', () => {
    const [m] = parseBridgeEvents('whatsapp_qr', {
      events: [ev({ attachments: [
        { type: 'file', media_id: 'ABC123DEF456', name: 'bao-gia.pdf', mime: 'application/pdf', size: 2048 },
        { type: 'video', media_id: 'ABC123DEF457', name: 'Video.mp4', mime: '<script>', size: -5 },
        { type: 'file', media_id: '../x', name: 'x.pdf' },
      ] })],
    });
    expect(m!.attachments).toEqual([
      { type: 'file', mediaId: 'ABC123DEF456', name: 'bao-gia.pdf', mime: 'application/pdf', size: 2048 },
      { type: 'video', mediaId: 'ABC123DEF457', name: 'Video.mp4' },
      { type: 'file' },
    ]);
  });

  it('tải tệp khách gửi: chỉ nhận loại tệp không phải ảnh, chặn quá cỡ; đường tải ảnh không nhận tệp', async () => {
    const reply = (status: number, kind: string | null, type: string, body = 'abc', extra: Record<string, string> = {}) =>
      vi.fn(async () => new Response(body, { status, headers: { 'content-type': type, ...(kind ? { 'x-wa-kind': kind } : {}), ...extra } })) as unknown as typeof fetch;
    expect(await fetchQrFile('wa_84900000000', 'ABC123DEF456', reply(200, 'document', 'application/pdf'))).toEqual({ ok: true, body: Buffer.from('abc') });
    expect(await fetchQrFile('wa_84900000000', 'ABC123DEF456', reply(404, null, 'application/json'))).toEqual({ ok: false, reason: 'not_found' });
    expect(await fetchQrFile('wa_84900000000', 'ABC123DEF456', reply(200, 'image', 'image/png'))).toEqual({ ok: false, reason: 'upstream' });
    expect(await fetchQrFile('wa_84900000000', 'ABC123DEF456', reply(200, 'document', 'text/html', 'x', { 'content-length': String(51 * 1024 * 1024) }))).toEqual({ ok: false, reason: 'too_large' });
    expect(await fetchQrMedia('wa_84900000000', 'ABC123DEF456', reply(200, 'document', 'image/png'))).toEqual({ ok: false, reason: 'upstream' });
    expect(await fetchQrMedia('wa_84900000000', 'ABC123DEF456', reply(200, 'image', 'image/png'))).toMatchObject({ ok: true });
  });

  it('chỉ chuyển về Lark tin khách vừa nhắn, không chuyển tin nhân viên gõ trên điện thoại', () => {
    const [cust] = parseBridgeEvents('whatsapp_qr', { events: [ev()] });
    const [staff] = parseBridgeEvents('whatsapp_qr', { events: [ev({ sender: 'shop_staff', message_id: 'X2X2X2X2' })] });
    expect(shouldForward(cust!, 'whatsapp_qr')).toBe(true);
    expect(shouldForward(staff!, 'whatsapp_qr')).toBe(false);
  });
});

describe('khoá ký dùng chung với dịch vụ cầu nối', () => {
  it('khoá botHub dẫn xuất từ ENCRYPTION_KEY khớp đúng khoá của dịch vụ wa-bridge', () => {
    const { base, secret } = bridgeTarget('whatsapp_qr');
    expect(base).toBe('http://bot-cs-wa:3420');
    expect(secret).toBe(bridgeSecret(process.env.ENCRYPTION_KEY!));
    const ts = String(Math.floor(Date.now() / 1000));
    const body = '{"events":[]}';
    expect(verifyBridge(secret, ts, sign(secret, ts, body), body)).toBe(true);
  });
});

describe('đường gửi tin', () => {
  it('whatsapp_qr đi đường cầu nối, nhận ảnh, tệp không cần bật riêng', () => {
    expect(bridgeSourceOf('whatsapp_qr', 'whatsapp_qr')).toBe('whatsapp_qr');
    expect(attachmentsRefusal('whatsapp_qr', 'whatsapp_qr', 'm:84901234567')).toBeNull();
  });

  it('gửi tin chữ: gọi đúng địa chỉ cầu nối, ký đúng, có khoá idempotency; không có giới hạn 24 giờ', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ ok: true, message_id: '3EB0AAAA' }), { status: 200 });
    }));
    const r = await sendToChannel({
      channel: 'whatsapp_qr', platform: 'whatsapp_qr', account: 'wa_84900000000', conversationExternalId: 'm:84901234567', replyToMessageId: null,
      text: 'Dạ còn hàng ạ', idempotencyKey: 'k-0123456789', sentBy: 'staff',
    });
    vi.unstubAllGlobals();
    expect(r).toEqual({ ok: true, messageId: '3EB0AAAA' });
    expect(calls[0]!.url).toBe('http://bot-cs-wa:3420/internal/bot/reply');
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(verify(bridgeSecret(process.env.ENCRYPTION_KEY!), h['X-Bot-Timestamp'], h['X-Bot-Signature'], calls[0]!.init.body as string)).toBe(true);
    expect(JSON.parse(calls[0]!.init.body as string)).toMatchObject({ source: 'whatsapp_qr', account: 'wa_84900000000', conversation_id: 'm:84901234567', text: 'Dạ còn hàng ạ', sent_by: 'staff' });
  });
});

describe('Lark → WhatsApp quét mã: không có khung 24 giờ', () => {
  const NOW = new Date('2026-12-10T10:00:00Z');
  const conv = (kind: string): TargetConv => ({ id: 7, page_id: 1, external_id: 'm:84901234567', customer_name: 'John', last_customer_at: new Date(NOW.getTime() - 5 * 24 * 3_600_000), account: 'wa_84900000000', channel_kind: kind, platform: kind === 'meta' ? 'whatsapp' : 'whatsapp_qr' });
  const run = async (kind: string) => {
    const deliver = vi.fn(async () => ({ ok: true as const }));
    const told: string[] = [];
    const d: ReplyDeps = {
      now: () => NOW, enabledPages: async () => [{ id: 1, name: 'A', defaultLang: 'en' }], claim: async () => true, linkedConversation: async () => null,
      latestConversation: async () => conv(kind), conversationById: async () => conv(kind), customerTexts: async () => [], translate: async () => ({ lang: 'en', text: 'Yes' }),
      deliver, tell: async (_o, t) => void told.push(t),
    };
    const out = await handleLarkMessage({ eventId: 'e', messageId: 'om1', openId: 'ou_x', chatType: 'p2p', messageType: 'text', text: 'Còn hàng', parentId: '', rootId: '' }, d);
    return { out, deliver, told };
  };
  it('số quét mã: 5 ngày sau tin cuối của khách vẫn gửi được', async () => {
    const r = await run('whatsapp_qr');
    expect(r.out).toBe('sent');
    expect(r.deliver).toHaveBeenCalled();
  });
  it('WhatsApp Cloud API vẫn bị chặn quá 24 giờ', async () => {
    const r = await run('meta');
    expect(r.out).toBe('refused');
    expect(r.told[0]).toContain('quá 24 giờ');
  });
});

describe('trạng thái phiên cầu nối báo về', () => {
  it('chỉ nhận trạng thái hợp lệ của tài khoản đúng dạng', () => {
    expect(parseWaQrStatus({ status: { account: 'wa_84900000000', state: 'relink' } })).toEqual({ account: 'wa_84900000000', state: 'relink' });
    expect(parseWaQrStatus({ status: { account: 'wa_84900000000', state: 'boom' } })).toBeNull();
    expect(parseWaQrStatus({ status: { account: '../x', state: 'connected' } })).toBeNull();
    expect(parseWaQrStatus({ events: [] })).toBeNull();
  });
  it('bị đăng xuất thì đánh dấu mất kết nối và báo Lark một lần (không kèm số điện thoại); nối lại thì không báo', async () => {
    const alert = vi.fn(async () => true);
    vi.mocked(one).mockResolvedValueOnce({ id: 3, name: 'WhatsApp QR · Alice', before: 'connected' });
    await applyWaQrStatus({ account: 'wa_84900000000', state: 'relink' }, alert);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(alert.mock.calls)).not.toContain('84900000000');
    vi.mocked(one).mockResolvedValueOnce({ id: 3, name: 'x', before: 'disconnected' });
    await applyWaQrStatus({ account: 'wa_84900000000', state: 'relink' }, alert);
    vi.mocked(one).mockResolvedValueOnce({ id: 3, name: 'x', before: 'disconnected' });
    await applyWaQrStatus({ account: 'wa_84900000000', state: 'connected' }, alert);
    expect(alert).toHaveBeenCalledTimes(1);
  });
});

describe('gọi dịch vụ cầu nối từ trang Kết nối', () => {
  const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it('bắt đầu quét và đọc mã QR; phiên bận thì báo rõ', async () => {
    expect(await startPairing(reply(200, { ok: true, id: 'abcdefgh1234' }))).toBe('abcdefgh1234');
    await expect(startPairing(reply(200, { ok: false, error: 'busy' }))).rejects.toMatchObject({ code: 'busy' });
    expect(await pairingStatus('abcdefgh1234', reply(200, { ok: true, status: 'qr', qr: '2@abc,def' }))).toEqual({ status: 'qr', qr: '2@abc,def' });
    expect(await pairingStatus('abcdefgh1234', reply(200, { ok: true, status: 'connected', account: 'wa_84900000000', phone: '84900000000', name: 'Alice' }))).toEqual({ status: 'connected', account: 'wa_84900000000', phone: '84900000000', name: 'Alice' });
    expect(await pairingStatus('abcdefgh1234', reply(200, { ok: true, status: 'expired' }))).toEqual({ status: 'expired' });
    await expect(pairingStatus('zzzzzzzz', reply(404, { ok: false }))).rejects.toMatchObject({ code: 'not_found' });
  });
  it('yêu cầu GET ký trên đường dẫn kèm query; cầu nối không chạy thì báo lỗi dễ hiểu', async () => {
    const fetchFn = vi.fn(async (_u: URL, init: RequestInit) => {
      const h = init.headers as Record<string, string>;
      expect(verify(bridgeSecret(process.env.ENCRYPTION_KEY!), h['X-Bot-Timestamp'], h['X-Bot-Signature'], '/internal/wa/status?account=wa_84900000000')).toBe(true);
      return new Response(JSON.stringify({ ok: true, state: 'reconnecting' }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await sessionState('wa_84900000000', fetchFn)).toBe('reconnecting');
    const down = vi.fn(async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    expect(await sessionState('wa_84900000000', down)).toBe('unreachable');
    await expect(startPairing(down)).rejects.toBeInstanceOf(WhatsappQrError);
    await expect(startPairing(reply(401, { ok: false }))).rejects.toMatchObject({ code: 'rejected' });
    await cancelPairing('abcdefgh1234', down);
  });
});
