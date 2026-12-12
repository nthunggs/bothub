// Câu báo lỗi gửi tin cho nhân viên: dưới bong bóng tin (web) và trong thông báo lúc bấm gửi (máy chủ) phải dễ hiểu, không hiện mã trần.
import { describe, expect, it } from 'vitest';
import { sendErrorNote } from '../src/inbox/send.js';
import { sendErrorText } from '../web/src/pk/conversation/send-error-text';

describe('câu báo lỗi gửi tin', () => {
  it('mã http của app sàn không hiện trần: 4xx là chưa có gì tới khách, 5xx là không rõ', () => {
    for (const f of [sendErrorNote, sendErrorText]) {
      expect(f('http_400')).toContain('chưa có gì tới khách');
      expect(f('http_400')).not.toContain('http_400');
      expect(f('http_502')).toContain('không rõ khách đã nhận chưa');
    }
  });
  it('ảnh sàn không nhận: nói rõ Shopee chỉ nhận jpg, png', () => {
    for (const f of [sendErrorNote, sendErrorText]) {
      expect(f('attachment_rejected')).toContain('Shopee chỉ nhận ảnh jpg, png');
      expect(f('attachment_type_unsupported')).toContain('Shopee, TikTok Shop: chỉ ảnh');
    }
    expect(sendErrorText('attachments_not_supported')).toBe(sendErrorNote('attachments_not_supported'));
    expect(sendErrorText('outcome_unknown')).toBe(sendErrorNote('outcome_unknown'));
  });
  it('mã lạ: bong bóng hiện nguyên mã, máy chủ ghi "gửi lỗi: <mã>"', () => {
    expect(sendErrorText('ma_la')).toBe('ma_la');
    expect(sendErrorNote('ma_la')).toBe('gửi lỗi: ma_la');
  });
});
