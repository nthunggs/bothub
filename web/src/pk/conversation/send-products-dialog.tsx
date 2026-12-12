// Hộp "Chọn sản phẩm gửi cho khách" (nút "Gửi sản phẩm" hoặc Alt+S ở ô soạn tin): tìm sản phẩm Sapo, tích một hay nhiều món (tối đa 10), bấm "Chèn sản phẩm"
// thì gửi NGAY thẻ sản phẩm vào chat (Messenger, Instagram: thẻ có ảnh, tên, giá; kênh khác: tin chữ kèm link), không qua ô soạn tin.
// Lựa chọn giữ nguyên khi đổi từ khoá hay đổi kho. Sản phẩm chưa đăng web vẫn hiện (kèm tồn) nhưng không có link nên không tích được. Lỗi hiện ngay trong hộp, hộp không đóng.
// Kết quả gộp theo sản phẩm (product-groups): bấm dòng sản phẩm để mở biến thể. Ô chọn kho (khi được xem từ hai kho) chỉ đổi kho XEM tồn.
// Máy chủ tìm trong bộ nhớ (không gọi Sapo mỗi lần gõ); ở đây chờ gõ xong 200ms, bỏ yêu cầu cũ, giữ kết quả cũ trên màn trong lúc chờ.
import { App, Button, Checkbox, Input, Modal, Select, type InputRef } from 'antd';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, errMsg } from '../../api';
import { fmtSapo } from './money';
import { Thumb } from './order-thumb';
import { autoOpenKeys, flattenGroups, GroupHead, groupProducts, StockLine, type GroupableProduct } from './product-groups';

interface Product extends GroupableProduct {
  /** Link sản phẩm trên web; null = chưa đăng web hoặc cửa hàng chưa có tên miền */
  url: string | null;
}
interface Res { products: Product[]; stock_ready: boolean; location_id: string | null; locations: { id: string; name: string }[] }

async function load(convId: number, q: string, locationId: string | null, signal: AbortSignal): Promise<Res> {
  const loc = locationId ? `&location_id=${encodeURIComponent(locationId)}` : '';
  const res = await fetch(`/api/pk/conversation/conversations/${convId}/products?q=${encodeURIComponent(q)}${loc}`, { headers: { 'X-Requested-With': 'fetch' }, credentials: 'same-origin', signal });
  const data = (await res.json().catch(() => ({}))) as Partial<Res> & { error?: string };
  if (!res.ok) throw new Error(data.error ?? 'Không tìm được sản phẩm, thử lại');
  return { products: data.products ?? [], stock_ready: data.stock_ready !== false, location_id: data.location_id ?? null, locations: data.locations ?? [] };
}

/** Một lần gửi tối đa chừng này sản phẩm (giới hạn mẫu generic của Messenger) */
export const MAX_SEND_PRODUCTS = 10;

