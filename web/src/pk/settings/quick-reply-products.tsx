// Sản phẩm gắn vào mẫu trả lời nhanh: hộp tìm sản phẩm của cửa hàng nối với gian đang mở Cài đặt, và dòng sản phẩm đã gắn (đổi thứ tự, gỡ).
// Chỉ lưu mã và tên; giá hiện ở đây để chọn cho đúng, không lưu vào mẫu (giá lấy lúc gửi).
import { Button, Input, Modal, Tooltip } from 'antd';
import { ArrowDown, ArrowUp, MagnifyingGlass, Package, X } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { fmtSapo } from '../conversation/money';
import { pageApi } from './settings-context';
import { reorder } from './reorder';

export interface QuickReplyProduct {
  variant_id: string;
  title: string;
  /** Cửa hàng của gian lúc gắn */
  store: string;
}

/** Số sản phẩm tối đa gắn vào một mẫu (khớp MAX_QUICK_REPLY_PRODUCTS ở máy chủ) */
export const MAX_QUICK_REPLY_PRODUCTS = 3;

interface Found { variant_id: string; title: string; sku: string | null; price_vnd: number }
interface Search { store: string | null; reason: string | null; stock_ready: boolean; products: Found[] }

/** Cửa hàng và lý do (nếu có) của gian đang mở Cài đặt: quyết định nút "Sản phẩm" bật hay mờ */
export interface StoreInfo { store: string | null; reason: string | null }
export const storeInfoPath = (pageId: number): string => pageApi(pageId, '/quick-reply-products');

/** Lý do nút "Sản phẩm" mờ; null khi bấm được */
export function productButtonBlock(info: StoreInfo | null, picked: QuickReplyProduct[]): string | null {
  if (!info) return 'Đang kiểm tra cửa hàng của gian';
  if (!info.store) return info.reason ?? 'Gian này chưa nối cửa hàng';
  if (picked.some((p) => p.store !== info.store)) return 'Mẫu đang gắn sản phẩm của cửa hàng khác. Gỡ các sản phẩm đó, hoặc mở Cài đặt từ gian của cửa hàng đó để sửa';
  if (picked.length >= MAX_QUICK_REPLY_PRODUCTS) return `Mỗi mẫu gắn tối đa ${MAX_QUICK_REPLY_PRODUCTS} sản phẩm`;
  return null;
}

export function ProductButton({ block, onClick }: { block: string | null; onClick: () => void }) {
  return (
    <Tooltip title={block ?? 'Gắn sản phẩm vào mẫu'}>
      <button type="button" aria-label="Gắn sản phẩm vào mẫu" disabled={block !== null} onClick={onClick}><Package size={24} /></button>
    </Tooltip>
  );
}

export function ProductPicker({ pageId, store, picked, onAdd, onClose }: { pageId: number; store: string; picked: QuickReplyProduct[]; onAdd: (p: QuickReplyProduct) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<Search | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const run = (again: boolean): void => {
      setLoading(true);
      api<Search>(`${storeInfoPath(pageId)}?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          if (!live) return;
          setRes(r);
          setError(null);
          // Tồn kho đang tải lần đầu thì danh sách mặc định trống: hỏi lại một lần
          if (!r.stock_ready && !again) retry = setTimeout(() => run(true), 1500);
        })
        .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'Không tìm được sản phẩm'); })
        .finally(() => { if (live) setLoading(false); });
    };
    const t = setTimeout(() => run(false), q ? 250 : 0);
    return () => { live = false; clearTimeout(t); clearTimeout(retry); };
  }, [pageId, q]);
  const full = picked.length >= MAX_QUICK_REPLY_PRODUCTS;
  const rows = res?.products ?? [];
  return (
    <Modal open centered destroyOnClose width={640} title="Gắn sản phẩm vào mẫu" onCancel={onClose} footer={<Button type="primary" onClick={onClose}>Xong</Button>}>
      <Input prefix={<MagnifyingGlass size={16} />} allowClear autoFocus placeholder="Tìm theo tên hoặc SKU" aria-label="Tìm sản phẩm" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="pk-set-qr-hint" aria-live="polite">
        {error ? error : loading ? 'Đang tìm…' : rows.length === 0 ? (q.trim() ? 'Không thấy sản phẩm' : 'Gõ tên hoặc SKU để tìm') : `Đã gắn ${picked.length}/${MAX_QUICK_REPLY_PRODUCTS}. Giá không lưu vào mẫu, lấy lúc gửi.`}
      </div>
      <div className="pk-set-qr-prodlist">
        {rows.map((p) => {
          const on = picked.some((x) => x.variant_id === p.variant_id);
          return (
            <div key={p.variant_id} className="pk-set-qr-prodrow">
              {/* Tên đầy đủ, xuống dòng khi dài: các biến thể chỉ khác nhau ở phần cuối tên (vị, cỡ) nên không được cắt */}
              <span className="nm">{p.title}</span>
              <span className="sz">{p.sku ?? ''}</span>
              <span className="sz">{fmtSapo(p.price_vnd)}</span>
              <Button size="small" disabled={on || full} onClick={() => onAdd({ variant_id: p.variant_id, title: p.title, store })}>{on ? 'Đã gắn' : 'Gắn'}</Button>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

/** Dòng sản phẩm đã gắn: thứ tự là thứ tự gửi */
export function PickedProducts({ items, onChange }: { items: QuickReplyProduct[]; onChange: (next: QuickReplyProduct[]) => void }) {
  if (items.length === 0) return null;
  return (
    <div className="pk-set-qr-files" aria-label="Sản phẩm gửi kèm mẫu">
      <span className="pk-set-qr-label">Sản phẩm gửi kèm ({items.length}/{MAX_QUICK_REPLY_PRODUCTS})</span>
      {items.map((p, i) => (
        <span key={p.variant_id} className="pk-set-qr-file">
          <Package size={16} />
          <span className="pk-clip" title={p.title}>{i + 1}. {p.title}</span>
          <button type="button" aria-label={`Đưa ${p.title} lên trước`} disabled={i === 0} onClick={() => onChange(reorder(items, i, i - 1))}><ArrowUp size={14} /></button>
          <button type="button" aria-label={`Đưa ${p.title} xuống sau`} disabled={i === items.length - 1} onClick={() => onChange(reorder(items, i, i + 1))}><ArrowDown size={14} /></button>
          <button type="button" aria-label={`Gỡ ${p.title}`} onClick={() => onChange(items.filter((x) => x.variant_id !== p.variant_id))}><X size={14} /></button>
        </span>
      ))}
      <div className="pk-set-qr-hint">Chọn mẫu ở khung chat thì sau tin chữ, khách nhận thẻ các sản phẩm này (kênh không có thẻ nhận tên, giá, link bằng chữ). Sản phẩm không còn bán lúc gửi thì bị bỏ qua.</div>
    </div>
  );
}
