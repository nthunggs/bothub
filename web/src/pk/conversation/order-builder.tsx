// Màn tạo đơn kiểu Sapo Social, mở trong màn hội thoại (danh sách hội thoại thu lại, chat thu hẹp, màn này ở giữa và cột thông tin khách bên phải).
// Sửa đúng đơn nháp của hội thoại qua các lệnh sẵn có (PUT, approve, cancel, sapo-checked); "Tạo đơn" lưu thay đổi rồi chạy luồng duyệt có sẵn:
// máy chủ đọc lại giá, tồn của kho, khác bản nháp thì hiện bảng khác biệt để xác nhận lại; bản đang xem cũ thì 409 tải lại; đơn không rõ kết quả
// thì báo kiểm Sapo. Đơn giá chỉ xem: giá luôn lấy từ Sapo. Phím F1 bấm "Tạo đơn".
import { Alert, App, Button, Checkbox, ConfigProvider, Input, Modal, Popconfirm, Select, Tag, Tooltip } from 'antd';
import { ArrowLeft, ChatCircleText, ChatsCircle, MapPin, PencilSimple, Phone, ShoppingCart, ShoppingCartSimple } from '@phosphor-icons/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, errMsg, useApi } from '../../api';
import { PlatformLogo } from '../../pages/inbox/platform';
import { CustomerAvatar } from './customer-avatar';
import { fmtSapo } from './money';
import { OrderBuilderLines, type BuilderLine } from './order-builder-lines';
import { OrderProductSearch, type FoundProduct, type ProductSearchHandle } from './order-product-search';
import { OrderSummary } from './order-summary';
import { channelLabel, DENY_TEXT, diffText, type Draft, type DiffItem, type OrderRes } from './order-types';
import type { ConvDetailRow } from './types';
import { fmtDateTime, fmtDayMonth, fmtHm } from './utils';
import { SapoOrderLink } from './sapo-order-link';
import { useSapoCustomer } from './use-sapo-customer';
import { AddressField } from './address-field';
import { vnPhone } from './phone';
import { ColResizer, useColWidths } from './col-resizer';
import { useUser } from '../../auth';

const MAX_LINES = 20;
const NOTE_MAX = 255;
/** Nhớ lựa chọn "Gửi thẻ đơn hàng cho khách" theo người dùng trên máy này (mặc định bật); trình duyệt chặn lưu trữ thì vẫn dùng được */
const CARD_KEY = 'botcs_send_order_card';
const readSendCard = (): boolean => {
  try {
    return localStorage.getItem(CARD_KEY) !== '0';
  } catch {
    return true;
  }
};

/** Màu xanh của Sapo Social, chỉ dùng trong màn tạo đơn */
const SAPO_BLUE = '#0088ff';

interface Form { name: string; phone: string; address: string; note: string; location: string; discount: number; shipping: number; lines: { variant_id: string; qty: number; discount_vnd: number; discount_reason: string }[] }

/** Dữ liệu trên máy chủ về dạng ô nhập; prefill: ô còn trống thì lấy thông tin liên hệ đã lưu ở hội thoại */
function formOf(d: Draft, defaultLocation: string | null, conv: ConvDetailRow | null, prefill: boolean): Form {
  return {
    name: d.customer_name ?? (prefill ? conv?.customer_name ?? '' : ''),
    phone: d.customer_phone ?? (prefill ? conv?.customer_phone ?? '' : ''),
    address: d.address ?? (prefill ? conv?.customer_address ?? '' : ''),
    note: d.note ?? '', location: d.location_id ?? defaultLocation ?? '', discount: d.discount_vnd, shipping: d.shipping_fee_vnd,
    lines: d.lines.map((l) => ({ variant_id: l.variant_id, qty: l.qty, discount_vnd: l.discount_vnd ?? 0, discount_reason: l.discount_reason ?? '' })),
  };
}

