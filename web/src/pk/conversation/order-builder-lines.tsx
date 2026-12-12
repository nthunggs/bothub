// Danh sách "Sản phẩm đã thêm" của màn tạo đơn: ảnh, tên (xanh), SKU | phân loại; dưới là đơn giá (chỉ xem, giá luôn lấy từ Sapo), ×, số lượng (− n +),
// thành tiền ở mép phải; nút bỏ dòng ở góc trên phải. Người có quyền giảm giá bấm đơn giá để mở khung sửa giá (giảm riêng cho đơn này).
import { Button, Input, InputNumber } from 'antd';
import { Minus, Plus, X } from '@phosphor-icons/react';
import { fmtNum, fmtSapo } from './money';
import { LinePricePopover } from './line-price-popover';
import { Thumb } from './order-thumb';

export interface BuilderLine { variant_id: string; title: string; sku: string | null; variant: string | null; image_url: string | null; price_vnd: number; qty: number; discount_vnd: number; discount_reason: string }

export function OrderBuilderLines({ lines, maxQty, disabled, canDiscount, onQty, onRemove, onDiscount }: {
  lines: BuilderLine[]; maxQty: number; disabled: boolean;
  /** Người xem có quyền giảm giá (tài khoản Sapo có apply_discounts) */
  canDiscount: boolean;
  onQty: (variantId: string, qty: number) => void; onRemove: (variantId: string) => void;
  onDiscount: (variantId: string, discount: number, reason: string) => void;
}) {
  return (
    <ul className="pk-ob-lines">
      {lines.map((l) => (
        <li key={l.variant_id} className="pk-ob-line">
          <Thumb src={l.image_url} />
          <div className="pk-ob-line-body">
            <span className="pk-clip pk-ob-name" title={l.title}>{l.title}</span>
            <span className="pk-clip pk-ob-sku">SKU: {l.sku ?? '—'}{l.variant ? ` | ${l.variant}` : ''}</span>
            <div className="pk-ob-line-calc">
              {canDiscount && !disabled
                ? <LinePricePopover price={l.price_vnd} discount={l.discount_vnd} reason={l.discount_reason} onApply={(d, r) => onDiscount(l.variant_id, d, r)} />
                : l.discount_vnd > 0
                  ? <span className="pk-lp-ro" aria-label={`Đơn giá ${l.title}`} title={l.discount_reason || undefined}><s className="pk-lp-old">{fmtNum(l.price_vnd)}</s><strong>{fmtNum(l.price_vnd - l.discount_vnd)}</strong></span>
                  : <Input className="pk-ob-unit" readOnly value={fmtNum(l.price_vnd)} aria-label={`Đơn giá ${l.title}`} />}
              <span className="pk-dim">×</span>
              <span className="pk-ob-stepper">
                <Button icon={<Minus size={12} />} aria-label={`Giảm ${l.title}`} disabled={disabled || l.qty <= 1} onClick={() => onQty(l.variant_id, l.qty - 1)} />
                <InputNumber controls={false} min={1} max={maxQty} precision={0} value={l.qty} disabled={disabled} aria-label={`Số lượng ${l.title}`}
                  onChange={(v) => onQty(l.variant_id, Math.min(maxQty, Math.max(1, Number(v) || 1)))} />
                <Button icon={<Plus size={12} />} aria-label={`Tăng ${l.title}`} disabled={disabled || l.qty >= maxQty} onClick={() => onQty(l.variant_id, l.qty + 1)} />
              </span>
              <strong className="pk-ob-line-total">{fmtSapo((l.price_vnd - l.discount_vnd) * l.qty)}</strong>
            </div>
          </div>
          <Button className="pk-ob-x" size="small" type="text" aria-label={`Bỏ ${l.title}`} icon={<X size={14} />} disabled={disabled} onClick={() => onRemove(l.variant_id)} />
        </li>
      ))}
    </ul>
  );
}
