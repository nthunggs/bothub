// Mục "Đơn hàng" dưới Ghi chú ở cột phải của hội thoại sàn (Shopee, TikTok Shop): các đơn đã xuất hiện trong hội thoại (thẻ đơn khách hoặc nhân viên
// gửi), bấm một đơn để xem chi tiết: mã đơn, người nhận (sàn đã che), kiện hàng (gói, đơn vị vận chuyển, mã vận đơn), sản phẩm,
// hành trình giao. Sàn không cho tạo đơn từ bên ngoài nên gian sàn không có tab Tạo đơn.
// Bấm thẻ đơn trong khung chat thì cột phải về tab Thông tin, cuộn tới mục này và bung đúng đơn đó (openPlatformOrder). Chi tiết lấy qua máy chủ bot, đệm 10 phút.
import { App, Skeleton, Tag, Tooltip } from 'antd';
import { CaretDown, CaretRight, Copy, Hash, MapPin, Package, Truck } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { useApi } from '../../api';
import { fmtMoney } from './card-format';
import { fmtDateTime } from './utils';

interface OrderLine { name: string; image: string | null; qty: number; price: number | null }
interface OrderCard { kind: 'order'; id: string; status_label: string | null; total: number | null; currency: string; created_at: number | null; items: OrderLine[] }
interface OrderPackage { carrier: string | null; service: string | null; tracking_number: string | null; status_label: string | null }
interface OrderDetail {
  recipient: { name: string | null; phone: string | null; address: string | null } | null;
  payment_method: string | null;
  buyer_note: string | null;
  paid_at: number | null;
  ship_by: number | null;
  packages: OrderPackage[];
  timeline: { at: number; label: string }[];
}
interface DetailRes { card: OrderCard; detail: OrderDetail | null }

