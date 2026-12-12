// Giao diện Auto inbox ở màn Bài viết và phần gom cài đặt: hàm thuần (chèn biến, chỉ ô sai từ lời máy chủ, chữ nhật ký), chuỗi truy vấn,
// và các chỗ nối trong mã giao diện (mục cũ đã gỡ, đường dẫn cũ chuyển hướng, dòng dẫn ở Cài đặt chung).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cleanLines, CLOSING_VARS, DM_VARS, insertToken, locateError, logExtras, logLabel, logReason, logStatusText, perHour, pickBubbles, pickedCount, postHeadline, REPLY_VARS, replySummary, sharedSummary, togglePick,
} from '../web/src/pk/posts/auto-inbox-lib.js';
import { varLengths as serverLengths, worstCaseLength as serverWorst } from '../src/inbox/text-template.js';
import { overBy, varLengths, worstCaseLength } from '../web/src/pk/posts/auto-inbox-lib.js';
import { listQuery } from '../web/src/pk/posts/posts-lib.js';

const filters = { q: '', type: 'all' as const, flag: null, sort: 'latest' as const, topics: [], from: null, to: null, autoInbox: false };

describe('chèn biến vào ô soạn mẫu', () => {
  it('chèn tại con trỏ, tự cách ra khi dính liền chữ, thay phần đang chọn', () => {
    expect(insertToken('Chào ', '#{GENDER}', 5, 5, 300)).toBe('Chào #{GENDER}');
    expect(insertToken('Chàoem', '#{GENDER}', 4, 4, 300)).toBe('Chào #{GENDER} em');
    expect(insertToken('Chào abc em', '#{FULL_NAME}', 5, 8, 300)).toBe('Chào #{FULL_NAME} em');
    expect(insertToken('', '{Dạ|Vâng}', 0, 0, 300)).toBe('{Dạ|Vâng}');
  });
  it('không vượt giới hạn ký tự của ô', () => {
    expect(insertToken('a'.repeat(295), '#{GENDER}', 295, 295, 300)).toHaveLength(300);
  });
  it('danh sách biến theo từng ô: lời kết chỉ có ba biến tên, trả lời bình luận có thêm nhãn dán, tin nhắn riêng không có nhãn dán', () => {
    expect(CLOSING_VARS.map((v) => v.token)).toEqual(['#{GENDER}', '#{FULL_NAME}', '#{PAGE_NAME}']);
    expect(DM_VARS.map((v) => v.token)).toEqual(['#{GENDER}', '#{FULL_NAME}', '#{PAGE_NAME}', '#{CLOSING}', '#{GREETING}', '#{EMOJI}', '{Dạ|Vâng}']);
    expect(REPLY_VARS.map((v) => v.token)).toContain('#{STICKER}');
    expect(DM_VARS.map((v) => v.token)).not.toContain('#{STICKER}');
  });
});

