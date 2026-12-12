// Dòng báo "bot chuyển cho nhân viên" trong khung chat: nằm đúng chỗ theo giờ giữa các tin.
import { describe, expect, it } from 'vitest';
import { noticeText, placeNotices, type ConvNotice } from '../web/src/pk/conversation/notices.js';

const at = (min: number): string => new Date(Date.UTC(2026, 11, 5, 16, min)).toISOString();
const notice = (id: number, min: number, note = 'câu trả lời chưa qua kiểm tra'): ConvNotice => ({ id, kind: 'bot_handoff', note, at: at(min) });

describe('placeNotices', () => {
  const msgs = [{ at: at(0) }, { at: at(5) }, { at: at(10) }];
  it('dòng báo nằm ngay sau tin cuối cùng có giờ không muộn hơn nó', () => {
    const m = placeNotices(msgs, [notice(1, 6), notice(2, 30)], false);
    expect(m.get(1)!.map((n) => n.id)).toEqual([1]);
    expect(m.get(2)!.map((n) => n.id)).toEqual([2]);
    expect(m.has(0)).toBe(false);
  });
  it('hai dòng báo cùng một chỗ giữ thứ tự thời gian', () => {
    expect(placeNotices(msgs, [notice(2, 8), notice(1, 7)], false).get(1)!.map((n) => n.id)).toEqual([1, 2]);
  });
  it('dòng báo cũ hơn tin đầu tiên đang hiện: ẩn khi còn tin cũ chưa tải, hiện ở đầu khi đã tải hết', () => {
    const old = [notice(9, -3)];
    expect(placeNotices(msgs, old, true).size).toBe(0);
    expect(placeNotices(msgs, old, false).get(-1)!.map((n) => n.id)).toEqual([9]);
    expect(placeNotices([], old, false).get(-1)).toHaveLength(1);
  });
  it('chữ của dòng báo nói rõ bot đã chuyển cho nhân viên kèm lý do, không thừa dấu chấm', () => {
    expect(noticeText(notice(1, 0, 'AI tạm thời lỗi.'))).toBe('Bot AI chưa trả lời được, đã chuyển cho nhân viên. Lý do: Bot AI tạm thời lỗi');
    expect(noticeText(notice(2, 0, 'Bot AI đề nghị nhân viên xử lý'))).toBe('Bot AI chưa trả lời được, đã chuyển cho nhân viên. Lý do: Bot AI đề nghị nhân viên xử lý');
    expect(noticeText(notice(3, 0, 'câu trả lời chưa qua kiểm tra'))).toBe('Bot AI chưa trả lời được, đã chuyển cho nhân viên. Lý do: câu trả lời chưa qua kiểm tra');
  });
});
