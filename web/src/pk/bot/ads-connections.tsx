// Quảng cáo (qua MCP) ở trang Kết nối (/connect?kenh=quang-cao): đăng nhập Meta, TikTok hoặc dán mã truy cập Meta, chọn tài khoản quảng cáo được đọc số liệu.
// Chỉ Quản trị. Mã truy cập chỉ gửi lên máy chủ, không hiện lại. Máy chủ chuyển về đây kèm ?qc=<kết quả> sau khi đăng nhập.
import { Button, Input, Modal, Select, Switch } from 'antd';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, errMsg, useApi } from '../../api';
import { ConfirmModal, EmptyPanel, Field, LoadState, Panel, useNotify } from './bot-kit';
import { ConnStatus as Status } from './sapo-connections';

interface AdsAccount {
  id: number;
  external_id: string;
  name: string;
  business_name: string | null;
  currency: string | null;
  status: string | null;
  queryable: boolean;
  note: string | null;
  enabled: boolean;
  last_sync_at: string | null;
  last_sync_ok: boolean | null;
  last_sync_note: string | null;
}
interface AdsConn {
  id: number;
  label: string;
  server_url: string;
  is_default_server: boolean;
  auth_kind: 'token' | 'meta_login' | 'mcp_oauth';
  token_set_at: string;
  platform: 'meta' | 'tiktok';
  last_check_at: string | null;
  last_check_ok: boolean | null;
  last_check_note: string | null;
  accounts: AdsAccount[];
}
interface View {
  ads: AdsConn[];
  default_ads_server: string;
  check?: { ok: boolean; note: string | null } | null;
  sync?: { ok: boolean; rows: number; ads: number; note: string | null } | null;
}

type Editing = { kind: 'ads'; row: AdsConn | null } | { kind: 'login'; platform: 'meta' | 'tiktok' } | null;

const PLATFORM_LABEL: Record<string, string> = { meta: 'Meta', tiktok: 'TikTok' };

/** Mã dài hạn của Meta dùng được khoảng 60 ngày kể từ lúc đăng nhập */
const LOGIN_TOKEN_DAYS = 60;
const LOGIN_WARN_DAYS = 50;
const daysSince = (iso: string): number => Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
const LOGIN_RESULT: Record<string, { text: string; ok: boolean }> = {
  ok: { text: 'Đã đăng nhập Meta và đọc được danh sách tài khoản quảng cáo. Bật tài khoản cần đọc số liệu ở bên dưới', ok: true },
  chua_doc_duoc: { text: 'Đã đăng nhập Meta nhưng chưa đọc được tài khoản quảng cáo. Xem dòng trạng thái của kết nối để biết lý do', ok: false },
  huy: { text: 'Chưa đăng nhập xong: bạn đã huỷ hoặc Meta không cấp quyền', ok: false },
  loi: { text: 'Đăng nhập Meta lỗi, thử lại sau ít phút', ok: false },
  khong_co_quyen: { text: 'Chỉ Quản trị kết nối được quảng cáo', ok: false },
  ok_mcp: { text: 'Đã đăng nhập và kết nối được máy chủ MCP', ok: true },
};