export function OrderBuilder({ conv, onClose, onChanged }: { conv: ConvDetailRow; onClose: () => void; onChanged: () => void }) {
  // Độ rộng cột thông tin đơn hàng do từng người tự kéo (nhớ trong trình duyệt)
  const cols = useColWidths(useUser().id);
  const { message, modal } = App.useApp();
  const convId = conv.id;
  const base = `/pk/conversation/conversations/${convId}/order`;
  const { data, error, reload } = useApi<OrderRes>(`${base}?warm=1`);
  const draft = data?.draft ?? null;
  const defaultLocation = data?.default_location_id ?? null;
  const [form, setForm] = useState<Form | null>(null);
  // Tên, SKU, ảnh của sản phẩm đã chọn (máy chủ chỉ lưu mã, tên, giá, SKU của dòng)
  const [extra, setExtra] = useState<Record<string, { variant: string | null; image_url: string | null; title: string; sku: string | null; price_vnd: number }>>({});
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState<{ diff: DiffItem[]; draft: Draft } | null>(null);
  const [sendCard, setSendCard] = useState(readSendCard);
  const searchRef = useRef<ProductSearchHandle>(null);
  // Thẻ khách: xem gọn hoặc sửa tại chỗ; chưa có số điện thoại (bắt buộc) thì mở sẵn ở dạng sửa, con trỏ ở ô số
  const [editCustomer, setEditCustomer] = useState<boolean | null>(null);
  const oldCustomer = useSapoCustomer(convId, form?.phone ?? '', !!data?.can_create && draft?.status === 'draft');
  // Số điện thoại, địa chỉ điền sẵn từ Sapo: ghi chú nhỏ "Lấy từ Sapo", sửa được như thường, ô nhân viên đã gõ thì không ghi đè.
  // Số điện thoại chỉ điền khi ô còn trống lúc mở màn. Địa chỉ điền cả khi số đã có sẵn (số nhận ra từ tin khách, hoặc nhân viên gõ):
  // khách cũ đã có địa chỉ trên Sapo thì không phải hỏi lại khách.
  const [fromSapo, setFromSapo] = useState<{ phone: boolean; address: boolean }>({ phone: false, address: false });
  const autoFilled = useRef(false);
  /** Số điện thoại của khách mà địa chỉ đang điền sẵn thuộc về */
  const autoAddrPhone = useRef<string | null>(null);
  useEffect(() => {
    if (!oldCustomer || !form || autoFilled.current) return undefined;
    autoFilled.current = true;
    const fillPhone = oldCustomer.source !== 'input' && !form.phone.trim();
    const addr = !form.address.trim() ? oldCustomer.addresses[0] : undefined;
    if (!fillPhone && !addr) return undefined;
    if (addr) autoAddrPhone.current = oldCustomer.phone;
    setForm({ ...form, ...(fillPhone ? { phone: oldCustomer.phone } : {}), ...(addr ? { address: addr } : {}) });
    setFromSapo({ phone: fillPhone, address: !!addr });
    return undefined;
  }, [oldCustomer]); // eslint-disable-line react-hooks/exhaustive-deps
  // Nhân viên đổi sang số khác: địa chỉ đã điền sẵn là của khách trước, bỏ đi để không giao nhầm
  const phoneNow = form ? vnPhone(form.phone) : null;
  useEffect(() => {
    if (!form || !fromSapo.address || autoAddrPhone.current === null || phoneNow === autoAddrPhone.current) return undefined;
    autoAddrPhone.current = null;
    setForm({ ...form, address: '' });
    setFromSapo((f) => ({ ...f, address: false }));
    return undefined;
  }, [phoneNow]); // eslint-disable-line react-hooks/exhaustive-deps
  const snapshot = useRef<string>('');
  const forceReset = useRef(false);

  // Nạp lại ô nhập khi nội dung đơn trên máy chủ đổi. Người dùng đang sửa dở thì giữ nguyên (đơn đổi từ nơi khác sẽ báo 409 khi tạo),
  // trừ khi vừa lưu chính mình (giá dòng mới đã do Sapo trả).
  const stamp = draft ? `${draft.id}:${draft.status}:${draft.version}` : '';
  useEffect(() => {
    if (!draft) { setForm(null); snapshot.current = ''; return; }
    const raw = JSON.stringify(formOf(draft, defaultLocation, null, false));
    setForm((prev) => {
      const untouched = !prev || JSON.stringify(prev) === snapshot.current || forceReset.current;
      forceReset.current = false;
      snapshot.current = raw;
      return untouched ? formOf(draft, defaultLocation, conv, true) : prev;
    });
  }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (form && editCustomer === null) setEditCustomer(!form.phone.trim());
  }, [form, editCustomer]);

  const dirty = !!draft && !!form && JSON.stringify(form) !== JSON.stringify(formOf(draft, defaultLocation, null, false));
  const editable = !!data?.can_create && draft?.status === 'draft' && !draft.approving;
  const maxQty = data?.max_qty ?? 99;

  const builderLines: BuilderLine[] = !draft || !form ? [] : form.lines.map((fl) => {
    const server = draft.lines.find((l) => l.variant_id === fl.variant_id);
    const ex = extra[fl.variant_id];
    return {
      variant_id: fl.variant_id, qty: fl.qty, title: server?.title ?? ex?.title ?? `Sản phẩm ${fl.variant_id}`, sku: server?.sku ?? ex?.sku ?? null,
      price_vnd: server?.price_vnd ?? ex?.price_vnd ?? 0, variant: ex?.variant ?? null, image_url: ex?.image_url ?? null,
      discount_vnd: fl.discount_vnd, discount_reason: fl.discount_reason,
    };
  });
  const linesTotal = builderLines.reduce((a, l) => a + l.price_vnd * l.qty, 0);
  const lineDiscount = builderLines.reduce((a, l) => a + l.discount_vnd * l.qty, 0);

  const pick = (p: FoundProduct): void => {
    if (!form) return;
    setExtra((m) => ({ ...m, [p.id]: { variant: p.variant, image_url: p.image_url, title: p.title, sku: p.sku, price_vnd: p.price_vnd } }));
    const has = form.lines.find((l) => l.variant_id === p.id);
    if (has) setForm({ ...form, lines: form.lines.map((l) => (l.variant_id === p.id ? { ...l, qty: Math.min(maxQty, l.qty + 1) } : l)) });
    else if (form.lines.length >= MAX_LINES) void message.warning(`Một đơn tối đa ${MAX_LINES} sản phẩm`);
    else setForm({ ...form, lines: [...form.lines, { variant_id: p.id, qty: 1, discount_vnd: 0, discount_reason: '' }] });
  };

  /** Lưu thay đổi (PUT); trả đơn nháp mới. Chỉ gửi kho và giảm giá khi đổi (máy chủ kiểm quyền). */
  const save = async (): Promise<Draft> => {
    if (!draft || !form) throw new Error('Chưa có đơn nháp');
    const body = {
      customer_name: form.name, customer_phone: form.phone, address: form.address, note: form.note.trim() || null,
      lines: form.lines.map((l) => ({ ...l, discount_reason: l.discount_reason.trim() || null })),
      ...(form.location && form.location !== draft.location_id ? { location_id: form.location } : {}),
      ...(form.discount !== draft.discount_vnd ? { discount_vnd: form.discount } : {}),
      ...(form.shipping !== draft.shipping_fee_vnd ? { shipping_fee_vnd: form.shipping } : {}),
    };
    forceReset.current = true;
    const r = await api<{ draft: Draft }>(`${base}/${draft.id}`, { method: 'PUT', body });
    return r.draft;
  };

  const approve = async (d: Draft, allowLowStock: boolean): Promise<void> => {
    try {
      const r = await api<{ sapo_order_name: string }>(`${base}/${d.id}/approve`, {
        method: 'POST', body: { version: d.version, allow_low_stock: allowLowStock, send_card: sendCard, ...(form?.location ? { location_id: form.location } : {}) },
      });
      setChanged(null);
      void message.success(`Đã tạo đơn ${r.sapo_order_name} trên Sapo`);
    } catch (e) {
      if (e instanceof ApiError && e.extra.code === 'changed' && Array.isArray(e.extra.diff)) {
        setChanged({ diff: e.extra.diff as DiffItem[], draft: e.extra.draft as Draft });
        return;
      }
      if (e instanceof ApiError && e.extra.code === 'stale') {
        void message.warning('Đơn nháp vừa thay đổi ở nơi khác, đã tải lại. Xem lại rồi bấm Tạo đơn.');
        forceReset.current = true;
        return;
      }
      throw e;
    }
  };

  const run = async (fn: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      void message.error(errMsg(e));
    } finally {
      setBusy(false);
      reload();
      onChanged();
    }
  };

  const submit = useCallback((): Promise<void> => run(async () => {
    if (!draft || !editable || !form) return;
    // Báo thiếu ngay tại màn hình, bằng lời dễ hiểu, trước khi gọi máy chủ
    const miss = !form.lines.length ? 'Chưa có sản phẩm. Bấm ô tìm kiếm để thêm sản phẩm vào đơn.'
      : form.name.trim().length < 2 ? 'Chưa có tên khách hàng.'
      : !/^(?:\+?84|0)\d{9}$/.test(form.phone.replace(/[\s.-]/g, '')) ? 'Chưa có số điện thoại khách, hoặc số chưa đúng (10 số, ví dụ 0901234567). Sapo cần số điện thoại để lưu khách.'
      : form.address.trim().length > 0 && form.address.trim().length < 10 ? 'Địa chỉ quá ngắn. Ghi đủ số nhà, phường xã, tỉnh thành, hoặc để trống nếu khách nhận tại cửa hàng.'
      : null;
    if (miss) { message.warning(miss); return; }
    await approve(dirty ? await save() : draft, false);
  }), [draft, editable, dirty, form, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  // F1 = Tạo đơn (như Sapo Social)
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'F1') return;
      e.preventDefault();
      void submitRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const cancelOrder = (): void => {
    modal.confirm({
      title: 'Hủy tạo đơn hàng', content: 'Hệ thống sẽ không lưu lại thông tin đơn hàng bạn đang xử lý, bạn có chắc chắn muốn hủy?', okText: 'Hủy', cancelText: 'Thoát', okButtonProps: { danger: true },
      onOk: async () => {
        try {
          if (draft?.status === 'draft') await api(`${base}/${draft.id}/cancel`, { method: 'POST' });
          onChanged();
          onClose();
        } catch (e) {
          void message.error(errMsg(e));
        }
      },
    });
  };

  const back = (): void => {
    if (!dirty) { onClose(); return; }
    modal.confirm({ title: 'Có thay đổi chưa lưu', content: 'Thoát màn tạo đơn thì thay đổi chưa lưu sẽ mất. Đơn nháp đã lưu vẫn còn.', okText: 'Thoát', cancelText: 'Ở lại', onOk: onClose });
  };

  const sapoChecked = (id: number): Promise<void> => run(async () => {
    await api(`${base}/${id}/sapo-checked`, { method: 'POST' });
    void message.success('Đã ghi: đơn này không có trên Sapo');
  });

  const head = (
    <header className="pk-ob-head">
      <button type="button" className="pk-ob-back" aria-label="Quay lại hội thoại" title="Quay lại cửa sổ chat" onClick={back}><ArrowLeft size={20} weight="bold" /></button>
      <h2 className="pk-ob-title">Tạo đơn</h2>
      {data?.can_create && form && (
        <Select
          className="pk-ob-wh" aria-label="Kho tạo đơn" value={form.location || undefined} placeholder="Chọn kho" disabled={!editable}
          options={data.locations.map((l) => ({ value: l.id, label: l.name }))} onChange={(v) => setForm({ ...form, location: v })}
        />
      )}
    </header>
  );

  if (error) return <Themed><section className="pk-ob"><div className="pk-ob-main">{head}<Alert type="error" showIcon message={error} action={<Button size="small" onClick={reload}>Thử lại</Button>} /></div></section></Themed>;
  if (!data) return <Themed><section className="pk-ob"><div className="pk-ob-main">{head}<div className="pk-prod-empty" aria-busy><span>Đang tải…</span></div></div></section></Themed>;

  // Không đủ quyền: giữ một dòng giải thích như tab đơn, không có nút tạo
  if (!data.can_create) {
    return (
      <Themed><section className="pk-ob"><div className="pk-ob-main">{head}
        <div className="pk-order-muted" role="note">{data.deny_reason ? DENY_TEXT[data.deny_reason] : 'Gian này chưa tạo đơn Sapo từ chat được.'}</div>
      </div></section></Themed>
    );
  }

  return (
    <Themed>
    <section className="pk-ob" aria-label="Tạo đơn">
      <div className="pk-ob-main">
        {head}
        {data.unchecked.map((u) => (
          <Alert key={u.id} type="warning" showIcon message={`Đơn nháp #${u.id} không rõ đã tạo trên Sapo chưa`}
            description={(
              <span>Tìm trên Sapo đơn có thẻ botHub của hội thoại này (mã tham chiếu của đơn là botHub-số hội thoại). Chưa có thì bấm nút bên dưới để tạo được đơn khác.{' '}
                <Popconfirm title="Đã kiểm, Sapo KHÔNG có đơn này?" okText="Đúng, không có" cancelText="Chưa" onConfirm={() => void sapoChecked(u.id)}>
                  <Button size="small" disabled={busy}>Đã kiểm Sapo, không có đơn</Button>
                </Popconfirm>
              </span>
            )} />
        ))}
        {oldCustomer?.recent_order && draft?.status === 'draft' && (
          <Alert type="warning" showIcon
            message={<>Khách có đơn <SapoOrderLink name={oldCustomer.recent_order.name} url={oldCustomer.recent_order.sapo_order_url} /> tạo lúc {fmtHm(oldCustomer.recent_order.created_on)} {fmtDayMonth(oldCustomer.recent_order.created_on)}{oldCustomer.recent_order.by ? ` bởi ${oldCustomer.recent_order.by}` : ''}</>}
            description="Kiểm tra trước khi tạo thêm đơn để tránh trùng. Vẫn tạo được." />
        )}
        {!draft && <div className="pk-order-muted">Chưa có đơn nháp. Đóng màn này rồi bấm "Tạo đơn" ở tab đơn.</div>}
        {draft?.status === 'approved' && (
          <Alert type="success" showIcon message={<>Đơn <SapoOrderLink name={draft.sapo_order_name ?? draft.sapo_order_id ?? ''} url={draft.sapo_order_url} /> đã tạo trên Sapo</>}
            description={`${draft.approved_by_name ?? 'Nhân viên'} tạo lúc ${draft.approved_at ? fmtDateTime(draft.approved_at) : ''}. Đơn ở trạng thái Đặt hàng, xác nhận trên Sapo.`}
            action={<Button size="small" type="primary" onClick={onClose}>Đóng</Button>} />
        )}
        {draft?.status === 'approved' && draft.card_status === 'sent' && <Alert type="success" showIcon message="Đã gửi thẻ đơn hàng và tin xác nhận cho khách" />}
        {draft?.status === 'approved' && draft.card_status === 'failed' && <Alert type="warning" showIcon message={`Đơn đã tạo nhưng chưa gửi được thẻ đơn hàng cho khách: ${draft.card_error ?? 'không rõ lý do'}`} description="Đóng màn này, vào tab đơn bấm Gửi lại." />}
        {draft?.total_mismatch && draft.sapo_total_vnd !== null && (
          <Alert type="warning" showIcon message={`Sapo tính tổng ${fmtSapo(draft.sapo_total_vnd)}, khác tổng nháp ${fmtSapo(draft.payable_vnd)}. Kiểm đơn trên Sapo trước khi báo khách.`} />
        )}
        {draft?.status === 'failed' && (
          <Alert type="error" showIcon message={draft.last_error ?? 'Không rõ Sapo đã tạo đơn chưa. Kiểm trên Sapo.'}
            description={(
              <Popconfirm title="Đã kiểm, Sapo KHÔNG có đơn này?" okText="Đúng, không có" cancelText="Chưa" onConfirm={() => void sapoChecked(draft.id)}>
                <Button size="small" disabled={busy}>Đã kiểm Sapo, không có đơn</Button>
              </Popconfirm>
            )} />
        )}
        {draft?.status === 'cancelled' && <Alert type="info" showIcon message="Đơn nháp đã huỷ" action={<Button size="small" onClick={onClose}>Đóng</Button>} />}
        {draft?.status === 'draft' && draft.approving && (
          <Alert type={draft.approve_stale ? 'warning' : 'info'} showIcon
            message={draft.approve_stale ? 'Lần tạo trước không xong. Kiểm đơn trên Sapo; chưa có thì bấm Hủy rồi tạo lại.' : 'Đang tạo đơn trên Sapo, đợi một chút'} />
        )}
        {draft?.status === 'draft' && !draft.approving && draft.last_error && <Alert type="error" showIcon message={draft.last_error} />}
        {draft?.source === 'bot' && draft.status === 'draft' && <div className="pk-order-muted">Đơn do bot dựng từ cuộc trò chuyện. Xem lại sản phẩm, kho rồi bấm Tạo đơn.</div>}

        {draft && form && (
          <>
            <OrderProductSearch ref={searchRef} convId={convId} locationId={form.location} disabled={!editable} onPick={pick} />
            <div className="pk-ob-body">
              {form.lines.length === 0 ? (
                <div className="pk-ob-empty-state">
                  <ShoppingCartSimple size={56} weight="duotone" aria-hidden />
                  <span>Bạn chưa thêm sản phẩm nào</span>
                  <Button className="pk-ob-outline" disabled={!editable} onClick={() => searchRef.current?.open()}>Thêm sản phẩm</Button>
                </div>
              ) : (
                <>
                  <h3 className="pk-ob-sub">Sản phẩm đã thêm <span className="pk-ob-badge" aria-label={`${form.lines.length} sản phẩm`}>{form.lines.length}</span></h3>
                  <OrderBuilderLines
                    lines={builderLines} maxQty={maxQty} disabled={!editable} canDiscount={data.can_discount}
                    onQty={(v, qty) => setForm({ ...form, lines: form.lines.map((l) => (l.variant_id === v ? { ...l, qty } : l)) })}
                    onRemove={(v) => setForm({ ...form, lines: form.lines.filter((l) => l.variant_id !== v) })}
                    onDiscount={(v, d, reason) => setForm({ ...form, lines: form.lines.map((l) => (l.variant_id === v ? { ...l, discount_vnd: d, discount_reason: reason } : l)) })}
                  />
                </>
              )}
            </div>
            <OrderSummary
              count={form.lines.reduce((a, l) => a + l.qty, 0)} linesTotal={linesTotal} lineDiscount={lineDiscount} discount={form.discount} shipping={form.shipping} canDiscount={data.can_discount} disabled={!editable}
              onDiscount={(v) => setForm({ ...form, discount: v })} onShipping={(v) => setForm({ ...form, shipping: v })}
            />
          </>
        )}
      </div>

      <ColResizer col="obSide" side="right" label="Độ rộng cột thông tin đơn hàng" onChange={(v) => cols.set('obSide', v)} />
      <aside className="pk-ob-side" aria-label="Thông tin đơn hàng" style={cols.widths.obSide ? { flex: `0 0 ${cols.widths.obSide}px` } : undefined}>
        {draft && form && (
          <div className="pk-ob-side-body">
            <section className="pk-ob-card" aria-label="Thông tin khách hàng">
              {editCustomer ? (
                <div className="pk-ob-cust-edit">
                  <label className="pk-ob-field">Tên khách hàng <b className="pk-ob-req">*</b><Input maxLength={100} value={form.name} disabled={!editable} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
                  <label className="pk-ob-field">Số điện thoại <b className="pk-ob-req">*</b>
                    <Input autoFocus={!form.phone.trim()} maxLength={20} inputMode="tel" value={form.phone} disabled={!editable} onChange={(e) => { setFromSapo((f) => ({ ...f, phone: false })); setForm({ ...form, phone: e.target.value }); }} />
                    {fromSapo.phone && <small className="pk-dim">Lấy từ Sapo</small>}
                  </label>
                  <div className="pk-ob-field">Địa chỉ<AddressField convId={conv.id} multiline value={form.address} disabled={!editable} onChange={(full) => { setFromSapo((f) => ({ ...f, address: false })); setForm((cur) => (cur ? { ...cur, address: full } : cur)); }} />{fromSapo.address && <small className="pk-dim">Lấy từ Sapo</small>}</div>
                  <Button size="small" onClick={() => setEditCustomer(false)}>Xong</Button>
                </div>
              ) : (
                <div className={`pk-ob-cust${editable ? ' clickable' : ''}`} onClick={() => editable && setEditCustomer(true)}>
                  <CustomerAvatar name={form.name || conv.customer_name} src={conv.customer_avatar_url} size="lg" style={{ width: 40, height: 40 }} />
                  <div className="pk-ob-cust-main">
                    <strong className="pk-ob-cust-name pk-clip">{form.name || 'Khách chưa có tên'}</strong>
                    <span className={`pk-ob-cust-line${form.phone ? '' : ' none'}`}><Phone size={14} aria-hidden />{form.phone || 'Chưa có số điện thoại'}{fromSapo.phone && form.phone ? <small className="pk-dim"> · Lấy từ Sapo</small> : null}</span>
                    <span className={`pk-ob-cust-line${form.address ? '' : ' none'}`}><MapPin size={14} aria-hidden /><span>{form.address || 'Chưa có địa chỉ'}{fromSapo.address && form.address ? <small className="pk-dim"> · Lấy từ Sapo</small> : null}</span></span>
                  </div>
                  {editable && <button type="button" className="pk-ob-pencil" aria-label="Sửa thông tin khách" onClick={(e) => { e.stopPropagation(); setEditCustomer(true); }}><PencilSimple size={16} /></button>}
                </div>
              )}
              <div className="pk-ob-counts" aria-label="Số đếm của khách">
                <Tooltip title={<><div>Tổng số tin nhắn (khách hàng &amp; shop): {conv.source === 'inbox' ? (conv.message_count ?? 0) : 0}</div><div>Thời điểm nhắn tin cuối cùng: {conv.last_message_at ? fmtDateTime(conv.last_message_at) : 'chưa có'}</div></>}>
                  <span className="pk-ob-count" tabIndex={0}><ChatCircleText size={16} aria-hidden />{conv.source === 'inbox' ? (conv.message_count ?? 0) : 0}</span>
                </Tooltip>
                <Tooltip title="Số bình luận"><span className="pk-ob-count" tabIndex={0}><ChatsCircle size={16} aria-hidden />{conv.source === 'comment' ? (conv.message_count ?? 0) : 0}</span></Tooltip>
                <Tooltip title="Số đơn hàng"><span className="pk-ob-count" tabIndex={0}><ShoppingCart size={16} aria-hidden />{conv.order_count || oldCustomer?.orders_count || 0}</span></Tooltip>
              </div>
              {oldCustomer && (
                <div className="pk-ob-old" role="note">
                  <div>Khách cũ trên Sapo · {oldCustomer.orders_count} đơn · Sapo ghi chi tiêu {fmtSapo(oldCustomer.total_spent_vnd)}{oldCustomer.profiles > 1 ? ` · Sapo có ${oldCustomer.profiles} hồ sơ trùng số này` : ''}</div>
                  {editable && oldCustomer.name && oldCustomer.name !== form.name.trim() && (!form.name.trim() || form.name.trim() === (conv.customer_name ?? '').trim()) && (
                    <div className="pk-ob-old-pick"><span className="pk-dim">Tên trên Sapo:</span><button type="button" className="pk-ob-chip" onClick={() => setForm({ ...form, name: oldCustomer.name })}>{oldCustomer.name}</button></div>
                  )}
                  {editable && oldCustomer.addresses.length > 0 && (
                    <div className="pk-ob-old-pick">
                      <span className="pk-dim">Địa chỉ đã lưu (bấm để điền):</span>
                      {oldCustomer.addresses.map((a) => <button key={a} type="button" className="pk-ob-chip" title={a} onClick={() => setForm({ ...form, address: a })}>{a}</button>)}
                    </div>
                  )}
                </div>
              )}
            </section>
            <section className="pk-ob-card">
              <h3 className="pk-ob-card-title">Ghi chú đơn hàng</h3>
              <Input.TextArea aria-label="Ghi chú đơn hàng" placeholder="Nhập ghi chú đơn hàng" autoSize={{ minRows: 3, maxRows: 6 }} maxLength={NOTE_MAX} showCount value={form.note} disabled={!editable} onChange={(e) => setForm({ ...form, note: e.target.value })} />
            </section>
            <section className="pk-ob-card">
              <h3 className="pk-ob-card-title">Giao hàng</h3>
              <div className="pk-ob-ro pk-ob-ro-off">Giao hàng sau</div>
            </section>
            <section className="pk-ob-card">
              <h3 className="pk-ob-card-title">Thông tin bổ sung</h3>
              <span className="pk-ob-label">Nguồn đơn</span>
              <div className="pk-ob-ro"><PlatformLogo platform={data.channel} size={16} />{channelLabel(data.channel)}</div>
              <span className="pk-ob-label">Nhân viên phụ trách</span>
              <div className="pk-ob-ro">{data.staff_name}</div>
            </section>
            <section className="pk-ob-card">
              <h3 className="pk-ob-card-title">Tag</h3>
              <div className="pk-ob-ro"><Tag bordered={false} color="processing">botHub</Tag></div>
            </section>
          </div>
        )}
        <footer className="pk-ob-foot">
          <Button danger onClick={cancelOrder} disabled={busy || !draft}>Hủy</Button>
          <Checkbox
            checked={sendCard} disabled={!editable} className="pk-ob-sendcard"
            onChange={(e) => {
              setSendCard(e.target.checked);
              try { localStorage.setItem(CARD_KEY, e.target.checked ? '1' : '0'); } catch { /* không lưu được: giữ lựa chọn trong phiên */ }
            }}
          >Gửi thẻ đơn hàng cho khách</Checkbox>
          <Button type="primary" loading={busy} disabled={!editable} onClick={() => void submit()}>Tạo đơn <kbd className="pk-ob-key">F1</kbd></Button>
        </footer>
      </aside>

      <Modal
        open={changed !== null} title="Sapo đã đổi so với đơn nháp" okText="Tạo đơn với số mới" cancelText="Để xem lại"
        okButtonProps={{ disabled: !changed || changed.diff.some((d) => d.kind === 'missing'), loading: busy }}
        onCancel={() => { setChanged(null); forceReset.current = true; }}
        onOk={() => changed && void run(() => approve(changed.draft, true))}
      >
        <ul className="pk-order-diff">{changed?.diff.map((d) => <li key={`${d.kind}${d.variant_id}`}>{diffText(d)}</li>)}</ul>
        {changed && <p>Khách phải trả mới: <strong>{fmtSapo(changed.draft.payable_vnd)}</strong>. Bấm "Tạo đơn với số mới" để tạo đơn với giá Sapo hiện tại{changed.diff.some((d) => d.kind === 'stock') ? ' dù tồn kho không đủ' : ''}.</p>}
        {changed?.diff.some((d) => d.kind === 'missing') && <Alert type="warning" showIcon message="Bỏ sản phẩm không còn trên Sapo khỏi đơn rồi tạo lại." />}
      </Modal>
    </section>
    </Themed>
  );
}

/** Màu xanh Sapo (#0088ff) cho nút chính, ô đang chọn, liên kết: chỉ bọc màn tạo đơn, phần còn lại của botHub giữ giao diện cũ */
function Themed({ children }: { children: React.ReactNode }) {
  return <ConfigProvider theme={{ token: { colorPrimary: SAPO_BLUE, colorLink: SAPO_BLUE, fontSize: 14, colorText: '#1f2937' } }}>{children}</ConfigProvider>;
}
