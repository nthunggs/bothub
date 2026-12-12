// Tab "Đơn nháp" / "Tạo đơn" ở cột phải: chỗ xem đơn nháp hiện tại (bot dựng hoặc nhân viên lập) và đơn đã tạo trên Sapo, kèm nút vào màn tạo đơn
// (order-builder). Việc sửa đơn, chọn kho, tìm sản phẩm, giảm giá, phí giao hàng và bấm tạo nằm ở màn tạo đơn.
// Người chưa đủ quyền (chưa gắn tài khoản Sapo, tài khoản Sapo không có quyền tạo đơn, chưa được phân kho) thấy một dòng giải thích thay cho nút.
// Gian sàn: hiện thẻ sản phẩm bot đề xuất, bấm gửi như tab Sản phẩm.
import { Alert, App, Button, Input, Popconfirm, Select, Tag } from 'antd';
import { PaperPlaneRight, PencilSimple, ShoppingCart } from '@phosphor-icons/react';
import { useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { vnd } from './money';
import { DENY_TEXT, type OrderRes } from './order-types';
import type { InsertResult } from './product-format';
import { SapoOrderLink } from './sapo-order-link';
import { UpsellCard } from './upsell-card';
import { fmtDateTime } from './utils';

export function OrderPanel({ convId, onChanged, onOpenBuilder, onInsert }: { convId: number; onChanged: () => void; onOpenBuilder: () => void; onInsert: (snippet: string) => InsertResult }) {
  const { message } = App.useApp();
  const { data, error, reload } = useApi<OrderRes>(`/pk/conversation/conversations/${convId}/order`);
  const draft = data?.draft ?? null;
  const [busy, setBusy] = useState(false);
  const [newLocation, setNewLocation] = useState<string | null>(null);
  // Sửa người nhận của đơn đã tạo trên Sapo (tên, số điện thoại, địa chỉ, ghi chú); null = không mở ô sửa
  const [recipient, setRecipient] = useState<{ name: string; phone: string; address: string; note: string } | null>(null);
  const base = `/pk/conversation/conversations/${convId}/order`;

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

  /** Lập đơn nháp (kho đang chọn, mặc định kho của gian nếu được phép) rồi mở màn tạo đơn */
  const create = (): Promise<void> => run(async () => {
    const loc = newLocation ?? data?.default_location_id ?? null;
    await api(base, { method: 'POST', body: loc ? { location_id: loc } : {} });
    onOpenBuilder();
  });
  const cancel = (): Promise<void> => run(async () => {
    if (!draft) return;
    await api(`${base}/${draft.id}/cancel`, { method: 'POST' });
    void message.success('Đã huỷ đơn nháp, không có gì trên Sapo');
  });
  /** Gửi (lại) thẻ đơn hàng cho khách; lỗi gửi hiện lý do ở thẻ, đơn Sapo không bị ảnh hưởng */
  const sendCard = (id: number): Promise<void> => run(async () => {
    const r = await api<{ ok: boolean; error?: string }>(`${base}/${id}/send-card`, { method: 'POST' });
    if (r.ok) void message.success('Đã gửi thẻ đơn hàng cho khách');
    else void message.warning(`Chưa gửi được thẻ đơn hàng: ${r.error ?? 'không rõ lý do'}`);
  });
  const saveRecipient = (id: number): Promise<void> => run(async () => {
    if (!recipient) return;
    await api(`${base}/${id}/recipient`, { method: 'POST', body: { customer_name: recipient.name, customer_phone: recipient.phone, address: recipient.address, note: recipient.note.trim() || null } });
    setRecipient(null);
    void message.success('Đã sửa người nhận trên đơn Sapo');
  });
  const sapoChecked = (id: number): Promise<void> => run(async () => {
    await api(`${base}/${id}/sapo-checked`, { method: 'POST' });
    void message.success('Đã ghi: đơn này không có trên Sapo');
  });
  const sendProposed = (id: string): Promise<void> => run(async () => {
    await api(`/inbox/conversations/${convId}/reply`, { method: 'POST', body: { product_id: id, client_key: crypto.randomUUID() } });
    void message.success('Đã gửi thẻ sản phẩm cho khách');
  });

  if (error) return <div className="pk-prod-empty" role="alert"><span>{error}</span><Button size="small" onClick={reload}>Thử lại</Button></div>;
  if (!data) return <div className="pk-prod-empty" aria-busy><span>Đang tải…</span></div>;

  return (
    <section className="pk-order" aria-label="Đơn hàng của hội thoại">
      {data.unchecked.map((u) => (
        <Alert key={u.id} type="warning" showIcon
          message={`Đơn nháp #${u.id} không rõ đã tạo trên Sapo chưa`}
          description={(
            <span>Tìm trên Sapo đơn có thẻ botHub của hội thoại này (mã tham chiếu của đơn là botHub-số hội thoại). Chưa có thì bấm nút bên dưới để duyệt được đơn khác.{' '}
              <Popconfirm title="Đã kiểm, Sapo KHÔNG có đơn này?" okText="Đúng, không có" cancelText="Chưa" onConfirm={() => void sapoChecked(u.id)}>
                <Button size="small" disabled={busy}>Đã kiểm Sapo, không có đơn</Button>
              </Popconfirm>
            </span>
          )}
        />
      ))}
      {data.proposed_card && (
        <div className="pk-order-box">
          <div className="pk-order-head"><strong>Bot đề xuất gửi thẻ</strong></div>
          <div className="pk-order-line"><span className="pk-clip" title={data.proposed_card.title}>{data.proposed_card.title}</span>
            <Button size="small" type="primary" icon={<PaperPlaneRight size={14} />} loading={busy} onClick={() => void sendProposed(data.proposed_card!.id)}>Gửi thẻ</Button>
          </div>
        </div>
      )}

      {!data.can_order && !data.proposed_card && (
        <div className="pk-prod-empty"><ShoppingCart size={48} weight="duotone" color="#b9c0cb" aria-hidden />
          <span>{data.enabled ? 'Gian này chưa dựng đơn Sapo được' : 'Gian này chưa bật bot tạo đơn'}</span>
          {data.enabled && <span className="pk-dim">Bot cần cấu hình Sapo (ô nguồn giá của bot). Gian sàn chỉ gửi thẻ sản phẩm.</span>}
        </div>
      )}

      {data.can_order && !draft && (
        <div className="pk-prod-empty"><ShoppingCart size={48} weight="duotone" color="#b9c0cb" aria-hidden /><span>Chưa có đơn nháp</span>
          {data.enabled && <span className="pk-dim">Khi khách đủ tên, số điện thoại, địa chỉ và sản phẩm, bot dựng đơn nháp ở đây.</span>}
        </div>
      )}
      {data.can_order && data.deny_reason && <div className="pk-order-muted" role="note">{DENY_TEXT[data.deny_reason]}</div>}

      {data.can_create && (!draft || draft.status !== 'draft') && (
        <div className="pk-order-new">
          <label className="pk-order-warehouse">Kho tạo đơn
            <Select size="small" aria-label="Kho tạo đơn" value={newLocation ?? data.default_location_id} onChange={setNewLocation}
              options={data.locations.map((l) => ({ value: l.id, label: l.name }))} />
          </label>
          <Button type="primary" icon={<ShoppingCart size={16} />} loading={busy} onClick={() => void create()}>Tạo đơn</Button>
        </div>
      )}

      {draft && (
        <div className="pk-order-box">
          <div className="pk-order-head">
            <strong>Đơn nháp #{draft.id}</strong>
            {draft.source === 'staff' && <Tag bordered={false} color="blue">Nhân viên lập</Tag>}
            {draft.status === 'draft' && <Tag color={draft.approving ? 'processing' : 'gold'}>{draft.approving ? 'Đang tạo trên Sapo' : 'Chờ tạo đơn'}</Tag>}
            {draft.status === 'approved' && <Tag color="green">Đã tạo đơn Sapo</Tag>}
            {draft.status === 'cancelled' && <Tag>Đã huỷ</Tag>}
            {draft.status === 'failed' && <Tag color="red">Không rõ kết quả</Tag>}
          </div>
          {draft.status === 'approved' && (
            <Alert type="success" showIcon message={<>Đơn <SapoOrderLink name={draft.sapo_order_name ?? draft.sapo_order_id ?? ''} url={draft.sapo_order_url} /> đã tạo trên Sapo</>} description={`${draft.approved_by_name ?? 'Nhân viên'} tạo lúc ${draft.approved_at ? fmtDateTime(draft.approved_at) : ''}`} />
          )}
          {draft.status === 'approved' && (
            <div className="pk-order-card-status" role="status">
              {draft.card_status === 'sent' && <span>Đã gửi thẻ đơn hàng cho khách{draft.card_sent_at ? ` lúc ${fmtDateTime(draft.card_sent_at)}` : ''}</span>}
              {draft.card_status === 'sending' && <span>Đang gửi thẻ đơn hàng cho khách…</span>}
              {draft.card_status === 'failed' && <Alert type="warning" showIcon message={`Chưa gửi được thẻ đơn hàng: ${draft.card_error ?? 'không rõ lý do'}`}
                action={<Button size="small" loading={busy} onClick={() => void sendCard(draft.id)}>Gửi lại</Button>} />}
              {(draft.card_status === 'skipped' || draft.card_status === null) && (
                <span>Chưa gửi thẻ đơn hàng cho khách{draft.card_error ? ` (${draft.card_error})` : ''}.{' '}
                  {!draft.card_error?.startsWith('Hội thoại bình luận') && <Button size="small" loading={busy} onClick={() => void sendCard(draft.id)}>Gửi thẻ đơn hàng</Button>}
                </span>
              )}
            </div>
          )}
          {draft.total_mismatch && draft.sapo_total_vnd !== null && (
            <Alert type="warning" showIcon message={`Sapo tính tổng ${vnd(draft.sapo_total_vnd)}, khác tổng nháp ${vnd(draft.payable_vnd)}. Kiểm đơn trên Sapo trước khi báo khách.`} />
          )}
          {draft.status === 'failed' && <Alert type="error" showIcon message={draft.last_error ?? 'Không rõ Sapo đã tạo đơn chưa. Kiểm trên Sapo.'} />}
          {draft.status === 'draft' && draft.approving && (
            <Alert type={draft.approve_stale ? 'warning' : 'info'} showIcon
              message={draft.approve_stale ? 'Lần duyệt trước không xong. Kiểm đơn trên Sapo; chưa có thì bấm Huỷ rồi nhờ bot dựng lại.' : 'Đang tạo đơn trên Sapo, đợi một chút'} />
          )}
          {draft.status === 'draft' && !draft.approving && draft.last_error && <Alert type="error" showIcon message={draft.last_error} />}

          <ul className="pk-order-lines">
            {draft.lines.map((l) => (
              <li key={l.variant_id} className="pk-order-line">
                <span className="pk-order-title" title={l.title}>{l.title}</span>
                <span className="pk-order-qty">x{l.qty}</span>
                <span className="pk-order-price">{vnd((l.price_vnd - (l.discount_vnd ?? 0)) * l.qty)}</span>
              </li>
            ))}
          </ul>
          {draft.discount_vnd + draft.line_discount_vnd > 0 && <div className="pk-order-line"><span className="pk-order-title" title={`Giảm cả đơn ${vnd(draft.discount_vnd)} · giảm theo dòng ${vnd(draft.line_discount_vnd)}`}>Giảm giá</span><span className="pk-order-price">−{vnd(draft.discount_vnd + draft.line_discount_vnd)}</span></div>}
          {draft.shipping_fee_vnd > 0 && <div className="pk-order-line"><span className="pk-order-title">Phí giao hàng</span><span className="pk-order-price">{vnd(draft.shipping_fee_vnd)}</span></div>}
          <div className="pk-order-total"><span>Khách phải trả</span><strong>{vnd(draft.payable_vnd)}</strong></div>
          {recipient && draft.status === 'approved' ? (
            <form className="pk-order-edit" aria-label="Sửa người nhận trên đơn Sapo" onSubmit={(e) => { e.preventDefault(); void saveRecipient(draft.id); }}>
              <label>Tên người nhận<Input size="small" value={recipient.name} maxLength={100} onChange={(e) => setRecipient({ ...recipient, name: e.target.value })} /></label>
              <label>Số điện thoại<Input size="small" value={recipient.phone} maxLength={20} inputMode="tel" onChange={(e) => setRecipient({ ...recipient, phone: e.target.value })} /></label>
              <label>Địa chỉ giao hàng<Input.TextArea autoSize={{ minRows: 2, maxRows: 4 }} value={recipient.address} maxLength={300} placeholder="Để trống thì giữ địa chỉ đang có trên đơn" onChange={(e) => setRecipient({ ...recipient, address: e.target.value })} /></label>
              <label>Ghi chú<Input.TextArea autoSize={{ minRows: 1, maxRows: 3 }} value={recipient.note} maxLength={300} onChange={(e) => setRecipient({ ...recipient, note: e.target.value })} /></label>
              <div className="pk-order-edit-note">Sửa thẳng trên đơn Sapo, giữ nguyên mã đơn. Sản phẩm, số lượng, giảm giá vẫn sửa trên Sapo.</div>
              <div className="pk-order-acts">
                <Button size="small" type="primary" htmlType="submit" loading={busy} disabled={recipient.name.trim().length < 2 || recipient.phone.trim().length < 8}>Lưu lên Sapo</Button>
                <Button size="small" disabled={busy} onClick={() => setRecipient(null)}>Thôi</Button>
              </div>
            </form>
          ) : (
            <div className="pk-order-form pk-dim">
              <div>Người nhận: {draft.customer_name ?? 'Chưa có'} · {draft.customer_phone ?? 'Chưa có số'}</div>
              <div>Địa chỉ: {draft.address ?? 'Chưa có'}</div>
              {draft.note && <div>Ghi chú: {draft.note}</div>}
              {draft.status === 'draft' && draft.staff_edited && draft.source === 'bot' && <div>Nhân viên đã sửa đơn này, bot không ghi đè nữa.</div>}
              {draft.status === 'approved' && data.can_create && (
                <Button size="small" icon={<PencilSimple size={14} />} disabled={busy} style={{ marginTop: 6 }}
                  onClick={() => setRecipient({ name: draft.customer_name ?? '', phone: draft.customer_phone ?? '', address: draft.address ?? '', note: draft.note ?? '' })}>
                  Sửa người nhận
                </Button>
              )}
            </div>
          )}
          {draft.status === 'draft' && (
            <div className="pk-order-acts">
              {data.can_create && !draft.approving && <Button size="small" type="primary" onClick={onOpenBuilder}>Mở màn tạo đơn</Button>}
              {(!draft.approving || draft.approve_stale) && (
                <Popconfirm title="Huỷ đơn nháp này?" okText="Huỷ đơn nháp" cancelText="Không" onConfirm={() => void cancel()}>
                  <Button size="small" danger disabled={busy}>Huỷ</Button>
                </Popconfirm>
              )}
            </div>
          )}
        </div>
      )}

      {draft?.status === 'approved' && (
        <UpsellCard convId={convId} order={draft} canCreate={data.can_create} onInsert={onInsert}
          locationName={data.locations.find((l) => l.id === draft.location_id)?.name ?? null}
          onDraftMade={() => { reload(); onChanged(); onOpenBuilder(); }} />
      )}

      {data.can_order && data.cart.length > 0 && (!draft || draft.status !== 'draft') && (
        <div className="pk-order-box">
          <div className="pk-order-head"><strong>Giỏ bot đang dựng</strong><span className="pk-dim">chưa thành đơn nháp</span></div>
          <ul className="pk-order-lines">
            {data.cart.map((l) => (
              <li key={l.variant_id} className="pk-order-line"><span className="pk-order-title" title={l.title}>{l.title}</span><span className="pk-order-qty">x{l.qty}</span><span className="pk-order-price">{vnd(l.price_vnd * l.qty)}</span></li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