function AdsForm({ row, defaultServer, onClose, onSaved }: { row: AdsConn | null; defaultServer: string; onClose: () => void; onSaved: (v: View) => void }) {
  const toast = useNotify();
  const [label, setLabel] = useState(row?.label ?? '');
  const [token, setToken] = useState('');
  const [server, setServer] = useState(row?.server_url ?? defaultServer);
  const [busy, setBusy] = useState(false);
  const canSave = label.trim() !== '' && (row ? token === '' || token.length >= 20 : token.length >= 20) && server.trim() !== '';

  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      const body: Record<string, unknown> = { label: label.trim() };
      if (token) body.token = token;
      if (!row || server.trim() !== row.server_url) body.server_url = server.trim();
      const v = await api<View>(row ? `/data-connections/ads/${row.id}` : '/data-connections/ads', { method: row ? 'PATCH' : 'POST', body });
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
    <Modal open centered className="pk-bot-modal" title={row ? 'Sửa kết nối quảng cáo' : 'Thêm kết nối quảng cáo Meta'} onCancel={onClose} destroyOnClose
      footer={<><Button onClick={onClose}>Huỷ</Button><Button type="primary" loading={busy} disabled={!canSave} onClick={() => void submit()}>Lưu và kiểm kết nối</Button></>}>
      <Field label="Tên gọi" hint="Ví dụ tên doanh nghiệp hoặc tên người quản lý tài khoản quảng cáo.">
        <Input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      <Field label="Mã truy cập (access token)" hint={row ? 'Để trống nếu không đổi. Mã được mã hoá khi lưu và không hiện lại.' : 'Mã của tài khoản hệ thống vai Employee trong Meta Business, có quyền ads_read và ads_mcp_management, và được gán các tài khoản quảng cáo cần đọc. Mã được mã hoá khi lưu và không hiện lại.'}>
        <Input.Password autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
      </Field>
      <Field label="Máy chủ MCP" hint="Mặc định là máy chủ MCP quảng cáo chính thức của Meta. Chỉ đổi khi bạn dùng một máy chủ MCP khác có cùng bộ công cụ.">
        <Input value={server} maxLength={300} onChange={(e) => setServer(e.target.value)} />
      </Field>
      <p className="pk-bot-sub">botHub chỉ đọc số liệu: chi phí, hiển thị, hội thoại, đơn và mẫu quảng cáo. Không tạo, sửa hay bật tắt quảng cáo.</p>
    </Modal>
  );
}

/** Hỏi tên kết nối (và app Meta khi có hơn một) rồi chuyển sang trang đăng nhập của Meta. */
function LoginForm({ platform, onClose }: { platform: 'meta' | 'tiktok'; onClose: () => void }) {
  const toast = useNotify();
  const isMeta = platform === 'meta';
  const apps = useApi<{ apps: { key: string; label: string }[] }>(isMeta ? '/channels/meta/apps' : null);
  const [label, setLabel] = useState('');
  const [app, setApp] = useState('legacy');
  const [busy, setBusy] = useState(false);
  const list = apps.data?.apps ?? [];
  useEffect(() => {
    if (list.length && !list.some((a) => a.key === app)) setApp(list[0]!.key);
  }, [list, app]);
  const go = async (): Promise<void> => {
    if (isMeta) {
      window.location.href = `/api/channels/meta/ads-connect?${new URLSearchParams({ app, label: label.trim() }).toString()}`;
      return;
    }
    setBusy(true);
    try {
      const r = await api<{ url: string }>('/data-connections/ads/login/start', { method: 'POST', body: { platform, label: label.trim() } });
      window.location.href = r.url;
    } catch (e) {
      toast(errMsg(e), 'error');
      setBusy(false);
    }
  };
  return (
    <Modal open centered className="pk-bot-modal" title={`Đăng nhập ${PLATFORM_LABEL[platform]}`} onCancel={onClose} destroyOnClose
      footer={<><Button onClick={onClose}>Huỷ</Button><Button type="primary" loading={busy} disabled={!label.trim() || (isMeta && list.length === 0)} onClick={() => void go()}>Sang trang đăng nhập {PLATFORM_LABEL[platform]}</Button></>}>
      <Field label="Tên gọi" hint="Ví dụ tên doanh nghiệp hoặc tên người quản lý tài khoản quảng cáo.">
        <Input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      {isMeta && list.length > 1 && (
        <Field label="App Meta dùng để đăng nhập">
          <Select value={app} onChange={setApp} options={list.map((a) => ({ value: a.key, label: a.label }))} />
        </Field>
      )}
      {isMeta && list.length > 0 && (
        <p className="pk-bot-sub">Trước lần đầu: trên Meta for Developers, mở app này › Trường hợp sử dụng › Thêm trường hợp sử dụng, chọn &quot;Tạo và quản lý quảng cáo bằng Máy chủ MCP cho quảng cáo&quot;. Thiếu bước này Meta báo quyền ads_mcp_management không hợp lệ và không cho đăng nhập.</p>
      )}
      {isMeta && apps.data && list.length === 0 && <p className="pk-bot-err">Máy chủ chưa cấu hình app Meta nên chưa đăng nhập được. Dùng cách dán mã truy cập.</p>}
      {isMeta ? (
        <p className="pk-bot-sub">Bạn đăng nhập bằng tài khoản Facebook có quyền xem tài khoản quảng cáo và bấm đồng ý cấp quyền đọc. botHub chỉ đọc số liệu. Mã dùng được khoảng {LOGIN_TOKEN_DAYS} ngày, hết hạn thì bấm Đăng nhập lại.</p>
      ) : (
        <p className="pk-bot-sub">Bạn đăng nhập bằng tài khoản TikTok for Business có quyền xem tài khoản quảng cáo và bấm đồng ý. botHub kết nối tới máy chủ MCP quảng cáo chính thức của TikTok và tự làm mới mã khi sắp hết hạn.</p>
      )}
    </Modal>
  );
}

