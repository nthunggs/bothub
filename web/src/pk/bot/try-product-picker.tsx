// Chọn một sản phẩm của gian sàn (Shopee, TikTok Shop) để thử "khách gửi thẻ sản phẩm". Danh sách lấy từ app sàn như hộp "Chọn sản phẩm gửi cho khách".
import { Input, Modal } from 'antd';
import { useEffect, useState } from 'react';
import { api, errMsg } from '../../api';
import { fmtVnd } from '../../lib';

interface PickerProduct {
  id: string;
  title: string;
  price_min: number | null;
  price_max: number | null;
  stock: number | null;
}
interface ProductsResponse {
  supported: boolean;
  products: PickerProduct[];
  next_cursor: string | null;
}

const price = (p: PickerProduct): string => {
  if (p.price_min === null) return '';
  return p.price_max !== null && p.price_max !== p.price_min ? `${fmtVnd(p.price_min)} – ${fmtVnd(p.price_max)}` : fmtVnd(p.price_min);
};

export function TryProductPicker({ pageId, pageName, onPick, onClose }: { pageId: number; pageName?: string; onPick: (p: { product_id: string; title: string }) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [items, setItems] = useState<PickerProduct[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 350);
    return () => clearTimeout(t);
  }, [q]);

  const load = async (after: string | null, replace: boolean, search: string, alive: () => boolean): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page_id: String(pageId), ...(search ? { q: search } : {}), ...(after ? { cursor: after } : {}) });
      const r = await api<ProductsResponse>(`/try/products?${params.toString()}`);
      if (!alive()) return;
      setUnsupported(!r.supported);
      setItems((old) => (replace ? r.products : [...old, ...r.products]));
      setCursor(r.next_cursor);
    } catch (e) {
      if (alive()) setError(errMsg(e));
    } finally {
      if (alive()) setLoading(false);
    }
  };

  useEffect(() => {
    let on = true;
    void load(null, true, debounced, () => on);
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced, pageId]);

  return (
    <Modal open centered className="pk-bot-modal" title={`Chọn sản phẩm khách gửi${pageName ? ` · ${pageName}` : ''}`} footer={null} onCancel={onClose} destroyOnClose>
      <Input.Search value={q} allowClear placeholder="Tìm theo tên sản phẩm" aria-label="Tìm sản phẩm" onChange={(e) => setQ(e.target.value)} maxLength={80} />
      <div className="pk-try-picker" role="list">
        {items.map((p) => (
          <button key={p.id} type="button" role="listitem" className="pk-try-picker-item" onClick={() => onPick({ product_id: p.id, title: p.title })}>
            <span className="pk-try-picker-title">{p.title}</span>
            <span className="pk-try-picker-meta">{[price(p), p.stock === null ? '' : p.stock > 0 ? `còn ${p.stock}` : 'hết hàng'].filter(Boolean).join(' · ')}</span>
          </button>
        ))}
        {!loading && !error && items.length === 0 && <p className="pk-try-empty-note">{unsupported ? 'App sàn chưa trả danh sách sản phẩm.' : 'Không thấy sản phẩm nào.'}</p>}
        {error && <p className="pk-try-error">{error}</p>}
        {loading && <p className="pk-try-empty-note">Đang tải…</p>}
        {!loading && cursor && (
          <button type="button" className="pk-try-quick-item" onClick={() => void load(cursor, false, debounced, () => true)}>
            Xem thêm
          </button>
        )}
      </div>
    </Modal>
  );
}
