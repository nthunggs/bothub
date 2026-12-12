// Sapo ở trang Kết nối (/connect?kenh=sapo, chỉ Quản trị): kết nối Sapo API, thêm nhiều kết nối, kiểm kết nối. Khoá chỉ gửi lên máy chủ, không hiện lại.
// Bot (Cài đặt bot → Bot và nguồn giá) vẫn chọn cửa hàng Sapo như cũ; đổi khoá ở đây thì ghi theo vào bot cùng cửa hàng.
import { Button, Input, Modal } from 'antd';
import { useEffect, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { fmtDateTime } from '../../lib';
import { ConfirmModal, EmptyPanel, Field, LoadState, Panel, useNotify } from './bot-kit';

interface Check {
  ok: boolean;
  note: string | null;
}
interface SapoConn {
  id: number;
  name: string;
  store: string;
  key_tail: string;
  bots: number;
  last_check_at: string | null;
  last_check_ok: boolean | null;
  last_check_note: string | null;
}
interface View {
  sapo: SapoConn[];
  check?: Check | null;
}

/** Dòng trạng thái lần kiểm gần nhất của một kết nối (dùng chung với khối quảng cáo ở trang Kết nối). */
export function ConnStatus({ at, ok, note }: { at: string | null; ok: boolean | null; note: string | null }) {
  if (!at) return <small className="pk-bot-muted">Chưa kiểm</small>;
  return (
    <small className={ok ? 'pk-bot-ok' : 'pk-bot-err'}>
      {note ?? (ok ? 'Kết nối được' : 'Chưa kết nối được')} · {fmtDateTime(at)}
    </small>
  );
}

function SapoForm({ row, onClose, onSaved }: { row: SapoConn | null; onClose: () => void; onSaved: (v: View) => void }) {
  const toast = useNotify();
  const [name, setName] = useState(row?.name ?? '');
  const [store, setStore] = useState(row?.store ?? '');
  const [apiKey, setApiKey] = useState('');
  const [apiPassword, setApiPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const keysOk = row ? (apiKey === '') === (apiPassword === '') : apiKey.length >= 4 && apiPassword.length >= 4;
  const canSave = name.trim() !== '' && (row ? true : store.trim() !== '') && keysOk;

  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      const body = row ? { name: name.trim(), ...(apiKey ? { apiKey, apiPassword } : {}) } : { name: name.trim(), store: store.trim(), apiKey, apiPassword };
      const v = await api<View>(row ? `/data-connections/sapo/${row.id}` : '/data-connections/sapo', { method: row ? 'PATCH' : 'POST', body });
      onSaved(v);
      if (v.check) toast(v.check.note ?? (v.check.ok ? 'Kết nối được' : 'Đã lưu nhưng chưa kết nối được'), v.check.ok ? 'ok' : 'error');
      else toast('Đã lưu');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open centered className="pk-bot-modal" title={row ? 'Sửa kết nối Sapo' : 'Thêm kết nối Sapo'} onCancel={onClose} destroyOnClose
      footer={<><Button onClick={onClose}>Huỷ</Button><Button type="primary" loading={busy} disabled={!canSave} onClick={() => void submit()}>Lưu và kiểm kết nối</Button></>}>
      <Field label="Tên gọi" hint="Tên để bạn nhận ra kết nối này trong botHub.">
        <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Cửa hàng Sapo" hint="Tên cửa hàng hoặc địa chỉ trang quản trị, dạng https://<tên cửa hàng>.mysapo.net. Không đổi được sau khi tạo.">
        <Input value={store} disabled={!!row} maxLength={200} placeholder="https://<tên cửa hàng>.mysapo.net" onChange={(e) => setStore(e.target.value)} />
      </Field>
      <Field label="API key" hint={row ? `Đang lưu khoá kết thúc bằng ${row.key_tail || '…'}. Để trống nếu không đổi.` : 'Lấy trong Sapo: Cấu hình → Ứng dụng → Ứng dụng riêng → tạo ứng dụng, cấp quyền đọc Đơn hàng, Sản phẩm, Khách hàng, Kho.'}>
        <Input.Password autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
      </Field>
      <Field label="Mật khẩu API" hint={row ? 'Đổi khoá thì nhập cả API key và mật khẩu API.' : 'Ở cùng trang với API key.'}>
        <Input.Password autoComplete="off" value={apiPassword} onChange={(e) => setApiPassword(e.target.value)} />
      </Field>
      {row && row.bots > 0 && <p className="pk-bot-sub">Đổi khoá ở đây thì {row.bots} bot đang dùng cửa hàng này cũng dùng khoá mới.</p>}
    </Modal>
  );
}

/** Khối kết nối Sapo. `onChanged` báo trang Kết nối cập nhật nhãn trạng thái sau mỗi thay đổi. */
export function SapoConnectionsSection({ onChanged }: { onChanged?: () => void }) {
  const toast = useNotify();
  const s = useApi<View>('/data-connections');
  const [view, setView] = useState<View | null>(null);
  const [editing, setEditing] = useState<{ row: SapoConn | null } | null>(null);
  const [removing, setRemoving] = useState<{ id: number; name: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (s.data) setView(s.data);
  }, [s.data]);

  const run = async (key: string, path: string, method: 'POST' | 'DELETE', body?: unknown): Promise<void> => {
    setBusy(key);
    try {
      const v = await api<View>(path, { method, ...(body === undefined ? {} : { body }) });
      setView(v);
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
        {view && (
            <Panel title="Sapo API" flush extra={<Button type="primary" onClick={() => setEditing({ row: null })}>Thêm kết nối Sapo</Button>}>
              {view.sapo.length === 0 ? (
                <EmptyPanel title="Chưa có kết nối Sapo" text="Kết nối để botHub đọc đơn hàng, sản phẩm và doanh thu của cửa hàng." />
              ) : (
                view.sapo.map((c) => (
                  <div key={c.id} className="pk-bot-row">
                    <div className="pk-bot-row-main">
                      <strong>{c.name}</strong>
                      <small className="pk-bot-muted">{c.store}.mysapo.net · khoá kết thúc bằng {c.key_tail || '…'} · {c.bots ? `${c.bots} bot đang dùng` : 'chưa bot nào dùng'}</small>
                      <ConnStatus at={c.last_check_at} ok={c.last_check_ok} note={c.last_check_note} />
                    </div>
                    <div className="pk-bot-row-actions">
                      <Button loading={busy === `sapo-check-${c.id}`} onClick={() => void run(`sapo-check-${c.id}`, `/data-connections/sapo/${c.id}/check`, 'POST', {})}>Kiểm kết nối</Button>
                      <Button onClick={() => setEditing({ row: c })}>Sửa</Button>
                      <Button danger onClick={() => setRemoving({ id: c.id, name: c.name })}>Xoá</Button>
                    </div>
                  </div>
                ))
              )}
            </Panel>
        )}
      </LoadState>

      {editing && <SapoForm row={editing.row} onClose={() => setEditing(null)} onSaved={(v) => { setView(v); setEditing(null); onChanged?.(); }} />}
      {removing && (
        <ConfirmModal title={`Xoá kết nối "${removing.name}"?`} confirmLabel="Xoá" danger busy={busy === 'remove'} onCancel={() => setRemoving(null)}
          onConfirm={() => void run('remove', `/data-connections/sapo/${removing.id}`, 'DELETE').then(() => setRemoving(null))}>
          <p>botHub sẽ ngừng đọc doanh thu của cửa hàng này. Dữ liệu trên Sapo không bị ảnh hưởng.</p>
        </ConfirmModal>
      )}
    </>
  );
}
