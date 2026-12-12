// Cột phải, tab "Thông tin": ghi chú dạng danh sách, thông tin khách (chép từng dòng hoặc tất cả), lịch sử thẻ và phân công, nguồn hội thoại.
// Tab "Tạo mới" (CRM) vẽ đúng chỗ, để trống tới giai đoạn CRM. Tab "Sản phẩm" chỉ có ở gian Shopee, TikTok Seller.
// Khối "Lịch sử mua" (Sapo) dưới thông tin khách. Tab "Đơn nháp" có ở gian bật bot tư vấn và tạo đơn; tab "Tạo đơn" ở gian Meta, Zalo có Sapo
// (nhân viên có quyền tự lập đơn).
// Quản trị có nút "Xoá dữ liệu khách" (khách yêu cầu xoá theo trang /data-deletion), hỏi lại trước khi xoá.
import { App, Button, Input, Popconfirm, Select, Tabs } from 'antd';
import { Cake, Copy, EnvelopeSimple, Info, MapPin, Notepad, PaperPlaneRight, PencilSimple, Phone, ShoppingBag, ShoppingCart, Trash, User } from '@phosphor-icons/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, errMsg, useApi } from '../../api';
import { useUser } from '../../auth';
import { CustomerAvatar } from './customer-avatar';
import { CustomerProfileLink } from './customer-profile-link';
import { PlatformOrdersPanel, usePlatformOrderOpen } from './platform-orders-panel';
import { PRODUCT_PLATFORMS, type InsertResult } from './product-format';
import { OrderPanel } from './order-panel';
import { PurchaseHistory } from './purchase-history';
import { ProductPanel } from './product-panel';
import type { ConvDetailRow, HistoryEvent, PkNote } from './types';
import { copyText, fmtDateTime, prettyPhone } from './utils';
import { AddressField } from './address-field';

function Notes({ convId, onChanged }: { convId: number; onChanged: () => void }) {
  const { message } = App.useApp();
  const { data, error, reload } = useApi<{ notes: PkNote[] }>(`/pk/conversation/conversations/${convId}/notes`);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async (): Promise<void> => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      await api(`/pk/conversation/conversations/${convId}/notes`, { method: 'POST', body: { body } });
      setText('');
      reload();
      onChanged();
    } catch (e) {
      void message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: number): Promise<void> => {
    try {
      await api(`/pk/conversation/conversations/${convId}/notes/${id}`, { method: 'DELETE' });
      reload();
    } catch (e) {
      void message.error(errMsg(e));
    }
  };
  return (
    <section aria-label="Ghi chú">
      <h3 className="pk-sec-title"><span>Ghi chú</span></h3>
      <div className="pk-notes-area">
      {data && data.notes.length === 0 && (
        <div className="pk-notes-empty"><Notepad size={72} weight="duotone" color="#b9c0cb" aria-hidden /><span>Bạn chưa có ghi chú nào</span></div>
      )}
      <ul className="pk-notes">
        {data?.notes.map((n) => (
          <li key={n.id}>
            <div className="pk-note-head">
              <strong>{n.user_name ?? 'Nhân viên đã nghỉ'}</strong>
              <span className="pk-dim">{fmtDateTime(n.created_at)}</span>
              {n.can_delete && (
                <Popconfirm title="Xoá ghi chú này?" okText="Xoá" cancelText="Không" onConfirm={() => void remove(n.id)}>
                  <button type="button" className="pk-mini" aria-label="Xoá ghi chú"><Trash size={14} /></button>
                </Popconfirm>
              )}
            </div>
            <div className="pk-note-body">{n.body}</div>
          </li>
        ))}
      </ul>
      </div>
      <div className="pk-note-box">
        <Input.TextArea
          autoSize={{ minRows: 2, maxRows: 4 }} maxLength={1000} value={text} disabled={busy} placeholder="Nhập ghi chú (Enter để gửi)" aria-label="Nhập ghi chú"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void add();
            }
          }}
        />
        <button type="button" className="pk-mini" aria-label="Lưu ghi chú" disabled={busy || !text.trim()} onClick={() => void add()}><PaperPlaneRight size={20} /></button>
      </div>
      {error && <div className="pk-note-err">{error}</div>}
    </section>
  );
}

