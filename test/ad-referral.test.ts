// Nhận biết khách đến từ quảng cáo: Messenger/Instagram (referral riêng, kèm tin, postback), WhatsApp, bình luận Facebook; đăng ký lại webhook page.
import { describe, expect, it, vi } from 'vitest';
import { parseMetaWebhook, metaToInbound } from '../src/channels/meta/parse.js';
import { parseWhatsappWebhook } from '../src/channels/whatsapp/parse.js';
import { PAGE_WEBHOOK_FIELDS } from '../src/channels/meta/graph.js';
import { resubscribePages } from '../src/channels/meta/resubscribe.js';
import { GraphError } from '../src/channels/meta/graph.js';

const T = Date.parse('2026-12-03T01:00:00Z');
const entry = (messaging: unknown[], object = 'page') => ({ object, entry: [{ id: 'P1', time: T, messaging }] });
const referral = { source: 'ADS', type: 'OPEN_THREAD', ad_id: 'AD1', ref: 'r', ads_context_data: { ad_title: 'Whey sale', photo_url: 'https://scontent.xx.fbcdn.net/a.jpg', post_id: 'PO1' } };

describe('Messenger/Instagram referral', () => {
  it('sự kiện referral riêng: chỉ ghi nguồn, không có tin', () => {
    const [e] = parseMetaWebhook(entry([{ sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: T, referral }]), 'APP');
    expect(e).toMatchObject({ adOnly: true, text: '', customerId: 'U1', ad: { id: 'AD1', title: 'Whey sale', platform: 'facebook' } });
    const m = metaToInbound(e!);
    expect(m).toMatchObject({ adOnly: true, sender: 'customer', conversationId: 'm:U1', meta: { ad_id: 'AD1', ad_title: 'Whey sale' } });
  });
  it('referral kèm tin và kèm postback; Instagram', () => {
    const [a] = parseMetaWebhook(entry([{ sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: T, message: { mid: 'm1', text: 'giá?', referral } }]), 'APP');
    expect(a).toMatchObject({ text: 'giá?', ad: { id: 'AD1' } });
    expect(a!.adOnly).toBeUndefined();
    const [b] = parseMetaWebhook(entry([{ sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: T, postback: { mid: 'pb1', title: 'Bắt đầu', payload: 'GET_STARTED', referral } }]), 'APP');
    expect(b).toMatchObject({ text: 'Bắt đầu', ad: { id: 'AD1' } });
    const [c] = parseMetaWebhook(entry([{ sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: T, message: { mid: 'm2', text: 'hi', referral } }], 'instagram'), 'APP');
    expect(c!.ad).toMatchObject({ platform: 'instagram' });
  });
  it('link m.me thường (SHORTLINK), tin echo của page, ảnh http: không tính quảng cáo hoặc bỏ ảnh', () => {
    // Link m.me có ref: chỉ ghi nguồn truy cập (type link), không phải quảng cáo; không có ref thì không có gì để ghi
    const [link] = parseMetaWebhook(entry([{ sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: T, referral: { source: 'SHORTLINK', type: 'OPEN_THREAD', ref: 'x' } }]), 'APP');
    expect(link).toMatchObject({ adOnly: true, ad: { type: 'link', id: 'x' } });
    expect(parseMetaWebhook(entry([{ sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: T, referral: { source: 'SHORTLINK', type: 'OPEN_THREAD' } }]), 'APP')).toEqual([]);
    const [echo] = parseMetaWebhook(entry([{ sender: { id: 'P1' }, recipient: { id: 'U1' }, timestamp: T, message: { mid: 'e1', text: 'dạ', is_echo: true, referral } }]), 'APP');
    expect(echo!.ad).toBeUndefined();
    const [h] = parseMetaWebhook(entry([{ sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: T, referral: { ...referral, ads_context_data: { photo_url: 'http://x/a.jpg' } } }]), 'APP');
    expect(h!.ad!.photo).toBeUndefined();
  });
  it('bình luận Facebook: có ad_id hoặc bài đang chạy quảng cáo thì ghi, bài thường thì không', () => {
    const cm = (v: Record<string, unknown>) => ({ object: 'page', entry: [{ id: 'P1', time: T, changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'PO1_C1', post_id: 'PO1', parent_id: 'PO1', from: { id: 'U1', name: 'A' }, message: 'x', created_time: T / 1000, ...v } }] }] });
    expect(parseMetaWebhook(cm({ ad_id: 'AD7' }), 'APP')[0]!.ad).toMatchObject({ id: 'AD7' });
    expect(parseMetaWebhook(cm({ post: { promotion_status: 'active' } }), 'APP')[0]!.ad).toMatchObject({ id: 'PO1' });
    expect(parseMetaWebhook(cm({ post: { promotion_status: 'inactive' } }), 'APP')[0]!.ad).toBeUndefined();
    expect(parseMetaWebhook(cm({}), 'APP')[0]!.ad).toBeUndefined();
  });
});

