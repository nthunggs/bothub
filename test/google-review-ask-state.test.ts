// Nhãn nút "Xin đánh giá Google" theo trạng thái khách (hàm thuần của giao diện).
import { describe, expect, it } from 'vitest';
import { askStateOf, type AskStatus } from '../web/src/pk/conversation/ask-state';

const at = '2026-12-05T03:00:00.000Z';
const base: AskStatus = { gender: null, reviewed: [], maybe: [], asked: [], my_page_id: 1 };

describe('trạng thái xin đánh giá trên nút', () => {
  it('chưa có gì: nút thường, không nhắc', () => {
    expect(askStateOf(null)).toEqual({ kind: 'none', hint: null });
    expect(askStateOf(base)).toEqual({ kind: 'none', hint: null });
  });
  it('đã đánh giá đúng cửa hàng của nhân viên: nhãn xanh có sao và ngày, hỏi lại', () => {
    const s = askStateOf({ ...base, reviewed: [{ page_id: 1, store: 'Gymplaza Tân Phú', stars: 5, at }] });
    expect(s).toMatchObject({ kind: 'reviewed', label: 'Đã đánh giá Gymplaza Tân Phú · 5 sao · 05/12' });
    expect(s.kind === 'reviewed' && s.confirm).toBe('Khách này đã đánh giá rồi. Vẫn xin lần nữa?');
  });
  it('đã đánh giá cửa hàng khác: vẫn xin được, chỉ có ghi chú', () => {
    const s = askStateOf({ ...base, reviewed: [{ page_id: 2, store: 'Gymplaza Xã Đàn', stars: 4, at }] });
    expect(s).toEqual({ kind: 'none', hint: 'Khách đã đánh giá Gymplaza Xã Đàn ngày 05/12' });
  });
  it('đã xin chưa thấy đánh giá: nhãn vàng có tên nhân viên', () => {
    expect(askStateOf({ ...base, asked: [{ page_id: 1, store: 'A', at, staff: 'Thuận' }] })).toMatchObject({ kind: 'asked', label: 'Đã xin 05/12 (Thuận)' });
  });
  it('trùng tên: nhãn nhạt; đã đánh giá chắc thắng đã xin thắng trùng tên', () => {
    const maybe = { page_id: 1, store: 'A', stars: 3, at };
    expect(askStateOf({ ...base, maybe: [maybe] })).toMatchObject({ kind: 'maybe', label: 'Có thể đã đánh giá (trùng tên)' });
    const asked = { page_id: 1, store: 'A', at, staff: null };
    expect(askStateOf({ ...base, maybe: [maybe], asked: [asked] }).kind).toBe('asked');
    expect(askStateOf({ ...base, maybe: [maybe], asked: [asked], reviewed: [{ ...maybe }] }).kind).toBe('reviewed');
  });
  it('nhân viên chưa có cửa hàng: không gắn nhãn', () => {
    expect(askStateOf({ ...base, my_page_id: null, reviewed: [{ page_id: 1, store: 'A', stars: 5, at }] }).kind).toBe('none');
  });
});