describe('chỉ ra ô sai từ lời máy chủ', () => {
  it('lỗi nhập liệu có đuôi đường dẫn: đúng danh sách, đúng dòng, bỏ đuôi khỏi chữ hiện ra', () => {
    expect(locateError('Mẫu tin nhắn riêng đang trống (dm_templates.2)')).toEqual({ slot: 'dm', index: 2, text: 'Mẫu tin nhắn riêng đang trống' });
    expect(locateError('Mẫu câu có biến lạ, chỉ dùng: #{GENDER} (reply.templates.0)')).toMatchObject({ slot: 'reply', index: 0 });
    expect(locateError('Lời kết đang trống (reply.closings.1)')).toMatchObject({ slot: 'closing', index: 1 });
    expect(locateError('Xưng hô đang trống (reply.female)')).toMatchObject({ slot: 'pronoun' });
    expect(locateError('Giãn cách tối đa 30 giây (limits.gap_seconds)')).toMatchObject({ slot: 'limits' });
    expect(locateError('Lời chào buổi sáng đang trống (greetings.morning.0)')).toMatchObject({ slot: 'greeting' });
    expect(locateError('Biểu tượng đang trống (emojis.3)')).toMatchObject({ slot: 'emoji', index: 3 });
    expect(locateError('Mẫu trả lời đang trống (reply_templates.1)')).toMatchObject({ slot: 'post_reply', index: 1 });
  });
  it('lỗi câu chữ có nhãn đầu câu: dòng thứ n đếm từ 1 thành vị trí đếm từ 0', () => {
    expect(locateError('Mẫu tin nhắn riêng 2: biến lạ #{TEN}')).toMatchObject({ slot: 'dm', index: 1 });
    expect(locateError('Mẫu trả lời bình luận 3 có giá tiền. Bot không tự báo giá')).toMatchObject({ slot: 'reply', index: 2 });
    expect(locateError('Lời kết 1 có cụm cấm: "xách tay"')).toMatchObject({ slot: 'closing', index: 0 });
  });
  it('lỗi không rõ ô nào thì để chung, không đoán', () => {
    expect(locateError('Có lỗi, thử lại sau')).toEqual({ slot: null, index: null, text: 'Có lỗi, thử lại sau' });
    expect(locateError('Cần ít nhất một từ khoá, hoặc chọn "Mọi bình luận"')).toMatchObject({ slot: 'keywords' });
  });
  it('bỏ dòng trống khi gửi lên', () => {
    expect(cleanLines([' a ', '', '  ', 'b'])).toEqual(['a', 'b']);
  });
});

describe('nhật ký và nhịp gửi', () => {
  it('lý do bỏ qua nói bằng lời thường; lời máy chủ giữ nguyên; việc bị dồn sang hôm sau có chú thích', () => {
    expect(logReason({ error: 'da_nhan_tren_bai', status: 'skipped', deferred_at: null })).toBe('Khách đã được nhắn riêng trên bài này');
    expect(logReason({ error: 'Auto inbox của bài đã tắt', status: 'skipped', deferred_at: null })).toBe('Auto inbox của bài đã tắt');
    expect(logReason({ error: null, status: 'queued', deferred_at: '2026-12-11T10:00:00Z' })).toBe('Chờ nhắn từ 00:00 hôm sau');
    expect(logReason({ error: null, status: 'sent', deferred_at: null })).toBe('');
  });
  it('việc phụ chỉ liệt kê khi đã chạy hoặc lỗi', () => {
    expect(logExtras({ like_status: 'sent', public_status: 'failed', hide_status: null })).toEqual(['Thích xong', 'Trả lời lỗi']);
    expect(logExtras({ like_status: 'skipped', public_status: null, hide_status: 'sent' })).toEqual(['Ẩn xong']);
    expect(logStatusText('sent')).toBe('Đã nhắn');
  });
  it('số tin tối đa mỗi giờ theo giãn cách', () => {
    expect(perHour(1)).toBe(3600);
    expect(perHour(30)).toBe(120);
  });
});

describe('danh sách bài và bộ lọc Auto inbox', () => {
  it('bộ lọc "Đang bật Auto inbox" gửi auto_inbox=on; tắt thì không gửi', () => {
    expect(listQuery([7], { ...filters, autoInbox: true }, 0)).toContain('auto_inbox=on');
    expect(listQuery([7], filters, 0)).not.toContain('auto_inbox');
  });
});

