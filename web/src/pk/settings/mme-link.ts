// Đường dẫn m.me có nguồn truy cập (Cài đặt > Công cụ). Hàm thuần để kiểm được.

/** Nguồn truy cập: chữ không dấu, số và - _ = . (Meta chỉ nhận các ký tự này), tối đa 100 ký tự. */
export const MME_REF_RE = /^[A-Za-z0-9_=.-]{1,100}$/;

export const mmeLink = (pageId: string, ref: string): string => `https://m.me/${pageId}?ref=${encodeURIComponent(ref)}`;
