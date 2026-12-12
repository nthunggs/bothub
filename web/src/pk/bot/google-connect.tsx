// Thẻ Google Business ở Kết nối kênh: cấu hình OAuth client (Quản trị), nút đăng nhập Google, hộp chọn địa điểm để thêm thành gian, đồng bộ đánh giá ngay,
// bảng gian Google (số đánh giá đã nhập, hai quyền tự động, gỡ gian).
import { Alert, Button, Dropdown, Input, Modal, Popconfirm, Select, Switch, Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ArrowsClockwise, DotsThree } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, errMsg, useApi } from '../../api';
import type { Bot, PageItem } from '../../types';
import { timeAgo } from '../../lib';
import { PageLogoImg, pageLogoSrc } from '../page-avatar-img';
import { ConfirmModal, useNotify } from './bot-kit';

export interface GoogleStatus {
  enabled: boolean;
  redirect_uri: string;
  logins: { sub: string; email: string | null; name: string | null; updatedAt: string }[];
}
interface OAuthConfig {
  configured: boolean;
  source: 'ui' | 'env' | null;
  client_id: string | null;
  saved_at: string | null;
  saved_by: string | null;
  env_configured: boolean;
  redirect_uri: string;
}
interface GoogleLocation {
  external_id: string;
  title: string;
  address: string;
  sub: string;
  email: string | null;
  has_review_link: boolean;
  page_id: number | null;
}

const RESULT: Record<string, string> = {
  chua_bat: 'Chưa cấu hình OAuth Google: nhập Client ID và Client secret ở Connect → Google Business → tab Cấu hình',
  het_han: 'Phiên nối đã hết hạn, bấm nối lại',
  khong_co_quyen: 'Chỉ Quản trị được nối Google Business',
  huy: 'Đã huỷ nối Google Business',
  thieu_quyen: 'Chưa cấp quyền quản lý Business Profile: nối lại và tích ô quyền đó',
  loi: 'Google báo lỗi khi nối, thử lại sau',
};

/** Đọc kết quả nối do máy chủ gắn lên địa chỉ khi Google chuyển về (?google=ok…), báo rồi mở hộp chọn địa điểm. */
export function useGoogleConnectResult(onConnected: () => void): void {
  const [params, setParams] = useSearchParams();
  const toast = useNotify();
  useEffect(() => {
    const r = params.get('google');
    if (!r) return;
    if (r === 'ok') {
      const n = Number(params.get('cap_nhat') ?? 0);
      toast(n > 0 ? `Đã nối Google Business và cập nhật quyền cho ${n} gian` : 'Đã nối Google Business. Chọn địa điểm muốn nhận đánh giá');
      onConnected();
    } else toast(RESULT[r] ?? 'Nối Google Business không thành công', 'error');
    // Chỉ bỏ các tham số kết quả nối, giữ nền tảng và tab đang mở trên trang Kết nối kênh
    const next = new URLSearchParams(params);
    next.delete('google');
    next.delete('cap_nhat');
    setParams(next, { replace: true });
  }, [params, setParams, toast, onConnected]);
}

export function GoogleConnectButtons({ status, onAdd }: { status: GoogleStatus | null; onAdd: () => void }) {
  if (!status) return null;
  if (!status.enabled) {
    return <Button disabled title="Chưa cấu hình OAuth: nhập Client ID và Client secret ở khối Cấu hình OAuth ngay dưới">Nối Google Business</Button>;
  }
  return (
    <>
      <Button href="/api/channels/google/connect" title="Đăng nhập tài khoản Google quản lý các địa điểm để botHub đọc và trả lời đánh giá">Nối Google Business</Button>
      <Button type="primary" onClick={onAdd} disabled={status.logins.length === 0} title={status.logins.length ? undefined : 'Nối Google Business trước'}>Thêm địa điểm</Button>
    </>
  );
}

