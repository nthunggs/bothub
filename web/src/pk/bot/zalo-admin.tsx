// Quản trị cầu nối Zalo trong tab Cấu hình của Zalo OA và Zalo cá nhân (thay trang quản trị riêng của app cầu nối), chỉ Quản trị.
// Zalo OA: các OA đã nối (tên, xác thực, gói, hạn token), nút Kiểm lại, Cấp quyền lại và nối OA mới (sang Zalo bấm Cho phép rồi quay về đây).
// Zalo cá nhân: trạng thái từng nick, hiện mã QR để nối, ngắt và xoá phiên. Mọi lệnh qua máy chủ botHub tới cầu nối; giao diện không thấy token.
import { Alert, Button, Input, Popconfirm, Table, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, errMsg, useApi } from '../../api';
import { useNotify } from './bot-kit';

interface OaRow {
  alias: string;
  name: string;
  oa_id: string;
  verified: boolean | null;
  package_name: string;
  package_valid_through: string;
  token_expires_at: string | null;
  /** Cầu nối có đẩy tin của tài khoản này sang botHub không */
  pushing: boolean;
}
type NickStatus = 'disconnected' | 'qr_pending' | 'qr_scanned' | 'connecting' | 'connected' | 'replaced' | 'lost' | 'error';
interface NickRow {
  alias: string;
  status: NickStatus;
  since: string | null;
  display_name: string;
  /** Ảnh mã QR (base64) khi nick đang chờ quét */
  qr_image: string;
  has_stored_session: boolean;
  /** null = cầu nối chưa biết nick này (dòng dựng từ gian của botHub), chưa rõ có đẩy tin không */
  pushing: boolean | null;
}
interface ZaloStatus {
  bridge: { enabled: boolean; outbox: number };
  oa: { app_configured: boolean; webhook_configured: boolean; webhook_url: string; callback_url: string; list: OaRow[] };
  personal: { enabled: boolean; list: NickRow[] };
}

const NICK_LABEL: Record<NickStatus, [string, string]> = {
  disconnected: ['Chưa nối', 'default'],
  qr_pending: ['Chờ quét mã QR', 'gold'],
  qr_scanned: ['Đã quét, chờ bấm xác nhận trên điện thoại', 'gold'],
  connecting: ['Đang nối lại', 'gold'],
  connected: ['Đã nối, nhận tin bình thường', 'green'],
  replaced: ['Bị ngắt vì nick mở Zalo Web ở nơi khác', 'red'],
  lost: ['Rớt kết nối, đang thử nối lại', 'gold'],
  error: ['Phiên hết hạn, cần quét mã lại', 'red'],
};
/** Kết quả nối OA mà cầu nối gắn lên địa chỉ khi Zalo chuyển về (?zalo=<mã>) */
const OA_RESULT: Record<string, [string, 'ok' | 'error']> = {
  oa_connected: ['Đã nối OA và lưu quyền mới', 'ok'],
  oa_failed: ['Chưa nối được OA: Zalo không đổi được mã cấp quyền, thử lại', 'error'],
  oa_state: ['Phiên cấp quyền đã hết hạn (quá 10 phút) hoặc cầu nối vừa khởi động lại. Bấm nối lại', 'error'],
  oa_other: ['OA này đã nối với một bí danh khác, dùng lại bí danh cũ', 'error'],
};
const ALIAS_RE = /^[a-z0-9_]{2,32}$/;
const fmt = (iso: string | null): string => (iso ? new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '');
const pushTag = (on: boolean | null) => (on === null ? <span className="pk-bot-muted">Chưa rõ</span> : on ? <Tag color="green">Đang đẩy tin sang botHub</Tag> : <Tag>Chưa đẩy sang botHub</Tag>);

