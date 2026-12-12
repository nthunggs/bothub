// Ô "Tìm kiếm sản phẩm" của màn tạo đơn kiểu Sapo Social: bấm vào ô là hiện ngay danh sách mặc định (hàng còn ở kho đang chọn), gõ thì lọc.
// Mỗi dòng có ảnh, tên (xanh), SKU | phân loại, giá và "Có thể bán" của kho đang chọn. Bấm một dòng là thêm vào đơn rồi danh sách đóng lại và ô tìm được xoá (để thấy dòng vừa thêm), con trỏ vẫn ở ô để gõ món tiếp;
// Escape hoặc bấm ra ngoài thì đóng; phím mũi tên và Enter chọn được. Máy chủ tìm trong bộ nhớ nên không tốn lệnh Sapo mỗi lần gõ:
// chờ gõ xong 150ms, bỏ yêu cầu cũ khi có yêu cầu mới, giữ kết quả cũ trên màn trong lúc chờ, nhớ kết quả 60 giây theo kho và từ khoá.
// Bên ngoài gọi open() (nút "Thêm sản phẩm" ở màn trống) để đưa con trỏ vào ô và mở danh sách.
// Kết quả gộp theo sản phẩm (product-groups): dòng sản phẩm nhiều biến thể bấm (hoặc Enter) để mở/đóng, bấm biến thể là thêm vào đơn.
// Kho xem tồn ở đây chính là kho tạo đơn đang chọn ở màn đơn (đổi kho ở ô "Kho" của đơn).
import { Input, type InputRef } from 'antd';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { fmtSapo } from './money';
import { Thumb } from './order-thumb';
import { autoOpenKeys, flattenGroups, GroupHead, groupProducts, StockLine, type GroupableProduct } from './product-groups';

export type FoundProduct = GroupableProduct;
interface Result { products: FoundProduct[]; stock_ready: boolean }
export interface ProductSearchHandle { open: () => void }

const DEBOUNCE_MS = 150;
const RETRY_MS = 1500;
/** Tồn của một kho tải lần đầu mất khoảng 18 trang Sapo (sau mỗi lần máy chủ khởi động lại): hỏi lại tới khi có, tối đa chừng 30 giây */
const MAX_STOCK_RETRIES = 20;
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; res: Result }>();

async function fetchProducts(convId: number, locationId: string, q: string, signal: AbortSignal): Promise<Result> {
  const url = `/api/pk/conversation/conversations/${convId}/order/products?q=${encodeURIComponent(q)}&location_id=${encodeURIComponent(locationId)}`;
  const res = await fetch(url, { headers: { 'X-Requested-With': 'fetch' }, credentials: 'same-origin', signal });
  const data = (await res.json().catch(() => ({}))) as Partial<Result> & { error?: string };
  if (!res.ok) throw new Error(data.error ?? 'Không tìm được sản phẩm, thử lại');
  return { products: data.products ?? [], stock_ready: data.stock_ready === true };
}