/** Biểu tượng màu của từng trường thông tin khách: nhìn màu là biết dòng nào (07/12). */
const FIELD_ICONS: Record<string, { icon: ReactNode; tone: string }> = {
  'Tên': { icon: <User size={15} weight="fill" />, tone: 'blue' },
  'Số điện thoại': { icon: <Phone size={15} weight="fill" />, tone: 'green' },
  Email: { icon: <EnvelopeSimple size={15} weight="fill" />, tone: 'orange' },
  'Ngày sinh': { icon: <Cake size={15} weight="fill" />, tone: 'pink' },
  'Địa chỉ': { icon: <MapPin size={15} weight="fill" />, tone: 'violet' },
};
function FieldIcon({ label }: { label: string }) {
  const f = FIELD_ICONS[label];
  return f ? <span className={`pk-field-ico is-${f.tone}`} aria-hidden>{f.icon}</span> : null;
}

function InfoRow({ label, value, onCopy, onEdit }: { label: string; value: string | null; onCopy?: () => void; onEdit?: () => void }) {
  return (
    <div className="pk-info-row">
      <FieldIcon label={label} />
      <span className="pk-info-label">{label}</span>
      <span className={`pk-info-val${value ? '' : ' pk-info-none'}`}>{value ?? 'Chưa có'}</span>
      {value && onCopy && <button type="button" className="pk-mini" aria-label={`Chép ${label}`} onClick={onCopy}><Copy size={14} /></button>}
      {onEdit && <button type="button" className="pk-mini" aria-label={`Sửa ${label}`} onClick={onEdit}><PencilSimple size={14} /></button>}
    </div>
  );
}

/** Trường nhân viên sửa tay được ở khung Thông tin khách (email do botHub dò trong tin nhắn nên không sửa tay) */
const EDIT_KEY: Record<string, 'name' | 'phone' | 'birthday' | 'address' | undefined> = { 'Tên': 'name', 'Số điện thoại': 'phone', 'Ngày sinh': 'birthday', 'Địa chỉ': 'address' };

function Customer({ conv, onChanged }: { conv: ConvDetailRow; onChanged: () => void }) {
  const { message } = App.useApp();
  const [editing, setEditing] = useState<'name' | 'phone' | 'birthday' | 'address' | null>(null);
  const [draft, setDraft] = useState('');
  const copy = (label: string, v: string): void => void copyText(v).then((ok) => (ok ? message.success(`Đã chép ${label}`) : message.error('Trình duyệt không cho chép, hãy chọn và chép tay')));
  const rows: { label: string; value: string | null; copy: string | null }[] = [
    // Tên, số điện thoại, địa chỉ đứng liền nhau ở trên để nhân viên chép gửi khách cho tiện; email, ngày sinh ít dùng nên xuống dưới (07/12/2026)
    { label: 'Tên', value: conv.customer_name, copy: conv.customer_name },
    { label: 'Số điện thoại', value: conv.customer_phone ? prettyPhone(conv.customer_phone) : null, copy: conv.customer_phone },
    { label: 'Địa chỉ', value: conv.customer_address, copy: conv.customer_address },
    { label: 'Email', value: conv.customer_email, copy: conv.customer_email },
    { label: 'Ngày sinh', value: conv.customer_birthday, copy: conv.customer_birthday },
  ];
  const save = async (): Promise<void> => {
    if (!editing) return;
    try {
      await api(`/pk/conversation/conversations/${conv.id}/customer`, { method: 'PUT', body: { [editing]: draft.trim() } });
      setEditing(null);
      onChanged();
    } catch (e) {
      void message.error(errMsg(e));
    }
  };
  const all = rows.filter((r) => r.copy).map((r) => `${r.label}: ${r.copy}`).join('\n');
  return (
    <section aria-label="Thông tin khách hàng">
      <h3 className="pk-sec-title"><span>Thông tin khách hàng</span></h3>
      <div className="pk-sec">
      <div className="pk-info-who">
        <CustomerProfileLink conv={conv}><CustomerAvatar name={conv.customer_name} src={conv.customer_avatar_url} size="info" /></CustomerProfileLink>
        <CustomerProfileLink conv={conv} className="pk-clip"><span className="pk-clip">{conv.customer_name ?? 'Khách chưa rõ tên'}</span></CustomerProfileLink>
      </div>
      <div className="pk-sec-tools">
        <Button size="small" type="link" icon={<Copy size={14} />} disabled={!all} onClick={() => copy('tất cả thông tin', all)}>Chép tất cả</Button>
      </div>
      {rows.map((r) =>
        editing && editing === EDIT_KEY[r.label] ? (
          <div key={r.label} className={`pk-info-row${editing === 'address' ? ' pk-info-row-addr' : ''}`}>
            <FieldIcon label={r.label} />
            <span className="pk-info-label">{r.label}</span>
            {editing === 'address'
              ? <AddressField convId={conv.id} value={draft} onChange={setDraft} autoFocus />
              : <Input size="small" autoFocus value={draft} maxLength={editing === 'name' ? 100 : 20} inputMode={editing === 'phone' ? 'tel' : undefined} onChange={(e) => setDraft(e.target.value)} onPressEnter={() => void save()} />}
            <Button size="small" type="primary" onClick={() => void save()}>Lưu</Button>
            <Button size="small" onClick={() => setEditing(null)}>Huỷ</Button>
          </div>
        ) : (
          <InfoRow
            key={r.label} label={r.label} value={r.value} onCopy={r.copy ? () => copy(r.label.toLowerCase(), r.copy!) : undefined}
            onEdit={EDIT_KEY[r.label] ? () => { setDraft(r.copy ?? ''); setEditing(EDIT_KEY[r.label]!); } : undefined}
          />
        ),
      )}
      </div>
    </section>
  );
}

