// Shopify ở trang Kết nối (/connect?kenh=shopify, chỉ Quản trị): kết nối cửa hàng Shopify để botHub đọc mô tả sản phẩm theo SKU khi tư vấn.
// Khoá chỉ gửi lên máy chủ, không hiện lại. Cửa hàng nào làm nguồn thì chọn ở Cài đặt bot → Thành phần và hướng dẫn sử dụng.
import { Button, Input, Modal, Segmented } from 'antd';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errMsg, useApi } from '../../api';
import { ConfirmModal, EmptyPanel, Field, LoadState, Panel, useNotify } from './bot-kit';
import { ConnStatus } from './sapo-connections';

type AuthKind = 'client' | 'token';
interface Check {
  ok: boolean;
  note: string | null;
}
export interface ShopifyConn {
  id: number;
  name: string;
  domain: string;
  auth_kind: AuthKind | null;
  facts_source: boolean;
  last_check_at: string | null;
  last_check_ok: boolean | null;
  last_check_note: string | null;
}
interface View {
  shopify: ShopifyConn[];
  check?: Check | null;
}

const AUTH_LABEL: Record<AuthKind, string> = { client: 'Client ID và Client secret', token: 'Admin API access token' };
/** Kiểm sơ bộ ở trình duyệt, máy chủ kiểm lại: nhận cả địa chỉ dán kèm https:// và đường dẫn, hoặc chỉ tên cửa hàng */
export function shopDomainOf(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '');
  const domain = host && !host.includes('.') ? `${host}.myshopify.com` : host;
  return /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain) ? domain : null;
}

function ShopifyForm({ row, onClose, onSaved }: { row: ShopifyConn | null; onClose: () => void; onSaved: (v: View) => void }) {
  const toast = useNotify();
  const [name, setName] = useState(row?.name ?? '');
  const [domain, setDomain] = useState(row?.domain ?? '');
  const [kind, setKind] = useState<AuthKind>(row?.auth_kind ?? 'client');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const filled = kind === 'client' ? clientId.trim() !== '' && clientSecret.trim() !== '' : token.trim() !== '';
  const half = kind === 'client' && (clientId.trim() === '') !== (clientSecret.trim() === '');
  const domainOk = row ? true : shopDomainOf(domain) !== null;
  // Sửa: để trống khoá là giữ khoá đang lưu; thêm mới thì phải có khoá
  const canSave = name.trim() !== '' && domainOk && !half && (row ? true : filled);

  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      const keys = !filled ? {} : kind === 'client' ? { client_id: clientId.trim(), client_secret: clientSecret.trim() } : { token: token.trim() };
      const body = row ? { name: name.trim(), ...keys } : { name: name.trim(), domain: shopDomainOf(domain), ...keys };
      const v = await api<View>(row ? `/data-connections/shopify/${row.id}` : '/data-connections/shopify', { method: row ? 'PATCH' : 'POST', body });
      onSaved(v);
      if (v.check) toast(v.check.note ?? (v.check.ok ? 'Kết nối được' : 'Đã lưu nhưng chưa kết nối được'), v.check.ok ? 'ok' : 'error');
      else toast('Đã lưu');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const keep = row ? ' Để trống nếu không đổi.' : '';
  return (
    <Modal open centered className="pk-bot-modal" title={row ? 'Sửa kết nối Shopify' : 'Thêm kết nối Shopify'} onCancel={onClose} destroyOnClose
      footer={<><Button onClick={onClose}>Huỷ</Button><Button type="primary" loading={busy} disabled={!canSave} onClick={() => void submit()}>Lưu và kiểm kết nối</Button></>}>
      <Field label="Tên gọi" hint="Tên để bạn nhận ra kết nối này trong botHub.">
        <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Tên miền cửa hàng" hint="Dạng <tên cửa hàng>.myshopify.com (xem ở Shopify admin › Settings › Domains). Không đổi được sau khi tạo.">
        <Input value={domain} disabled={!!row} maxLength={200} placeholder="ten-cua-hang.myshopify.com" status={!row && domain.trim() !== '' && !domainOk ? 'error' : undefined} onChange={(e) => setDomain(e.target.value)} />
      </Field>
      <Field label="Cách xác thực" hint="App tạo ở Dev Dashboard dùng Client ID và Client secret. Token chỉ dành cho app đã tạo sẵn từ trước trong trang quản trị Shopify.">
        <Segmented<AuthKind> value={kind} options={[{ value: 'client', label: AUTH_LABEL.client }, { value: 'token', label: AUTH_LABEL.token }]} onChange={setKind} />
      </Field>
      {kind === 'client' ? (
        <>
          <Field label="Client ID" hint={`Ở Dev Dashboard › app › Settings.${keep}`}>
            <Input autoComplete="off" value={clientId} maxLength={120} onChange={(e) => setClientId(e.target.value)} />
          </Field>
          <Field label="Client secret" hint={`Ở cùng chỗ với Client ID nhưng bị che: bấm hiện rồi mới chép, thường bắt đầu bằng shpss_. Được lưu mã hoá và không hiện lại.${row ? ' Đổi khoá thì nhập cả hai ô.' : ''}`}>
            <Input.Password autoComplete="off" value={clientSecret} maxLength={300} onChange={(e) => setClientSecret(e.target.value)} />
          </Field>
        </>
      ) : (
        <Field label="Admin API access token" hint={`Bắt đầu bằng shpat_. Được lưu mã hoá và không hiện lại.${keep}`}>
          <Input.Password autoComplete="off" value={token} maxLength={300} onChange={(e) => setToken(e.target.value)} />
        </Field>
      )}
      <p className="pk-bot-sub">App chỉ cần quyền read_products. Các bước tạo app nằm ở tab Hướng dẫn.</p>
    </Modal>
  );
}