export const OrderProductSearch = forwardRef<ProductSearchHandle, { convId: number; locationId: string; disabled?: boolean; onPick: (p: FoundProduct) => void }>(
  function OrderProductSearch({ convId, locationId, disabled, onPick }, ref) {
    const [q, setQ] = useState('');
    const [open, setOpen] = useState(false);
    const [res, setRes] = useState<Result>({ products: [], stock_ready: true });
    const [error, setError] = useState<string | null>(null);
    // Từ khoá (kèm kho) của kết quả đang hiện: khác với ô đang gõ nghĩa là còn đang tìm, chưa được báo "không thấy"
    const [shownKey, setShownKey] = useState<string | null>(null);
    const [active, setActive] = useState(0);
    // Sản phẩm đang mở; đặt lại theo quy tắc tự mở mỗi khi kết quả của từ khoá mới về
    const [openKeys, setOpenKeys] = useState<Set<string>>(new Set());
    const box = useRef<HTMLDivElement>(null);
    const input = useRef<InputRef>(null);
    const rows = useRef<(HTMLDivElement | null)[]>([]);
    useImperativeHandle(ref, () => ({ open: () => { setOpen(true); input.current?.focus(); } }), []);

    // Hỏi máy chủ sau khi gõ xong; kho chưa có tồn (stock_ready=false) thì cứ ~1,5 giây hỏi lại tới khi có, để danh sách không bị thiếu số tồn
    useEffect(() => {
      if (!open || !locationId) return;
      const term = q.trim();
      const key = `${convId}|${locationId}|${term.toLowerCase()}`;
      const ctl = new AbortController();
      let retry: ReturnType<typeof setTimeout> | undefined;
      const run = (attempt: number): void => {
        fetchProducts(convId, locationId, term, ctl.signal)
          .then((r) => {
            setRes(r);
            setShownKey(key);
            setError(null);
            // Lượt hỏi lại chỉ bổ sung số tồn: giữ dòng nhân viên đang chọn và nhóm đang mở
            if (attempt === 0) { setActive(0); setOpenKeys(autoOpenKeys(groupProducts(r.products))); }
            if (r.stock_ready) cache.set(key, { at: Date.now(), res: r });
            else if (attempt < MAX_STOCK_RETRIES) retry = setTimeout(() => run(attempt + 1), RETRY_MS);
          })
          .catch((e: unknown) => { if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : 'Không tìm được sản phẩm'); });
      };
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < CACHE_MS) {
        setRes(hit.res);
        setShownKey(key);
        setError(null);
        setActive(0);
        setOpenKeys(autoOpenKeys(groupProducts(hit.res.products)));
        return;
      }
      const t = setTimeout(() => run(0), DEBOUNCE_MS);
      return () => { clearTimeout(t); clearTimeout(retry); ctl.abort(); };
    }, [open, q, locationId, convId]);

    useEffect(() => {
      if (!open) return;
      const away = (e: MouseEvent): void => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
      document.addEventListener('mousedown', away);
      return () => document.removeEventListener('mousedown', away);
    }, [open]);

    // Thân effect phải có ngoặc nhọn: Chrome mới trả Promise từ scrollIntoView, React coi giá trị trả về là hàm dọn dẹp
    // và gọi nó ở lần đổi dòng kế tiếp, làm sập cả màn hình ("... is not a function").
    useEffect(() => {
      rows.current[active]?.scrollIntoView({ block: 'nearest' });
    }, [active]);

    const searching = shownKey !== `${convId}|${locationId}|${q.trim().toLowerCase()}`;
    const view = flattenGroups(groupProducts(res.products), openKeys);
    const pick = (p: FoundProduct): void => {
      onPick(p);
      setQ('');
      setOpen(false);
    };
    const toggleGroup = (key: string): void => setOpenKeys((cur) => { const next = new Set(cur); if (next.has(key)) next.delete(key); else next.add(key); return next; });
    const choose = (i: number): void => {
      const row = view[i];
      if (!row) return;
      if (row.kind === 'group') toggleGroup(row.group.key);
      else pick(row.product);
    };

    const onKey = (e: React.KeyboardEvent): void => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Escape') setOpen(false);
      else if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(view.length - 1, a + 1)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
      else if (e.key === 'Enter' && open && view[active]) { e.preventDefault(); choose(active); }
    };

    return (
      <div className="pk-ob-search" ref={box}>
        <Input
          ref={input} prefix={<MagnifyingGlass size={16} />} placeholder="Tìm kiếm sản phẩm" aria-label="Tìm kiếm sản phẩm" value={q} disabled={disabled || !locationId} allowClear
          onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onKeyDown={onKey}
        />
        {open && (
          <div className="pk-ob-drop" role="listbox">
            {error && <div className="pk-ob-drop-note pk-ob-out">{error}</div>}
            {!error && res.products.length === 0 && <div className="pk-ob-drop-note">{searching ? 'Đang tìm…' : q.trim() ? 'Không thấy sản phẩm' : res.stock_ready ? 'Kho này chưa có hàng để chọn nhanh, gõ tên hoặc SKU' : 'Đang tải tồn kho…'}</div>}
            {!error && res.products.length > 0 && !res.stock_ready && <div className="pk-ob-drop-note">Đang tải tồn kho của kho này, số tồn hiện sau vài giây…</div>}
            {view.map((row, i) => {
              const common = {
                ref: (el: HTMLDivElement | null) => { rows.current[i] = el; },
                onMouseDown: (e: React.MouseEvent) => e.preventDefault(), onMouseEnter: () => setActive(i), onClick: () => choose(i),
              };
              if (row.kind === 'group') {
                const isOpen = openKeys.has(row.group.key);
                return (
                  <div key={`g:${row.group.key}`} {...common} role="option" aria-selected={i === active} aria-expanded={isOpen} className={`pk-ob-row pk-pg-head${i === active ? ' on' : ''}`}>
                    <GroupHead group={row.group} open={isOpen} small />
                  </div>
                );
              }
              const p = row.product;
              const out = p.stock_at_location !== null && p.stock_at_location <= 0;
              return (
                <div
                  key={p.id} {...common} role="option" aria-selected={i === active}
                  className={`pk-ob-row${i === active ? ' on' : ''}${row.child ? ' pk-pg-child' : ''}${p.hit ? ' pk-pg-hit' : ''}${out ? ' pk-pg-out' : ''}`}
                >
                  {!row.child && <Thumb src={p.image_url} small />}
                  <span className="pk-ob-row-main">
                    <span className="pk-clip pk-ob-name" title={p.title}>{row.child ? (p.variant ?? p.title) : p.title}</span>
                    <span className="pk-clip pk-ob-sku">SKU: {p.sku ?? '—'}{!row.child && p.variant ? ` | ${p.variant}` : ''}</span>
                  </span>
                  <span className="pk-ob-row-side">
                    <strong>{fmtSapo(p.price_vnd)}</strong>
                    <StockLine stock={p.stock_at_location} />
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  },
);
