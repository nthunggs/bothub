// Danh thiếp Zalo khách gửi (không cần DB): câu mô tả cho bot và số điện thoại hiện ở khung chat.
import { describe, expect, it } from 'vitest';
import { contactCardPhone, contactCardText } from '../src/inbox/contact-card.js';
import { attachmentLabel, cardPhone, directImageUrl, directVideoUrl } from '../web/src/pk/conversation/message-view.js';

describe('danh thiếp Zalo', () => {
  it('số trên danh thiếp: 84… về 0…, số nước ngoài giữ nguyên, sai dạng thì bỏ', () => {
    expect(contactCardPhone('84390000003')).toBe('0390000003');
    expect(contactCardPhone('0390000003')).toBe('0390000003');
    expect(contactCardPhone('+6591234567')).toBe('+6591234567');
    expect(contactCardPhone('abc')).toBeNull();
    expect(contactCardPhone(undefined)).toBeNull();
    // Khung chat tính cùng kết quả cho số Việt Nam
    expect(cardPhone('84390000003')).toBe('0390000003');
    expect(cardPhone('0390000003')).toBe('0390000003');
    expect(cardPhone('')).toBeNull();
    expect(cardPhone('zalo')).toBeNull();
  });

  it('câu đưa cho bot nêu tên và số; thiếu số hay thiếu tên vẫn rõ nghĩa', () => {
    expect(contactCardText('Đức Jerry', '84390000003')).toBe('[Khách gửi danh thiếp Zalo: tên Đức Jerry, số điện thoại 0390000003]');
    expect(contactCardText('Đức Jerry', null)).toBe('[Khách gửi danh thiếp Zalo: tên Đức Jerry, không kèm số điện thoại]');
    expect(contactCardText('  ', '0390000003')).toBe('[Khách gửi danh thiếp Zalo: không rõ tên, số điện thoại 0390000003]');
  });

  it('ảnh khách gửi lấy thẳng từ máy chủ ảnh của nền tảng (Zalo, Facebook, Instagram, Shopee, TikTok); địa chỉ lạ, không phải https, hay cần token thì tải qua máy chủ botHub', () => {
    expect(directImageUrl('https://photo-stal-17.zdn.vn/no/jpg/abc/x.jpg')).toBe('https://photo-stal-17.zdn.vn/no/jpg/abc/x.jpg');
    expect(directImageUrl('https://scontent.xx.fbcdn.net/a.jpg?oh=1')).toBe('https://scontent.xx.fbcdn.net/a.jpg?oh=1');
    expect(directImageUrl('https://scontent.cdninstagram.com/a.jpg')).not.toBeNull();
    expect(directImageUrl('https://down-sg.img.susercontent.com/file/x')).not.toBeNull();
    expect(directImageUrl('https://p16-sign-sg.tiktokcdn.com/x.jpeg')).not.toBeNull();
    // Ảnh Messenger kiểu lookaside cần đăng nhập, WhatsApp cần token: không lấy thẳng
    expect(directImageUrl('https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1')).toBeNull();
    expect(directImageUrl('http://photo-stal-17.zdn.vn/a.jpg')).toBeNull();
    expect(directImageUrl('https://zdn.vn.evil.example/a.jpg')).toBeNull();
    expect(directImageUrl('https://evilzdn.vn/a.jpg')).toBeNull();
    expect(directImageUrl(undefined)).toBeNull();
  });

  it('video khách gửi phát thẳng từ máy chủ video của nền tảng (Facebook, Shopee, Zalo); máy chủ lạ hoặc cần đăng nhập thì không', () => {
    expect(directVideoUrl('https://video.xx.fbcdn.net/v/t42/abc.mp4?oh=1&oe=2')).toBe('https://video.xx.fbcdn.net/v/t42/abc.mp4?oh=1&oe=2');
    expect(directVideoUrl('https://down-ws-sg.vod.susercontent.com/api/v4/x.mp4')).not.toBeNull();
    expect(directVideoUrl('https://video-stal-48.dlmd.me/abc.mp4')).not.toBeNull();
    expect(directVideoUrl('https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1')).toBeNull();
    expect(directVideoUrl('http://video.xx.fbcdn.net/a.mp4')).toBeNull();
    expect(directVideoUrl('https://dlmd.me.evil.example/a.mp4')).toBeNull();
    expect(directVideoUrl(undefined)).toBeNull();
  });

  it('tệp đính kèm chưa vẽ được hiện chữ tiếng Việt theo loại, không lộ tên kỹ thuật', () => {
    expect(attachmentLabel('sticker')).toBe('[Nhãn dán]');
    expect(attachmentLabel('fallback')).toBe('[Liên kết được chia sẻ]');
    expect(attachmentLabel('VIDEO')).toBe('[Video]');
    expect(attachmentLabel('loai_la')).toBe('[Tệp đính kèm]');
  });
});