/** Quản trị xoá mọi hội thoại của khách này trên cùng nền tảng (mọi gian), không lấy lại được. */
function EraseCustomer({ conv, onErased }: { conv: ConvDetailRow; onErased: () => void }) {
  const { message, modal } = App.useApp();
  const who = conv.customer_name ?? 'khách này';
  const confirm = (): void => {
    modal.confirm({
      title: `Xoá toàn bộ dữ liệu của ${who}?`,
      content: 'Xoá mọi hội thoại của khách này trên cùng nền tảng ở mọi gian: tin nhắn, bình luận, tên, ảnh, số điện thoại, ghi chú, thẻ, nháp của bot. Chỉ làm khi khách yêu cầu xoá dữ liệu. Không lấy lại được.',
      okText: 'Xoá vĩnh viễn', okButtonProps: { danger: true }, cancelText: 'Không xoá',
      onOk: async () => {
        try {
          const r = await api<{ conversations: number; messages: number }>(`/pk/conversation/conversations/${conv.id}/customer-data`, { method: 'DELETE' });
          void message.success(`Đã xoá ${r.conversations} hội thoại, ${r.messages} tin của ${who}`);
          onErased();
        } catch (e) {
          void message.error(errMsg(e));
        }
      },
    });
  };
  return (
    <section aria-label="Xoá dữ liệu khách">
      <div className="pk-sec">
        <Button size="small" danger icon={<Trash size={14} />} onClick={confirm}>Xoá dữ liệu khách</Button>
      </div>
    </section>
  );
}

function historyText(e: HistoryEvent): string {
  if (e.type !== 'assign') return e.type === 'label_add' ? `đã gắn thẻ "${e.label}"` : `đã gỡ thẻ "${e.label}"`;
  switch (e.action) {
    case 'INBOX_ASSIGN': return `đã giao cho ${e.to ?? 'một nhân viên'}`;
    case 'INBOX_TAKE': return 'đã nhận xử lý';
    case 'INBOX_TAKEOVER': return `đã nhận lại từ ${e.from ?? 'nhân viên khác'}`;
    case 'INBOX_RELEASE': return 'đã nhả lại, chờ người nhận';
    case 'INBOX_TO_BOT': return 'đã giao lại bot';
    default: return 'đã đổi phân công';
  }
}

function History({ convId }: { convId: number }) {
  const { data, error } = useApi<{ events: HistoryEvent[] }>(`/pk/conversation/conversations/${convId}/history`);
  return (
    <section aria-label="Lịch sử gắn thẻ và phân công">
      <h3 className="pk-sec-title"><span>Lịch sử gắn thẻ và phân công</span></h3>
      <div className="pk-sec">
      {error && <div className="pk-note-err">{error}</div>}
      {data && data.events.length === 0 && <div className="pk-history-empty">Chưa có thay đổi nào</div>}
      <ul className="pk-history">
        {data?.events.map((e, i) => (
          <li key={i}>
            <span><strong>{e.by ?? 'Hệ thống'}</strong> {historyText(e)}</span>
            <span className="pk-dim">{fmtDateTime(e.at)}</span>
          </li>
        ))}
      </ul>
      </div>
    </section>
  );
}

/** Nguồn hội thoại từ nền tảng: bài viết, video, quảng cáo nếu có. */
function sourceOf(c: ConvDetailRow): string | null {
  const ref = c.source_ref;
  if (ref?.title || ref?.id) return `${ref.type === 'ad' ? 'Quảng cáo' : ref.type === 'website' ? 'Website' : 'Bài viết'}: ${ref.title ?? ref.id}`;
  const m = c.meta ?? {};
  if (typeof m.ad_id === 'string') return `Quảng cáo: ${m.ad_id}`;
  if (typeof m.link_ref === 'string') return `Đường dẫn m.me: ${m.link_ref}`;
  if (typeof m.post_id === 'string') return `Bài viết: ${m.post_id}`;
  if (typeof m.video_id === 'string') return `Livestream, video: ${m.video_id}`;
  return null;
}

