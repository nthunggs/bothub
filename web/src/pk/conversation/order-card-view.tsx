// Thẻ đơn hàng đã gửi cho khách, vẽ trong khung chat của nhân viên từ dữ liệu có cấu trúc lưu cùng tin (messages.meta.order_card):
// "Xác nhận đơn hàng", mã đơn, từng món (ảnh, tên, số lượng, tiền), giảm giá, phí giao, tổng. Mọi chuỗi vẽ bằng React.
import { vnd } from './money';
import { Thumb } from './order-thumb';
import { SapoOrderLink } from './sapo-order-link';

export interface OrderCardData {
  order_name: string;
  /** Địa chỉ xem đơn trên Sapo (máy chủ dựng từ mã số đơn đã lưu; thẻ cũ không có) */
  sapo_order_url?: string | null;
  customer_name?: string;
  items: { title: string; sku?: string | null; variant?: string | null; qty: number; price_vnd: number; image_url?: string | null }[];
  subtotal_vnd: number;
  shipping_vnd: number;
  discount_vnd: number;
  total_vnd: number;
}

export function OrderCardView({ card }: { card: OrderCardData }) {
  return (
    <div className="pk-ocard" role="group" aria-label={`Thẻ đơn hàng ${card.order_name}`}>
      <div className="pk-ocard-head"><strong>Xác nhận đơn hàng</strong><span className="pk-dim"><SapoOrderLink name={card.order_name} url={card.sapo_order_url} /></span></div>
      <ul className="pk-ocard-items">
        {card.items.map((i, k) => (
          <li key={k}>
            <Thumb src={i.image_url} small />
            <span className="pk-ocard-main"><span className="pk-clip" title={i.title}>{i.title}</span><span className="pk-dim">× {i.qty}{i.sku ? ` · ${i.sku}` : ''}</span></span>
            <span className="pk-ocard-money">{vnd(i.price_vnd * i.qty)}</span>
          </li>
        ))}
      </ul>
      {card.discount_vnd > 0 && <div className="pk-ocard-row"><span>Giảm giá</span><span>−{vnd(card.discount_vnd)}</span></div>}
      {card.shipping_vnd > 0 && <div className="pk-ocard-row"><span>Phí giao hàng</span><span>{vnd(card.shipping_vnd)}</span></div>}
      <div className="pk-ocard-row pk-ocard-total"><span>Tổng cộng</span><strong>{vnd(card.total_vnd)}</strong></div>
    </div>
  );
}
