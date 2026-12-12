// Khung tổng tiền ghim ở đáy giữa của màn tạo đơn (nền xanh nhạt như Sapo Social): Tổng tiền (n sản phẩm), ⊕ Giảm giá, ⊕ Phí giao hàng, Thành tiền,
// Khách còn phải trả. Bấm nhãn Giảm giá hoặc Phí giao hàng để nhập số (ô tự lấy con trỏ), bỏ con trỏ thì hiện lại số bên phải.
// Giảm giá chỉ nhập được khi tài khoản Sapo của người dùng có quyền giảm giá; phí giao hàng tối đa 1.000.000đ.
import { InputNumber } from 'antd';
import { PlusCircle } from '@phosphor-icons/react';
import { useState } from 'react';
import { fmtNum, fmtSapo } from './money';

export const MAX_SHIPPING_FEE = 1_000_000;

function MoneyRow({ label, value, shown, tip, max, disabled, onChange }: { label: string; value: number; shown?: number; tip?: string; max: number; disabled: boolean; onChange: (v: number) => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="pk-ob-sum-row">
      <button type="button" className="pk-ob-link" disabled={disabled} aria-label={label} onClick={() => setEditing(true)}><PlusCircle size={16} weight="fill" aria-hidden />{label}</button>
      {editing && !disabled
        ? (
          <InputNumber
            autoFocus min={0} max={max} precision={0} controls={false} size="small" value={value} aria-label={label} style={{ width: 150 }} onBlur={() => setEditing(false)}
            formatter={(v) => fmtNum(Number(v ?? 0))} parser={(v) => Number((v ?? '').replace(/,/g, '')) || 0}
            onChange={(v) => onChange(Math.min(max, Math.max(0, Number(v) || 0)))} onPressEnter={() => setEditing(false)}
          />
        )
        : <span className="pk-ob-sum-amount" title={tip}>{fmtNum(shown ?? value)}</span>}
    </div>
  );
}

export function OrderSummary({ count, linesTotal, lineDiscount, discount, shipping, canDiscount, disabled, onDiscount, onShipping }: {
  /** linesTotal: tiền hàng theo giá gốc; lineDiscount: tổng giảm giá của các dòng; discount: giảm giá cả đơn */
  count: number; linesTotal: number; lineDiscount: number; discount: number; shipping: number; canDiscount: boolean; disabled: boolean;
  onDiscount: (v: number) => void; onShipping: (v: number) => void;
}) {
  const payable = linesTotal - lineDiscount - discount + shipping;
  const tip = `Giảm cả đơn: ${fmtNum(discount)} · Giảm theo dòng: ${fmtNum(lineDiscount)}`;
  return (
    <div className="pk-ob-sum">
      <div className="pk-ob-sum-row"><span>Tổng tiền ({count} sản phẩm)</span><span className="pk-ob-sum-amount">{fmtNum(linesTotal)}</span></div>
      {canDiscount
        ? <MoneyRow label="Giảm giá" value={discount} shown={discount + lineDiscount} tip={tip} max={linesTotal - lineDiscount} disabled={disabled} onChange={onDiscount} />
        : discount + lineDiscount > 0
          ? <div className="pk-ob-sum-row"><span>Giảm giá</span><span className="pk-ob-sum-amount" title={tip}>{fmtNum(discount + lineDiscount)}</span></div>
          : <div className="pk-ob-sum-row"><span>Giảm giá</span><span className="pk-order-muted">Tài khoản Sapo của bạn không có quyền giảm giá</span></div>}
      <MoneyRow label="Phí giao hàng" value={shipping} max={MAX_SHIPPING_FEE} disabled={disabled} onChange={onShipping} />
      <div className="pk-ob-sum-row pk-ob-sum-strong"><span>Thành tiền</span><span className="pk-ob-sum-amount">{fmtNum(payable)}</span></div>
      <hr className="pk-ob-sum-hr" />
      <div className="pk-ob-sum-row pk-ob-sum-strong"><span>Khách còn phải trả</span><span className="pk-ob-sum-amount">{fmtSapo(payable)}</span></div>
    </div>
  );
}
