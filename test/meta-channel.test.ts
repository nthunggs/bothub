// Kênh Meta: chữ ký, đọc payload, đổi sang tin hộp thư, gửi qua Graph API, webhook, nối tài khoản và thêm page.
import { createHmac } from 'node:crypto';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { one, query } from '../src/db/index.js';
import { shouldLogRejectedWebhook, unverifiedWebhookObject, verifyMetaSignature, verifyMetaSignatureAny, verifyTokenMatches } from '../src/channels/meta/signature.js';
import { metaToInbound, parseMetaWebhook } from '../src/channels/meta/parse.js';
import { classifyGraphError, metaProfileName, metaReply } from '../src/channels/meta/send.js';
import { clearStickerCache, isStickerImageUrl, listPackStickers, listStickerPacks, searchStickers, StickerError } from '../src/channels/meta/stickers.js';
import { clearZaloStickerCache, isZaloStickerImageUrl, listZaloPackStickers, listZaloStickerPacks, searchZaloStickerPacks } from '../src/channels/bridge/zalo-stickers.js';
import { clearShopeeStickerCache, isShopeeStickerImageUrl, listShopeePackStickers, listShopeeStickerPacks, SHOPEE_STICKER_ID_RE } from '../src/channels/bridge/shopee-stickers.js';
import { sendErrorNote } from '../src/inbox/send.js';
import { hookRoutes } from '../src/server/hooks.js';
import { channelRoutes, metaCallbackRoutes, readMetaState } from '../src/server/api/channels.js';
import { ownMetaAppIds, webhookSecrets } from '../src/channels/meta/apps.js';
import { env } from '../src/config.js';
import { setIntegrationSnapshotForTest } from '../src/lib/integration-config.js';
import { operatorVars, publicPageRoutes, renderPublicPage } from '../src/server/public-pages.js';
import { encrypt } from '../src/lib/crypto.js';
import type { AppEnv } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';
import { hmac } from '../src/lib/crypto.js';

const APP_ID = '1677700000000001';
const SECRET = 'test-meta-app-secret-0123456789';
// App mới "Sample Plus CS Hub" chạy song song (đặt trong test/setup.ts)
const APP2_ID = '2208000000000004';
const SECRET2 = 'test-meta-app2-secret-0123456789';
const PAGE_ID = '100001'; // trùng pancake_page_id của PAGES.fb_auto
const PSID = 'psid-9';
const T = Date.parse('2026-11-23T09:59:50.000Z');
const sign = (raw: string, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

const fbMessage = (over: Record<string, unknown> = {}, msg: Record<string, unknown> = {}) => ({
  object: 'page',
  entry: [{ id: PAGE_ID, time: T, messaging: [{ sender: { id: PSID }, recipient: { id: PAGE_ID }, timestamp: T, message: { mid: 'm_abc', text: 'Whey gold giá bao nhiêu', ...msg }, ...over }] }],
});
const fbEcho = (appId: string, text = 'Dạ em chào anh') => ({
  object: 'page',
  entry: [{ id: PAGE_ID, time: T, messaging: [{ sender: { id: PAGE_ID }, recipient: { id: PSID }, timestamp: T, message: { mid: 'm_echo', text, is_echo: true, app_id: Number(appId) } }] }],
});

describe('chữ ký webhook Meta', () => {
  const raw = Buffer.from(JSON.stringify(fbMessage()));
  it('đúng chữ ký thì nhận', () => expect(verifyMetaSignature(raw, sign(raw.toString()), SECRET)).toBe(true));
  it('sai chữ ký, thiếu header, sai tiền tố thì từ chối', () => {
    expect(verifyMetaSignature(raw, sign('khác'), SECRET)).toBe(false);
    expect(verifyMetaSignature(raw, undefined, SECRET)).toBe(false);
    expect(verifyMetaSignature(raw, sign(raw.toString()).replace('sha256=', 'sha1='), SECRET)).toBe(false);
    expect(verifyMetaSignature(raw, 'sha256=zz', SECRET)).toBe(false);
    expect(verifyMetaSignature(raw, sign(raw.toString()), '')).toBe(false);
  });
  it('hai app: chữ ký của app nào cũng nhận, không khớp app nào thì từ chối', () => {
    const secrets = webhookSecrets();
    expect(secrets).toEqual([SECRET, SECRET2]);
    expect(verifyMetaSignatureAny(raw, sign(raw.toString(), SECRET), secrets)).toBe(true);
    expect(verifyMetaSignatureAny(raw, sign(raw.toString(), SECRET2), secrets)).toBe(true);
    expect(verifyMetaSignatureAny(raw, sign(raw.toString(), 'secret-của-app-lạ-0123456789'), secrets)).toBe(false);
    expect(verifyMetaSignatureAny(raw, undefined, secrets)).toBe(false);
    expect(verifyMetaSignatureAny(raw, sign(raw.toString()), [])).toBe(false);
  });
  it('verify token so đúng từng ký tự', () => {
    expect(verifyTokenMatches('abc', 'abc')).toBe(true);
    expect(verifyTokenMatches('abd', 'abc')).toBe(false);
    expect(verifyTokenMatches(undefined, 'abc')).toBe(false);
  });
});

describe('parseMetaWebhook', () => {
  it('đọc tin khách Facebook', () => {
    const [e] = parseMetaWebhook(fbMessage(), APP_ID);
    expect(e).toMatchObject({ platform: 'facebook', accountId: PAGE_ID, kind: 'message', messageId: 'm_abc', customerId: PSID, fromPage: false, fromOwnApp: false, dedupeKey: 'meta:facebook:m_abc' });
    expect(e!.at).toBe(new Date(T).toISOString());
  });
  it('khách bấm "Trả lời" vào một tin cũ: giữ mid của tin được trích; tin thường thì không có', () => {
    const [e] = parseMetaWebhook(fbMessage({}, { text: 'Cái này bao nhiêu serving', reply_to: { mid: 'm_cu' } }), APP_ID);
    expect(e).toMatchObject({ messageId: 'm_abc', quoteMessageId: 'm_cu' });
    expect(metaToInbound(e!).meta).toMatchObject({ quote_msg_id: 'm_cu' });
    expect(parseMetaWebhook(fbMessage(), APP_ID)[0]).not.toHaveProperty('quoteMessageId');
    expect(metaToInbound(parseMetaWebhook(fbMessage({}, { reply_to: { story: { id: 's1' } } }), APP_ID)[0]!).meta).not.toHaveProperty('quote_msg_id');
  });
  it('echo từ app khác (Pancake, Business Suite) là tin của page, không phải của app mình', () => {
    const [e] = parseMetaWebhook(fbEcho('1234567'), APP_ID);
    expect(e).toMatchObject({ fromPage: true, fromOwnApp: false, customerId: PSID, appId: '1234567' });
    const [own] = parseMetaWebhook(fbEcho(APP_ID), APP_ID);
    expect(own).toMatchObject({ fromPage: true, fromOwnApp: true });
  });
  it('bỏ đã xem, đã nhận, tin thu hồi', () => {
    expect(parseMetaWebhook({ object: 'page', entry: [{ id: PAGE_ID, messaging: [{ sender: { id: PSID }, recipient: { id: PAGE_ID }, read: { watermark: 1 } }] }] }, APP_ID)).toEqual([]);
    expect(parseMetaWebhook(fbMessage({}, { is_deleted: true }), APP_ID)).toEqual([]);
  });
  it('postback: khách bấm nút coi như nhắn tiêu đề nút', () => {
    const [e] = parseMetaWebhook({ object: 'page', entry: [{ id: PAGE_ID, messaging: [{ sender: { id: PSID }, recipient: { id: PAGE_ID }, timestamp: T, postback: { mid: 'm_pb', title: 'Xem giá' } }] }] }, APP_ID);
    expect(e).toMatchObject({ kind: 'message', text: 'Xem giá', messageId: 'm_pb', fromPage: false });
  });
  it('bình luận Facebook mới; bỏ sửa và xoá', () => {
    const change = (verb: string) => ({ object: 'page', entry: [{ id: PAGE_ID, changes: [{ field: 'feed', value: { item: 'comment', verb, comment_id: '111_222', post_id: '100001_333', from: { id: 'u-5', name: 'Lan' }, message: 'Còn hàng không', created_time: 1795929590 } }] }] });
    const [e] = parseMetaWebhook(change('add'), APP_ID);
    expect(e).toMatchObject({ kind: 'comment', messageId: '111_222', postId: '100001_333', customerId: 'u-5', customerName: 'Lan', fromPage: false, threadId: '111_222' });
    expect(parseMetaWebhook(change('edited'), APP_ID)).toEqual([]);
    expect(parseMetaWebhook(change('remove'), APP_ID)).toEqual([]);
  });
  it('tin và bình luận Instagram', () => {
    const msg = parseMetaWebhook({ object: 'instagram', entry: [{ id: 'ig-1', messaging: [{ sender: { id: 'igsid-1' }, recipient: { id: 'ig-1' }, timestamp: T, message: { mid: 'ig_m1', text: 'Shop ơi' } }] }] }, APP_ID);
    expect(msg[0]).toMatchObject({ platform: 'instagram', accountId: 'ig-1', customerId: 'igsid-1', dedupeKey: 'meta:instagram:ig_m1' });
    const cmt = parseMetaWebhook({ object: 'instagram', entry: [{ id: 'ig-1', changes: [{ field: 'comments', value: { id: 'c-9', text: 'Giá?', from: { id: 'igsid-2', username: 'lan' }, media: { id: 'media-1' } } }] }] }, APP_ID);
    expect(cmt[0]).toMatchObject({ kind: 'comment', messageId: 'c-9', postId: 'media-1', customerName: 'lan', threadId: 'c-9' });
    const reply = parseMetaWebhook({ object: 'instagram', entry: [{ id: 'ig-1', changes: [{ field: 'comments', value: { id: 'c-10', parent_id: 'c-9', text: 'Còn ạ', from: { id: 'ig-1', username: 'gymplaza' } } }] }] }, APP_ID);
    expect(reply[0]).toMatchObject({ threadId: 'c-9', fromPage: true });
  });
  it('bình luận trả lời trên Facebook thuộc luồng của bình luận cha; ảnh trong tin chỉ giữ link https', () => {
    const [r] = parseMetaWebhook({ object: 'page', entry: [{ id: PAGE_ID, changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: '111_999', parent_id: '111_222', post_id: '100001_333', from: { id: PAGE_ID, name: 'Gymplaza' }, message: 'Còn ạ' } }] }] }, APP_ID);
    expect(r).toMatchObject({ threadId: '111_222', fromPage: true });
    const [m] = parseMetaWebhook(fbMessage({}, { text: undefined, attachments: [{ type: 'image', payload: { url: 'https://scontent/x.jpg' } }, { type: 'image', payload: { url: 'http://x' } }] }), APP_ID);
    expect(m!.attachments).toEqual([{ type: 'image', url: 'https://scontent/x.jpg' }, { type: 'image' }]);
  });
  it('tin ở hội thoại app khác đang giữ (entry.standby) vẫn được nhận như tin thường', () => {
    const [e] = parseMetaWebhook({ object: 'instagram', entry: [{ id: 'ig-1', time: T, standby: [{ sender: { id: 'igsid-7' }, recipient: { id: 'ig-1' }, timestamp: T, message: { mid: 'ig_sb1', text: 'Còn hàng không shop' } }] }] }, APP_ID);
    expect(e).toMatchObject({ platform: 'instagram', accountId: 'ig-1', customerId: 'igsid-7', dedupeKey: 'meta:instagram:ig_sb1', text: 'Còn hàng không shop' });
  });
  it('dạng lạ trả mảng rỗng', () => {
    for (const bad of [null, 'x', {}, { object: 'user' }, { object: 'page', entry: 'x' }, { object: 'page', entry: [{}] }]) expect(parseMetaWebhook(bad, APP_ID)).toEqual([]);
  });
});