/** Khối "Nguồn" của khách đến từ quảng cáo: tiêu đề, ảnh nhỏ (qua máy chủ bot) và mã quảng cáo chép được. */
function AdSource({ conv }: { conv: ConvDetailRow }) {
  const { message } = App.useApp();
  const ref = conv.source_ref?.type === 'ad' ? conv.source_ref : null;
  const adId = ref?.id ?? (typeof conv.meta?.ad_id === 'string' ? conv.meta.ad_id : null);
  if (!adId) return null;
  const title = ref?.title ?? (typeof conv.meta?.ad_title === 'string' ? conv.meta.ad_title : null);
  const copy = (): void => void copyText(adId).then((ok) => (ok ? message.success('Đã chép mã quảng cáo') : message.error('Trình duyệt không cho chép, hãy chọn và chép tay')));
  return (
    <section aria-label="Nguồn">
      <h3 className="pk-sec-title"><span>Nguồn</span></h3>
      <div className="pk-sec pk-ad">
        {ref?.photo && <img className="pk-ad-img" src={`/api/pk/conversation/conversations/${conv.id}/ad-photo`} alt="Ảnh quảng cáo" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} />}
        <div className="pk-ad-text">
          <div><strong>Quảng cáo</strong></div>
          {title && <div className="pk-ad-title">{title}</div>}
          <button type="button" className="pk-copy pk-mono pk-ad-id" title="Chép mã quảng cáo" aria-label={`Chép mã quảng cáo ${adId}`} onClick={copy}>{adId}</button>
        </div>
      </div>
      <CloseReason key={conv.id} convId={conv.id} />
    </section>
  );
}

interface CloseReasonView {
  ad_id: string | null;
  has_order: boolean;
  reasons: { key: string; label: string }[];
  reason: { key: string; label: string; note: string | null; by: 'ai' | 'staff'; at: string; user_name: string | null } | null;
}

