// Phần vẽ của kết quả tìm gộp theo sản phẩm (tính nhóm ở product-group-logic), dùng chung cho hộp "Gửi sản phẩm" và ô tìm của màn tạo đơn.
// Dòng sản phẩm cha: ảnh, tên, "N biến thể", khoảng giá, tổng tồn ở kho đang xem; bấm +/− để mở danh sách biến thể.
import { Minus, Plus } from '@phosphor-icons/react';
import { fmtSapo } from './money';
import { Thumb } from './order-thumb';
import type { GroupableProduct, ProductGroup } from './product-group-logic';

export { autoOpenKeys, flattenGroups, groupProducts, type GroupableProduct, type GroupRow, type ProductGroup } from './product-group-logic';

export const priceRange = (min: number, max: number): string => (min === max ? fmtSapo(min) : `${fmtSapo(min)} – ${fmtSapo(max)}`);

/** Số tồn ở kho đang xem: "Có thể bán: N" hoặc "Hết hàng"; không theo dõi tồn thì không hiện gì */
export function StockLine({ stock }: { stock: number | null }) {
  if (stock === null) return null;
  return stock > 0
    ? <span className="pk-ob-sku">Có thể bán: <b className="pk-ob-blue">{stock}</b></span>
    : <span className="pk-ob-out"><i className="pk-ob-dot" aria-hidden />Hết hàng</span>;
}

/** Dòng sản phẩm cha: nút +/−, ảnh, tên, số biến thể (và số đã chọn khi đóng), khoảng giá, tổng tồn */
export function GroupHead<T extends GroupableProduct>({ group, open, picked = 0, small }: { group: ProductGroup<T>; open: boolean; picked?: number; small?: boolean }) {
  return (
    <>
      <span className="pk-pg-toggle" aria-hidden>{open ? <Minus size={12} weight="bold" /> : <Plus size={12} weight="bold" />}</span>
      <Thumb src={group.image_url} small={small} />
      <span className="pk-ob-row-main">
        <span className="pk-clip pk-pg-name" title={group.title}>{group.title}</span>
        <span className="pk-clip pk-ob-sku">
          {group.variants.length} biến thể{!open && picked > 0 ? <b className="pk-ob-blue"> · đã chọn {picked}</b> : null}
        </span>
      </span>
      <span className="pk-ob-row-side">
        <strong>{priceRange(group.minPrice, group.maxPrice)}</strong>
        <StockLine stock={group.stock} />
      </span>
    </>
  );
}