function CopyLine({ label, value }: { label: string; value: string }) {
  const toast = useNotify();
  return (
    <div className="pk-guide-url">
      <span className="pk-int-label">{label}</span>
      <div className="pk-bot-copy-row">
        <Input readOnly value={value} aria-label={label} onFocus={(e) => e.currentTarget.select()} />
        <Button onClick={() => navigator.clipboard.writeText(value).then(() => toast('Đã chép'), () => toast('Trình duyệt không cho chép, bôi đen để chép', 'error'))}>Chép</Button>
      </div>
    </div>
  );
}

/**
 * `known`: các gian Zalo cá nhân đã có trong botHub (bí danh ở cầu nối, tên gian). Cầu nối chỉ liệt kê nick đang có phiên;
 * nick đã mất phiên vẫn hiện thành một dòng "Chưa nối" để bấm hiện mã QR ngay, không phải gõ lại bí danh.
 */
export function ZaloBridgeAdmin({ mode, known = [] }: { mode: 'oa' | 'personal'; known?: { alias: string; name: string }[] }) {
  const toast = useNotify();
  const st = useApi<ZaloStatus>('/channels/zalo/status');
  const [busy, setBusy] = useState<string | null>(null);
  const [alias, setAlias] = useState('');
  const [params, setParams] = useSearchParams();
  const reload = st.reload;

  // Zalo chuyển về sau khi cấp quyền OA: báo kết quả rồi bỏ tham số khỏi địa chỉ, giữ nền tảng và tab đang mở
  useEffect(() => {
    const r = params.get('zalo');
    if (!r || mode !== 'oa') return;
    const [text, kind] = OA_RESULT[r] ?? ['Nối OA chưa xong, thử lại', 'error'];
    toast(text, kind);
    const next = new URLSearchParams(params);
    next.delete('zalo');
    setParams(next, { replace: true });
  }, [params, setParams, toast, mode]);

  // Nick đang chờ quét, chờ xác nhận hoặc đang nối lại: hỏi lại mỗi 3 giây để mã QR và trạng thái luôn mới
  const waiting = mode === 'personal' && (st.data?.personal.list ?? []).some((n) => ['qr_pending', 'qr_scanned', 'connecting', 'lost'].includes(n.status));
  useEffect(() => {
    if (!waiting) return;
    const t = window.setInterval(reload, 3000);
    return () => window.clearInterval(t);
  }, [waiting, reload]);

  const run = (key: string, path: string, a: string, okText: string): void => {
    setBusy(key);
    api(path, { method: 'POST', body: { alias: a } })
      .then(() => { toast(okText); reload(); })
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setBusy(null));
  };
  const connectOa = (a: string): void => {
    setBusy(`oa:${a}`);
    api<{ url: string }>('/channels/zalo/oa/connect', { method: 'POST', body: { alias: a } })
      .then((r) => { window.location.href = r.url; })
      .catch((e: unknown) => { toast(errMsg(e), 'error'); setBusy(null); });
  };

  if (st.error) {
    return (
      <Alert
        type="warning"
        showIcon
        message={`Chưa đọc được trạng thái cầu nối Zalo: ${st.error}`}
        description="Kiểm địa chỉ dịch vụ cầu nối và khoá ký chung ở trên, và dịch vụ cầu nối đang chạy bản có lệnh quản trị cho botHub."
        action={<Button size="small" onClick={reload}>Thử lại</Button>}
      />
    );
  }
  if (!st.data) return <span className="pk-bot-muted">Đang đọc trạng thái cầu nối Zalo…</span>;
  const d = st.data;
  const aliasOk = ALIAS_RE.test(alias.trim());

  if (mode === 'oa') {
    return (
      <div className="pk-int">
        <div className="pk-int-head"><b>Tài khoản Zalo OA đã nối</b><Button onClick={reload}>Làm mới</Button></div>
        {!d.bridge.enabled && <Alert type="warning" showIcon message="Cầu nối Zalo đang tắt: tin Zalo chưa được đẩy sang botHub." />}
        {!d.oa.app_configured && <Alert type="warning" showIcon message="Cầu nối chưa có App ID và App Secret của ứng dụng Zalo nên chưa nối OA được." />}
        {!d.oa.webhook_configured && <Alert type="warning" showIcon message="Cầu nối chưa có khoá bí mật của OA nên đang từ chối mọi sự kiện webhook." />}
        <Table<OaRow>
          rowKey="alias"
          size="middle"
          pagination={false}
          dataSource={d.oa.list}
          locale={{ emptyText: 'Chưa nối OA nào' }}
          columns={[
            { title: 'Bí danh', key: 'alias', width: 160, render: (_, o) => <code>{o.alias}</code> },
            {
              title: 'OA',
              key: 'name',
              render: (_, o) => (
                <div className="pk-bot-cell-main">
                  <strong>{o.name || 'Chưa đọc được tên'}</strong>
                  <span className="pk-bot-cell-sub">
                    {o.verified === true ? 'Đã xác thực' : o.verified === false ? 'Chưa xác thực' : 'Chưa rõ trạng thái xác thực'}
                    {o.package_name ? ` · gói ${o.package_name}${o.package_valid_through ? `, hạn ${o.package_valid_through}` : ''}` : ''}
                  </span>
                </div>
              ),
            },
            { title: 'Token hết hạn', key: 'exp', width: 140, render: (_, o) => <span className="pk-bot-num" title="Cầu nối tự gia hạn trước khi hết hạn">{fmt(o.token_expires_at)}</span> },
            { title: 'Đẩy tin', key: 'push', width: 200, render: (_, o) => pushTag(o.pushing) },
            {
              title: '',
              key: 'act',
              width: 230,
              render: (_, o) => (
                <span className="pk-bot-copy-row">
                  <Button size="small" loading={busy === `check:${o.alias}`} disabled={busy !== null} onClick={() => run(`check:${o.alias}`, '/channels/zalo/oa/check', o.alias, 'Đã đọc lại thông tin OA')}>Kiểm lại</Button>
                  <Button size="small" loading={busy === `oa:${o.alias}`} disabled={busy !== null || !d.oa.app_configured} title="Sang Zalo bấm Cho phép lại, dùng khi ứng dụng vừa xin thêm quyền" onClick={() => connectOa(o.alias)}>Cấp quyền lại</Button>
                </span>
              ),
            },
          ]}
        />
        <div className="pk-bot-copy-row">
          <Input style={{ width: 260, flex: 'none' }} value={alias} placeholder="Bí danh OA mới, ví dụ oa_cua_hang" maxLength={32} aria-label="Bí danh OA mới" status={alias && !aliasOk ? 'error' : undefined} onChange={(e) => setAlias(e.target.value)} />
          <Button type="primary" disabled={!aliasOk || busy !== null || !d.oa.app_configured} loading={busy === `oa:${alias.trim()}`} onClick={() => connectOa(alias.trim())}>Nối OA mới</Button>
          <span className="pk-bot-muted">Người bấm phải là quản trị viên của OA. Bí danh gồm chữ thường, số, gạch dưới.</span>
        </div>
        <div>
          <p className="pk-bot-muted" style={{ margin: '4px 0 8px' }}>Khai hai địa chỉ này trong ứng dụng trên developers.zalo.me:</p>
          <CopyLine label="Webhook URL" value={d.oa.webhook_url} />
          <CopyLine label="Callback URL" value={d.oa.callback_url} />
        </div>
      </div>
    );
  }

  const listed = new Set(d.personal.list.map((n) => n.alias));
  const nicks: NickRow[] = [
    ...d.personal.list,
    ...known.filter((k) => ALIAS_RE.test(k.alias) && !listed.has(k.alias)).map((k): NickRow => ({ alias: k.alias, status: 'disconnected', since: null, display_name: k.name, qr_image: '', has_stored_session: false, pushing: null })),
  ];
  return (
    <div className="pk-int">
      <div className="pk-int-head"><b>Nick Zalo cá nhân</b><Button onClick={reload}>Làm mới</Button></div>
      {!d.personal.enabled && <Alert type="info" showIcon message="Zalo cá nhân đang tắt ở cầu nối." />}
      <Alert type="warning" showIcon message="Kênh này dùng thư viện không chính thức giả lập Zalo Web: Zalo có thể khoá nick. Mỗi nick chỉ giữ một phiên Zalo Web; mở Zalo Web hoặc công cụ cùng kiểu ở nơi khác thì phiên ở đây bị ngắt và phải nối lại." />
      <Table<NickRow>
        rowKey="alias"
        size="middle"
        pagination={false}
        dataSource={nicks}
        locale={{ emptyText: 'Chưa nối nick nào' }}
        columns={[
          { title: 'Bí danh', key: 'alias', width: 150, render: (_, n) => <code>{n.alias}</code> },
          { title: 'Tên Zalo', key: 'name', render: (_, n) => n.display_name || 'Chưa rõ' },
          {
            title: 'Trạng thái',
            key: 'status',
            width: 300,
            render: (_, n) => (
              <div className="pk-bot-cell-main">
                <span><Tag color={NICK_LABEL[n.status][1]} style={{ whiteSpace: 'normal' }}>{NICK_LABEL[n.status][0]}</Tag></span>
                {n.since ? <span className="pk-bot-cell-sub">từ {fmt(n.since)}</span> : null}
              </div>
            ),
          },
          { title: 'Đẩy tin', key: 'push', width: 200, render: (_, n) => pushTag(n.pushing) },
          {
            title: '',
            key: 'act',
            width: 270,
            render: (_, n) => (
              <span className="pk-bot-copy-row">
                {n.status !== 'connected' && d.personal.enabled ? (
                  <Button size="small" type="primary" loading={busy === `qr:${n.alias}`} disabled={busy !== null} onClick={() => run(`qr:${n.alias}`, '/channels/zalo/personal/login', n.alias, 'Đang lấy mã QR')}>Hiện mã QR để nối</Button>
                ) : null}
                <Popconfirm title={`Ngắt nick ${n.display_name || n.alias}?`} description="Xoá phiên đã lưu; muốn dùng lại phải quét mã QR." okText="Ngắt và xoá phiên" cancelText="Thôi" okButtonProps={{ danger: true }} onConfirm={() => run(`off:${n.alias}`, '/channels/zalo/personal/disconnect', n.alias, 'Đã ngắt nick và xoá phiên')}>
                  <Button size="small" danger loading={busy === `off:${n.alias}`} disabled={busy !== null}>Ngắt và xoá phiên</Button>
                </Popconfirm>
              </span>
            ),
          },
        ]}
      />
      {d.personal.list.filter((n) => n.qr_image).map((n) => (
        <div key={n.alias} className="pk-zalo-qr">
          <img src={`data:image/png;base64,${n.qr_image}`} alt={`Mã QR đăng nhập Zalo của ${n.alias}`} width={220} height={220} />
          <div>
            <b>Quét mã để nối nick {n.display_name || n.alias}</b>
            <p className="pk-bot-muted">Mở Zalo trên điện thoại của nick này, bấm biểu tượng QR, quét mã rồi bấm Đăng nhập. Mã sống vài phút; hết hạn thì bấm "Hiện mã QR để nối" lại.</p>
          </div>
        </div>
      ))}
      {d.personal.enabled && (
        <div className="pk-bot-copy-row">
          <Input style={{ width: 260, flex: 'none' }} value={alias} placeholder="Bí danh nick mới, ví dụ zalo_cua_hang" maxLength={32} aria-label="Bí danh nick mới" status={alias && !aliasOk ? 'error' : undefined} onChange={(e) => setAlias(e.target.value)} />
          <Button disabled={!aliasOk || busy !== null} loading={busy === `qr:${alias.trim()}`} onClick={() => run(`qr:${alias.trim()}`, '/channels/zalo/personal/login', alias.trim(), 'Đang lấy mã QR')}>Nối nick mới (hiện mã QR)</Button>
        </div>
      )}
    </div>
  );
}