/** Khối kết nối quảng cáo. `onChanged` báo trang Kết nối cập nhật nhãn trạng thái sau mỗi thay đổi. */
export function AdsConnectionsSection({ onChanged }: { onChanged?: () => void }) {
  const toast = useNotify();
  const [params, setParams] = useSearchParams();
  const s = useApi<View>('/data-connections');
  const [view, setView] = useState<View | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [removing, setRemoving] = useState<{ id: number; name: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (s.data) setView(s.data);
  }, [s.data]);

  // Vừa quay về từ trang đăng nhập Meta hoặc TikTok: báo kết quả một lần rồi bỏ tham số khỏi địa chỉ
  useEffect(() => {
    const qc = params.get('qc');
    if (!qc) return;
    const r = LOGIN_RESULT[qc];
    if (r) toast(r.text, r.ok ? 'ok' : 'error');
    const next = new URLSearchParams(params);
    next.delete('qc');
    setParams(next, { replace: true });
  }, [params, setParams, toast]);

  /** Gọi một thao tác, cập nhật màn theo phản hồi và báo kết quả kiểm hoặc đồng bộ nếu có */
  const run = async (key: string, path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown): Promise<void> => {
    setBusy(key);
    try {
      const v = await api<View>(path, { method, ...(body === undefined ? {} : { body }) });
      setView(v);
      onChanged?.();
      if (v.check) toast(v.check.note ?? (v.check.ok ? 'Kết nối được' : 'Chưa kết nối được'), v.check.ok ? 'ok' : 'error');
      else if (v.sync) toast(v.sync.ok ? `Đã đồng bộ ${v.sync.ads} quảng cáo trong 7 ngày gần nhất` : v.sync.note ?? 'Đồng bộ lỗi', v.sync.ok ? 'ok' : 'error');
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
            <Panel title="Quảng cáo (qua MCP)" flush extra={<div className="pk-bot-copy-row"><Button onClick={() => setEditing({ kind: 'ads', row: null })}>Dán mã truy cập Meta</Button><Button onClick={() => setEditing({ kind: 'login', platform: 'tiktok' })}>Đăng nhập TikTok</Button><Button type="primary" onClick={() => setEditing({ kind: 'login', platform: 'meta' })}>Đăng nhập Meta</Button></div>}>
              {view.ads.length === 0 ? (
                <EmptyPanel title="Chưa có kết nối quảng cáo" text="Kết nối để botHub đọc chi phí và kết quả của từng quảng cáo, đặt cạnh đơn hàng thật. Bấm Đăng nhập Meta hoặc Đăng nhập TikTok, hoặc dán mã truy cập Meta của tài khoản hệ thống. Mỗi lần đăng nhập là một kết nối; thêm được nhiều kết nối." />
              ) : (
                view.ads.map((c) => (
                  <div key={c.id} className="pk-bot-conn">
                    <div className="pk-bot-row">
                      <div className="pk-bot-row-main">
                        <strong>{c.label} <small className="pk-bot-muted">{PLATFORM_LABEL[c.platform] ?? c.platform}</small></strong>
                        <small className="pk-bot-muted">{c.platform === 'meta' && c.is_default_server ? 'Máy chủ MCP chính thức của Meta' : c.server_url}{c.auth_kind === 'token' ? ' · mã truy cập dán tay' : ` · đăng nhập ${daysSince(c.token_set_at)} ngày trước`}</small>
                        {c.auth_kind === 'meta_login' && daysSince(c.token_set_at) >= LOGIN_WARN_DAYS && <small className="pk-bot-err">Mã sắp hết hạn (khoảng {LOGIN_TOKEN_DAYS} ngày kể từ lúc đăng nhập). Bấm Đăng nhập lại.</small>}
                        <Status at={c.last_check_at} ok={c.last_check_ok} note={c.last_check_note} />
                      </div>
                      <div className="pk-bot-row-actions">
                        <Button loading={busy === `ads-refresh-${c.id}`} onClick={() => void run(`ads-refresh-${c.id}`, `/data-connections/ads/${c.id}/refresh`, 'POST', {})}>Đọc lại tài khoản</Button>
                        {c.auth_kind === 'meta_login' && <Button onClick={() => { window.location.href = `/api/channels/meta/ads-connect?connection=${c.id}`; }}>Đăng nhập lại</Button>}
                        {c.auth_kind === 'mcp_oauth' && c.platform === 'tiktok' && <Button loading={busy === `relogin-${c.id}`} onClick={() => { setBusy(`relogin-${c.id}`); api<{ url: string }>('/data-connections/ads/login/start', { method: 'POST', body: { platform: 'tiktok', label: c.label, connection_id: c.id } }).then((r) => { window.location.href = r.url; }).catch((e: unknown) => { toast(errMsg(e), 'error'); setBusy(null); }); }}>Đăng nhập lại</Button>}
                        <Button onClick={() => setEditing({ kind: 'ads', row: c })}>Sửa</Button>
                        <Button danger onClick={() => setRemoving({ id: c.id, name: c.label })}>Xoá</Button>
                      </div>
                    </div>
                    {c.platform !== 'meta' ? null : c.accounts.length === 0 ? (
                      <p className="pk-bot-sub pk-bot-conn-empty">Chưa thấy tài khoản quảng cáo nào. Kiểm lại quyền của mã truy cập rồi bấm Đọc lại tài khoản.</p>
                    ) : (
                      <ul className="pk-bot-found pk-bot-conn-accounts">
                        {c.accounts.map((a) => (
                          <li key={a.id}>
                            <span className="pk-bot-row-main">
                              <span>{a.name} <small className="pk-bot-muted">{a.external_id}{a.business_name ? ` · ${a.business_name}` : ''}{a.currency ? ` · ${a.currency}` : ''}</small></span>
                              {!a.queryable ? (
                                <small className="pk-bot-err">{a.note ?? 'Meta chưa cho đọc tài khoản này'}</small>
                              ) : a.enabled ? (
                                <Status at={a.last_sync_at} ok={a.last_sync_ok} note={a.last_sync_at ? (a.last_sync_ok ? 'Đã đồng bộ' : a.last_sync_note) : null} />
                              ) : (
                                <small className="pk-bot-muted">Chưa bật: botHub không đọc số liệu của tài khoản này</small>
                              )}
                            </span>
                            <span className="pk-bot-row-actions">
                              {a.enabled && <Button size="small" loading={busy === `acc-sync-${a.id}`} onClick={() => void run(`acc-sync-${a.id}`, `/data-connections/ads/accounts/${a.id}/sync`, 'POST', {})}>Đồng bộ ngay</Button>}
                              <Switch checked={a.enabled} disabled={!a.queryable} loading={busy === `acc-${a.id}`} onChange={(val) => void run(`acc-${a.id}`, `/data-connections/ads/accounts/${a.id}`, 'PATCH', { enabled: val })} aria-label={`Đọc số liệu tài khoản ${a.name}`} />
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))
              )}
            </Panel>
        )}
      </LoadState>

      {editing?.kind === 'login' && <LoginForm platform={editing.platform} onClose={() => setEditing(null)} />}
      {editing?.kind === 'ads' && view && <AdsForm row={editing.row} defaultServer={view.default_ads_server} onClose={() => setEditing(null)} onSaved={(v) => { setView(v); setEditing(null); onChanged?.(); }} />}
      {removing && (
        <ConfirmModal title={`Xoá kết nối "${removing.name}"?`} confirmLabel="Xoá" danger busy={busy === 'remove'} onCancel={() => setRemoving(null)}
          onConfirm={() => void run('remove', `/data-connections/ads/${removing.id}`, 'DELETE').then(() => setRemoving(null))}>
          <p>Số liệu quảng cáo đã đồng bộ qua kết nối này cũng bị xoá khỏi botHub. Quảng cáo trên Meta, TikTok không bị ảnh hưởng.</p>
        </ConfirmModal>
      )}
    </>
  );
}
