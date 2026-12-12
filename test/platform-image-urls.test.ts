// Địa chỉ ảnh trên máy chủ sàn do cầu nối trả (attachment_urls) và công tắc nguồn của việc dọn ảnh.
process.env.BRIDGE_SHOPEE_SECRET = 'test-shopee-bridge-secret-0123456789'; // config đọc một lần: đặt trước khi nạp mã

import { afterEach, describe, expect, it } from 'vitest';
import { attachmentUrlsOf, bridgeReply } from '../src/channels/bridge/client.js';
import { envImageSources } from '../src/inbox/platform-image-sweep.js';

const att = (n: number) => Array.from({ length: n }, (_, i) => ({ type: 'image' as const, name: `a${i}.png`, mime: 'image/png', size: 40, sha256: 'ab', url: `https://bot.example/files/out/${i}?exp=1&sig=2` }));
const base = { source: 'shopee', account: 'shopee_x', conversationId: 'c1', replyToMessageId: null, text: '', idempotencyKey: 'k1', sentBy: 'staff' } as const;
const resp = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
const GOOD = 'https://img.sp.mms.shopee.sg/sg-11134201-abc';

describe('cầu nối trả attachment_urls', () => {
  it('đủ: trả đúng địa chỉ theo thứ tự tệp', async () => {
    const r = await bridgeReply({ ...base, attachments: att(2) }, resp({ ok: true, message_id: 's1', extra_ids: ['s2'], attachment_urls: [GOOD, `${GOOD}2`] }));
    expect(r).toEqual({ ok: true, messageId: 's1', extraIds: ['s2'], attachmentUrls: [GOOD, `${GOOD}2`] });
  });
  it('thiếu một địa chỉ (null): giữ vị trí, tệp đó coi như chưa có', async () => {
    const r = await bridgeReply({ ...base, attachments: att(2) }, resp({ ok: true, message_id: 's1', attachment_urls: [null, GOOD] }));
    expect(r).toMatchObject({ ok: true, attachmentUrls: [null, GOOD] });
  });
  it('sai tên miền hoặc không phải https: coi như chưa có', async () => {
    const r = await bridgeReply({ ...base, attachments: att(2) }, resp({ ok: true, message_id: 's1', attachment_urls: ['https://evil.example/x.png', 'http://img.sp.mms.shopee.sg/x'] }));
    expect(r).toEqual({ ok: true, messageId: 's1' });
  });
  it('lệch độ dài với số tệp đã gửi: bỏ cả mảng', async () => {
    const r = await bridgeReply({ ...base, attachments: att(2) }, resp({ ok: true, message_id: 's1', attachment_urls: [GOOD] }));
    expect(r).toEqual({ ok: true, messageId: 's1' });
  });
  it('cầu nối bản cũ không trả trường này, hoặc lệnh không có tệp: không có attachmentUrls', async () => {
    expect(await bridgeReply({ ...base, attachments: att(1) }, resp({ ok: true, message_id: 's1' }))).toEqual({ ok: true, messageId: 's1' });
    expect(await bridgeReply({ ...base, text: 'Dạ' }, resp({ ok: true, message_id: 's1', attachment_urls: [GOOD] }))).toEqual({ ok: true, messageId: 's1' });
    expect(attachmentUrlsOf('khong-phai-mang', 1)).toBeNull();
  });
});

describe('mặc định của máy chủ cho việc dọn tệp khi chưa lưu trên giao diện (PLATFORM_IMAGE_SOURCES)', () => {
  afterEach(() => delete process.env.PLATFORM_IMAGE_SOURCES);
  it('mặc định rỗng: không nguồn nào bật', () => {
    delete process.env.PLATFORM_IMAGE_SOURCES;
    expect(envImageSources()).toEqual([]);
  });
  it('bật từng nguồn, bỏ giá trị lạ và khoảng trắng', () => {
    process.env.PLATFORM_IMAGE_SOURCES = 'shopee, facebook ,nguon_la';
    expect(envImageSources()).toEqual(['shopee', 'facebook']);
  });
});