describe('gom cài đặt', () => {
  const settingsPage = readFileSync('web/src/pk/settings/settings-page.tsx', 'utf8');
  const general = readFileSync('web/src/pk/settings/section-general.tsx', 'utf8');
  it('Cài đặt gian không còn mục Bình luận → nhắn riêng; đường dẫn cũ chuyển sang trang Bài viết', () => {
    const block = settingsPage.slice(settingsPage.indexOf('export const SECTIONS'), settingsPage.indexOf('function Body'));
    expect(block).not.toContain('comment-rules');
    expect(block).not.toContain('Bình luận → nhắn riêng');
    expect(settingsPage).toMatch(/key === 'comment-rules'\) return <Navigate to=\{scopePath\(scope, 'post'\)\} replace \/>/);
  });
  it('Cài đặt chung không còn thẻ Trả lời bình luận khi nhắn riêng và ô thích bình luận; có một dòng dẫn sang Bài viết › Mẫu chung', () => {
    expect(general).not.toContain('PrivateReplyCommentCard');
    expect(general).not.toContain('k="auto_like_comment"');
    expect(general).toContain('Tự nhắn riêng, trả lời và thích bình luận: cài ở trang');
    expect(general).toContain("scopePath(scope, 'post')");
  });
  it('màn Bài viết có nhãn ON/OFF và nút bánh răng tách riêng, nút Mẫu chung và bộ lọc; công tắc chỉ có một chỗ trong hộp bánh răng, bật là ghi cấu hình đang soạn rồi bật bài', () => {
    const page = readFileSync('web/src/pk/posts/posts-page.tsx', 'utf8');
    const cell = readFileSync('web/src/pk/posts/auto-inbox-cell.tsx', 'utf8');
    expect(page).toContain('Mẫu chung');
    expect(page).toContain('Đang bật Auto inbox');
    // Các hộp Auto inbox dùng AntApp.useApp(): trang phải bọc <AntApp>, không thì message.success không tồn tại
    expect(page).toContain('<AntApp component={false}>');
    expect(page).toContain('auto_inbox_on');
    const modal = readFileSync('web/src/pk/posts/auto-inbox-post-modal.tsx', 'utf8');
    expect(cell).not.toContain('<Switch');
    expect(cell).toContain("on ? 'ON' : 'OFF'");
    expect(cell).toContain('className="pk-ai-gear"');
    expect(modal).toMatch(/<Switch[^>]*disabled=\{!p\.can_write\}[^>]*checkedChildren="ON"[^>]*unCheckedChildren="OFF"/);
    // Bật: không nhảy sang hộp Mẫu chung, mà ghi cấu hình đang soạn rồi gọi đường bật của bài
    const toggle = modal.slice(modal.indexOf('const toggle = async'), modal.indexOf('useEffect(() => {\n    toggleRef.current'));
    expect(toggle).toContain('await persist()');
    expect(toggle).toContain('/enabled`');
    expect(toggle).not.toContain('onOpenShared');
    // Công tắc đổi ngay khi máy chủ nhận lệnh, không chờ danh sách bài tải lại
    expect(toggle).toContain('setOn(true)');
    expect(toggle).toContain('setOn(false)');
    expect(cell).toContain('auto_inbox_pending');
  });
});

describe('độ dài lớn nhất sau khi thay biến (bộ đếm ô soạn)', () => {
  const set = { male: 'anh', female: 'chị', unknown: 'quý khách', closings: ['Cảm ơn #{GENDER}!', 'Chúc #{GENDER} #{FULL_NAME} ngày tốt lành'], greetings: { morning: ['Chào buổi sáng'], afternoon: ['Chào'], evening: ['Chào buổi tối nhé'] }, emojis: ['😊', '🌸🌸'] };
  const tpls = ['Xin chào', '#{GREETING} #{GENDER} #{FULL_NAME}, #{PAGE_NAME} nhắn #{CLOSING} #{EMOJI}', '{Dạ|Vâng ạ|Dạ vâng ạ} #{GENDER}, {a|#{PAGE_NAME}} xem tin nhé#{STICKER}', 'x{y}z #{GENDER}'];
  it('khớp từng ký tự với cách máy chủ đo lúc lưu', () => {
    const c = varLengths(set);
    const s = serverLengths(set);
    expect(c).toEqual(s);
    for (const t of tpls) expect(worstCaseLength(t, c), t).toBe(serverWorst(t, s));
  });
  it('tên khách tính 60, tên gian 80, nhánh dài nhất của nhóm xoay vòng, biến dài nhất trong danh sách', () => {
    const v = { gender: 9, closing: 0, greeting: 0, emoji: 0 };
    expect(worstCaseLength('#{FULL_NAME}', v)).toBe(62);
    expect(worstCaseLength('{ab|abcdef}', v)).toBe(6);
    expect(overBy(['#{PAGE_NAME}'], v, 70)).toBe(12);
    expect(overBy(['ngắn'], v, 70)).toBe(0);
  });
});