describe('WhatsApp referral', () => {
  const body = (referral: unknown, extra: Record<string, unknown> = {}) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'PN1' },
    messages: [{ id: 'w1', from: '84901234567', timestamp: String(T / 1000), type: 'text', text: { body: 'hi' }, referral, ...extra }] } }] }] });
  it('source_type ad: ghi quảng cáo, không lưu ctwa_clid', () => {
    const [m] = parseWhatsappWebhook(body({ source_type: 'ad', source_id: 'AD3', source_url: 'https://fb.me/x', headline: 'Combo', body: 'b', media_type: 'image', image_url: 'https://scontent.xx.fbcdn.net/b.jpg', ctwa_clid: 'SECRET' })).messages;
    expect(m).toMatchObject({ ad: { type: 'ad', id: 'AD3', title: 'Combo', photo: 'https://scontent.xx.fbcdn.net/b.jpg', url: 'https://fb.me/x', platform: 'whatsapp' }, meta: { ad_id: 'AD3' } });
    expect(JSON.stringify(m)).not.toContain('SECRET');
  });
  it('source_type post: ghi là bài viết, không tính quảng cáo; thiếu source_id thì bỏ', () => {
    const [p] = parseWhatsappWebhook(body({ source_type: 'post', source_id: 'PO5', headline: 'Bài' })).messages;
    expect(p!.ad).toMatchObject({ type: 'post', id: 'PO5' });
    expect(p!.meta).not.toHaveProperty('ad_id');
    expect(parseWhatsappWebhook(body({ source_type: 'ad' })).messages[0]!.ad).toBeUndefined();
  });
});

describe('đăng ký lại webhook page', () => {
  it('danh sách field có messaging_referrals', () => expect(PAGE_WEBHOOK_FIELDS).toContain('messaging_referrals'));
  it('danh sách field có standby để nhận tin ở hội thoại app khác đang giữ', () => expect(PAGE_WEBHOOK_FIELDS).toContain('standby'));
  it('đếm page thành công, lỗi kèm tên page, không lộ token', async () => {
    const subscribe = vi.fn(async (id: string) => {
      if (id === 'B') throw new GraphError('Meta báo lỗi 190: token hết hạn');
    });
    const r = await resubscribePages({
      list: async () => [{ fbPageId: 'A', name: 'Page A', token: 'TOKEN-A' }, { fbPageId: 'B', name: 'Page B', token: 'TOKEN-B' }],
      subscribe,
    });
    expect(r.ok).toBe(1);
    expect(r.failed).toEqual([{ name: 'Page B', error: 'Meta báo lỗi 190: token hết hạn' }]);
    expect(JSON.stringify(r)).not.toContain('TOKEN');
    expect(subscribe).toHaveBeenCalledWith('A', 'TOKEN-A');
  });
  it('gọi Graph subscribed_apps với messaging_referrals (fetch giả)', async () => {
    const calls: { url: string; body: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), body: String(init.body) });
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }));
    try {
      const r = await resubscribePages({ list: async () => [{ fbPageId: '123', name: 'Page A', token: 'TOKEN-A' }] });
      expect(r).toEqual({ ok: 1, failed: [] });
      expect(calls[0]!.url).toContain('/123/subscribed_apps');
      expect(decodeURIComponent(calls[0]!.body)).toContain('messaging_referrals');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
