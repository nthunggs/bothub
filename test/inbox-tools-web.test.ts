// Luật thuần của giao diện hộp thư: lệnh / của mẫu trả lời nhanh, điền biến, thông báo máy tính; và hạn trả lời của sàn khớp giữa máy chủ với web.
import { describe, expect, it } from 'vitest';
import { DUE_SOON_HOURS, dueSql, REPLY_WINDOW_HOURS, unansweredSql } from '../src/inbox/reply-window.js';
import { notificationText, notifyStateOf, shouldNotify } from '../web/src/pages/inbox/alerts.js';
import { platformStyle } from '../web/src/pages/inbox/platform.js';
import { fillTemplate, filterQuickReplies, insertAtToken, slashToken, type QuickReply } from '../web/src/pages/inbox/quick-reply-utils.js';

const ITEMS: QuickReply[] = [
  { id: 1, shortcut: 'chao', body: 'Dạ em chào {ten} ạ' },
  { id: 2, shortcut: 'ship', body: 'Đơn giao trong 2 đến 3 ngày' },
  { id: 3, shortcut: 'doi-tra', body: 'Chính sách đổi trả 7 ngày, phí ship shop chịu' },
];

describe('lệnh / của mẫu trả lời nhanh', () => {
  it('mở ở đầu ô và sau khoảng trắng, lấy chữ gõ tới con trỏ', () => {
    expect(slashToken('/', 1)).toEqual({ start: 0, query: '' });
    expect(slashToken('/Ch', 3)).toEqual({ start: 0, query: 'ch' });
    expect(slashToken('dạ chị\n/ship', 12)).toEqual({ start: 7, query: 'ship' });
    expect(slashToken('dạ /ch thêm', 6)).toEqual({ start: 3, query: 'ch' });
    // Bộ gõ Telex bỏ dấu ngay khi gõ: vẫn nhận, so theo chữ không dấu
    expect(slashToken('/chào', 5)).toEqual({ start: 0, query: 'chao' });
    expect(slashToken('/đổi', 4)).toEqual({ start: 0, query: 'doi' });
  });

  it('không mở với đường dẫn, phân số, hay khi đã gõ dấu cách sau lệnh', () => {
    expect(slashToken('gymplaza.vn/whey', 16)).toBeNull();
    expect(slashToken('uống 1/2 muỗng', 8)).toBeNull();
    expect(slashToken('/chao em', 8)).toBeNull();
    expect(slashToken('chưa có dấu', 5)).toBeNull();
  });

  it('lọc: tên bắt đầu bằng chữ gõ lên trước, rồi tên chứa, rồi nội dung chứa (bỏ dấu)', () => {
    expect(filterQuickReplies(ITEMS, '').map((r) => r.id)).toEqual([1, 2, 3]);
    expect(filterQuickReplies(ITEMS, 'sh').map((r) => r.shortcut)).toEqual(['ship', 'doi-tra']);
    expect(filterQuickReplies(ITEMS, 'tra').map((r) => r.shortcut)).toEqual(['doi-tra']);
    expect(filterQuickReplies(ITEMS, 'ngay').map((r) => r.shortcut)).toEqual(['doi-tra', 'ship']);
    expect(filterQuickReplies(ITEMS, 'c').map((r) => r.shortcut)).toEqual(['chao']); // một chữ cái: chỉ so tên gõ tắt
    expect(filterQuickReplies(ITEMS, 'zzz')).toEqual([]);
  });

  it('điền biến: thiếu tên khách thì "bạn"; biến lạ giữ nguyên', () => {
    const vars = { ten: 'Chị Lan', gian: 'Gymplaza Việt Nam', toi: 'Quỳnh Anh' };
    expect(fillTemplate('Chào {ten}, em là {toi} bên {gian}. {ten} cần gì ạ?', vars)).toBe('Chào Chị Lan, em là Quỳnh Anh bên Gymplaza Việt Nam. Chị Lan cần gì ạ?');
    expect(fillTemplate('Chào {ten}', { ...vars, ten: null })).toBe('Chào bạn');
    expect(fillTemplate('Chào {ten}', { ...vars, ten: '  ' })).toBe('Chào bạn');
    expect(fillTemplate('Mã {ma_don} của {ten}', vars)).toBe('Mã {ma_don} của Chị Lan');
  });

  it('chèn thay đúng đoạn lệnh, giữ chữ trước và sau, con trỏ đứng sau đoạn chèn', () => {
    const text = 'dạ /sh em gửi sau';
    const token = slashToken(text, 6)!;
    expect(insertAtToken(text, token, 6, 'ABC')).toEqual({ text: 'dạ ABC em gửi sau', caret: 6 });
  });
});

describe('thông báo máy tính', () => {
  it('trạng thái nút theo lựa chọn và quyền trình duyệt', () => {
    expect(notifyStateOf(true, null)).toBe('unsupported');
    expect(notifyStateOf(true, 'denied')).toBe('blocked');
    expect(notifyStateOf(true, 'granted')).toBe('on');
    expect(notifyStateOf(false, 'granted')).toBe('off');
    expect(notifyStateOf(true, 'default')).toBe('off');
  });

  it('chỉ báo khi đã bật và cửa sổ không ở trước mặt', () => {
    expect(shouldNotify('on', true, true)).toBe(false);
    expect(shouldNotify('on', false, true)).toBe(true);
    expect(shouldNotify('on', true, false)).toBe(true);
    expect(shouldNotify('off', false, false)).toBe(false);
    expect(shouldNotify('blocked', false, false)).toBe(false);
  });

  it('tiêu đề có tên khách và ký hiệu gian; thiếu thì có chữ thay', () => {
    const base = { conversation_id: 1, page_name: 'Gymplaza Việt Nam', preview: 'còn vị socola không' };
    expect(notificationText({ ...base, customer_name: 'Chị Lan', page_code: 'SP·GVN' })).toEqual({ title: 'Chị Lan · SP·GVN', body: 'còn vị socola không' });
    expect(notificationText({ ...base, customer_name: null, page_code: null, preview: ' ' })).toEqual({ title: 'Khách · Gymplaza Việt Nam', body: 'Có tin nhắn mới' });
  });
});

describe('hạn trả lời của sàn', () => {
  it('máy chủ và web dùng cùng số giờ cho từng sàn', () => {
    for (const p of ['shopee', 'tiktok_shop', 'tiktok', 'facebook', 'instagram', 'zalo_oa', 'whatsapp', 'khac']) {
      expect(platformStyle(p).windowHours ?? null, p).toBe(REPLY_WINDOW_HOURS[p] ?? null);
    }
  });

  it('điều kiện SQL chỉ ghép tên sàn và số từ bảng hằng', () => {
    expect(unansweredSql('c')).toBe('(c.last_customer_at IS NOT NULL AND (c.last_message_at IS NULL OR c.last_message_at <= c.last_customer_at))');
    const sql = dueSql('c', 'p');
    expect(sql).toContain(`WHEN 'shopee' THEN ${REPLY_WINDOW_HOURS.shopee!}`);
    expect(sql).toContain(`WHEN 'zalo_oa' THEN ${REPLY_WINDOW_HOURS.zalo_oa!}`);
    expect(sql).toContain(`- ${DUE_SOON_HOURS}`);
    expect(sql).not.toContain('$');
  });
});
