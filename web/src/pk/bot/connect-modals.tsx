// Hộp thoại thêm gian: từ Meta (Facebook/Instagram đã cấp quyền), qua cầu nối (Shopee, TikTok, Zalo).
import { Alert, AutoComplete, Button, Input, Modal, Popconfirm, Select } from 'antd';
import { useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { platformLabel } from '../../lib';
import type { Bot, PageItem } from '../../types';
import { PageLogoImg, pageLogoSrc } from '../page-avatar-img';
import { Field, LoadState, useNotify } from './bot-kit';

const botOptions = (bots: Bot[]) => [{ value: '', label: 'Chọn sau' }, ...bots.map((b) => ({ value: String(b.id), label: b.name }))];

interface MetaAccount {
  account_id: string;
  name: string;
  platform: 'facebook' | 'instagram';
  /** Token của app nào (null = app chính) */
  meta_app_id: string | null;
  app_label: string;
  /** Gian đã có trong bot (qua bất kỳ app nào) và app gian đó đang dùng */
  page_id: number | null;
  page_app_id: string | null;
}

export interface MetaAppInfo {
  id: string | null;
  key: 'legacy' | 'new';
  label: string;
}

/**
 * Page Facebook và tài khoản Instagram đã cấp quyền: chọn cái nào cho bot nhận tin. Gian mới luôn tắt, chế độ Tắt.
 * Khi có hai app Meta, mỗi app một dòng; gian đang chạy bằng app kia thì cho chuyển sang app của dòng này.
 */
export function MetaAccountsModal({ bots, onClose, onAdded }: { bots: Bot[]; onClose: () => void; onAdded: () => void }) {
  const toast = useNotify();
  const accounts = useApi<{ enabled: boolean; apps: MetaAppInfo[]; accounts: MetaAccount[] }>('/channels/meta/accounts');
  const [botId, setBotId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const twoApps = (accounts.data?.apps.length ?? 0) > 1;
  const rowKey = (a: MetaAccount): string => `${a.account_id}:${a.meta_app_id ?? ''}`;

  const run = async (a: MetaAccount, work: () => Promise<unknown>, okText: string): Promise<void> => {
    setBusy(rowKey(a));
    try {
      await work();
      toast(okText);
      accounts.reload();
      onAdded();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(null);
    }
  };
  const add = (a: MetaAccount): Promise<void> =>
    run(a, () => api('/channels/meta-pages', { method: 'POST', body: { account_id: a.account_id, bot_id: botId ? Number(botId) : null, meta_app_id: a.meta_app_id } }),
      `Đã thêm ${a.name}, đang tắt. Bật bot và chọn chế độ ở danh sách page`);
  const switchApp = (a: MetaAccount): Promise<void> =>
    run(a, () => api(`/channels/pages/${a.page_id}`, { method: 'PATCH', body: { meta_app_id: a.meta_app_id } }), `${a.name} đã chuyển sang ${a.app_label.toLowerCase()}`);

  const status = (a: MetaAccount) => {
    const k = rowKey(a);
    if (!a.page_id) {
      return (
        <Button size="small" disabled={busy !== null} loading={busy === k} onClick={() => void add(a)}>
          {busy === k ? 'Đang thêm…' : 'Thêm vào bot'}
        </Button>
      );
    }
    if ((a.page_app_id ?? null) === (a.meta_app_id ?? null)) return <small className="pk-bot-muted">Đã thêm, đang dùng app này</small>;
    return (
      <Popconfirm
        title={`Chuyển ${a.name} sang ${a.app_label.toLowerCase()}?`}
        description="Bot sẽ gửi tin, đọc tên và ảnh khách bằng app này. App chưa được Meta duyệt thì chỉ nhắn được tài khoản có vai trong app."
        okText="Chuyển" cancelText="Không" onConfirm={() => void switchApp(a)}
      >
        <Button size="small" disabled={busy !== null} loading={busy === k}>Đang chạy app khác, chuyển sang app này</Button>
      </Popconfirm>
    );
  };

  return (
    <Modal open centered className="pk-bot-modal" title="Thêm page từ Meta" onCancel={onClose} destroyOnClose footer={<Button type="primary" onClick={onClose}>Xong</Button>}>
      <LoadState loading={accounts.loading} error={accounts.error} onRetry={accounts.reload} rows={3}>
        {!accounts.data?.enabled ? (
          <Alert type="warning" showIcon message="Chưa cấu hình app Meta. Nhập ở Connect → Facebook → tab Cấu hình." />
        ) : accounts.data.accounts.length === 0 ? (
          <p className="pk-bot-muted">Chưa có page nào được cấp quyền. Bấm "Nối Facebook/Instagram" trước.</p>
        ) : (
          <>
            <Field label="Bot áp dụng cho page thêm mới">
              <Select value={botId} onChange={setBotId} options={botOptions(bots)} />
            </Field>
            <ul className="pk-bot-found" style={{ marginBottom: 16 }}>
              {accounts.data.accounts.map((a) => (
                <li key={rowKey(a)}>
                  <span>
                    {a.name} <small className="pk-bot-muted">{platformLabel(a.platform)}{twoApps ? ` · ${a.app_label}` : ''}</small>
                  </span>
                  {status(a)}
                </li>
              ))}
            </ul>
          </>
        )}
      </LoadState>
    </Modal>
  );
}

export type BridgeSource = 'shopee' | 'tiktok_shop' | 'tiktok_comment' | 'zalo_oa' | 'zalo_personal';

const ACCOUNT_RE = /^[a-z0-9:_.-]{2,64}$/i;

export interface AccountOption {
  account: string;
  name: string | null;
  page_id: number | null;
  page_name: string | null;
  /** Có trong danh sách gian của app nguồn */
  remote: boolean;
  bot_enabled?: boolean;
  chat_ready?: boolean;
}

/** Gộp gian app nguồn báo (đứng trước, có tên) với tài khoản đã gửi tin sang; bỏ trùng theo bí danh */
export function mergeAccounts(
  remote: { account: string; name: string; bot_enabled: boolean; chat_ready: boolean; page_id: number | null; page_name: string | null }[] | null,
  seen: { account: string; page_id: number | null; page_name: string | null }[],
): AccountOption[] {
  const out: AccountOption[] = (remote ?? []).map((a) => ({ ...a, remote: true }));
  const have = new Set(out.map((a) => a.account));
  for (const s of seen) if (!have.has(s.account)) { have.add(s.account); out.push({ ...s, name: null, remote: false }); }
  // Gian chưa thêm lên trước
  return out.sort((a, b) => Number(a.page_id !== null) - Number(b.page_id !== null));
}

export function accountNote(a: AccountOption): string {
  if (a.page_id !== null) return `đã thêm (${a.page_name ?? 'gian'})`;
  if (!a.remote) return 'có tin, chưa thêm';
  if (a.chat_ready === false) return 'chưa có quyền chat';
  return a.bot_enabled ? 'chưa thêm' : 'chưa thêm, dịch vụ cầu nối chưa bật gửi tin';
}

/** Thêm gian qua dịch vụ cầu nối. Mã tài khoản phải đúng như dịch vụ cầu nối khai báo; gian mới luôn tắt, chế độ Tắt. */
export function BridgeModal({ source, title, warning, bots, onClose, onDone }: { source: BridgeSource; title: string; warning?: string; bots: Bot[]; onClose: () => void; onDone: () => void }) {
  const toast = useNotify();
  const [name, setName] = useState('');
  const [account, setAccount] = useState('');
  const [botId, setBotId] = useState('');
  const [busy, setBusy] = useState(false);
  const accountOk = ACCOUNT_RE.test(account.trim());
  // Gian đã nối bên app nguồn (remote, hợp đồng 03/12 (4)) cộng tài khoản đã gửi tin sang (seen), lọc theo nguồn đang thêm
  const seenRes = useApi<{
    accounts: { source: string; account: string; page_id: number | null; page_name: string | null }[];
    remote: { account: string; name: string; bot_enabled: boolean; chat_ready: boolean; page_id: number | null; page_name: string | null }[] | null;
  }>(`/channels/bridge-accounts?source=${source}`);
  const remote = seenRes.data?.remote ?? null;
  const seen = mergeAccounts(remote, (seenRes.data?.accounts ?? []).filter((a) => a.source === source));

  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      await api('/channels/bridge-pages', { method: 'POST', body: { source, account: account.trim(), name: name.trim(), bot_id: botId ? Number(botId) : null } });
      toast(`Đã thêm ${name.trim()}, đang tắt. Bật bot và chọn chế độ ở danh sách page`);
      onDone();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      centered
      className="pk-bot-modal"
      title={title}
      onCancel={onClose}
      destroyOnClose
      footer={
        <>
          <Button onClick={onClose}>Huỷ</Button>
          <Button type="primary" disabled={busy || !name.trim() || !accountOk} loading={busy} onClick={() => void submit()}>
            Thêm gian
          </Button>
        </>
      }
    >
      {warning && <Alert type="warning" showIcon message={warning} style={{ marginBottom: 16 }} />}
      <Field label="Tên gian">
        <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <Field
        label="Tài khoản trên dịch vụ cầu nối"
        hint={seen.length
          ? (remote ? 'Chọn tài khoản đã kết nối ở dịch vụ cầu nối, tên gian tự điền. Không thấy tài khoản cần nối thì nhập mã tài khoản do dịch vụ cầu nối cấp.' : 'Chọn tài khoản đã gửi tin sang botHub. Không thấy tài khoản cần nối thì nhập mã tài khoản do dịch vụ cầu nối cấp.')
          : 'Chưa có tài khoản nào của nguồn này. Nhập mã tài khoản do dịch vụ cầu nối cấp (chữ, số, : _ . -).'}
      >
        <AutoComplete
          value={account} maxLength={64} status={account && !accountOk ? 'error' : undefined} onChange={(v) => setAccount(v)} style={{ width: '100%' }}
          placeholder={seen.length ? 'Chọn tài khoản' : 'Ví dụ: shop_hanoi'}
          filterOption={(input, opt) => `${opt?.value ?? ''} ${opt?.name ?? ''}`.toLowerCase().includes(input.trim().toLowerCase())}
          options={seen.map((a) => ({
            value: a.account,
            name: a.name ?? '',
            disabled: a.page_id !== null,
            label: (
              <span className="pk-bot-acc">
                {a.name ? <>{a.name} <span className="pk-dim mono">{a.account}</span></> : <span className="mono">{a.account}</span>}
                <span className="pk-dim"> · {accountNote(a)}</span>
              </span>
            ),
          }))}
          onSelect={(v: string) => {
            const picked = seen.find((a) => a.account === v);
            if (!name.trim()) setName(picked?.name ?? v);
          }}
        />
      </Field>
      <Field label="Bot áp dụng">
        <Select value={botId} onChange={setBotId} options={botOptions(bots)} />
      </Field>
    </Modal>
  );
}

/** Logo của gian: Meta lấy lại từ Facebook/Instagram; Shopee, TikTok, Zalo (không có API lấy logo) thì tải ảnh lên hoặc dán đường dẫn ảnh. */
export function LogoModal({ page, onClose, onDone }: { page: PageItem; onClose: () => void; onDone: () => void }) {
  const toast = useNotify();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const fromMeta = page.channel_kind === 'meta' && (page.platform === 'facebook' || page.platform === 'instagram' || page.platform === 'whatsapp');

  const run = async (job: () => Promise<string | void>): Promise<void> => {
    setBusy(true);
    try {
      const note = await job();
      toast(note || 'Đã đổi logo');
      onDone();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const upload = (file: File | undefined): void => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return toast('Chỉ nhận ảnh png, jpg hoặc webp', 'error');
    if (file.size > 1024 * 1024) return toast('Ảnh quá 1 MB', 'error');
    void run(async () => {
      const res = await fetch(`/api/pages/${page.id}/avatar`, { method: 'PUT', headers: { 'X-Requested-With': 'fetch', 'Content-Type': file.type }, body: file, credentials: 'same-origin' });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: unknown };
        throw new Error(typeof data.error === 'string' ? data.error : 'Không tải ảnh lên được');
      }
    });
  };

  return (
    <Modal open centered className="pk-bot-modal" title={`Logo của ${page.name}`} onCancel={onClose} footer={<Button onClick={onClose}>Đóng</Button>} destroyOnClose>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 16 }}>
        <span className="pk-logo-tile">
          <PageLogoImg src={pageLogoSrc(page)}>{([...page.name.trim()][0] ?? '?').toUpperCase()}</PageLogoImg>
        </span>
        <span className="pk-bot-muted">{page.avatar_url ? 'Logo đang dùng' : 'Chưa có logo, đang hiện chữ cái đầu'}</span>
      </div>
      {fromMeta && (
        <Field label="Lấy từ Meta" hint="Lấy lại ảnh đại diện hiện tại của page trên Facebook/Instagram, hoặc ảnh hồ sơ doanh nghiệp WhatsApp.">
          <Button loading={busy} onClick={() => void run(async () => {
            const r = await api<{ found: boolean }>(`/channels/pages/${page.id}/refresh-avatar`, { method: 'POST', body: {} });
            return r.found ? 'Đã làm mới logo' : 'Page này đang dùng ảnh mặc định của Meta, chưa có logo để lấy';
          })}>Làm mới logo</Button>
        </Field>
      )}
      <Field label="Tải ảnh lên" hint="Ảnh png, jpg hoặc webp, tối đa 1 MB, nên vuông.">
        <input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} aria-label="Chọn ảnh logo" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
      </Field>
      <Field label="Hoặc dán đường dẫn ảnh" hint="Đường dẫn https của ảnh trên máy chủ ảnh Shopee, TikTok, Zalo hoặc Facebook. Hệ thống tải về và lưu lại.">
        <Input.Search value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" enterButton="Dùng ảnh này" loading={busy} disabled={busy} onSearch={(v) => v.trim() && void run(() => api(`/pages/${page.id}/avatar`, { method: 'PUT', body: { url: v.trim() } }).then(() => undefined))} />
      </Field>
      {page.avatar_url && (
        <Button danger type="link" style={{ padding: 0 }} disabled={busy} onClick={() => void run(() => api(`/pages/${page.id}/avatar`, { method: 'DELETE' }).then(() => 'Đã gỡ logo'))}>
          Gỡ logo
        </Button>
      )}
    </Modal>
  );
}
