// Thử "khách Messenger/Instagram chỉ gửi thẻ sản phẩm": chọn một sản phẩm của bot (nguồn giá) hoặc nhập tay tên sản phẩm rồi gửi như thẻ, không kèm chữ.
// Chỉ chạy thử: không gửi gì cho khách.
import { Button, Input, Modal } from 'antd';
import { useEffect, useState } from 'react';
import { api, errMsg } from '../../api';
import { fmtVnd } from '../../lib';

export interface SharedCardPick {
  title: string;
  price?: string;
  retailer_id?: string;
}
interface Product {
  sku: string | null;
  name: string;
  price_vnd: number;
  stock: number | null;
}
interface ProductsResponse {
  supported: boolean;
  products: Product[];
}

const SKU_RE = /^[\w.:\-/]{1,100}$/;

export function TrySharedCardPicker({ botId, onPick, onClose }: { botId: number; onPick: (p: SharedCardPick) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [items, setItems] = useState<Product[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 350);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let on = true;
    if (debounced.length < 2) {
      setItems([]);
      return undefined;
    }
    setLoading(true);
    setError(null);
    api<ProductsResponse>(`/try/shared-products?${new URLSearchParams({ bot_id: String(botId), q: debounced }).toString()}`)
      .then((r) => {
        if (!on) return;
        setUnsupported(!r.supported);
        setItems(r.products);
      })
      .catch((e: unknown) => on && setError(errMsg(e)))
      .finally(() => on && setLoading(false));
    return () => {
      on = false;
    };
  }, [debounced, botId]);

  const skuOk = sku.trim() === '' || SKU_RE.test(sku.trim());
  return (
    <Modal open centered className="pk-bot-modal" title="Chọn sản phẩm khách gửi như thẻ" footer={null} onCancel={onClose} destroyOnClose>
      <Input.Search value={q} allowClear placeholder="Tìm sản phẩm của bot theo tên (từ 2 chữ)" aria-label="Tìm sản phẩm" onChange={(e) => setQ(e.target.value)} maxLength={80} />
      <div className="pk-try-picker" role="list">
        {items.map((p, i) => (
          <button key={`${p.sku ?? ''}-${i}`} type="button" role="listitem" className="pk-try-picker-item" onClick={() => onPick({ title: p.name, price: fmtVnd(p.price_vnd), ...(p.sku ? { retailer_id: p.sku } : {}) })}>
            <span className="pk-try-picker-title">{p.name}</span>
            <span className="pk-try-picker-meta">{[p.sku, fmtVnd(p.price_vnd), p.stock === null ? '' : p.stock > 0 ? `còn ${p.stock}` : 'hết hàng'].filter(Boolean).join(' · ')}</span>
          </button>
        ))}
        {!loading && !error && debounced.length >= 2 && items.length === 0 && <p className="pk-try-empty-note">{unsupported ? 'Bot chưa nối nguồn giá, nhập tay bên dưới.' : 'Không thấy sản phẩm nào.'}</p>}
        {error && <p className="pk-try-error">{error}</p>}
        {loading && <p className="pk-try-empty-note">Đang tìm…</p>}
      </div>
      <p className="pk-try-empty-note">Hoặc nhập tay như tên thẻ khách gửi:</p>
      <Input value={name} maxLength={200} placeholder="Tên sản phẩm trên thẻ" aria-label="Tên sản phẩm trên thẻ" onChange={(e) => setName(e.target.value)} />
      <Input value={sku} maxLength={100} placeholder="Mã của gian (SKU), có thể để trống" aria-label="Mã của gian" status={skuOk ? undefined : 'error'} style={{ marginTop: 8 }} onChange={(e) => setSku(e.target.value)} />
      <Button type="primary" style={{ marginTop: 8 }} disabled={!name.trim() || !skuOk} onClick={() => onPick({ title: name.trim(), ...(sku.trim() ? { retailer_id: sku.trim() } : {}) })}>
        Gửi thẻ này
      </Button>
    </Modal>
  );
}
