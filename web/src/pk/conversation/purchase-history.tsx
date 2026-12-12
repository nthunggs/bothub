// Khối "Lịch sử mua" ở cột phải (tab Thông tin): số đơn, tổng đã mua và tối đa 10 đơn gần nhất của khách trên Sapo, mỗi đơn mở ra xem sản phẩm.
// Số điện thoại lấy từ hồ sơ hội thoại; chưa có thì hiện ô nhập số để tra. Chỉ xem, ai thấy hội thoại cũng xem được.
// Hội thoại có đơn Sapo đã đồng bộ (cập nhật mỗi 15 phút) thì hiện từ bảng của botHub kèm giờ cập nhật; nút "Làm mới" hỏi thẳng Sapo (đủ tổng cả đời).
import { Alert, Button, Collapse, Input, Skeleton, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { useApi } from '../../api';
import { vnd } from './money';
import { SapoOrderLink } from './sapo-order-link';
import { fmtDateTime, fmtHm } from './utils';

interface HistoryOrder {
  name: string; sapo_order_url?: string | null; created_on: string | null; total_vnd: number; status: 'open' | 'closed' | 'cancelled';
  financial_status: string | null; fulfillment_status: string | null; location_name: string | null; items: { title: string; qty: number }[];
}
interface HistoryRes {
  available: boolean; phone_known: boolean; phone: string | null;
  customer: { orders_count: number; total_spent_vnd: number } | null; orders: HistoryOrder[];
  /** synced: từ bảng đơn đã đồng bộ (kèm synced_at); live: hỏi Sapo trực tiếp */
  source?: 'synced' | 'live'; synced_at?: string;
}

const STATUS: Record<HistoryOrder['status'], { text: string; color: string }> = {
  open: { text: 'Đang xử lý', color: 'gold' }, closed: { text: 'Đã hoàn tất', color: 'green' }, cancelled: { text: 'Đã huỷ', color: 'red' },
};
const FULFILL: Record<string, string> = { fulfilled: 'Đã giao cho vận chuyển', partial: 'Giao một phần', unfulfilled: 'Chưa giao' };
const PAID: Record<string, string> = { paid: 'Đã thanh toán', pending: 'Chưa thanh toán', partially_paid: 'Thanh toán một phần', refunded: 'Đã hoàn tiền', partially_refunded: 'Hoàn một phần', voided: 'Đã huỷ thanh toán' };

export function PurchaseHistory({ convId, phone }: { convId: number; phone: string | null }) {
  const [typed, setTyped] = useState('');
  const [lookup, setLookup] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const params = [lookup ? `phone=${encodeURIComponent(lookup)}` : '', live ? 'live=1' : ''].filter(Boolean).join('&');
  const path = `/pk/conversation/conversations/${convId}/purchase-history${params ? `?${params}` : ''}`;
  // Chờ khoảng 1 giây sau khi mở hội thoại mới hỏi Sapo; chuyển hội thoại trước đó thì khối này bị gỡ và không gọi gì (lướt nhanh không tốn lệnh Sapo)
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setArmed(true), 1000);
    return () => clearTimeout(t);
  }, []);
  const res = useApi<HistoryRes>(armed ? path : null);
  const { error, loading, reload } = res;
  // Đang tra số mới hoặc tra lỗi: không để dữ liệu của khách trước hiện lại
  const data = error || loading ? null : res.data;
  const hasPhone = !!(phone || lookup);
  // Gian có bot chưa nối Sapo (hoặc sàn): không có gì để tra, không hiện khối
  if (data && !data.available) return null;

  return (
    <section aria-label="Lịch sử mua">
      <h3 className="pk-sec-title"><span>Lịch sử mua</span></h3>
      <div className="pk-sec">
        {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={reload}>Thử lại</Button>} />}
        {!data && !error && <Skeleton active paragraph={{ rows: 2 }} title={false} />}
        {data && (
          <>
            {!data.phone_known && !hasPhone && <div className="pk-history-empty">Chưa có số điện thoại của khách. Nhập số để tra trên Sapo.</div>}
            {(!data.phone_known || lookup !== null) && (
              <div className="pk-history-lookup">
                <Input size="small" maxLength={20} inputMode="tel" value={typed} placeholder="Số điện thoại khách" aria-label="Số điện thoại cần tra"
                  onChange={(e) => setTyped(e.target.value)} onPressEnter={() => typed.trim() && setLookup(typed.trim())} />
                <Button size="small" disabled={!typed.trim()} onClick={() => setLookup(typed.trim())}>Tra</Button>
              </div>
            )}
            {data.phone_known && !data.customer && <div className="pk-history-empty">Chưa có đơn nào trên Sapo với số {data.phone}</div>}
            {data.customer && (
              <>
                <div className="pk-history-total"><strong>{data.customer.orders_count}</strong> đơn · tổng giá trị đơn chưa huỷ <strong>{vnd(data.customer.total_spent_vnd)}</strong></div>
                {data.source === 'synced' && (
                  <div className="pk-dim pk-history-sync">
                    Đơn đồng bộ từ Sapo{data.synced_at ? `, cập nhật lúc ${fmtHm(data.synced_at)}` : ''}.{' '}
                    <Button size="small" type="link" onClick={() => setLive(true)}>Làm mới</Button>
                  </div>
                )}
                {data.orders.length === 0 && <div className="pk-history-empty">Sapo chưa trả đơn nào của khách này</div>}
                <Collapse
                  ghost size="small" className="pk-history-orders"
                  items={data.orders.map((o) => ({
                    key: o.name,
                    label: (
                      <span className="pk-history-order">
                        <strong><SapoOrderLink name={o.name} url={o.sapo_order_url} /></strong>{o.status === 'cancelled' && <span className="pk-history-cancelled">Đã huỷ</span>}
                        <span className="pk-dim">{o.created_on ? fmtDateTime(o.created_on) : ''}</span>
                        <span className="pk-history-money">{vnd(o.total_vnd)}</span>
                      </span>
                    ),
                    children: (
                      <div className="pk-history-detail">
                        <div>
                          <Tag color={STATUS[o.status].color} bordered={false}>{STATUS[o.status].text}</Tag>
                          {o.status !== 'cancelled' && o.fulfillment_status && <span className="pk-dim">{FULFILL[o.fulfillment_status] ?? o.fulfillment_status}</span>}
                          {o.financial_status && <span className="pk-dim"> · {PAID[o.financial_status] ?? o.financial_status}</span>}
                        </div>
                        {o.location_name && <div className="pk-dim">Kho: {o.location_name}</div>}
                        <ul>{o.items.map((it, i) => <li key={i}>{it.title} <span className="pk-dim">x{it.qty}</span></li>)}</ul>
                      </div>
                    ),
                  }))}
                />
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
