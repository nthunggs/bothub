// Số điện thoại của gian WhatsApp quét mã: chuẩn hoá quốc tế chỉ chữ số (khớp wa-bridge/src/sync-list.ts) và rút gọn để ghi nhật ký.
export function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  return /^[1-9]\d{6,14}$/.test(d) ? d : null;
}

/** 3 số cuối, để ghi nhật ký mà không lộ số đầy đủ */
export const last3 = (phone: string): string => `…${phone.slice(-3)}`;

export const phoneKey = (phone: string): string => `m:${phone}`;
