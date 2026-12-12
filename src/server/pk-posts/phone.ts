// Nhận ra số điện thoại Việt Nam trong bình luận. Một quy tắc dùng cho cả JS (xuất file, hộp bình luận)
// và SQL (đếm số bình luận có SĐT khi dựng danh sách bài), nên hai biểu thức dưới đây phải khớp nhau.

/** Đầu số 0, 84 hoặc +84, rồi 3/5/7/8/9 và 8 chữ số nữa; cho phép cách, chấm, gạch ngang giữa các chữ số; không dính vào chuỗi số dài hơn. */
const PHONE_JS = /(?<![0-9])(?:\+?84|0)[ .-]?[35789](?:[ .-]?[0-9]){8}(?![0-9])/g;

/** Cùng quy tắc cho toán tử `~` của Postgres (ARE). */
export const PHONE_SQL = '(^|[^0-9])(\\+?84|0)[ .-]?[35789]([ .-]?[0-9]){8}($|[^0-9])';

/** Các số trong nội dung, đã chuẩn hoá về dạng 10 chữ số bắt đầu bằng 0, bỏ trùng, giữ thứ tự xuất hiện. */
export function extractPhones(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PHONE_JS)) {
    let d = m[0].replace(/[^0-9]/g, '');
    if (d.startsWith('84')) d = `0${d.slice(2)}`;
    if (d.length === 10 && !out.includes(d)) out.push(d);
  }
  return out;
}
