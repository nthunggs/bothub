// Câu báo lỗi gửi tin hiện dưới bong bóng tin. Mã lỗi do máy chủ và app sàn trả; phần thuần để kiểm thử.
/** Mã lỗi gửi cần nói rõ cho nhân viên phải làm gì */
const SEND_ERROR_TEXT: Record<string, string> = {
  meta_not_thread_owner: 'ứng dụng khác (vd. Sapo) đang giữ hội thoại này, botHub chưa lấy lại được. Trả lời ở ứng dụng đó hoặc báo quản trị',
  text_too_long: 'tin dài quá giới hạn của kênh (bình luận TikTok tối đa 150 ký tự), rút gọn rồi gửi lại',
  attachments_not_supported: 'kênh này chưa nhận ảnh, tệp',
  attachment_type_unsupported: 'kênh này không nhận loại ảnh, tệp này (Shopee, TikTok Shop: chỉ ảnh; Zalo OA: ảnh jpg, png; tệp PDF, DOC, DOCX, CSV)',
  attachment_rejected: 'sàn không nhận ảnh này (Shopee chỉ nhận ảnh jpg, png), đổi sang jpg hoặc png rồi gửi lại',
  attachment_too_large: 'ảnh hoặc tệp quá cỡ kênh này cho phép',
  attachment_invalid: 'app sàn không tải được đúng tệp từ botHub, gửi lại',
  outcome_unknown: 'không rõ khách đã nhận chưa, kiểm trên sàn',
  google_not_found: 'Google chưa nhận câu trả lời cho đánh giá này: đánh giá vừa đăng có thể chưa trả lời được ngay, hoặc khách đã xoá. Gửi lại sau ít phút',
};

/** Câu báo lỗi gửi cho nhân viên: mã có câu riêng thì dùng câu đó; mã http_<số> của app sàn thì nói rõ; mã khác hiện nguyên văn. */
export function sendErrorText(code: string): string {
  if (SEND_ERROR_TEXT[code]) return SEND_ERROR_TEXT[code];
  if (/^http_4\d\d$/.test(code)) return 'app sàn không nhận lệnh gửi này, chưa có gì tới khách; thử lại, vẫn lỗi thì báo quản trị';
  if (/^http_5\d\d$/.test(code)) return 'app sàn đang lỗi, không rõ khách đã nhận chưa; kiểm trên sàn trước khi gửi lại';
  return code;
}