const EVENT = 'pk:open-platform-order';
/** Mở mục Đơn hàng ở cột phải và bung đúng đơn này (gọi khi bấm thẻ đơn trong khung chat). */
export function openPlatformOrder(convId: number, orderId: string): void {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { convId, orderId } }));
}
/** Nghe lệnh mở đơn của hội thoại đang xem. */
export function usePlatformOrderOpen(convId: number | null, onOpen: (orderId: string) => void): void {
  useEffect(() => {
    if (convId === null) return;
    const h = (e: Event): void => {
      const d = (e as CustomEvent<{ convId: number; orderId: string }>).detail;
      if (d?.convId === convId) onOpen(d.orderId);
    };
    window.addEventListener(EVENT, h);
    return () => window.removeEventListener(EVENT, h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convId]);
}

const unixText = (s: number): string => fmtDateTime(new Date(s * 1000).toISOString());

function CopyText({ text, label }: { text: string; label: string }) {
  const { message } = App.useApp();
  return (
    <Tooltip title={`Chép ${label}`}>
      <button
        type="button" className="pk-po-copy" aria-label={`Chép ${label}`}
        onClick={() => void navigator.clipboard.writeText(text).then(() => message.success(`Đã chép ${label}`), () => message.error('Không chép được'))}
      >
        <Copy size={14} />
      </button>
    </Tooltip>
  );
}

function Thumb({ src }: { src: string | null }) {
  const [bad, setBad] = useState(false);
  return <span className="pk-po-thumb">{src && !bad ? <img src={src} alt="" loading="lazy" onError={() => setBad(true)} /> : <Package size={18} aria-hidden />}</span>;
}

function Detail({ convId, orderId }: { convId: number; orderId: string }) {
  const { data, loading, error } = useApi<DetailRes>(`/pk/conversation/conversations/${convId}/card?kind=order&id=${encodeURIComponent(orderId)}&detail=1`);
  const [allSteps, setAllSteps] = useState(false);
  if (loading && !data) return <div className="pk-po-detail"><Skeleton active title={false} paragraph={{ rows: 4 }} /></div>;
  if (error || !data) return <div className="pk-po-detail pk-po-muted" role="note">Không lấy được chi tiết đơn{error ? `: ${error}` : ''}. Thử lại sau ít phút.</div>;
  const { card, detail } = data;
  const steps = detail?.timeline ?? [];
  const shown = allSteps ? steps : steps.slice(0, 1);
  const packages = (detail?.packages ?? []).filter((p) => p.carrier || p.service || p.tracking_number || p.status_label);
  return (
    <div className="pk-po-detail">
      <section>
        <h4><Hash size={16} aria-hidden /> Mã đơn hàng</h4>
        <div className="pk-po-line">{card.id} <CopyText text={card.id} label="mã đơn" /></div>
        {card.created_at && <div className="pk-po-muted">Đặt lúc {unixText(card.created_at)}</div>}
      </section>

      <section>
        <h4><MapPin size={16} aria-hidden /> Địa chỉ nhận hàng</h4>
        {detail?.recipient ? (
          <>
            {(detail.recipient.name || detail.recipient.phone) && <div className="pk-po-line">{[detail.recipient.name, detail.recipient.phone].filter(Boolean).join(', ')}</div>}
            {detail.recipient.address && <div className="pk-po-line">{detail.recipient.address}</div>}
          </>
        ) : <div className="pk-po-muted">{detail ? 'Sàn không cung cấp thông tin người nhận của đơn này.' : 'Ứng dụng của sàn chưa hỗ trợ xem chi tiết đơn.'}</div>}
      </section>

      {detail && (
        <section>
          <h4><Truck size={16} aria-hidden /> Thông tin vận chuyển</h4>
          {packages.length === 0 && <div className="pk-po-muted">Đơn chưa có kiện hàng.</div>}
          {packages.map((p, i) => (
            <div key={i} className="pk-po-pack">
              <b>Kiện hàng {i + 1}:</b> {[p.service, p.carrier].filter(Boolean).join(' | ')}
              {p.tracking_number && <span className="pk-po-track"># {p.tracking_number} <CopyText text={p.tracking_number} label="mã vận đơn" /></span>}
              {p.status_label && <div className="pk-po-muted">{p.status_label}</div>}
            </div>
          ))}
          {detail.ship_by && <div className="pk-po-muted">Hạn giao cho đơn vị vận chuyển: {unixText(detail.ship_by)}</div>}
        </section>
      )}

      <section>
        <h4><Package size={16} aria-hidden /> Sản phẩm ({card.items.length})</h4>
        {card.items.map((it, i) => (
          <div key={i} className="pk-po-item">
            <Thumb src={it.image} />
            <span className="pk-po-item-name">{it.name}</span>
            <span className="pk-po-muted">×{it.qty}</span>
            {it.price !== null && <span className="pk-po-item-price">{fmtMoney(it.price, card.currency)}</span>}
          </div>
        ))}
        {card.total !== null && <div className="pk-po-total">Tổng: {fmtMoney(card.total, card.currency)}</div>}
        {detail?.payment_method && <div className="pk-po-muted">Thanh toán: {detail.payment_method}{detail.paid_at ? ` · đã trả ${unixText(detail.paid_at)}` : ''}</div>}
        {detail?.buyer_note && <div className="pk-po-note">Lời nhắn của người mua: {detail.buyer_note}</div>}
      </section>

      {steps.length > 0 && (
        <section className="pk-po-steps">
          {shown.map((s, i) => (
            <div key={`${s.at}-${i}`} className={`pk-po-step${i === 0 ? ' now' : ''}`}>
              <span className="pk-po-dot" aria-hidden />
              <div>
                <div className="pk-po-step-label">{s.label}</div>
                <div className="pk-po-muted">{unixText(s.at)}</div>
              </div>
            </div>
          ))}
          {steps.length > 1 && (
            <button type="button" className="pk-po-more" aria-expanded={allSteps} onClick={() => setAllSteps(!allSteps)}>{allSteps ? 'Thu gọn' : `Mở rộng (${steps.length} mốc)`}</button>
          )}
        </section>
      )}
    </div>
  );
}

export function PlatformOrdersPanel({ convId, focus }: { convId: number; focus: { id: string; n: number } | null }) {
  const { data, loading, error } = useApi<{ orders: { id: string; at: string }[] }>(`/pk/conversation/conversations/${convId}/platform-orders`);
  const [open, setOpen] = useState<string | null>(null);
  // Bấm thẻ đơn trong khung chat: bung đúng đơn đó. Chưa bấm gì thì các đơn để gọn (mục này luôn hiện trong tab Thông tin, không tự gọi sàn mỗi lần mở hội thoại)
  useEffect(() => { if (focus) setOpen(focus.id); }, [focus]);
  const orders = data?.orders ?? [];
  // Đơn vừa bấm trong khung chat có thể chưa kịp vào danh sách (tin mới): vẫn hiện
  const rows = focus && !orders.some((o) => o.id === focus.id) ? [{ id: focus.id, at: '' }, ...orders] : orders;
  const active = open;
  if (loading && !data) return <div className="pk-po"><Skeleton active title={false} paragraph={{ rows: 3 }} /></div>;
  if (error) return <div className="pk-po pk-po-muted" role="note">Không tải được danh sách đơn: {error}</div>;
  if (rows.length === 0) {
    return <div className="pk-po pk-po-empty" role="note">Hội thoại này chưa có đơn nào. Đơn hiện ở đây khi khách hoặc nhân viên gửi thẻ đơn hàng trong cuộc trò chuyện.</div>;
  }
  return (
    <div className="pk-po" aria-label="Đơn hàng của sàn trong hội thoại">
      <div className="pk-po-head">Đơn đã xuất hiện trong hội thoại ({rows.length})</div>
      {rows.map((o) => {
        const on = o.id === active;
        return (
          <div key={o.id} className={`pk-po-order${on ? ' on' : ''}`}>
            <button type="button" className="pk-po-row" aria-expanded={on} onClick={() => setOpen(on ? null : o.id)}>
              {on ? <CaretDown size={14} aria-hidden /> : <CaretRight size={14} aria-hidden />}
              <span className="pk-po-code">Đơn {o.id}</span>
              {o.at && <Tag className="pk-po-when" bordered={false}>gửi {fmtDateTime(o.at)}</Tag>}
            </button>
            {on && <Detail key={o.id} convId={convId} orderId={o.id} />}
          </div>
        );
      })}
    </div>
  );
}
