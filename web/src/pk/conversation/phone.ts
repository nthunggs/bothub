/** Số điện thoại Việt Nam đủ 10 số (0xxxxxxxxx) từ chữ nhập vào; +84 và 84 đổi về 0; chưa đủ hoặc sai dạng thì null. Cùng luật với máy chủ. */
export function vnPhone(raw: string): string | null {
  let d = raw.replace(/[^\d+]/g, '');
  if (d.startsWith('+84')) d = `0${d.slice(3)}`;
  else if (d.startsWith('84') && d.length === 11) d = `0${d.slice(2)}`;
  return /^0[35789]\d{8}$/.test(d) ? d : null;
}
