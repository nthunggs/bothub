// Nút "Nối WhatsApp bằng token" trên thẻ WhatsApp của trang Kết nối (chỉ Quản trị thấy, cha kiểm quyền).
// Dùng cho số thuộc tài khoản WhatsApp của chính doanh nghiệp: quản trị dán token của người dùng hệ thống, botHub liệt kê tài khoản và số
// mà token thấy kèm trạng thái, quản trị chọn số để thêm gian. Token chỉ nằm trong ô mật khẩu của hộp này và trong yêu cầu gửi lên máy chủ;
// máy chủ không trả token lại, đóng hộp là xoá khỏi trình duyệt. Đăng ký số lên Cloud API là bước riêng, người dùng tự gõ PIN và tự bấm.
import { Alert, Button, Checkbox, Input, Modal, Select, Tag } from 'antd';
import { useState } from 'react';
import { api, errMsg } from '../../api';
import { useNotify } from './bot-kit';

interface Bot { id: number; name: string }
type PhoneState = 'ready' | 'register' | 'verify' | 'on_premise' | 'blocked' | 'unknown';
interface Phone {
  id: string; display_phone_number: string; verified_name: string; state: PhoneState; status: string | null; platform_type: string | null;
  is_on_biz_app: boolean | null; page_id: number | null; page_name: string | null;
}
interface Account { waba_id: string; name: string; phones: Phone[]; error?: string }
interface Inspect {
  app: { key: string; label: string }; expires_at: number | null; missing_scopes: string[]; need_waba_id: boolean; webhook_ready: boolean | null; accounts: Account[];
}

const STATE: Record<PhoneState, { text: string; color: string; hint: string }> = {
  ready: { text: 'Đang chạy trên Cloud API', color: 'green', hint: 'Nối xong là nhận và gửi tin được ngay.' },
  register: { text: 'Chưa đăng ký lên Cloud API', color: 'orange', hint: 'Nối được ngay, nhưng muốn nhận và gửi tin thì còn phải đăng ký số (bước riêng, có PIN).' },
  verify: { text: 'Chưa xác minh số', color: 'orange', hint: 'Xác minh số bằng mã SMS hoặc cuộc gọi trong Trình quản lý WhatsApp trước, rồi mới đăng ký được.' },
  on_premise: { text: 'Đang chạy máy chủ riêng (On-Premises)', color: 'red', hint: 'botHub chỉ chạy với Cloud API. Chuyển số sang Cloud API trên Meta trước.' },
  blocked: { text: 'Bị Meta hạn chế', color: 'red', hint: 'Xem lý do trong Trình quản lý WhatsApp.' },
  unknown: { text: 'Chưa rõ trạng thái', color: 'default', hint: 'Meta không cho biết trạng thái của số này. Có thể nối thử rồi kiểm lại.' },
};
const fmtDay = (unix: number): string => new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(unix * 1000));