const fmtTime = (iso: string | null): string => (iso ? new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' }) : '');

/**
 * Khối "Cấu hình OAuth" (chỉ Quản trị): nhập Client ID và Client secret của OAuth client loại Ứng dụng web trên Google Cloud.
 * Máy chủ lưu secret mã hoá và không bao giờ trả lại; chỉ hiện Client ID che bớt, nguồn, lúc lưu, người lưu.
 */
export function GoogleOAuthConfig({ onChanged }: { onChanged: () => void }) {
  const toast = useNotify();
  const res = useApi<OAuthConfig>('/channels/google/oauth-config');
  const [editing, setEditing] = useState(false);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const cfg = res.data;
  if (!cfg) return res.error ? <Alert type="error" showIcon style={{ marginBottom: 8 }} message={res.error} /> : null;
  const open = editing || !cfg.configured;
  const done = (msg: string): void => {
    setEditing(false);
    setClientId('');
    setSecret('');
    toast(msg);
    res.reload();
    onChanged();
  };
  const save = (): void => {
    setBusy(true);
    api('/channels/google/oauth-config', { method: 'PUT', body: { client_id: clientId.trim(), client_secret: secret.trim() } })
      .then(() => done('Đã lưu cấu hình OAuth Google, dùng được ngay'))
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setBusy(false));
  };
  const remove = (): void => {
    setBusy(true);
    api('/channels/google/oauth-config', { method: 'DELETE' })
      .then(() => done('Đã xoá cấu hình OAuth trên giao diện'))
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setBusy(false));
  };
  const copy = (): void => {
    navigator.clipboard.writeText(cfg.redirect_uri).then(() => toast('Đã chép URI chuyển hướng'), () => toast('Trình duyệt không cho chép, bôi đen để chép', 'error'));
  };
  const sourceText = cfg.source === 'ui' ? `nhập trên giao diện${cfg.saved_by ? ` bởi ${cfg.saved_by}` : ''}${cfg.saved_at ? ` lúc ${fmtTime(cfg.saved_at)}` : ''}` : 'lấy từ biến môi trường của máy chủ';
  return (
    <div className="pk-g-oauth">
      <div className="pk-g-oauth-head">
        <b>Cấu hình OAuth</b>
        {cfg.configured
          ? <span className="pk-bot-muted"> · Client ID <code>{cfg.client_id}</code>, {sourceText}</span>
          : <span className="pk-bot-muted"> · chưa có, nút "Nối Google Business" đang khoá</span>}
        {cfg.configured && !editing && <Button size="small" type="link" onClick={() => setEditing(true)}>Sửa cấu hình</Button>}
      </div>
      {open && (
        <div className="pk-g-oauth-form">
          <div className="pk-bot-muted">
            Tạo ở Google Cloud → API và dịch vụ → Thông tin xác thực → ID ứng dụng khách OAuth, loại <b>Ứng dụng web</b>, khai báo URI chuyển hướng dưới đây.
            Màn hình xin phép OAuth phải ở trạng thái <b>In production</b>; để Thử nghiệm thì quyền hết hạn sau 7 ngày.
          </div>
          <div className="pk-bot-copy-row">
            <Input readOnly value={cfg.redirect_uri} aria-label="URI chuyển hướng cần khai báo" />
            <Button onClick={copy}>Chép</Button>
          </div>
          <div className="pk-bot-copy-row">
            <Input value={clientId} autoComplete="off" placeholder="Client ID (…apps.googleusercontent.com)" aria-label="Client ID" onChange={(e) => setClientId(e.target.value)} />
            <Input.Password value={secret} autoComplete="new-password" placeholder="Client secret" aria-label="Client secret" visibilityToggle={false} onChange={(e) => setSecret(e.target.value)} />
            <Button type="primary" loading={busy} disabled={!/\.apps\.googleusercontent\.com$/.test(clientId.trim()) || secret.trim().length < 10} onClick={save}>Lưu</Button>
            {cfg.configured && <Button disabled={busy} onClick={() => { setEditing(false); setClientId(''); setSecret(''); }}>Thôi</Button>}
          </div>
          {cfg.source === 'ui' && (
            <Popconfirm title="Xoá cấu hình OAuth trên giao diện?" description={cfg.env_configured ? 'Sau khi xoá, botHub dùng cấu hình trong biến môi trường.' : 'Sau khi xoá, không nối và không đồng bộ được Google tới khi nhập lại.'} okText="Xoá" cancelText="Thôi" onConfirm={remove}>
              <Button type="link" danger disabled={busy} style={{ alignSelf: 'flex-start', padding: 0 }}>Xoá cấu hình OAuth</Button>
            </Popconfirm>
          )}
        </div>
      )}
    </div>
  );
}