describe('đổi sự kiện Meta sang tin hộp thư', () => {
  it('tin khách: kênh meta, hội thoại theo người khách, tài khoản là id page', () => {
    const m = metaToInbound(parseMetaWebhook(fbMessage(), APP_ID)[0]!);
    expect(m).toMatchObject({ channel: 'meta', account: PAGE_ID, platform: 'facebook', source: 'inbox', conversationId: `m:${PSID}`, messageId: 'm_abc', sender: 'customer', customerId: PSID, dedupeKey: 'meta:facebook:m_abc' });
  });
  it('echo do chính app gửi là bot; app khác (Business Suite, Pancake) là nhân viên', () => {
    expect(metaToInbound(parseMetaWebhook(fbEcho(APP_ID), APP_ID)[0]!)).toMatchObject({ sender: 'bot', conversationId: `m:${PSID}`, customerId: null });
    expect(metaToInbound(parseMetaWebhook(fbEcho('1234567'), APP_ID)[0]!)).toMatchObject({ sender: 'staff', conversationId: `m:${PSID}` });
    // Tin botHub gửi qua app mới dội về mang app_id app mới: vẫn là của bot, không coi là nhân viên gõ ngoài botHub
    expect(ownMetaAppIds()).toEqual([APP_ID, APP2_ID]);
    expect(metaToInbound(parseMetaWebhook(fbEcho(APP2_ID), ownMetaAppIds())[0]!)).toMatchObject({ sender: 'bot' });
    expect(metaToInbound(parseMetaWebhook(fbEcho(APP_ID), ownMetaAppIds())[0]!)).toMatchObject({ sender: 'bot' });
    expect(metaToInbound(parseMetaWebhook(fbEcho('1234567'), ownMetaAppIds())[0]!)).toMatchObject({ sender: 'staff' });
  });
  it('bình luận: hội thoại theo luồng bình luận cấp 1, giữ id bài viết', () => {
    const [e] = parseMetaWebhook({ object: 'page', entry: [{ id: PAGE_ID, changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: '111_999', parent_id: '111_222', post_id: '100001_333', from: { id: 'u-5', name: 'Lan' }, message: 'Ship HN bao lâu' } }] }] }, APP_ID);
    expect(metaToInbound(e!)).toMatchObject({ source: 'comment', conversationId: 'c:111_222', sender: 'customer', customerName: 'Lan', meta: { post_id: '100001_333' } });
  });
});

