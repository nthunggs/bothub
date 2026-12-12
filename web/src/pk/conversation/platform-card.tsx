// Thẻ sản phẩm, đơn hàng của sàn trong bong bóng tin. Chi tiết lấy qua máy chủ bot (cầu nối app sàn, có đệm);
// ảnh cũng đi qua máy chủ bot. Lỗi thì trả chỗ cho dòng chữ cũ (fallback), không báo lỗi.
import { ArrowSquareOut, ImageSquare } from '@phosphor-icons/react';
import { Skeleton, Tag } from 'antd';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../../api';
import { fmtMoney, moreItemsText, priceText, type CardTarget } from './card-format';
import { openPlatformOrder } from './platform-orders-panel';

interface ItemData { kind: 'item'; id: string; title: string; image: string | null; price_min: number | null; price_max: number | null; currency: string; url: string | null }
interface OrderLine { name: string; image: string | null; qty: number; price: number | null }
interface OrderData { kind: 'order'; id: string; status_label: string | null; total: number | null; currency: string; items: OrderLine[] }
type CardData = ItemData | OrderData;

const OK_MS = 5 * 60_000;
const FAIL_MS = 60_000;
interface Entry { at: number; ok: boolean; p: Promise<CardData | null> }
const cache = new Map<string, Entry>();

/** Mỗi (hội thoại, loại, mã) chỉ hỏi máy chủ một lần trong lúc còn hạn; lỗi nhớ 1 phút rồi mới thử lại. */
function loadCard(convId: number, t: CardTarget): Promise<CardData | null> {
  const key = `${convId}:${t.kind}:${t.id}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (hit.ok ? OK_MS : FAIL_MS)) return hit.p;
  const entry: Entry = { at: Date.now(), ok: true, p: Promise.resolve(null) };
  entry.p = api<{ card: CardData }>(`/pk/conversation/conversations/${convId}/card?kind=${t.kind}&id=${encodeURIComponent(t.id)}`)
    .then((r) => r.card)
    .catch(() => {
      entry.ok = false;
      return null;
    });
  cache.set(key, entry);
  return entry.p;
}

function Thumb({ src, size }: { src: string | null; size: number }) {
  const [bad, setBad] = useState(false);
  return (
    <span className="pk-card-thumb" style={{ width: size, height: size }}>
      {src && !bad ? <img src={src} alt="" loading="lazy" onError={() => setBad(true)} /> : <ImageSquare size={Math.round(size / 2)} aria-hidden />}
    </span>
  );
}

function ItemView({ d, compact }: { d: ItemData; compact: boolean }) {
  const price = priceText(d.price_min, d.price_max, d.currency);
  return (
    <div className={`pk-card${compact ? ' compact' : ''}`}>
      <Thumb src={d.image} size={compact ? 40 : 56} />
      <div className="pk-card-main">
        <div className="pk-card-title">{d.title}</div>
        {price && <div className="pk-card-price">{price}</div>}
        {d.url && (
          <a className="pk-card-link" href={d.url} target="_blank" rel="noopener noreferrer">
            Mở trên sàn <ArrowSquareOut size={12} aria-hidden />
          </a>
        )}
      </div>
    </div>
  );
}

function OrderView({ d, compact, convId }: { d: OrderData; compact: boolean; convId: number }) {
  const more = moreItemsText(d.items.length);
  // Bấm thẻ đơn: cột phải mở mục Đơn hàng (dưới Ghi chú) với chi tiết đơn này (người nhận, vận chuyển, hành trình giao)
  const open = (): void => openPlatformOrder(convId, d.id);
  return (
    <div
      className={`pk-card pk-card-order clickable${compact ? ' compact' : ''}`} role="button" tabIndex={0} title="Bấm để xem chi tiết đơn ở cột bên phải"
      onClick={open} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
    >
      <div className="pk-card-main">
        <div className="pk-card-head">
          <span className="pk-card-code">Đơn {d.id}</span>
          {d.status_label && <Tag className="pk-card-tag">{d.status_label}</Tag>}
        </div>
        {d.items.slice(0, 3).map((it, i) => (
          <div key={i} className="pk-card-line">
            <Thumb src={it.image} size={compact ? 28 : 36} />
            <span className="pk-card-name">{it.name}</span>
            <span className="pk-dim">×{it.qty}</span>
          </div>
        ))}
        {more && <div className="pk-dim">{more}</div>}
        {d.total !== null && <div className="pk-card-price">Tổng: {fmtMoney(d.total, d.currency)}</div>}
      </div>
    </div>
  );
}

/** `fallback`: chữ hiện khi không lấy được thẻ (tin chỉ có thẻ thì dòng "[Khách gửi thẻ sản phẩm · mã …]"). */
export function PlatformCard({ convId, target, fallback }: { convId: number; target: CardTarget; fallback?: ReactNode }) {
  const [state, setState] = useState<{ key: string; data: CardData | null } | 'loading'>('loading');
  const key = `${convId}:${target.kind}:${target.id}`;
  useEffect(() => {
    let alive = true;
    setState('loading');
    void loadCard(convId, target).then((data) => {
      if (alive) setState({ key, data });
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (state === 'loading' || state.key !== key) return <div className={`pk-card${target.compact ? ' compact' : ''}`}><Skeleton.Image active style={{ width: 56, height: 56 }} /><Skeleton active title={false} paragraph={{ rows: 2 }} /></div>;
  if (!state.data) return <>{fallback ?? null}</>;
  return state.data.kind === 'item' ? <ItemView d={state.data} compact={target.compact} /> : <OrderView d={state.data} compact={target.compact} convId={convId} />;
}
