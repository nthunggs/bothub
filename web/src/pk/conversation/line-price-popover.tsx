// Khung sửa giá một dòng (như ô sửa giá của Sapo Social, chỉ áp cho đơn đang tạo, không đổi giá bán trên Sapo): bấm đơn giá mở khung nhỏ ngay dưới với
// "Đơn giá" (giá gốc, chỉ đọc), "Loại giảm giá" (số kèm nút % / đ), "Giá sau điều chỉnh", "Lý do giảm giá" và các nút Hủy, Đặt lại, Xác nhận.
// Đóng khi bấm ra ngoài hoặc Escape. Xác nhận áp vào dòng (chưa lưu lên máy chủ, như các sửa khác của màn tạo đơn).
import { Button, Input, InputNumber, Popover, Segmented } from 'antd';
import { CaretDown } from '@phosphor-icons/react';
import { useState } from 'react';
import { adjustedPrice, discountFromAdjusted, discountFromPercent, clampDiscount, percentOf, type DiscountMode } from './line-price';
import { fmtNum } from './money';

export const REASON_MAX = 200;

function Panel({ price, discount, reason, onApply, onClose }: { price: number; discount: number; reason: string; onApply: (d: number, reason: string) => void; onClose: () => void }) {
  const [d, setD] = useState(discount);
  const [text, setText] = useState(reason);
  const [mode, setMode] = useState<DiscountMode>('percent');
  const fmt = (v: number | string | undefined): string => fmtNum(Number(v ?? 0));
  const parse = (v: string | undefined): number => Number((v ?? '').replace(/,/g, '')) || 0;
  return (
    <div className="pk-lp" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <label className="pk-lp-field">Đơn giá<Input readOnly value={fmtNum(price)} aria-label="Đơn giá gốc" /></label>
      <div className="pk-lp-field">
        <span>Loại giảm giá</span>
        <span className="pk-lp-row">
          {mode === 'percent'
            ? <InputNumber autoFocus min={0} max={100} precision={2} controls={false} value={percentOf(price, d)} aria-label="Giảm giá theo phần trăm" onChange={(v) => setD(discountFromPercent(price, Number(v) || 0))} />
            : <InputNumber autoFocus min={0} max={price} precision={0} controls={false} value={d} formatter={fmt} parser={parse} aria-label="Giảm giá theo đồng" onChange={(v) => setD(clampDiscount(price, Number(v) || 0))} />}
          <Segmented<DiscountMode> value={mode} onChange={setMode} options={[{ value: 'percent', label: '%' }, { value: 'amount', label: 'đ' }]} />
        </span>
      </div>
      <label className="pk-lp-field">Giá sau điều chỉnh
        <InputNumber min={0} max={price} precision={0} controls={false} value={adjustedPrice(price, d)} formatter={fmt} parser={parse} aria-label="Giá sau điều chỉnh" onChange={(v) => setD(discountFromAdjusted(price, Number(v) || 0))} />
      </label>
      <label className="pk-lp-field">Lý do giảm giá
        <Input.TextArea autoSize={{ minRows: 2, maxRows: 4 }} maxLength={REASON_MAX} showCount value={text} placeholder="Nhập lý do giảm giá..." aria-label="Lý do giảm giá" onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="pk-lp-acts">
        <Button onClick={onClose}>Hủy</Button>
        <Button onClick={() => onApply(0, '')}>Đặt lại</Button>
        <Button type="primary" onClick={() => onApply(d, d > 0 ? text.trim() : '')}>Xác nhận</Button>
      </div>
    </div>
  );
}

/** Ô đơn giá của dòng: bấm mở khung sửa giá. Dòng đã giảm: giá gốc gạch nhỏ phía trên, giá mới đậm. */
export function LinePricePopover({ price, discount, reason, onApply }: { price: number; discount: number; reason: string; onApply: (d: number, reason: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open} onOpenChange={setOpen} trigger="click" placement="bottomLeft" destroyTooltipOnHide arrow={false}
      content={<Panel price={price} discount={discount} reason={reason} onClose={() => setOpen(false)} onApply={(d, r) => { onApply(d, r); setOpen(false); }} />}
    >
      <button type="button" className={`pk-lp-btn${discount > 0 ? ' off' : ''}`} aria-label="Sửa giá dòng này" aria-haspopup="dialog" aria-expanded={open}>
        <span className="pk-lp-price">
          {discount > 0 && <s className="pk-lp-old">{fmtNum(price)}</s>}
          <span className={discount > 0 ? 'pk-lp-new' : undefined}>{fmtNum(price - discount)}</span>
        </span>
        <CaretDown size={12} aria-hidden />
      </button>
    </Popover>
  );
}
