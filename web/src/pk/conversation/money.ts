/** Tiền đồng kiểu Việt Nam: 1.650.000đ */
export const vnd = (n: number): string => `${n.toLocaleString('vi-VN')}đ`;

/** Kiểu Sapo Social cho màn tạo đơn: 3,650,000 (dấu phẩy ngăn nghìn, không đơn vị) */
export const fmtNum = (n: number): string => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
/** 3,650,000đ */
export const fmtSapo = (n: number): string => `${fmtNum(n)}đ`;