/** Khối kết nối Shopify. `onChanged` báo trang Kết nối cập nhật nhãn trạng thái sau mỗi thay đổi. */
export function ShopifyConnectionsSection({ onChanged }: { onChanged?: () => void }) {
  const toast = useNotify();
  const s = useApi<View>('/data-connections');
  const [list, setList] = useState<ShopifyConn[] | null>(null);
  const [editing, setEditing] = useState<{ row: ShopifyConn | null } | null>(null);
  const [removing, setRemoving] = useState<ShopifyConn | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (s.data) setList(s.data.shopify ?? []);
  }, [s.data]);

  const run = async (key: string, path: string, method: 'POST' | 'DELETE'): Promise<void> => {
    setBusy(key);
    try {
      const v = await api<View>(path, { method, ...(method === 'POST' ? { body: {} } : {}) });
      setList(v.shopify);
      onChanged?.();
      if (v.check) toast(v.check.note ?? (v.check.ok ? 'Kết nối được' : 'Chưa kết nối được'), v.check.ok ? 'ok' : 'error');
      else toast(method === 'DELETE' ? 'Đã xoá' : 'Đã lưu');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <LoadState loading={s.loading} error={s.error} onRetry={s.reload}>
        {list && (
          <Panel title="Cửa hàng Shopify" flush extra={<Button type="primary" onClick={() => setEditing({ row: null })}>Thêm kết nối Shopify</Button>}>
            {list.length === 0 ? (
              <EmptyPanel title="Chưa có kết nối Shopify" text="Kết nối để botHub đọc mô tả sản phẩm của cửa hàng (thành phần, cách dùng, công dụng, lưu ý) theo SKU khi tư vấn. botHub chỉ đọc chữ, không tải ảnh và không ghi gì lên Shopify." />
            ) : (
              list.map((c) => (
                <div key={c.id} className="pk-bot-row">
                  <div className="pk-bot-row-main">
                    <strong>{c.name}</strong>
                    <small className="pk-bot-muted">
                      {c.domain} · {c.auth_kind ? `xác thực bằng ${AUTH_LABEL[c.auth_kind]}` : 'khoá đã lưu không đọc được, hãy nhập lại'} · {c.facts_source ? 'đang là nguồn tư vấn của bot' : 'chưa chọn làm nguồn tư vấn'}
                    </small>
                    <ConnStatus at={c.last_check_at} ok={c.last_check_ok} note={c.last_check_note} />
                  </div>
                  <div className="pk-bot-row-actions">
                    <Button loading={busy === `check-${c.id}`} onClick={() => void run(`check-${c.id}`, `/data-connections/shopify/${c.id}/check`, 'POST')}>Kiểm kết nối</Button>
                    <Button onClick={() => setEditing({ row: c })}>Sửa</Button>
                    <Button danger onClick={() => setRemoving(c)}>Xoá</Button>
                  </div>
                </div>
              ))
            )}
          </Panel>
        )}
      </LoadState>
      {list && list.length > 0 && !list.some((c) => c.facts_source) && (
        <p className="pk-bot-muted">Đã có kết nối nhưng bot chưa dùng. Chọn cửa hàng làm nguồn ở <Link to="/bot/cai-dat">Cài đặt bot → Thành phần và hướng dẫn sử dụng</Link>.</p>
      )}

      {editing && <ShopifyForm row={editing.row} onClose={() => setEditing(null)} onSaved={(v) => { setList(v.shopify); setEditing(null); onChanged?.(); }} />}
      {removing && (
        <ConfirmModal title={`Xoá kết nối "${removing.name}"?`} confirmLabel="Xoá" danger busy={busy === 'remove'} onCancel={() => setRemoving(null)}
          onConfirm={() => void run('remove', `/data-connections/shopify/${removing.id}`, 'DELETE').then(() => setRemoving(null))}>
          <p>Khoá đã lưu sẽ bị xoá khỏi botHub{removing.facts_source ? ', và bot thôi lấy mô tả từ cửa hàng này (trở về mô tả Sapo)' : ''}. Dữ liệu trên Shopify không bị ảnh hưởng.</p>
        </ConfirmModal>
      )}
    </>
  );
}
