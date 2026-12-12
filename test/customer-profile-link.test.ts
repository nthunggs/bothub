// Đường dẫn xem trang cá nhân của khách: Instagram ra trang của khách, bình luận Facebook ra chính bình luận, tin nhắn Facebook ra hội thoại trong hộp thư Meta.
import { describe, expect, it } from 'vitest';
import { profileLinkSupported, resolveCustomerProfileLink, type ProfileLinkConv } from '../src/inbox/customer-profile-link.js';

const cred = { token: 't', facebookPageId: '111', imageGroupSend: null };
const credentialFor = async () => cred;
const conv = (o: Partial<ProfileLinkConv>): ProfileLinkConv => ({ platform: 'facebook', channelKind: 'meta', source: 'inbox', account: '111', externalId: 'm:999', customerExternalId: '999', customerName: 'Khách A', ...o });
/** Graph giả: ghi lại địa chỉ đã gọi, trả body cho trước */
const graph = (body: unknown, status = 200) => {
  const calls: URL[] = [];
  const fetchFn = (async (u: URL) => { calls.push(new URL(u)); return new Response(JSON.stringify(body), { status }); }) as unknown as typeof fetch;
  return { calls, fetchFn };
};

describe('kênh có đường xem trang cá nhân', () => {
  it('chỉ Facebook và Instagram nhận qua App Meta', () => {
    expect(profileLinkSupported({ platform: 'facebook', channelKind: 'meta' })).toBe(true);
    expect(profileLinkSupported({ platform: 'instagram', channelKind: 'meta' })).toBe(true);
    expect(profileLinkSupported({ platform: 'facebook', channelKind: 'pancake' })).toBe(false);
    expect(profileLinkSupported({ platform: 'shopee', channelKind: 'shopee' })).toBe(false);
  });
  it('kênh khác: không gọi nền tảng', async () => {
    const g = graph({});
    expect(await resolveCustomerProfileLink(conv({ platform: 'zalo_oa', channelKind: 'zalo' }), { credentialFor, fetchFn: g.fetchFn })).toEqual({ ok: false, reason: 'unsupported' });
    expect(g.calls).toHaveLength(0);
  });
});

describe('Instagram', () => {
  it('lấy tên người dùng từ nền tảng rồi dựng đường dẫn trang của khách', async () => {
    const g = graph({ username: 'khach.a_01', id: '999' });
    const r = await resolveCustomerProfileLink(conv({ platform: 'instagram' }), { credentialFor, fetchFn: g.fetchFn });
    expect(r).toEqual({ ok: true, url: 'https://www.instagram.com/khach.a_01/', kind: 'instagram_profile' });
    expect(g.calls[0]!.pathname.endsWith('/999')).toBe(true);
    expect(g.calls[0]!.searchParams.get('fields')).toBe('username');
  });
  it('tên người dùng lạ (có dấu gạch chéo): không dựng đường dẫn', async () => {
    const g = graph({ username: 'a/../b' });
    expect(await resolveCustomerProfileLink(conv({ platform: 'instagram' }), { credentialFor, fetchFn: g.fetchFn })).toEqual({ ok: false, reason: 'not_found' });
  });
  it('bình luận: nền tảng không trả thì dùng tên hiển thị (chính là tên người dùng)', async () => {
    const g = graph({ error: { code: 100 } }, 400);
    const r = await resolveCustomerProfileLink(conv({ platform: 'instagram', source: 'comment', externalId: 'c:17900', customerName: 'gym.bro' }), { credentialFor, fetchFn: g.fetchFn });
    expect(r).toEqual({ ok: true, url: 'https://www.instagram.com/gym.bro/', kind: 'instagram_profile' });
  });
  it('tin nhắn: nền tảng lỗi thì báo lỗi, không đoán từ tên hiển thị', async () => {
    const g = graph({ error: { code: 100 } }, 400);
    expect(await resolveCustomerProfileLink(conv({ platform: 'instagram', customerName: 'gym.bro' }), { credentialFor, fetchFn: g.fetchFn })).toEqual({ ok: false, reason: 'graph_error' });
  });
});

describe('Facebook', () => {
  it('bình luận: mở chính bình luận, không cần hỏi nền tảng', async () => {
    const g = graph({});
    const r = await resolveCustomerProfileLink(conv({ source: 'comment', externalId: 'c:111_222' }), { credentialFor, fetchFn: g.fetchFn });
    expect(r).toEqual({ ok: true, url: 'https://www.facebook.com/111_222', kind: 'facebook_comment' });
    expect(g.calls).toHaveLength(0);
  });
  it('bình luận có mã lạ: không dựng đường dẫn', async () => {
    expect(await resolveCustomerProfileLink(conv({ source: 'comment', externalId: 'c:abc?x=1' }), { credentialFor })).toEqual({ ok: false, reason: 'not_found' });
  });
  it('tin nhắn: dùng đường dẫn hộp thư Meta trả cho đúng khách này', async () => {
    const g = graph({ data: [{ link: '/111/inbox/555/?section=messages', id: 't_1' }] });
    const r = await resolveCustomerProfileLink(conv({}), { credentialFor, fetchFn: g.fetchFn });
    expect(r).toEqual({ ok: true, url: 'https://www.facebook.com/111/inbox/555/?section=messages', kind: 'facebook_inbox' });
    expect(g.calls[0]!.pathname.endsWith('/111/conversations')).toBe(true);
    expect(g.calls[0]!.searchParams.get('user_id')).toBe('999');
  });
  it('tin nhắn: đường dẫn nền tảng trả không đúng dạng thì bỏ', async () => {
    const g = graph({ data: [{ link: '//evil.example/inbox' }] });
    expect(await resolveCustomerProfileLink(conv({}), { credentialFor, fetchFn: g.fetchFn })).toEqual({ ok: false, reason: 'not_found' });
  });
  it('tin nhắn: nền tảng không có hội thoại nào với khách này', async () => {
    const g = graph({ data: [] });
    expect(await resolveCustomerProfileLink(conv({}), { credentialFor, fetchFn: g.fetchFn })).toEqual({ ok: false, reason: 'not_found' });
  });
  it('chưa có mã khách hoặc gian chưa kết nối', async () => {
    expect(await resolveCustomerProfileLink(conv({ customerExternalId: null }), { credentialFor })).toEqual({ ok: false, reason: 'no_customer' });
    expect(await resolveCustomerProfileLink(conv({}), { credentialFor: async () => null })).toEqual({ ok: false, reason: 'no_credential' });
  });
});