export function SendProductsDialog({ convId, open, onClose, onSent }: { convId: number; open: boolean; onClose: () => void; onSent: () => void }) {
  const { message } = App.useApp();
  const [q, setQ] = useState('');
  const [res, setRes] = useState<Res>({ products: [], stock_ready: true, location_id: null, locations: [] });
  // Kho xem tồn nhân viên chọn; null = kho mặc định máy chủ chọn
  const [loc, setLoc] = useState<string | null>(null);
  // Sản phẩm đang mở (theo product_id); đặt lại theo quy tắc tự mở mỗi khi đổi từ khoá
  const [openKeys, setOpenKeys] = useState<Set<string>>(new Set());
  const openFor = useRef('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Món đã tích (theo mã biến thể) kèm link; giữ khi đổi từ khoá
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // Khoá chống gửi trùng: một khoá cho mỗi lần mở hộp; máy chủ trả lỗi thì lần bấm sau dùng khoá mới (khoá cũ đã ghi dòng tin lỗi)
  const sendKey = useRef('');
  const input = useRef<InputRef>(null);

  useEffect(() => {
    if (!open) return;
    setPicked(new Map());
    setQ('');
    setLoc(null);
    openFor.current = '\u0000';
    setSending(false);
    setSendError(null);
    sendKey.current = crypto.randomUUID();
  }, [open, convId]);

  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const run = (attempt: number): void => {
      setLoading(true);
      const term = q.trim();
      load(convId, term, loc, ctl.signal)
        .then((r) => {
          setRes(r);
          // Từ khoá mới: mở theo quy tắc; lượt hỏi lại (bổ sung số tồn) hay đổi kho giữ nguyên nhóm đang mở
          if (openFor.current !== term) {
            openFor.current = term;
            setOpenKeys(autoOpenKeys(groupProducts(r.products)));
          }
          setError(null);
          // Tồn của kho đang tải lần đầu (vd vừa đổi sang kho chưa xem): ~1,5 giây hỏi lại một lần, tối đa chừng 30 giây
          if (!r.stock_ready && attempt < 20) retry = setTimeout(() => run(attempt + 1), 1500);
        })
        .catch((e: unknown) => { if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : 'Không tìm được sản phẩm'); })
        .finally(() => { if (!ctl.signal.aborted) setLoading(false); });
    };
    const t = setTimeout(() => run(0), q ? 200 : 0);
    return () => { clearTimeout(t); clearTimeout(retry); ctl.abort(); };
  }, [open, q, loc, convId]);

  const toggle = (p: Product): void => {
    if (!p.url) return;
    if (!picked.has(p.id) && picked.size >= MAX_SEND_PRODUCTS) {
      void message.warning(`Một lần gửi tối đa ${MAX_SEND_PRODUCTS} sản phẩm`);
      return;
    }
    setPicked((cur) => {
      const next = new Map(cur);
      if (next.has(p.id)) next.delete(p.id);
      else next.set(p.id, p.url!);
      return next;
    });
  };
  /** Gửi thẻ sản phẩm ngay; máy chủ tự tra tên, giá, ảnh, link theo mã biến thể (không tin dữ liệu của trình duyệt) */
  const send = async (): Promise<void> => {
    if (sending || picked.size === 0) return;
    setSending(true);
    setSendError(null);
    try {
      await api(`/pk/conversation/conversations/${convId}/products/send`, { method: 'POST', body: { variant_ids: [...picked.keys()], idempotency_key: sendKey.current } });
      void message.success(`Đã gửi ${picked.size} sản phẩm cho khách`);
      onSent();
    } catch (e) {
      setSendError(errMsg(e));
      // Máy chủ đã trả lời (lỗi chắc chắn): khoá cũ đã dùng, lần sau dùng khoá mới; mất mạng giữa chừng thì giữ khoá để không gửi trùng
      if (e instanceof ApiError) sendKey.current = crypto.randomUUID();
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal
      open={open} title="Chọn sản phẩm gửi cho khách" width={720} onCancel={onClose} afterOpenChange={(o) => o && input.current?.focus()} destroyOnClose
      footer={(
        <>
          <Button onClick={onClose} disabled={sending}>Hủy</Button>
          <Button type="primary" loading={sending} disabled={picked.size === 0} onClick={() => void send()}>Chèn sản phẩm{picked.size ? ` (${picked.size})` : ''}</Button>
        </>
      )}
    >
      <div className="pk-sp-top">
        <Input ref={input} prefix={<MagnifyingGlass size={16} />} allowClear placeholder="Tìm kiếm sản phẩm" aria-label="Tìm kiếm sản phẩm" value={q} onChange={(e) => setQ(e.target.value)} />
        {res.locations.length > 1 && (
          <Select
            className="pk-sp-loc" aria-label="Kho xem tồn" title="Kho để xem số tồn (không đổi kho xuất đơn)" value={res.location_id ?? undefined} popupMatchSelectWidth={false}
            options={res.locations.map((l) => ({ value: l.id, label: l.name }))} onChange={(v: string) => setLoc(v)}
          />
        )}
      </div>
      {sendError && <div className="pk-sp-sendError" role="alert">{sendError}</div>}
      <div className="pk-sp-status" aria-live="polite">{error ? <span className="pk-ob-out">{error}</span> : loading ? 'Đang tìm…' : res.products.length === 0 ? (q.trim() ? 'Không thấy sản phẩm' : res.stock_ready ? 'Gõ tên hoặc SKU để tìm' : 'Đang tải tồn kho…') : ''}</div>
      <div className="pk-sp-list" role="listbox" aria-multiselectable>
        {flattenGroups(groupProducts(res.products), openKeys).map((row) => {
          if (row.kind === 'group') {
            const g = row.group;
            const isOpen = openKeys.has(g.key);
            const toggleGroup = (): void => setOpenKeys((cur) => { const next = new Set(cur); if (next.has(g.key)) next.delete(g.key); else next.add(g.key); return next; });
            return (
              <div
                key={`g:${g.key}`} role="button" tabIndex={0} aria-expanded={isOpen} className="pk-sp-row pk-pg-head" onClick={toggleGroup}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleGroup(); } }}
              >
                <GroupHead group={g} open={isOpen} picked={g.variants.filter((p) => picked.has(p.id)).length} />
              </div>
            );
          }
          const p = row.product;
          const out = p.stock_at_location !== null && p.stock_at_location <= 0;
          return (
            <label
              key={p.id} className={`pk-sp-row${p.url ? '' : ' off'}${row.child ? ' pk-pg-child' : ''}${p.hit ? ' pk-pg-hit' : ''}${out ? ' pk-pg-out' : ''}`}
              title={p.url ? undefined : 'Sản phẩm chưa đăng web nên chưa có link để gửi thẻ'}
            >
              <Checkbox checked={picked.has(p.id)} disabled={!p.url} onChange={() => toggle(p)} aria-label={`Chọn ${p.title}`} />
              {!row.child && <Thumb src={p.image_url} />}
              <span className="pk-sp-main">
                <span className="pk-clip pk-sp-name" title={p.title}>{row.child ? (p.variant ?? p.title) : p.title}</span>
                <span className="pk-clip pk-ob-name">SKU: {p.sku ?? '—'}{!row.child && p.variant ? ` | ${p.variant}` : ''}</span>
                {!p.url && <span className="pk-dim pk-sp-noweb">Chưa đăng web, không gửi được thẻ</span>}
              </span>
              <span className="pk-sp-side">
                <strong>{fmtSapo(p.price_vnd)}</strong>
                <StockLine stock={p.stock_at_location} />
              </span>
            </label>
          );
        })}
      </div>
    </Modal>
  );
}
