// Phép tính của ô sửa giá một dòng trong màn tạo đơn (giống ô sửa giá của Sapo Social, nhưng chỉ áp cho đơn đang tạo):
// ba ô liên động "Loại giảm giá" (% hoặc đ), "Giá sau điều chỉnh" và số tiền giảm trên mỗi đơn vị; luôn nằm trong 0 đến giá gốc, làm tròn tới đồng.
export type DiscountMode = 'percent' | 'amount';

/** Kẹp số tiền giảm trong 0 đến giá gốc, tròn đồng */
export const clampDiscount = (price: number, d: number): number => (Number.isFinite(d) ? Math.min(Math.max(0, price), Math.max(0, Math.round(d))) : 0);

/** Giảm theo %: làm tròn tới đồng */
export const discountFromPercent = (price: number, percent: number): number => clampDiscount(price, (price * (Number.isFinite(percent) ? percent : 0)) / 100);

/** Gõ thẳng giá sau điều chỉnh: giảm = giá gốc − giá mới (giá mới cao hơn giá gốc thì không giảm, thấp hơn 0 thì giảm hết) */
export const discountFromAdjusted = (price: number, adjusted: number): number => clampDiscount(price, price - (Number.isFinite(adjusted) ? Math.round(adjusted) : price));

export const adjustedPrice = (price: number, d: number): number => price - clampDiscount(price, d);

/** Giảm tính theo %, hai chữ số thập phân (hiện trong ô khi chọn %) */
export const percentOf = (price: number, d: number): number => (price > 0 ? Math.round((clampDiscount(price, d) / price) * 10_000) / 100 : 0);