describe('hộp của bài: bong bóng xem trước và dòng tóm tắt', () => {
  it('bong bóng xếp xen kẽ nam nữ, nam trước, tối đa số yêu cầu', () => {
    const s = { male: ['n1', 'n2'], female: ['f1', 'f2'] };
    expect(pickBubbles(s, 3)).toEqual([{ who: 'male', text: 'n1' }, { who: 'female', text: 'f1' }, { who: 'male', text: 'n2' }]);
    expect(pickBubbles(s, 10).map((b) => b.text)).toEqual(['n1', 'f1', 'n2', 'f2']);
    expect(pickBubbles({ male: [], female: ['f1'] }, 3)).toEqual([{ who: 'female', text: 'f1' }]);
    expect(pickBubbles({ male: [], female: [] }, 3)).toEqual([]);
  });
  it('dòng nhỏ của nhánh Mẫu chung theo số mẫu', () => {
    expect(sharedSummary(3)).toBe('Khách sẽ nhận một trong 3 mẫu, chọn ngẫu nhiên');
    expect(sharedSummary(1)).toBe('Khách sẽ nhận mẫu này');
  });
  it('chữ nhạt cạnh "Trả lời bình luận": ngẫu nhiên cả bộ hay số mẫu đã chọn', () => {
    expect(replySummary(0, 5)).toBe('ngẫu nhiên trong 5 mẫu');
    expect(replySummary(2, 5)).toBe('2 mẫu đã chọn');
  });
  it('đếm mẫu đã chọn chỉ tính mẫu còn trong bộ mẫu', () => {
    expect(pickedCount(['a', 'b', 'x'], ['a', 'b', 'c'])).toBe(2);
    expect(pickedCount([], ['a'])).toBe(0);
  });
  it('bật tắt một mẫu giữ thứ tự theo bộ mẫu và giữ mẫu cũ đã chọn không còn trong bộ', () => {
    const opts = ['a', 'b', 'c'];
    expect(togglePick(['c'], opts, 'a', true)).toEqual(['a', 'c']);
    expect(togglePick(['a', 'c'], opts, 'a', false)).toEqual(['c']);
    expect(togglePick(['gone'], opts, 'b', true)).toEqual(['b', 'gone']);
  });
  it('nhãn nhật ký ở chân hộp có số bình luận đang chờ khi lớn hơn 0', () => {
    expect(logLabel(0)).toBe('Nhật ký của bài');
    expect(logLabel(1200)).toBe('Nhật ký của bài · 1.200 đang chờ');
  });
  it('dòng đầu của bài gộp khoảng trắng; bài chưa có chữ thì hiện loại và mã bài', () => {
    expect(postHeadline('  Mở  bán\nbộ mới ', false, 'p1')).toBe('Mở bán bộ mới');
    expect(postHeadline(undefined, false, 'p1')).toBe('Bài viết p1');
    expect(postHeadline('   ', true, 'v2')).toBe('Video v2');
  });
});

describe('bảng nhật ký của bài', () => {
  it('mở ra thì cuộn bảng vào tầm nhìn; nút ở chân hộp đổi thành "Ẩn nhật ký"', () => {
    const src = readFileSync('web/src/pk/posts/auto-inbox-post-modal.tsx', 'utf8');
    expect(src).toMatch(/scrollIntoView\(\{ block: 'end', behavior: 'smooth' \}\)/);
    expect(src).toContain('className="pk-ai-logpanel" ref={logRef}');
    expect(logLabel(0, true)).toBe('Ẩn nhật ký');
    expect(logLabel(3, true)).toBe('Ẩn nhật ký · 3 đang chờ');
    expect(logLabel(3)).toBe('Nhật ký của bài · 3 đang chờ');
  });
});
