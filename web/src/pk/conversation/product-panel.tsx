// Tab "Sản phẩm" ở cột phải (chỉ gian Shopee, TikTok Seller): tìm sản phẩm đang bán của đúng gian đang chat,
// "Gửi thẻ" gửi ngay thẻ sản phẩm cho khách (cùng đường trả lời của ô soạn: quyền, người đang giữ, khoá chống trùng),
// "Chèn link" đưa tên ngắn và link vào ô soạn tại con trỏ (không gửi), "Mở" xem trên sàn. Dữ liệu và ảnh đi qua máy chủ bot.
import { App, Button, Input, Skeleton } from 'antd';
import { ArrowSquareOut, ImageSquare, LinkSimple, MagnifyingGlass, Package, PaperPlaneRight, PlugsConnected } from '@phosphor-icons/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, errMsg } from '../../api';
import { priceText } from './card-format';
import { MAX_REPLY } from './composer';
import { CARD_PRODUCT_ID_RE, PRODUCT_CARD_UNSUPPORTED, productSnippet, stockText, type InsertResult } from './product-format';

interface ProductRow {
  id: string;
  title: string;
  image: string | null;
  price_min: number | null;
  price_max: number | null;
  currency: string;
  stock: number | null;
  url: string | null;
}
interface ProductsRes { supported: boolean; products: ProductRow[]; next_cursor: string | null }

const DEBOUNCE_MS = 400;
const MAX_Q = 80;

type View =
  | { s: 'loading' }
  | { s: 'error'; msg: string }
  | { s: 'unsupported' }
  | { s: 'ok'; rows: ProductRow[]; next: string | null; more: 'idle' | 'loading' | 'error' };

function Thumb({ src }: { src: string | null }) {
  const [bad, setBad] = useState(false);
  return (
    <span className="pk-card-thumb pk-prod-thumb">
      {src && !bad ? <img src={src} alt="" loading="lazy" onError={() => setBad(true)} /> : <ImageSquare size={24} aria-hidden />}
    </span>
  );
}

const INSERT_MSG: Record<Exclude<InsertResult, 'ok'>, string> = {
  locked: 'Người khác đang giữ hội thoại này, chưa chèn được link',
  too_long: `Chèn link này thì tin dài quá ${MAX_REPLY.toLocaleString('vi-VN')} ký tự. Rút bớt nội dung rồi chèn lại.`,
  no_composer: 'Chưa mở ô trả lời của hội thoại này',
};