/** Bước riêng: đăng ký một số đã có gian lên Cloud API. Người dùng tự gõ PIN và tích xác nhận; không có đường nào tự gọi. */
function RegisterBox({ phone, onDone }: { phone: Phone; onDone: () => void }) {
  const toast = useNotify();
  const [pin, setPin] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = (): void => {
    setBusy(true);
    setErr(null);
    api(`/channels/pages/${phone.page_id}/whatsapp-register`, { method: 'POST', body: { pin, understood: true } })
      .then(() => { toast(`Đã đăng ký ${phone.display_phone_number} lên Cloud API`); onDone(); })
      .catch((e: unknown) => setErr(errMsg(e)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="pk-wa-register">
      <Alert
        type="warning" showIcon message="Đăng ký xong thì số này không dùng được trên app WhatsApp Business ở điện thoại nữa"
        description="Mọi tin của số sẽ nhận và gửi qua botHub. Muốn vẫn dùng app trên điện thoại song song thì đừng bấm; dùng nút nối song song (cần Meta duyệt quyền cho app)."
      />
      <label className="pk-bot-field">
        <span className="pk-bot-field-label">PIN 6 số (PIN xác minh hai bước của số; số chưa bật xác minh hai bước thì PIN này thành PIN mới, hãy ghi lại)</span>
        <Input.Password value={pin} maxLength={6} inputMode="numeric" autoComplete="off" placeholder="6 chữ số" style={{ width: 160 }} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
      </label>
      <Checkbox checked={understood} onChange={(e) => setUnderstood(e.target.checked)}>Tôi hiểu số này sẽ không dùng được trên app WhatsApp Business ở điện thoại</Checkbox>
      {err && <Alert type="error" showIcon message={err} style={{ marginTop: 8 }} />}
      <div style={{ marginTop: 8 }}>
        <Button danger loading={busy} disabled={pin.length !== 6 || !understood} onClick={run}>Đăng ký số lên Cloud API</Button>
      </div>
    </div>
  );
}

export function WhatsappTokenConnectButton({ bots, onDone }: { bots: Bot[]; onDone: () => void }) {
  const toast = useNotify();
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [botId, setBotId] = useState('');
  const [data, setData] = useState<Inspect | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [registering, setRegistering] = useState<string | null>(null);

  // Đóng hộp: xoá token và mọi thứ đã đọc khỏi trình duyệt
  const close = (): void => {
    setOpen(false);
    setToken('');
    setWabaId('');
    setData(null);
    setErr(null);
    setRegistering(null);
  };
  const inspect = (): void => {
    setBusy('inspect');
    setErr(null);
    api<Inspect>('/channels/whatsapp/token/inspect', { method: 'POST', body: { token: token.trim(), ...(wabaId.trim() ? { waba_id: wabaId.trim() } : {}) } })
      .then(setData)
      .catch((e: unknown) => { setData(null); setErr(errMsg(e)); })
      .finally(() => setBusy(null));
  };
  const connect = (a: Account, p: Phone): void => {
    setBusy(p.id);
    setErr(null);
    api<{ name: string; refreshed: boolean; state: PhoneState }>('/channels/whatsapp/token/connect', {
      method: 'POST', body: { token: token.trim(), waba_id: a.waba_id, phone_number_id: p.id, bot_id: botId ? Number(botId) : null },
    })
      .then((r) => {
        toast(r.refreshed ? `Đã đổi ${r.name} sang token này` : `Đã nối ${r.name}. Gian đang tắt, gắn bot và bật chế độ ở bảng bên dưới`);
        onDone();
        inspect();
      })
      .catch((e: unknown) => setErr(errMsg(e)))
      .finally(() => setBusy(null));
  };

  const blocked = data ? data.missing_scopes.length > 0 || data.webhook_ready === false : false;
  return (
    <>
      <Button onClick={() => setOpen(true)} title="Dán token của người dùng hệ thống để nối số thuộc tài khoản WhatsApp của chính doanh nghiệp">Nối WhatsApp bằng token</Button>
      <Modal open={open} centered width={680} className="pk-bot-modal" title="Nối WhatsApp bằng token" onCancel={close} destroyOnClose footer={<Button type="primary" onClick={close}>Xong</Button>}>
        <div className="pk-wa-help">
          Dùng cho số nằm trong tài khoản WhatsApp của chính doanh nghiệp mình. Tạo token ở Meta: Cài đặt doanh nghiệp → Người dùng → Người dùng hệ thống → chọn người dùng →
          gán tài khoản WhatsApp (Toàn quyền) → Tạo token, chọn đúng app Meta đang nối với botHub và tích hai quyền whatsapp_business_management, whatsapp_business_messaging.
          Token chỉ lưu mã hoá trên máy chủ, không hiện lại.
        </div>
        <label className="pk-bot-field">
          <span className="pk-bot-field-label">Token của người dùng hệ thống</span>
          <Input.Password value={token} autoComplete="off" placeholder="Dán token" visibilityToggle={false} onChange={(e) => { setToken(e.target.value); setData(null); }} />
        </label>
        {(data?.need_waba_id || wabaId) && (
          <label className="pk-bot-field">
            <span className="pk-bot-field-label">Mã tài khoản WhatsApp Business (dãy số ở Trình quản lý WhatsApp → Cài đặt tài khoản)</span>
            <Input value={wabaId} inputMode="numeric" placeholder="Ví dụ 123456789012345" onChange={(e) => setWabaId(e.target.value.replace(/\D/g, ''))} />
          </label>
        )}
        <Button type="primary" loading={busy === 'inspect'} disabled={token.trim().length < 20} onClick={inspect}>Kiểm tra token</Button>
        {err && <Alert type="error" showIcon message={err} style={{ marginTop: 12 }} />}

        {data && (
          <div className="pk-wa-result">
            <div className="pk-wa-meta">
              Token thuộc <b>{data.app.label}</b> · {data.expires_at ? `hết hạn ${fmtDay(data.expires_at)}` : 'không hết hạn'}
            </div>
            {data.missing_scopes.length > 0 && (
              <Alert type="error" showIcon message={`Token còn thiếu quyền: ${data.missing_scopes.join(', ')}`} description="Tạo lại token cho người dùng hệ thống và tích đủ hai quyền WhatsApp, rồi dán lại." />
            )}
            {data.webhook_ready === false && (
              <Alert type="error" showIcon message="App Meta của token chưa bật webhook WhatsApp trỏ về botHub" description="Tin của khách sẽ không về. Vào app trên Meta → WhatsApp → Cấu hình, đặt địa chỉ gọi lại của botHub và đăng ký trường messages, rồi kiểm tra lại." />
            )}
            {data.webhook_ready === null && <Alert type="warning" showIcon message="Chưa kiểm được webhook của app (Meta không trả lời). Vẫn nối được, nối xong nhắn thử một tin để chắc tin về." />}
            {data.need_waba_id && data.accounts.length === 0 && (
              <Alert type="info" showIcon message="Meta không liệt kê tài khoản WhatsApp nào cho token này" description="Nhập mã tài khoản WhatsApp Business ở ô trên rồi bấm Kiểm tra token. Nếu vẫn không thấy số, người dùng hệ thống chưa được gán tài khoản WhatsApp đó." />
            )}
            {data.accounts.length > 0 && bots.length > 0 && (
              <label className="pk-bot-field" style={{ marginTop: 12 }}>
                <span className="pk-bot-field-label">Bot áp dụng cho gian mới</span>
                <Select value={botId} onChange={setBotId} style={{ width: 260 }} options={[{ value: '', label: 'Chọn sau' }, ...bots.map((b) => ({ value: String(b.id), label: b.name }))]} />
              </label>
            )}
            {data.accounts.map((a) => (
              <div key={a.waba_id} className="pk-wa-account">
                <div className="pk-wa-account-head">{a.name || 'Tài khoản WhatsApp'} <span className="pk-wa-dim">· mã {a.waba_id}</span></div>
                {a.error && <Alert type="error" showIcon message={a.error} />}
                {!a.error && a.phones.length === 0 && <div className="pk-wa-dim">Tài khoản này chưa có số điện thoại nào.</div>}
                {a.phones.map((p) => {
                  const st = STATE[p.state];
                  return (
                    <div key={p.id} className="pk-wa-phone">
                      <div className="pk-wa-phone-row">
                        <div className="pk-wa-phone-main">
                          <b>{p.display_phone_number}</b>{p.verified_name ? ` · ${p.verified_name}` : ''}
                          <div>
                            <Tag color={st.color}>{st.text}</Tag>
                            {p.is_on_biz_app && <Tag color="blue">Đang dùng song song app điện thoại</Tag>}
                            {p.page_id !== null && <Tag>Đã có gian{p.page_name ? `: ${p.page_name}` : ''}</Tag>}
                          </div>
                          <div className="pk-wa-dim">{st.hint}</div>
                        </div>
                        <div className="pk-wa-phone-acts">
                          <Button size="small" type={p.page_id === null ? 'primary' : 'default'} loading={busy === p.id} disabled={blocked || busy !== null || p.state === 'on_premise' || p.state === 'blocked'} onClick={() => connect(a, p)}>
                            {p.page_id === null ? 'Thêm gian' : 'Dùng token này'}
                          </Button>
                          {p.page_id !== null && p.state === 'register' && (
                            <Button size="small" danger onClick={() => setRegistering(registering === p.id ? null : p.id)}>{registering === p.id ? 'Đóng' : 'Đăng ký số…'}</Button>
                          )}
                        </div>
                      </div>
                      {registering === p.id && p.page_id !== null && <RegisterBox phone={p} onDone={() => { setRegistering(null); inspect(); }} />}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </Modal>
    </>
  );
}