describe('gửi thẳng qua Meta', () => {
  const cred = { token: 'page-token', facebookPageId: '555' };
  const ok = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  const req = (over: Record<string, unknown> = {}) => ({ platform: 'facebook', account: PAGE_ID, conversationExternalId: `m:${PSID}`, text: 'Dạ còn ạ', ...over });

  it('app khác đang giữ hội thoại: xin giữ về rồi gửi lại một lần; không xin được thì báo lỗi riêng', async () => {
    const notOwner = () => new Response(JSON.stringify({ error: { code: 100, error_subcode: 2534037, message: 'not thread owner' } }), { status: 400 });
    const calls: string[] = [];
    let sends = 0;
    const f = vi.fn(async (url: string | URL) => {
      const u = String(url);
      calls.push(u.replace(/^.*\/555\//, ''));
      if (u.endsWith('/take_thread_control')) return new Response(JSON.stringify({ success: true }), { status: 200 });
      sends += 1;
      return sends === 1 ? notOwner() : new Response(JSON.stringify({ recipient_id: PSID, message_id: 'm_sau' }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await metaReply(req(), { credentialFor: async () => cred, fetchFn: f })).toEqual({ ok: true, messageId: 'm_sau' });
    expect(calls).toEqual(['messages', 'take_thread_control', 'messages']);
    const [, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[1]! as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ recipient: { id: PSID } });

    const denied = vi.fn(async (url: string | URL) => (String(url).endsWith('/take_thread_control')
      ? new Response(JSON.stringify({ error: { code: 27, error_subcode: 2534118 } }), { status: 400 })
      : notOwner())) as unknown as typeof fetch;
    expect(await metaReply(req(), { credentialFor: async () => cred, fetchFn: denied })).toMatchObject({ ok: false, error: 'meta_not_thread_owner', retryable: false });
    expect((denied as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2);
  });
  it('tin nhắn: gọi Send API của page, token ở header, không ở URL', async () => {
    const f = ok({ recipient_id: PSID, message_id: 'm_out' });
    expect(await metaReply(req(), { credentialFor: async () => cred, fetchFn: f })).toEqual({ ok: true, messageId: 'm_out' });
    const [url, init] = (f as ReturnType<typeof vi.fn>).mock.calls[0]! as [string, RequestInit];
    expect(url).toMatch(/\/555\/messages$/);
    expect(url).not.toContain('page-token');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer page-token');
    expect(JSON.parse(String(init.body))).toEqual({ recipient: { id: PSID }, messaging_type: 'RESPONSE', message: { text: 'Dạ còn ạ' } });
  });
  it('nhãn dán Messenger: gửi đúng mã (giữ nguyên mọi chữ số), không kèm chữ; Instagram, bình luận hoặc mã lạ thì từ chối, không gọi Meta', async () => {
    const f = ok({ recipient_id: PSID, message_id: 'm_st' });
    expect(await metaReply(req({ text: '', stickerId: '12345678901234567890' }), { credentialFor: async () => cred, fetchFn: f })).toEqual({ ok: true, messageId: 'm_st' });
    const [, init] = (f as ReturnType<typeof vi.fn>).mock.calls[0]! as [string, RequestInit];
    expect(String(init.body)).toBe(`{"recipient":{"id":"${PSID}"},"messaging_type":"RESPONSE","message":{"sticker_id":12345678901234567890}}`);
    const g = ok({});
    for (const over of [{ platform: 'instagram', conversationExternalId: 'm:igsid-1' }, { conversationExternalId: 'c:111_222' }, { stickerId: '12 OR 1' }, { stickerId: '' }]) {
      expect(await metaReply(req({ text: '', stickerId: '1064722203555913', ...over }), { credentialFor: async () => cred, fetchFn: g })).toMatchObject({ ok: false, error: 'channel_not_supported' });
    }
    expect(g).not.toHaveBeenCalled();
  });
  it('kho nhãn dán: tìm theo từ khoá và theo bộ bằng app token, chỉ nhận mã số và ảnh trên fbcdn.net, đệm lại lần gọi sau', async () => {
    clearStickerCache();
    const urls: string[] = [];
    const f = (async (url: URL) => {
      urls.push(`${url.pathname}?q=${url.searchParams.get('q') ?? ''}&locale=${url.searchParams.get('locale')}&token=${url.searchParams.get('access_token') === `${APP_ID}|${SECRET}`}`);
      if (url.pathname.endsWith('/sticker_packs')) return new Response(JSON.stringify({ data: [{ id: '1488418902871406', name: 'Bóng đá', sticker_count: 5, preview_image_url: 'https://scontent.xx.fbcdn.net/p.png' }, { id: 'x', name: 'hỏng' }] }));
      return new Response(JSON.stringify({ data: [
        { id: '1064722203555913', name: 'Cảm ơn', image_url: 'https://scontent-fra5-1.xx.fbcdn.net/a.png?oh=1' },
        { id: '222222', name: 'ảnh lạ', image_url: 'https://evil.example/a.png' },
        { id: 'abc', name: 'mã lạ', image_url: 'https://scontent.xx.fbcdn.net/b.png' },
      ] }));
    }) as unknown as typeof fetch;
    expect(await searchStickers(' cảm ơn ', { fetchFn: f })).toEqual([{ id: '1064722203555913', name: 'Cảm ơn', image_url: 'https://scontent-fra5-1.xx.fbcdn.net/a.png?oh=1' }]);
    expect(await searchStickers('cảm ơn', { fetchFn: f })).toHaveLength(1);
    expect(await searchStickers('a', { fetchFn: f })).toEqual([]);
    expect(await listStickerPacks({ fetchFn: f })).toEqual([{ id: '1488418902871406', name: 'Bóng đá', count: 5, preview_url: 'https://scontent.xx.fbcdn.net/p.png' }]);
    expect(await listPackStickers('1488418902871406', { fetchFn: f })).toHaveLength(1);
    expect(await listPackStickers('../me', { fetchFn: f })).toEqual([]);
    expect(urls).toEqual([
      expect.stringMatching(/\/sticker_search\?q=cảm ơn&locale=vi_VN&token=true$/),
      expect.stringMatching(/\/sticker_packs\?q=&locale=vi_VN&token=true$/),
      expect.stringMatching(/\/sticker_packs\/1488418902871406\/stickers\?q=&locale=vi_VN&token=true$/),
    ]);
    await expect(searchStickers('lỗi mạng', { fetchFn: (async () => new Response('{}', { status: 500 })) as unknown as typeof fetch })).rejects.toBeInstanceOf(StickerError);
    expect(isStickerImageUrl('http://scontent.xx.fbcdn.net/a.png')).toBe(false);
  });
  it('kho nhãn dán Zalo: đọc bộ từ /sticker, nhãn dán và mã OA từ /cate-stickers, lọc bộ theo tên không dấu; chỉ nhận ảnh trên zadn.vn', async () => {
    clearZaloStickerCache();
    const paths: string[] = [];
    const f = (async (url: URL) => {
      paths.push(url.pathname + url.search);
      if (url.pathname === '/sticker') return new Response(JSON.stringify({ error: 0, value: {
        hot: [{ id: '2bc4811cbd5954070d48', name: 'Shama Hí Hí', iconUrl: 'https://zalo-api.zadn.vn/0/shama_thumb.png', totalImage: '20 sticker' }],
        all: [
          { id: '632477e34ba6a2f8fbb7', name: 'Mèo Méo Meo', thumbImg: 'https://zalo-api.zadn.vn/2/preview/240x240.png', totalImage: '12 sticker' },
          { id: '2bc4811cbd5954070d48', name: 'Shama Hí Hí', iconUrl: 'https://zalo-api.zadn.vn/0/shama_thumb.png', totalImage: '20 sticker' },
          { id: 'khong-hop-le', name: 'x', iconUrl: 'https://zalo-api.zadn.vn/x.png' },
          { id: 'aaaaaaaaaaaaaaaaaaaa', name: 'ảnh lạ', iconUrl: 'https://evil.example/x.png' },
        ],
      } }));
      return new Response(JSON.stringify({ error: 0, value: [
        { id: '2f5f4c147051990fc040', url: 'https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid=41455&size=130&version=2' },
        { id: '7ac5068e3acbd3958ada', url: 'https://evil.example/a.png' },
      ] }));
    }) as unknown as typeof fetch;
    expect(await listZaloStickerPacks({ fetchFn: f })).toEqual([
      { id: '2bc4811cbd5954070d48', name: 'Shama Hí Hí', count: 20, preview_url: 'https://zalo-api.zadn.vn/0/shama_thumb.png' },
      { id: '632477e34ba6a2f8fbb7', name: 'Mèo Méo Meo', count: 12, preview_url: 'https://zalo-api.zadn.vn/2/preview/240x240.png' },
    ]);
    expect((await searchZaloStickerPacks('meo meo', { fetchFn: f })).map((p) => p.id)).toEqual(['632477e34ba6a2f8fbb7']);
    expect(await listZaloPackStickers('632477e34ba6a2f8fbb7', { fetchFn: f })).toEqual([{ id: '2f5f4c147051990fc040', name: '', image_url: 'https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid=41455&size=130&version=2' }]);
    expect(await listZaloPackStickers('../x', { fetchFn: f })).toEqual([]);
    // Danh sách bộ chỉ gọi một lần (đệm), chi tiết bộ gọi đúng mã bộ
    expect(paths).toEqual(['/sticker', '/cate-stickers?cid=632477e34ba6a2f8fbb7']);
    expect(isZaloStickerImageUrl('https://zadn.vn.evil.example/a.png')).toBe(false);
  });
  it('kho nhãn dán Shopee: bộ từ manifest.json, nhãn dán từ tệp của bộ, mã gửi là "<mã bộ>:<mã nhãn dán>", ảnh ở đúng thư mục kho; bộ hỏng thì bỏ qua', async () => {
    clearShopeeStickerCache();
    const paths: string[] = [];
    const f = (async (url: string) => {
      const path = new URL(url).pathname.replace('/shopee/shopee-sticker-live-vn/', '');
      paths.push(path);
      if (path === 'manifest.json') return new Response(JSON.stringify({ packs: [{ pid: 'shrimp_vn_new', reg: ['VN'] }, { pid: 'hong_vn' }, { pid: '../x' }] }));
      if (path === 'packs/shrimp_vn_new/shrimp_vn_new.json') return new Response(JSON.stringify({ stickers: [{ sid: '0001', ext: 'png' }, { sid: '0002', ext: 'gif' }, { sid: '../3' }] }));
      return new Response('no', { status: 404 });
    }) as unknown as typeof fetch;
    expect(await listShopeeStickerPacks({ fetchFn: f })).toEqual([
      { id: 'shrimp_vn_new', name: 'shrimp', count: 2, preview_url: 'https://deo.shopeemobile.com/shopee/shopee-sticker-live-vn/packs/shrimp_vn_new/0001@1x.png' },
    ]);
    expect(await listShopeePackStickers('shrimp_vn_new', { fetchFn: f })).toEqual([
      { id: 'shrimp_vn_new:0001', name: '', image_url: 'https://deo.shopeemobile.com/shopee/shopee-sticker-live-vn/packs/shrimp_vn_new/0001@1x.png' },
      { id: 'shrimp_vn_new:0002', name: '', image_url: 'https://deo.shopeemobile.com/shopee/shopee-sticker-live-vn/packs/shrimp_vn_new/0002@1x.gif' },
    ]);
    expect(await listShopeePackStickers('../x', { fetchFn: f })).toEqual([]);
    expect(paths).toEqual(['manifest.json', 'packs/shrimp_vn_new/shrimp_vn_new.json', 'packs/hong_vn/hong_vn.json']);
    expect(SHOPEE_STICKER_ID_RE.test('shrimp_vn_new:0001')).toBe(true);
    expect(SHOPEE_STICKER_ID_RE.test('shrimp_vn_new')).toBe(false);
    expect(isShopeeStickerImageUrl('https://deo.shopeemobile.com/shopee/shopee-sticker-live-vn/packs/a_vn/0001@1x.png')).toBe(true);
    expect(isShopeeStickerImageUrl('https://deo.shopeemobile.com/khac/a.png')).toBe(false);
    expect(isShopeeStickerImageUrl('https://evil.shopeemobile.com.example/shopee/shopee-sticker-live-vn/packs/a/1.png')).toBe(false);
  });
  it('Instagram gửi qua page Facebook gắn kèm; bình luận Instagram trả lời bằng /replies, Facebook bằng /comments', async () => {
    const f = ok({ id: 'c_out' });
    await metaReply(req({ platform: 'instagram', account: 'ig-1', conversationExternalId: 'm:igsid-1' }), { credentialFor: async () => cred, fetchFn: f });
    await metaReply(req({ platform: 'instagram', account: 'ig-1', conversationExternalId: 'c:c-9' }), { credentialFor: async () => cred, fetchFn: f });
    expect(await metaReply(req({ conversationExternalId: 'c:111_222' }), { credentialFor: async () => cred, fetchFn: f })).toEqual({ ok: true, messageId: 'c_out' });
    const urls = (f as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(urls[0]).toMatch(/\/555\/messages$/);
    expect(urls[1]).toMatch(/\/c-9\/replies$/);
    expect(urls[2]).toMatch(/\/111_222\/comments$/);
  });
  it('lỗi Meta: quá 24 giờ, token hỏng, giới hạn, lỗi tạm thời', async () => {
    const err = (code: number, sub?: number, status = 400) => metaReply(req(), { credentialFor: async () => cred, fetchFn: ok({ error: { code, error_subcode: sub, message: 'x' } }, status) });
    expect(await err(10, 2018278)).toMatchObject({ ok: false, error: 'meta_outside_window', retryable: false, unknownOutcome: false });
    expect(await err(190)).toMatchObject({ error: 'meta_token_invalid', retryable: false });
    expect(await err(613)).toMatchObject({ error: 'meta_rate_limit', retryable: true });
    expect(await err(2, undefined, 500)).toMatchObject({ error: 'meta_temporary', retryable: false, unknownOutcome: true }); // có khi Meta vẫn đã gửi
    expect(await err(10, 2534022)).toMatchObject({ error: 'meta_outside_window' }); // Instagram
    expect(await err(200)).toMatchObject({ error: 'meta_permission', retryable: false });
    expect(sendErrorNote('meta_outside_window')).toContain('24 giờ');
  });
  it('chỉ thử lại khi chắc chưa gửi; đứt giữa chừng, quá giờ, 200 mà thân hỏng thì không rõ kết quả', async () => {
    const thrower = (e: unknown) => (async () => { throw e; }) as unknown as typeof fetch;
    const send = (f: typeof fetch) => metaReply(req(), { credentialFor: async () => cred, fetchFn: f });
    expect(await send(thrower(Object.assign(new Error('t'), { name: 'TimeoutError' })))).toMatchObject({ error: 'outcome_unknown', retryable: false, unknownOutcome: true });
    expect(await send(thrower(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })))).toMatchObject({ error: 'network', retryable: true, unknownOutcome: false });
    expect(await send(thrower(new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } })))).toMatchObject({ error: 'outcome_unknown', unknownOutcome: true });
    expect(await send((async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch)).toMatchObject({ error: 'outcome_unknown', unknownOutcome: true });
  });
  it('Meta không trả id thì để trống (tin dội về ghép theo nội dung); lỗi đọc quyền page thì thử lại; Instagram quá 1000 ký tự thì chặn', async () => {
    expect(await metaReply(req(), { credentialFor: async () => cred, fetchFn: ok({ recipient_id: PSID }) })).toEqual({ ok: true, messageId: '' });
    expect(await metaReply(req(), { credentialFor: async () => { throw new Error('db'); } })).toMatchObject({ error: 'meta_internal', retryable: true });
    const f = ok({});
    expect(await metaReply(req({ platform: 'instagram', text: 'a'.repeat(1001) }), { credentialFor: async () => cred, fetchFn: f })).toMatchObject({ error: 'meta_too_long', retryable: false });
    expect(f).not.toHaveBeenCalled();
  });
  it('chưa nối page hoặc hội thoại lạ thì báo lỗi, không gọi Meta', async () => {
    const f = ok({});
    expect(await metaReply(req(), { credentialFor: async () => null, fetchFn: f })).toMatchObject({ error: 'meta_not_connected' });
    expect(await metaReply(req({ conversationExternalId: 'x' }), { credentialFor: async () => cred, fetchFn: f })).toMatchObject({ error: 'meta_bad_conversation' });
    expect(f).not.toHaveBeenCalled();
  });
  it('mã lỗi lạ giữ mã để tra', () => expect(classifyGraphError(400, 368, undefined)).toEqual({ error: 'meta_368', retryable: false, unknownOutcome: false }));
  it('tên khách: Messenger lấy name, Instagram lấy name hoặc username; lỗi trả null', async () => {
    expect(await metaProfileName('facebook', PAGE_ID, PSID, { credentialFor: async () => cred, fetchFn: ok({ name: 'Nguyễn Lan' }) })).toBe('Nguyễn Lan');
    expect(await metaProfileName('instagram', 'ig-1', 'igsid-1', { credentialFor: async () => cred, fetchFn: ok({ username: 'lan.fit' }) })).toBe('lan.fit');
    expect(await metaProfileName('facebook', PAGE_ID, PSID, { credentialFor: async () => cred, fetchFn: ok({ error: { code: 100 } }, 400) })).toBeNull();
    expect(await metaProfileName('facebook', PAGE_ID, PSID, { credentialFor: async () => null })).toBeNull();
  });
});

describe('webhook /hooks/meta', () => {
  const app = new Hono().route('/hooks', hookRoutes);
  beforeEach(() => vi.mocked(query).mockReset());

  it('GET đăng ký: đúng verify token thì trả challenge, sai thì 403', async () => {
    const ok = await app.request('/hooks/meta?hub.mode=subscribe&hub.verify_token=test-meta-verify-token&hub.challenge=12345');
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('12345');
    expect((await app.request('/hooks/meta?hub.mode=subscribe&hub.verify_token=sai&hub.challenge=1')).status).toBe(403);
  });
  it('POST sai chữ ký thì 401, không ghi gì', async () => {
    const raw = JSON.stringify(fbMessage());
    const res = await app.request('/hooks/meta', { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': sign('giả') } });
    expect(res.status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
  it('POST đúng chữ ký thì ghi tin hộp thư vào hàng chờ, tìm gian theo kênh meta + id page', async () => {
    vi.mocked(query).mockResolvedValue([{ status: 'queued', pancake_page_id: `meta:${PAGE_ID}` }] as never);
    const raw = JSON.stringify(fbMessage());
    const res = await app.request('/hooks/meta', { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': sign(raw) } });
    expect(res.status).toBe(200);
    const [sql, params] = vi.mocked(query).mock.calls[0]!;
    expect(sql).toContain("'inbox'");
    expect(sql).toContain('channel_kind=$2 AND external_id=$3');
    expect(sql).toContain("- 'text' - 'attachments' - 'customerName' - 'customerAvatar' - 'accountLogo' - 'customerId' - 'meta' - 'conversationId'"); // gian lạ không giữ dữ liệu khách
    expect((params as unknown[]).slice(0, 3)).toEqual(['meta:facebook:m_abc', 'meta', PAGE_ID]);
    expect(JSON.parse(String((params as unknown[])[3]))).toMatchObject({ conversationId: `m:${PSID}`, sender: 'customer' });
  });
  it('POST ký bằng secret app mới thì nhận như app cũ; ký bằng secret lạ thì 401', async () => {
    vi.mocked(query).mockResolvedValue([{ status: 'queued', pancake_page_id: `meta:${PAGE_ID}` }] as never);
    const raw = JSON.stringify(fbMessage());
    expect((await app.request('/hooks/meta', { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': sign(raw, SECRET2) } })).status).toBe(200);
    expect((vi.mocked(query).mock.calls[0]![1] as unknown[]).slice(0, 3)).toEqual(['meta:facebook:m_abc', 'meta', PAGE_ID]);
    vi.mocked(query).mockClear();
    expect((await app.request('/hooks/meta', { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': sign(raw, 'secret-của-app-lạ-0123456789') } })).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
  it('tin dội về do botHub gửi qua app mới ghi là bot, không phải nhân viên', async () => {
    vi.mocked(query).mockResolvedValue([{ status: 'queued', pancake_page_id: `meta:${PAGE_ID}` }] as never);
    const raw = JSON.stringify(fbEcho(APP2_ID));
    expect((await app.request('/hooks/meta', { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': sign(raw, SECRET2) } })).status).toBe(200);
    expect(JSON.parse(String((vi.mocked(query).mock.calls[0]![1] as unknown[])[3]))).toMatchObject({ sender: 'bot' });
  });
  it('page tự bình luận cấp 1 trên bài của mình thì bỏ, không tạo hội thoại', async () => {
    const raw = JSON.stringify({ object: 'page', entry: [{ id: PAGE_ID, changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: '111_1', post_id: '100001_333', from: { id: PAGE_ID }, message: 'Ghim' } }] }] });
    expect((await app.request('/hooks/meta', { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': sign(raw) } })).status).toBe(200);
    expect(query).not.toHaveBeenCalled();
  });
  it('lỗi DB thì 500 để Meta gửi lại', async () => {
    const failing = { code: 'ECONNREFUSED', message: 'db' };
    vi.mocked(query).mockImplementationOnce(() => Promise.reject(failing));
    const raw = JSON.stringify(fbMessage());
    expect((await app.request('/hooks/meta', { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': sign(raw) } })).status).toBe(500);
  });
  it('đường webhook Pancake cũ không còn: 404 và không ghi gì vào hàng chờ', async () => {
    vi.mocked(query).mockClear();
    const res = await app.request('/hooks/pancake/bat-ky-ma-nao', { method: 'POST', body: JSON.stringify({ event_type: 'messaging', page_id: 'p1', data: { message: { id: 'm1' } } }) });
    expect(res.status).toBe(404);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('cookie state khi nối Meta', () => {
  const mk = (state: string, uid: number, exp: number, appId = APP_ID) => `${state}.${uid}.${exp}.${appId}.${hmac(`${state}.${uid}.${exp}.${appId}`)}`;
  const now = 1_800_000_000;
  it('hợp lệ thì trả id Quản trị và app đã chọn', () => {
    expect(readMetaState(mk('abc', 7, now + 60), 'abc', now)).toEqual({ userId: 7, appId: APP_ID });
    expect(readMetaState(mk('abc', 7, now + 60, APP2_ID), 'abc', now)).toEqual({ userId: 7, appId: APP2_ID });
  });
  it('hết hạn, sai state, sửa id, sửa app, thiếu cookie thì từ chối', () => {
    expect(readMetaState(mk('abc', 7, now - 1), 'abc', now)).toBeNull();
    expect(readMetaState(mk('abc', 7, now + 60), 'abd', now)).toBeNull();
    expect(readMetaState(mk('abc', 7, now + 60).replace('.7.', '.8.'), 'abc', now)).toBeNull();
    expect(readMetaState(mk('abc', 7, now + 60).replace(APP_ID, APP2_ID), 'abc', now)).toBeNull();
    expect(readMetaState(undefined, 'abc', now)).toBeNull();
  });
});

describe('nối Facebook/Instagram bằng app đã chọn', () => {
  const app = new Hono<AppEnv>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
  app.use('*', async (c, next) => {
    c.set('user', { id: 1, username: 'admin', display_name: 'Admin', role: 'admin' } as AppEnv['Variables']['user']);
    await next();
  });
  app.route('/channels', channelRoutes);
  app.route('/callback', metaCallbackRoutes);
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([] as never);
    fetchMock.mockReset().mockImplementation(async (url: URL) => {
      const u = String(url);
      if (u.includes('oauth/access_token')) return new Response(JSON.stringify({ access_token: 'user-token' }), { status: 200 });
      return new Response(JSON.stringify({ data: [{ id: '555', name: 'Gymplaza', access_token: 'page-token', instagram_business_account: { id: '17841400000000', username: 'gymplaza.vn' } }] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
  });
  const start = async (q = '') => {
    const res = await app.request(`/channels/meta/connect${q}`);
    const cookie = /botcs_meta_state=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? '';
    const state = new URL(res.headers.get('location') ?? 'https://x').searchParams.get('state') ?? '';
    return { res, cookie: decodeURIComponent(cookie), state };
  };

  it('mặc định app cũ; ?app=new mở hộp thoại của app mới; app lạ thì 400', async () => {
    const legacy = await start();
    expect(legacy.res.status).toBe(302);
    expect(new URL(legacy.res.headers.get('location')!).searchParams.get('client_id')).toBe(APP_ID);
    const fresh = await start('?app=new');
    expect(new URL(fresh.res.headers.get('location')!).searchParams.get('client_id')).toBe(APP2_ID);
    expect(readMetaState(fresh.cookie, fresh.state)).toMatchObject({ userId: 1, appId: APP2_ID });
    expect((await app.request('/channels/meta/connect?app=khac')).status).toBe(400);
  });
  it('app mới: đổi mã bằng id + secret app mới, lưu token kèm meta_app_id của app mới', async () => {
    const { cookie, state } = await start('?app=new');
    vi.mocked(one).mockResolvedValueOnce({ id: 1 });
    const res = await app.request(`/callback?code=abc&state=${state}`, { headers: { Cookie: `botcs_meta_state=${encodeURIComponent(cookie)}` } });
    expect(res.headers.get('location')).toBe('/admin/?meta_connected=2');
    const tokenCalls = fetchMock.mock.calls.map((c) => new URL(String(c[0]))).filter((u) => u.pathname.endsWith('oauth/access_token'));
    expect(tokenCalls.length).toBe(2);
    for (const u of tokenCalls) {
      expect(u.searchParams.get('client_id')).toBe(APP2_ID);
      expect(u.searchParams.get('client_secret')).toBe(SECRET2);
    }
    const creds = vi.mocked(query).mock.calls.filter((c) => String(c[0]).includes('INSERT INTO channel_credentials'));
    expect(creds.map((c) => [(c[1] as unknown[])[0], (c[1] as unknown[])[3]])).toEqual([['555', APP2_ID], ['17841400000000', APP2_ID]]);
    expect(String(creds[0]![0])).toContain('ON CONFLICT (kind, account_id, meta_app_id)');
  });
  it('app cũ: đổi mã bằng secret app cũ, token ghi meta_app_id = null (gian đang chạy giữ nguyên nghĩa)', async () => {
    const { cookie, state } = await start();
    vi.mocked(one).mockResolvedValueOnce({ id: 1 });
    await app.request(`/callback?code=abc&state=${state}`, { headers: { Cookie: `botcs_meta_state=${encodeURIComponent(cookie)}` } });
    const u = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(u.searchParams.get('client_id')).toBe(APP_ID);
    expect(u.searchParams.get('client_secret')).toBe(SECRET);
    const creds = vi.mocked(query).mock.calls.filter((c) => String(c[0]).includes('INSERT INTO channel_credentials'));
    expect(creds.every((c) => (c[1] as unknown[])[3] === null)).toBe(true);
  });
  it('danh sách app cho nút nối: có app mới thì hai lựa chọn, không lộ secret', async () => {
    const res = await app.request('/channels/meta/apps');
    const body = await res.json();
    expect(body).toEqual({ apps: [{ id: null, key: 'legacy', label: 'App chính' }, { id: APP2_ID, key: 'new', label: 'App thứ hai' }] });
    expect(JSON.stringify(body)).not.toContain('secret');
  });
});

describe('chọn đường nhận tin cho page (PATCH /api/channels/pages/:id)', () => {
  const app = new Hono<AppEnv>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
  app.use('*', async (c, next) => {
    c.set('user', { id: 1, username: 'admin', display_name: 'Admin', role: 'admin' });
    await next();
  });
  app.route('/channels', channelRoutes);
  const patch = (body: unknown) => app.request('/channels/pages/5', { method: 'PATCH', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([] as never);
    fetchMock.mockReset().mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
  });

  it('page Instagram: nhập id một lần, đăng ký webhook qua page Facebook gắn kèm rồi chuyển kênh', async () => {
    vi.mocked(one)
      .mockResolvedValueOnce({ channel_kind: 'pancake', external_id: null, platform: 'instagram' })
      .mockResolvedValueOnce({ token_enc: encrypt('page-token'), info: { facebook_page_id: '555' } });
    const res = await patch({ channel_kind: 'meta', external_id: '17841400000000' });
    expect(res.status).toBe(200);
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/555/subscribed_apps');
    const upd = vi.mocked(query).mock.calls.find((c) => String(c[0]).startsWith('UPDATE pages SET channel_kind'))!;
    expect(upd[1]).toEqual([5, 'meta', '17841400000000']);
  });
  it('chưa nối app Meta thì báo rõ, không đổi gì', async () => {
    vi.mocked(one).mockResolvedValueOnce({ channel_kind: 'pancake', external_id: '100001', platform: 'facebook' }).mockResolvedValueOnce(null);
    const res = await patch({ channel_kind: 'meta' });
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('Meta từ chối đăng ký webhook thì không chuyển kênh', async () => {
    vi.mocked(one).mockResolvedValueOnce({ channel_kind: 'pancake', external_id: '100001', platform: 'facebook' }).mockResolvedValueOnce({ token_enc: encrypt('t'), info: null });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { message: 'no', code: 200 } }), { status: 400 }));
    expect((await patch({ channel_kind: 'meta' })).status).toBe(502);
    expect(vi.mocked(query).mock.calls.some((c) => String(c[0]).startsWith('UPDATE pages'))).toBe(false);
  });
  it('chuyển gian sang app mới: đăng ký webhook bằng token app mới rồi ghi meta_app_id', async () => {
    vi.mocked(one)
      .mockResolvedValueOnce({ channel_kind: 'meta', external_id: '100001', platform: 'facebook', meta_app_id: null })
      .mockResolvedValueOnce({ token_enc: encrypt('app2-page-token'), info: null });
    expect((await patch({ meta_app_id: APP2_ID })).status).toBe(200);
    const credSql = vi.mocked(one).mock.calls[1]!;
    expect(String(credSql[0])).toContain('meta_app_id IS NOT DISTINCT FROM $2');
    expect(credSql[1]).toEqual(['100001', APP2_ID]);
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/100001/subscribed_apps');
    expect(new URLSearchParams(String((fetchMock.mock.calls[0]![1] as RequestInit).body)).get('access_token')).toBe('app2-page-token');
    const upd = vi.mocked(query).mock.calls.find((c) => String(c[0]).startsWith('UPDATE pages SET channel_kind'))!;
    expect(upd[1]).toEqual([5, 'meta', '100001', APP2_ID]);
  });
  it('gian app cũ chỉ dùng token app cũ; app lạ hoặc gian WhatsApp thì không đổi app', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.mocked(one).mockResolvedValueOnce({ channel_kind: 'pancake', external_id: '100001', platform: 'facebook', meta_app_id: null }).mockResolvedValueOnce({ token_enc: encrypt('t'), info: null });
    expect((await patch({ channel_kind: 'meta' })).status).toBe(200);
    expect(vi.mocked(one).mock.calls[1]![1]).toEqual(['100001', null]);
    vi.mocked(one).mockResolvedValueOnce({ channel_kind: 'meta', external_id: '100001', platform: 'facebook', meta_app_id: null });
    expect((await patch({ meta_app_id: '99999999' })).status).toBe(400);
    // Gửi id app cũ thì hiểu là app cũ (cột null), không đổi gì
    vi.mocked(one).mockResolvedValueOnce({ channel_kind: 'meta', external_id: '100001', platform: 'facebook', meta_app_id: null }).mockResolvedValueOnce({ token_enc: encrypt('t'), info: null });
    expect((await patch({ meta_app_id: APP_ID })).status).toBe(200);
    expect(vi.mocked(query).mock.calls.filter((c) => String(c[0]).startsWith('UPDATE pages SET channel_kind')).at(-1)![1]).toEqual([5, 'meta', '100001']);
    vi.mocked(one).mockResolvedValueOnce({ channel_kind: 'meta', external_id: '100002', platform: 'whatsapp', meta_app_id: null });
    expect((await patch({ meta_app_id: APP2_ID })).status).toBe(400);
  });
  it('kênh chưa làm và page không phải Facebook/Instagram thì từ chối', async () => {
    vi.mocked(one).mockResolvedValueOnce({ channel_kind: 'pancake', external_id: null, platform: 'tiktok' });
    expect((await patch({ channel_kind: 'meta', external_id: '123456' })).status).toBe(400);
    vi.mocked(one).mockResolvedValueOnce({ channel_kind: 'pancake', external_id: null, platform: 'facebook' });
    expect((await patch({ channel_kind: 'zalo_oa' })).status).toBe(400);
  });
});

describe('thêm page từ Meta (POST /api/channels/meta-pages)', () => {
  const app = new Hono<AppEnv>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
  app.use('*', async (c, next) => {
    c.set('user', { id: 1, username: 'admin', display_name: 'Admin', role: 'admin' });
    await next();
  });
  app.route('/channels', channelRoutes);
  const post = (body: unknown) => app.request('/channels/meta-pages', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([] as never);
    fetchMock.mockReset().mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    process.env.META_APP_ID = APP_ID;
  });

  it('Instagram: đăng ký webhook qua page Facebook gắn kèm, tạo gian kênh meta (tắt)', async () => {
    vi.mocked(one).mockResolvedValueOnce({ token_enc: encrypt('page-token'), info: { platform: 'instagram', name: 'gymplaza.vn', facebook_page_id: '555' } }).mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 12 });
    const res = await post({ account_id: '17841400000000' });
    expect(res.status).toBe(200);
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/555/subscribed_apps');
    const ins = vi.mocked(one).mock.calls[2]!;
    expect(String(ins[0])).toContain("'meta'");
    expect(ins[1]).toEqual(['meta:17841400000000', 'gymplaza.vn', 'instagram', null, '17841400000000', null]);
  });
  it('chọn token app mới: lấy đúng dòng token của app mới và ghi gian kèm meta_app_id; app chưa cấu hình thì 400', async () => {
    vi.mocked(one).mockResolvedValueOnce({ token_enc: encrypt('app2-token'), info: { platform: 'facebook', name: 'Page thử' } }).mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 13 });
    expect((await post({ account_id: '100009', meta_app_id: APP2_ID })).status).toBe(200);
    expect(vi.mocked(one).mock.calls[0]![1]).toEqual(['100009', APP2_ID]);
    expect(new URLSearchParams(String((fetchMock.mock.calls[0]![1] as RequestInit).body)).get('access_token')).toBe('app2-token');
    expect(vi.mocked(one).mock.calls[2]![1]).toEqual(['meta:100009', 'Page thử', 'facebook', null, '100009', APP2_ID]);
    vi.mocked(one).mockReset();
    expect((await post({ account_id: '100009', meta_app_id: '99999999' })).status).toBe(400);
    expect(one).not.toHaveBeenCalled();
  });
  it('chưa nối tài khoản thì 400; Meta từ chối đăng ký thì 502 và không tạo gian', async () => {
    vi.mocked(one).mockResolvedValueOnce(null);
    expect((await post({ account_id: '100001' })).status).toBe(400);
    vi.mocked(one).mockResolvedValueOnce({ token_enc: encrypt('t'), info: { platform: 'facebook', name: 'Gymplaza' } }).mockResolvedValueOnce(null);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { message: 'no', code: 200 } }), { status: 400 }));
    expect((await post({ account_id: '100001' })).status).toBe(502);
    expect(vi.mocked(one).mock.calls.length).toBe(3); // không có lệnh tạo gian
  });
  it('page đã có (kể cả dòng Pancake cũ cùng id) thì 409, không đăng ký webhook', async () => {
    vi.mocked(one).mockResolvedValueOnce({ token_enc: encrypt('t'), info: { platform: 'facebook', name: 'Gymplaza' } }).mockResolvedValueOnce({ '?column?': 1 });
    expect((await post({ account_id: '100001' })).status).toBe(409);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('id không phải dãy số thì 400', async () => expect((await post({ account_id: 'abc' })).status).toBe(400));
});

describe('trang công khai /privacy, /data-deletion', () => {
  const app = new Hono().route('/', publicPageRoutes);
  const OPERATOR = {
    OPERATOR_NAME: 'Công ty TNHH Sample Plus Quốc Tế', OPERATOR_NAME_EN: 'Sample Plus International Co., Ltd.', OPERATOR_SHORT_NAME: 'Sample Plus',
    OPERATOR_TAX_CODE: '0100000000', OPERATOR_ADDRESS: 'Số 1 Đường Mẫu, Hà Nội', OPERATOR_EMAIL: 'lienhe@example.com',
    OPERATOR_BRANDS: 'Sample Plus, Gymplaza', OPERATOR_META_APPS: 'App Một, App Hai',
  };
  beforeEach(() => setIntegrationSnapshotForTest({ operator: OPERATOR }));
  afterEach(() => setIntegrationSnapshotForTest({}));
  it('không cần đăng nhập, trả HTML, giữ 1 giờ, CSP chặt; có pháp nhân, MST, email, cách xoá', async () => {
    for (const [route, title] of [['/privacy', 'Chính sách quyền riêng tư'], ['/data-deletion', 'Yêu cầu xoá dữ liệu']] as const) {
      const res = await app.request(route);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(res.headers.get('cache-control')).toBe('public, max-age=3600');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      const html = await res.text();
      for (const t of [title, 'Công ty TNHH Sample Plus Quốc Tế', '0100000000', 'lienhe@example.com', 'Xoá dữ liệu khách', '30 ngày']) expect(html).toContain(t);
      expect(html).not.toContain('CẦN ANH XÁC NHẬN');
      expect(html).not.toContain('<script');
    }
    expect(await (await app.request('/privacy')).text()).toContain('Falkenstein');
  });
  it('thông tin đơn vị vận hành lấy từ cấu hình: tên, thương hiệu, app Meta, đường dẫn theo địa chỉ bản cài; không còn ô chưa thay', async () => {
    const html = await (await app.request('/privacy')).text();
    expect(html).toContain('<title>Chính sách quyền riêng tư — botHub (Sample Plus)</title>');
    expect(html).toContain('nội bộ của Công ty TNHH Sample Plus Quốc Tế (MST 0100000000, “Sample Plus”, “chúng tôi”). botHub kết nối với Meta qua hai ứng dụng Meta của chính chúng tôi: “App Một” và “App Hai”.');
    expect(html).toContain('(the Sample Plus and Gymplaza brands)');
    expect(html).toContain('Số 1 Đường Mẫu, Hà Nội<br>');
    expect(html).toContain('<a href="mailto:lienhe@example.com">lienhe@example.com</a>');
    expect(html).toContain(`<a href="${env().APP_ORIGIN}/data-deletion">`);
    expect(html).not.toMatch(/\{\{[a-z_]+\}\}/);
    const dd = await (await app.request('/data-deletion')).text();
    expect(dd).toContain('kết nối qua các ứng dụng Meta “App Một” và “App Hai”.');
    expect(dd).toContain('mailto:lienhe@example.com?subject=Data%20deletion%20request%20-%20botHub');
    expect(dd).not.toMatch(/\{\{[a-z_]+\}\}/);
  });
  it('chưa nhập đơn vị vận hành: trang vẫn đủ câu, không lộ tên công ty nào và ghi rõ email chưa cấu hình', async () => {
    setIntegrationSnapshotForTest({});
    for (const route of ['/privacy', '/data-deletion']) {
      const res = await app.request(route);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const html = await res.text();
      expect(html).toContain('đơn vị vận hành bản cài botHub này');
      expect(html).toContain('(chưa cấu hình / not configured)');
      expect(html).not.toContain('Sample Plus');
      expect(html).not.toMatch(/\{\{[a-z_]+\}\}/);
    }
  });
  it('giá trị Quản trị nhập được thoát ký tự HTML', () => {
    const vars = operatorVars({ name: 'A <b>&', nameEn: '', shortName: '"x"', taxCode: '', address: '', email: '', brands: ['<i>'], metaApps: ['<script>'], origin: 'https://bot.example.com' });
    const out = renderPublicPage('{{name}}|{{title_suffix}}|{{brands_paren_vi}}|{{meta_apps_vi}}|{{la}}', vars);
    expect(out).toContain('A &lt;b&gt;&amp;| (&quot;x&quot;)| (thương hiệu &lt;i&gt;)|');
    expect(out).toContain('“&lt;script&gt;”');
    expect(out).not.toContain('<script>');
    // Ô lạ trong mẫu để nguyên cho dễ thấy
    expect(out.endsWith('{{la}}')).toBe(true);
  });
});

describe('quyền xin theo app', async () => {
  const { scopesFor, META_BOT_SCOPES } = await import('../src/channels/meta/graph.js');
  it('app cũ xin đủ; app mới bỏ quyền chưa thêm trên Meta', () => {
    expect(scopesFor({ legacy: true })).toEqual(META_BOT_SCOPES);
    const s = scopesFor({ legacy: false });
    for (const k of ['pages_manage_engagement', 'pages_read_user_content', 'instagram_manage_comments']) expect(s).not.toContain(k);
    expect(s).toContain('pages_messaging');
  });
});

describe('nhật ký khi từ chối webhook Meta sai chữ ký', () => {
  it('chỉ lấy loại đối tượng trong danh sách biết trước, không lấy gì khác của thân chưa kiểm', () => {
    expect(unverifiedWebhookObject(Buffer.from('{"object":"instagram","entry":[{"id":"1"}]}'))).toBe('instagram');
    expect(unverifiedWebhookObject(Buffer.from('{"object":"page"}'))).toBe('page');
    expect(unverifiedWebhookObject(Buffer.from('{"object":"<script>dài và lạ"}'))).toBe('khac');
    expect(unverifiedWebhookObject(Buffer.from('{"object":123}'))).toBe('khac');
    expect(unverifiedWebhookObject(Buffer.from('null'))).toBe('khac');
    expect(unverifiedWebhookObject(Buffer.from('không phải json'))).toBe('khong-doc-duoc');
  });

  it('mỗi loại đối tượng ghi tối đa một dòng trong 30 giây', () => {
    const t0 = 1_800_000_000_000;
    expect(shouldLogRejectedWebhook('instagram', t0)).toBe(true);
    expect(shouldLogRejectedWebhook('instagram', t0 + 29_000)).toBe(false);
    expect(shouldLogRejectedWebhook('page', t0 + 29_000)).toBe(true);
    expect(shouldLogRejectedWebhook('instagram', t0 + 30_000)).toBe(true);
  });
});
