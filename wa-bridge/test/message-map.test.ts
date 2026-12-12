import type { WAMessage } from 'baileys';
import { describe, expect, it } from 'vitest';
import { conversationIdOf, jidOfConversation, mapMessage } from '../src/message-map.js';

const NOW = 1_800_000_000;
const base = { account: 'wa_84900000000', nowSec: NOW, pnOf: async () => null };
const msg = (over: Partial<WAMessage> & { key?: Partial<WAMessage['key']> }): WAMessage =>
  ({ messageTimestamp: NOW - 5, pushName: 'Alice', message: { conversation: 'Hello' }, ...over, key: { remoteJid: '84901234567@s.whatsapp.net', id: 'ABC123DEF456', fromMe: false, ...over.key } }) as WAMessage;

describe('đổi tin WhatsApp thành sự kiện botHub', () => {
  it('tin khách 1-1: sender customer, mã hội thoại theo số, kèm tên', async () => {
    const r = await mapMessage(msg({}), { ...base, upsertType: 'notify' });
    expect(r?.event).toMatchObject({ source: 'whatsapp_qr', account: 'wa_84900000000', conversation_id: 'm:84901234567', message_id: 'ABC123DEF456', sender: 'customer', text: 'Hello', created_at: NOW - 5, meta: { customer_id: '84901234567', customer_name: 'Alice' } });
  });

  it('tin mình gõ trên điện thoại: sender shop_staff, không lấy tên người gửi làm tên khách', async () => {
    const r = await mapMessage(msg({ key: { fromMe: true } }), { ...base, upsertType: 'notify' });
    expect(r?.event.sender).toBe('shop_staff');
    expect(r?.event.meta.customer_name).toBeNull();
  });

  it('tin của mình kiểu append mới thì nhận, của khách kiểu append hoặc quá cũ thì bỏ', async () => {
    expect(await mapMessage(msg({ key: { fromMe: true } }), { ...base, upsertType: 'append' })).not.toBeNull();
    expect(await mapMessage(msg({}), { ...base, upsertType: 'append' })).toBeNull();
    expect(await mapMessage(msg({ key: { fromMe: true }, messageTimestamp: NOW - 3600 }), { ...base, upsertType: 'append' })).toBeNull();
    expect(await mapMessage(msg({ messageTimestamp: NOW - 5 * 24 * 3600 }), { ...base, upsertType: 'notify' })).toBeNull();
  });

  it('bỏ tin nhóm, trạng thái, danh sách phát, kênh tin, cảm xúc và tin trống', async () => {
    for (const jid of ['120363000000000000@g.us', 'status@broadcast', '12345@broadcast', '1203630@newsletter']) {
      expect(await mapMessage(msg({ key: { remoteJid: jid } }), { ...base, upsertType: 'notify' })).toBeNull();
    }
    expect(await mapMessage(msg({ message: { reactionMessage: { text: '👍' } } }), { ...base, upsertType: 'notify' })).toBeNull();
    expect(await mapMessage(msg({ message: { conversation: '' } }), { ...base, upsertType: 'notify' })).toBeNull();
    expect(await mapMessage(msg({ message: null }), { ...base, upsertType: 'notify' })).toBeNull();
  });

  it('ảnh: có chú thích và yêu cầu tải ảnh; thoại, tệp, nhãn dán thành dòng chữ', async () => {
    const img = await mapMessage(msg({ message: { imageMessage: { caption: 'cái này' } } }), { ...base, upsertType: 'notify' });
    expect(img?.wantsImage).toBe(true);
    expect(img?.event.attachments).toEqual([{ type: 'image', media_id: 'ABC123DEF456' }]);
    expect(img?.event.text).toBe('cái này');
    expect((await mapMessage(msg({ message: { audioMessage: {} } }), { ...base, upsertType: 'notify' }))?.event.text).toBe('[Tin nhắn thoại]');
    expect((await mapMessage(msg({ message: { documentMessage: { fileName: 'bg.pdf' } } }), { ...base, upsertType: 'notify' }))?.event.text).toBe('[Tệp: bg.pdf]');
    expect((await mapMessage(msg({ message: { stickerMessage: {} } }), { ...base, upsertType: 'notify' }))?.event.text).toBe('[Nhãn dán]');
  });

  it('tài liệu, video, tin thoại: kèm tệp để bấm tải, vẫn giữ dòng chữ', async () => {
    const doc = await mapMessage(msg({ message: { documentMessage: { fileName: 'bg.pdf', mimetype: 'application/pdf', fileLength: 1234 } } }), { ...base, upsertType: 'notify' });
    expect(doc?.wantsMedia).toBe(true);
    expect(doc?.wantsImage).toBe(false);
    expect(doc?.event.attachments).toEqual([{ type: 'file', media_id: 'ABC123DEF456', name: 'bg.pdf', mime: 'application/pdf', size: 1234 }]);
    const vid = await mapMessage(msg({ message: { videoMessage: { mimetype: 'video/mp4', fileLength: 99 } } }), { ...base, upsertType: 'notify' });
    expect(vid?.event.attachments).toEqual([{ type: 'video', media_id: 'ABC123DEF456', name: 'Video.mp4', mime: 'video/mp4', size: 99 }]);
    const aud = await mapMessage(msg({ message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus' } } }), { ...base, upsertType: 'notify' });
    expect(aud?.event.attachments).toEqual([{ type: 'audio', media_id: 'ABC123DEF456', name: 'Tin nhắn thoại.ogg', mime: 'audio/ogg', size: 0 }]);
    expect((await mapMessage(msg({ message: { stickerMessage: {} } }), { ...base, upsertType: 'notify' }))?.wantsMedia).toBe(false);
  });

  it('mã ẩn danh (LID): dùng số nếu biết, không thì giữ mã LID và để trống số khách', async () => {
    const lidKey = { remoteJid: '99887766554433@lid' };
    const viaAlt = await mapMessage(msg({ key: { ...lidKey, remoteJidAlt: '84901234567@s.whatsapp.net' } }), { ...base, upsertType: 'notify' });
    expect(viaAlt?.event.conversation_id).toBe('m:84901234567');
    const viaMap = await mapMessage(msg({ key: lidKey }), { ...base, upsertType: 'notify', pnOf: async () => '84901234567@s.whatsapp.net' });
    expect(viaMap?.event.conversation_id).toBe('m:84901234567');
    const none = await mapMessage(msg({ key: lidKey }), { ...base, upsertType: 'notify' });
    expect(none?.event.conversation_id).toBe('m:99887766554433@lid');
    expect(none?.event.meta.customer_id).toBeNull();
  });

  it('mã hội thoại đổi qua lại với JID', () => {
    expect(conversationIdOf('84901234567:12@s.whatsapp.net', null)).toBe('m:84901234567');
    expect(jidOfConversation('m:84901234567')).toBe('84901234567@s.whatsapp.net');
    expect(jidOfConversation('m:99887766554433@lid')).toBe('99887766554433@lid');
    expect(jidOfConversation('m:abc')).toBeNull();
    expect(jidOfConversation('84901234567')).toBeNull();
  });
});