export function ProductPanel({ convId, onInsert, onSent }: { convId: number; onInsert: (snippet: string) => InsertResult; onSent: () => void }) {
  const { message } = App.useApp();
  const [sending, setSending] = useState<string | null>(null);
  // App nguồn cũ chưa nhận product_id: tắt "Gửi thẻ" của hội thoại này, không thử lại
  const [cardOff, setCardOff] = useState(false);
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const [view, setView] = useState<View>({ s: 'loading' });
  const [tick, setTick] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setQ(input.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [input]);

  const path = useCallback(
    (cursor: string | null): string => {
      const p = new URLSearchParams();
      if (q) p.set('q', q);
      if (cursor) p.set('cursor', cursor);
      const s = p.toString();
      return `/pk/conversation/conversations/${convId}/products${s ? `?${s}` : ''}`;
    },
    [convId, q],
  );

  // Từ khoá đổi: tải trang đầu; kết quả của lượt cũ về muộn thì bỏ
  useEffect(() => {
    const my = ++seq.current;
    setView({ s: 'loading' });
    api<ProductsRes>(path(null))
      .then((r) => {
        if (my !== seq.current) return;
        setView(r.supported ? { s: 'ok', rows: r.products, next: r.next_cursor, more: 'idle' } : { s: 'unsupported' });
      })
      .catch((e: unknown) => {
        if (my === seq.current) setView({ s: 'error', msg: errMsg(e) });
      });
  }, [path, tick]);

  const loadMore = (): void => {
    if (view.s !== 'ok' || !view.next || view.more === 'loading') return;
    const my = seq.current;
    setView({ ...view, more: 'loading' });
    api<ProductsRes>(path(view.next))
      .then((r) => {
        if (my !== seq.current) return;
        setView((cur) => {
          if (cur.s !== 'ok') return cur;
          const have = new Set(cur.rows.map((x) => x.id));
          return { s: 'ok', rows: [...cur.rows, ...r.products.filter((x) => !have.has(x.id))], next: r.next_cursor, more: 'idle' };
        });
      })
      .catch(() => {
        if (my === seq.current) setView((cur) => (cur.s === 'ok' ? { ...cur, more: 'error' } : cur));
      });
  };

  const sendCard = async (p: ProductRow): Promise<void> => {
    if (sending || cardOff) return;
    setSending(p.id);
    try {
      await api(`/inbox/conversations/${convId}/reply`, { method: 'POST', body: { product_id: p.id, client_key: crypto.randomUUID() } });
      void message.success('Đã gửi thẻ sản phẩm cho khách');
    } catch (e) {
      if (e instanceof ApiError && e.extra.code === 'product_unsupported') {
        setCardOff(true);
        void message.error(PRODUCT_CARD_UNSUPPORTED);
      } else void message.error(errMsg(e));
    } finally {
      setSending(null);
      onSent();
    }
  };

  const insert = (p: ProductRow): void => {
    if (!p.url) return;
    const r = onInsert(productSnippet(p.title, p.url));
    if (r === 'ok') void message.success('Đã chèn link vào ô trả lời');
    else void message.error(INSERT_MSG[r]);
  };

  return (
    <section className="pk-prod" aria-label="Sản phẩm của gian">
      <div className="pk-prod-search">
        <Input
          allowClear value={input} maxLength={MAX_Q} prefix={<MagnifyingGlass size={16} aria-hidden />}
          placeholder="Tìm sản phẩm theo tên" aria-label="Tìm sản phẩm theo tên" onChange={(e) => setInput(e.target.value)}
        />
      </div>
      {view.s === 'loading' && (
        <div className="pk-prod-list" aria-busy>
          {[0, 1, 2].map((i) => (
            <div key={i} className="pk-prod-row"><Skeleton.Image active style={{ width: 48, height: 48 }} /><Skeleton active title={false} paragraph={{ rows: 2 }} /></div>
          ))}
        </div>
      )}
      {view.s === 'unsupported' && (
        <div className="pk-prod-empty"><PlugsConnected size={48} weight="duotone" color="#b9c0cb" aria-hidden /><span>App nguồn chưa hỗ trợ danh sách sản phẩm</span><span className="pk-dim">Khi app của sàn có lệnh này, danh sách sẽ tự hiện ở đây.</span></div>
      )}
      {view.s === 'error' && (
        <div className="pk-prod-empty" role="alert"><span>{view.msg}</span><Button size="small" onClick={() => setTick((t) => t + 1)}>Thử lại</Button></div>
      )}
      {view.s === 'ok' && view.rows.length === 0 && (
        <div className="pk-prod-empty"><Package size={48} weight="duotone" color="#b9c0cb" aria-hidden /><span>{q ? `Không có sản phẩm nào khớp "${q}"` : 'Gian chưa có sản phẩm đang bán'}</span></div>
      )}
      {view.s === 'ok' && view.rows.length > 0 && (
        <ul className="pk-prod-list">
          {view.rows.map((p) => {
            const price = priceText(p.price_min, p.price_max, p.currency);
            const stock = stockText(p.stock);
            return (
              <li key={p.id} className="pk-prod-row">
                <Thumb src={p.image} />
                <div className="pk-prod-main">
                  <div className="pk-card-title" title={p.title}>{p.title}</div>
                  <div className="pk-prod-meta">
                    {price && <span className="pk-card-price">{price}</span>}
                    {stock && <span className={p.stock === 0 ? 'pk-prod-out' : 'pk-dim'}>{stock}</span>}
                  </div>
                  <div className="pk-prod-acts">
                    <Button
                      size="small" type="primary" icon={<PaperPlaneRight size={14} />} loading={sending === p.id}
                      disabled={cardOff || !CARD_PRODUCT_ID_RE.test(p.id) || (sending !== null && sending !== p.id)}
                      title={cardOff ? PRODUCT_CARD_UNSUPPORTED : 'Gửi ngay thẻ sản phẩm (ảnh, tên, giá) cho khách'} onClick={() => void sendCard(p)}
                    >Gửi thẻ</Button>
                    <Button size="small" icon={<LinkSimple size={14} />} disabled={!p.url} title={p.url ? 'Chèn tên và link vào ô trả lời, chưa gửi' : 'Sàn chưa trả link sản phẩm này'} onClick={() => insert(p)}>Chèn link</Button>
                    {p.url && (
                      <Button size="small" href={p.url} target="_blank" rel="noopener noreferrer" icon={<ArrowSquareOut size={14} />} iconPosition="end" title="Mở trang sản phẩm trên sàn (tab mới)">Mở</Button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
          {view.next && (
            <li className="pk-prod-more">
              <Button size="small" type="link" loading={view.more === 'loading'} onClick={loadMore}>{view.more === 'error' ? 'Lỗi tải, bấm để thử lại' : 'Tải thêm'}</Button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