/** Ghi chú dưới tiêu đề thẻ: đã nối thì liệt kê tài khoản Google. */
export function GoogleStatusNote({ status }: { status: GoogleStatus | null }) {
  if (!status || !status.enabled || !status.logins.length) return null;
  return (
    <div className="pk-bot-muted" style={{ marginBottom: 8 }}>
      Tài khoản Google đã nối: {status.logins.map((l) => <Tag key={l.sub}>{l.email ?? l.name ?? l.sub}</Tag>)}
    </div>
  );
}

export function GoogleLocationsModal({ open, bots, onClose, onAdded }: { open: boolean; bots: Bot[]; onClose: () => void; onAdded: () => void }) {
  const toast = useNotify();
  const res = useApi<{ locations: GoogleLocation[]; errors: { email: string | null; error: string }[] }>(open ? '/channels/google/locations' : null);
  const [botId, setBotId] = useState<string>('');
  const [busy, setBusy] = useState<string | null>(null);
  const add = (l: GoogleLocation): void => {
    setBusy(l.external_id);
    api<{ name: string }>('/channels/google/pages', { method: 'POST', body: { external_id: l.external_id, sub: l.sub, bot_id: botId ? Number(botId) : null } })
      .then((r) => {
        toast(`Đã thêm ${r.name}. Đánh giá đang về hộp thư trong vài phút`);
        res.reload();
        onAdded();
      })
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setBusy(null));
  };
  return (
    <Modal open={open} centered width={720} className="pk-bot-modal" title="Thêm địa điểm Google" onCancel={onClose} footer={<Button type="primary" onClick={onClose}>Xong</Button>}>
      <p className="pk-bot-muted">
        Mỗi địa điểm là một gian, mỗi đánh giá là một hội thoại. Lần đầu botHub nhập các đánh giá trong hạn giữ dữ liệu như lịch sử (không tính chưa đọc, không chạy AI).
        Gian mới không tự trả lời gì; AI soạn và tự trả lời bật ở Cài đặt, mục "Xử lý đánh giá Google".
      </p>
      {bots.length > 0 && (
        <label className="pk-bot-field">
          <span className="pk-bot-field-label">Bot áp dụng cho gian mới (để gắn kho kiến thức, không tự trả lời)</span>
          <Select value={botId} onChange={setBotId} style={{ width: 260 }} options={[{ value: '', label: 'Chọn sau' }, ...bots.map((b) => ({ value: String(b.id), label: b.name }))]} />
        </label>
      )}
      {res.loading && <div className="pk-bot-muted">Đang hỏi Google…</div>}
      {res.error && <Alert type="error" showIcon message={res.error} />}
      {(res.data?.errors ?? []).map((e) => <Alert key={e.email ?? e.error} type="warning" showIcon style={{ marginBottom: 8 }} message={`${e.email ?? 'Tài khoản Google'}: ${e.error}`} />)}
      {res.data && res.data.locations.length === 0 && <div className="pk-bot-muted">Tài khoản Google đã nối không quản lý địa điểm nào.</div>}
      <div className="pk-g-loc-list">
        {(res.data?.locations ?? []).map((l) => (
          <div key={l.external_id} className="pk-g-loc">
            <div className="pk-g-loc-main">
              <b>{l.title}</b>
              <div className="pk-bot-muted">{l.address || 'Không có địa chỉ'}{l.email ? ` · ${l.email}` : ''}</div>
            </div>
            {l.page_id !== null ? <Tag>Đã là gian</Tag> : (
              <Button size="small" type="primary" loading={busy === l.external_id} disabled={busy !== null} onClick={() => add(l)}>Thêm gian</Button>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}

/** Nút hỏi Google đánh giá mới ngay cho mọi gian Google (vòng nền tự hỏi mỗi 15 phút). */
export function GoogleSyncButton({ pages }: { pages: PageItem[] }) {
  const toast = useNotify();
  const [busy, setBusy] = useState(false);
  const run = async (): Promise<void> => {
    setBusy(true);
    let fresh = 0;
    const errs: string[] = [];
    try {
      for (const p of pages) {
        try {
          const r = await api<{ ran: boolean; status: string; detail: string | null; fresh: number }>(`/channels/google/pages/${p.id}/sync`, { method: 'POST' });
          fresh += r.fresh;
          if (r.ran && r.status !== 'ok') errs.push(`${p.name}: ${r.detail ?? 'chưa đồng bộ được'}`);
        } catch (e) {
          errs.push(`${p.name}: ${errMsg(e)}`);
        }
      }
    } finally {
      setBusy(false);
    }
    if (errs.length) toast(errs.join('; '), 'error');
    else toast(fresh ? `Có ${fresh} đánh giá mới` : 'Không có đánh giá mới');
  };
  return <Button icon={<ArrowsClockwise size={16} />} loading={busy} disabled={!pages.length} onClick={() => void run()} title="Hỏi Google đánh giá mới ngay (tự hỏi mỗi 15 phút)">Đồng bộ đánh giá</Button>;
}

interface GooglePage {
  id: number;
  name: string;
  bot_id: number | null;
  address: string | null;
  email: string | null;
  has_token: boolean;
  imported: number;
  unreplied: number;
  google_total: number | null;
  sync_status: string | null;
  sync_detail: string | null;
  synced_at: string | null;
  auto_reply: boolean;
  review_enabled: boolean;
  auto_stars: number[];
  auto_post: boolean;
}

const fmtN = (n: number): string => n.toLocaleString('vi-VN');
const starsText = (s: number[]): string => (s.length ? `${s.join(', ')} sao` : 'chưa có mức sao nào chọn "Tự gửi"');

/**
 * Bảng gian Google (chỉ Quản trị): địa điểm, tài khoản Google, đánh giá đã nhập so với tổng trên Google, đồng bộ, bot áp dụng,
 * hai quyền tự động và nút gỡ gian. Quyền "Tự động trả lời đánh giá" là "Cho tự gửi" của Cài đặt › Xử lý đánh giá Google.
 */
export function GooglePageTable({ bots, onChanged }: { bots: Bot[]; onChanged: () => void }) {
  const toast = useNotify();
  const res = useApi<{ pages: GooglePage[]; retention_days: number }>('/channels/google/pages');
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<GooglePage | null>(null);
  const days = res.data?.retention_days ?? 90;
  const setPerm = (p: GooglePage, body: { auto_reply?: boolean; auto_post?: boolean }, okText: string): void => {
    setBusy(`perm:${p.id}`);
    api(`/channels/google/pages/${p.id}/permissions`, { method: 'PUT', body })
      .then(() => { toast(okText); res.reload(); })
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setBusy(null));
  };
  const setBot = (p: GooglePage, botId: number | null): void => {
    setBusy(`bot:${p.id}`);
    api(`/pages/${p.id}`, { method: 'PATCH', body: { bot_id: botId } })
      .then(() => { toast('Đã đổi bot áp dụng'); res.reload(); onChanged(); })
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setBusy(null));
  };
  const remove = (p: GooglePage): void => {
    setBusy(`del:${p.id}`);
    api(`/pages/${p.id}`, { method: 'DELETE' })
      .then(() => { toast(`Đã gỡ gian ${p.name}`); setRemoving(null); res.reload(); onChanged(); })
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setBusy(null));
  };
  const columns: ColumnsType<GooglePage> = [
    {
      title: 'Địa điểm',
      key: 'name',
      render: (_, p) => (
        <div className="pk-bot-page-cell">
          <span className="pk-logo-tile" style={{ width: 36, height: 36, fontSize: 15 }}>
            <PageLogoImg src={pageLogoSrc({ platform: 'google' })}>{([...p.name.trim()][0] ?? '?').toUpperCase()}</PageLogoImg>
          </span>
          <div className="pk-bot-cell-main pk-g-place">
          <strong className="pk-bot-ellipsis" title={p.name}>{p.name}</strong>
          <span className="pk-bot-cell-sub" title={p.address || undefined}>{p.address || 'Không có địa chỉ'}</span>
          <span className="pk-bot-cell-sub" title={p.email ?? undefined}>{p.email ? `Tài khoản ${p.email}` : 'Chưa gắn tài khoản Google'}</span>
          </div>
        </div>
      ),
    },
    {
      title: 'Đánh giá',
      key: 'reviews',
      width: 210,
      render: (_, p) => (
        <div className="pk-bot-cell-main">
          <span>Đã nhập <b className="pk-bot-num">{fmtN(p.imported)}</b>{p.google_total !== null ? <> / <span className="pk-bot-num">{fmtN(p.google_total)}</span> trên Google</> : null}</span>
          <span className="pk-bot-cell-sub">Trong {days} ngày gần nhất (theo hạn giữ dữ liệu){p.unreplied ? ` · ${fmtN(p.unreplied)} chưa trả lời` : ''}</span>
        </div>
      ),
    },
    {
      title: 'Đồng bộ',
      key: 'sync',
      width: 130,
      render: (_, p) => {
        if (!p.has_token) return <span className="pk-bot-bad">Chưa có quyền Google</span>;
        if (p.sync_status && p.sync_status !== 'ok') return <Tooltip title={p.sync_detail ?? undefined}><span className="pk-bot-bad">Lỗi đồng bộ</span></Tooltip>;
        return <span className="pk-bot-muted">{p.synced_at ? timeAgo(p.synced_at) : 'Chưa đồng bộ'}</span>;
      },
    },
    {
      title: 'Bot áp dụng',
      key: 'bot',
      width: 160,
      render: (_, p) => (
        <Select
          style={{ width: '100%' }} aria-label={`Bot áp dụng cho ${p.name}`} value={p.bot_id ?? ''} disabled={busy !== null}
          onChange={(v) => setBot(p, v === '' ? null : Number(v))}
          options={[{ value: '', label: 'Chưa chọn bot' }, ...bots.map((b) => ({ value: b.id as number | string, label: b.name }))]}
        />
      ),
    },
    {
      title: 'Tự động trả lời đánh giá',
      key: 'auto_reply',
      width: 130,
      render: (_, p) => {
        const sw = <Switch checked={p.auto_reply} loading={busy === `perm:${p.id}`} disabled={busy !== null && busy !== `perm:${p.id}`} aria-label={`Tự động trả lời đánh giá của ${p.name}`} onChange={(v) => { if (!v) setPerm(p, { auto_reply: false }, `Đã tắt tự động trả lời đánh giá của ${p.name}`); }} />;
        return (
          <Tooltip title={p.auto_reply ? `Đang tự đăng câu trả lời cho đánh giá ${starsText(p.auto_stars)}. Mức sao khác theo luật ở Cài đặt › Xử lý đánh giá Google.` : 'Tắt: không câu trả lời nào được tự đăng lên Google.'}>
            {p.auto_reply ? sw : (
              <Popconfirm
                title="Bật tự động trả lời đánh giá?"
                description={<div style={{ maxWidth: 320 }}>AI soạn và đăng công khai câu trả lời lên Google cho đánh giá {starsText(p.auto_stars)}, theo luật số sao ở Cài đặt › Xử lý đánh giá Google. Câu có liên kết, số điện thoại hay email được giữ làm nháp chờ duyệt.</div>}
                okText="Bật" cancelText="Thôi" onConfirm={() => setPerm(p, { auto_reply: true }, `Đã bật tự động trả lời đánh giá của ${p.name}`)}
              >
                <span>{sw}</span>
              </Popconfirm>
            )}
          </Tooltip>
        );
      },
    },
    {
      title: 'Tự động đăng bài',
      key: 'auto_post',
      width: 110,
      render: (_, p) => (
        <Tooltip title="Chưa có tính năng đăng bài tự động; công tắc này chặn hoặc cho phép khi có.">
          <Switch checked={p.auto_post} loading={busy === `perm:${p.id}`} disabled={busy !== null && busy !== `perm:${p.id}`} aria-label={`Tự động đăng bài của ${p.name}`}
            onChange={(v) => setPerm(p, { auto_post: v }, v ? `Đã cho phép tự động đăng bài của ${p.name}` : `Đã tắt tự động đăng bài của ${p.name}`)} />
        </Tooltip>
      ),
    },
    {
      // Gỡ gian nằm trong nút ⋯ như bảng gian các nền tảng khác; bấm vẫn mở hộp xác nhận
      title: '',
      key: 'more',
      width: 52,
      fixed: 'right',
      render: (_, p) => (
        <Dropdown trigger={['click']} disabled={busy !== null} menu={{ items: [{ key: 'remove', danger: true, label: 'Gỡ gian này' }], onClick: () => setRemoving(p) }}>
          <Button type="text" aria-label={`Thao tác khác với ${p.name}`} icon={<DotsThree size={20} weight="bold" />} />
        </Dropdown>
      ),
    },
  ];
  if (res.error) return <Alert type="error" showIcon message={res.error} />;
  if (!res.data) return <span className="pk-bot-muted">Đang tải…</span>;
  if (!res.data.pages.length) return <span className="pk-bot-muted">Chưa có gian nào.</span>;
  return (
    <div className="pk-bot-table">
      <Table<GooglePage> rowKey="id" size="middle" columns={columns} dataSource={res.data.pages} pagination={false} scroll={{ x: 'max-content' }} />
      <div className="pk-bot-muted" style={{ padding: '8px 12px' }}>
        Lần đầu và mỗi lần đồng bộ, botHub chỉ nhập đánh giá có thay đổi trong {days} ngày gần nhất (hạn giữ dữ liệu); số trên Google là tổng đánh giá của địa điểm.
        Mức sao nào được tự đăng, giọng văn AI: Cài đặt › Xử lý đánh giá Google của từng gian.
      </div>
      {removing && (
        <ConfirmModal title={`Gỡ gian ${removing.name}?`} confirmLabel="Gỡ gian" danger busy={busy === `del:${removing.id}`} onCancel={() => setRemoving(null)} onConfirm={() => remove(removing)}>
          <p>botHub ngừng đồng bộ và ngừng tự trả lời đánh giá của địa điểm này. Các hội thoại đánh giá đã nhập và cài đặt của gian bị xoá khỏi botHub; việc này không hoàn lại được. Đánh giá và câu trả lời trên Google không bị ảnh hưởng.</p>
          <p>Thêm lại sau bằng nút "Thêm địa điểm": đánh giá trong hạn giữ dữ liệu được nhập lại như lịch sử.</p>
          <p className="pk-bot-muted">Gỡ gian không thu hồi quyền đã cấp cho botHub trên tài khoản Google. Muốn thu hồi: myaccount.google.com → Bảo mật → Ứng dụng và dịch vụ của bên thứ ba.</p>
        </ConfirmModal>
      )}
    </div>
  );
}