/** Lý do khách từ quảng cáo chưa chốt đơn: AI chấm mỗi ngày, nhân viên chọn lại được. Hội thoại đã có đơn thì không hỏi lý do. */
function CloseReason({ convId }: { convId: number }) {
  const { message } = App.useApp();
  const st = useApi<CloseReasonView>(`/close-reasons/conversations/${convId}`);
  const [saved, setSaved] = useState<CloseReasonView | null>(null);
  const [busy, setBusy] = useState(false);
  const v = saved ?? st.data;
  if (!v) return null;
  if (v.has_order) return <div className="pk-sec pk-ad-reason"><small>Đã có đơn sau khi bấm quảng cáo.</small></div>;
  const pick = async (key: string | null): Promise<void> => {
    setBusy(true);
    try {
      setSaved(await api<CloseReasonView>(`/close-reasons/conversations/${convId}`, { method: 'PUT', body: { reason_key: key } }));
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  // Lý do đã gán nhưng bị xoá khỏi danh sách: vẫn hiện để không mất thông tin
  const options = [...v.reasons, ...(v.reason && !v.reasons.some((r) => r.key === v.reason!.key) ? [{ key: v.reason.key, label: v.reason.label }] : [])].map((r) => ({ value: r.key, label: r.label }));
  return (
    <div className="pk-sec pk-ad-reason">
      <label htmlFor={`ly-do-${convId}`}>Lý do chưa chốt đơn</label>
      <Select id={`ly-do-${convId}`} size="small" allowClear placeholder="Chưa có lý do" loading={busy} disabled={busy} value={v.reason?.key} options={options} onChange={(val) => void pick(val ?? null)} popupMatchSelectWidth={false} />
      {v.reason && <small>{v.reason.by === 'ai' ? 'AI chấm' : `${v.reason.user_name ?? 'Nhân viên'} chọn`}{v.reason.note ? `: ${v.reason.note}` : ''}</small>}
    </div>
  );
}

/** Sàn có thẻ đơn và chi tiết đơn qua cầu nối */
const PLATFORM_ORDER_PLATFORMS = new Set(['shopee', 'tiktok_shop']);

export function InfoPanel({ conv, onChanged, onInsert, onErased, onOpenBuilder, startTab }: {
  conv: ConvDetailRow | null; onChanged: () => void; onInsert: (snippet: string) => InsertResult; onErased: () => void; onOpenBuilder: () => void;
  /** Tab mở sẵn lúc cột phải vừa hiện lại (sau khi đóng màn tạo đơn thì mở tab đơn để thấy gợi ý bán thêm) */
  startTab?: 'order';
}) {
  const [tab, setTab] = useState(startTab ?? 'info');
  // Bấm thẻ đơn của sàn trong khung chat: chuyển sang tab Đơn hàng và bung đúng đơn đó
  const [orderFocus, setOrderFocus] = useState<{ id: string; n: number } | null>(null);
  const ordersRef = useRef<HTMLElement | null>(null);
  usePlatformOrderOpen(conv?.id ?? null, (orderId) => { setOrderFocus((f) => ({ id: orderId, n: (f?.n ?? 0) + 1 })); setTab('info'); });
  useEffect(() => setOrderFocus(null), [conv?.id]);
  // Mục Đơn hàng nằm dưới Ghi chú trong tab Thông tin: bấm thẻ đơn thì cuộn tới đó (chờ tab Thông tin vẽ xong)
  useEffect(() => {
    if (!orderFocus) return;
    const t = setTimeout(() => ordersRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
    return () => clearTimeout(t);
  }, [orderFocus]);
  const isAdmin = useUser().role === 'admin';
  const src = conv ? sourceOf(conv) : null;
  if (!conv) {
    return (
      <aside className="pk-info" aria-label="Thông tin khách hàng">
        <div className="pk-info-none-text">Chưa có thông tin khách hàng</div>
      </aside>
    );
  }
  const hasProducts = PRODUCT_PLATFORMS.has(conv.platform);
  // Gian sàn (Shopee, TikTok Shop) không tạo được đơn từ bên ngoài: không có tab Đơn nháp / Tạo đơn. Đơn của sàn hiện thành một mục dưới Ghi chú
  // trong tab Thông tin, và nút Sản phẩm mang màu xanh của nút đặt hàng (08/12).
  const hasPlatformOrders = PLATFORM_ORDER_PLATFORMS.has(conv.platform);
  const hasOrder = !hasPlatformOrders && (conv.order_bot === true || conv.can_order === true);
  const active = (tab === 'products' && !hasProducts) || (tab === 'order' && !hasOrder) ? 'info' : tab;
  return (
    <aside className="pk-info" aria-label="Thông tin khách hàng">
      <Tabs
        className={`pk-info-tabs${hasPlatformOrders ? ' products-primary' : ''}`} activeKey={active} onChange={setTab}
        items={[
          {
            key: 'info', label: <span className="pk-tab-info"><Info size={18} weight="fill" aria-hidden />Thông tin</span>,
            children: (
              <div className="pk-info-body">
                {/* Thông tin khách hàng nằm trên cùng, ghi chú ngay dưới (07/12) */}
                <Customer key={`c${conv.id}`} conv={conv} onChanged={onChanged} />
                <Notes key={conv.id} convId={conv.id} onChanged={onChanged} />
                {hasPlatformOrders && (
                  <section className="pk-sec-orders" ref={ordersRef} aria-label="Đơn hàng của sàn">
                    <h3 className="pk-sec-title"><span>Đơn hàng</span></h3>
                    <PlatformOrdersPanel key={`o${conv.id}`} convId={conv.id} focus={orderFocus} />
                  </section>
                )}
                <AdSource key={`a${conv.id}`} conv={conv} />
                <PurchaseHistory key={`p${conv.id}:${conv.customer_phone ?? ''}`} convId={conv.id} phone={conv.customer_phone} />
                <History key={`h${conv.id}`} convId={conv.id} />
                {isAdmin && <EraseCustomer key={`e${conv.id}`} conv={conv} onErased={onErased} />}
              </div>
            ),
          },
          ...(hasProducts
            ? [{ key: 'products', label: hasPlatformOrders ? <span className="pk-tab-order"><ShoppingBag size={18} weight="fill" aria-hidden />Sản phẩm</span> : 'Sản phẩm', children: <ProductPanel key={conv.id} convId={conv.id} onInsert={onInsert} onSent={onChanged} /> }]
            : []),
          ...(hasOrder ? [{ key: 'order', label: <span className="pk-tab-order"><ShoppingCart size={18} weight="fill" aria-hidden />{conv.order_bot ? 'Đơn nháp' : 'Tạo đơn'}</span>, children: <OrderPanel key={conv.id} convId={conv.id} onChanged={onChanged} onOpenBuilder={onOpenBuilder} onInsert={onInsert} /> }] : []),
          // Tab tạo mới (CRM) của Pancake: vẽ đúng chỗ, chưa có dữ liệu
        ]}
      />
      {src && <div className="pk-source" title="Nguồn hội thoại">{src}</div>}
    </aside>
  );
}
