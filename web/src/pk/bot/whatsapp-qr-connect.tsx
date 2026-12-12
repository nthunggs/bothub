// Nối WhatsApp bằng mã QR (thiết bị liên kết, như WhatsApp Web). Chỉ Quản trị thấy (cha kiểm quyền).
// Đây là cách không chính thức của WhatsApp: có thể bị khóa số, nên cảnh báo ngay trong hộp và khuyên thử bằng số phụ.
// Mã QR do cầu nối WhatsApp sinh, trình duyệt chỉ vẽ lại; mã đổi khoảng 20 giây một lần và được lấy lại liên tục khi hộp còn mở.
import { Alert, Button, Modal, Popconfirm, QRCode, Tag } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { useNotify } from './bot-kit';
import { WhatsappQrSync } from './whatsapp-qr-sync';

type Pairing =
  | { status: 'starting' }
  | { status: 'qr'; qr: string }
  | { status: 'connected'; page_id: number; refreshed: boolean }
  | { status: 'expired' | 'failed' };

const POLL_MS = 2000;
const WARNING = 'Cách này không chính thức: WhatsApp có thể khóa số đang dùng. Nên thử bằng số phụ trước.';

export function WhatsappQrConnectButton({ onDone, label = 'Quét mã QR (như WhatsApp Web)', primary }: { onDone: () => void; label?: string; primary?: boolean }) {
  const toast = useNotify();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<Pairing>({ status: 'starting' });
  const [err, setErr] = useState<string | null>(null);
  const pairId = useRef<string | null>(null);
  const timer = useRef<number | null>(null);
  const alive = useRef(false);

  const stopPolling = useCallback((): void => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const poll = useCallback((): void => {
    const id = pairId.current;
    if (!id || !alive.current) return;
    api<Pairing>(`/channels/whatsapp-qr/pair/${id}`)
      .then((p) => {
        if (!alive.current || pairId.current !== id) return;
        setView(p);
        if (p.status === 'connected') {
          toast(p.refreshed ? 'Đã nối lại số WhatsApp này' : 'Đã nối WhatsApp. Gian đang tắt, gắn bot và bật chế độ ở bảng bên dưới');
          onDone();
          return;
        }
        if (p.status === 'expired' || p.status === 'failed') return;
        timer.current = window.setTimeout(poll, POLL_MS);
      })
      .catch((e: unknown) => {
        if (!alive.current) return;
        setErr(errMsg(e));
      });
  }, [onDone, toast]);

  const start = useCallback((): void => {
    stopPolling();
    setErr(null);
    setView({ status: 'starting' });
    api<{ id: string }>('/channels/whatsapp-qr/pair', { method: 'POST', body: {} })
      .then((r) => {
        if (!alive.current) {
          void api(`/channels/whatsapp-qr/pair/${r.id}`, { method: 'DELETE' }).catch(() => undefined);
          return;
        }
        pairId.current = r.id;
        poll();
      })
      .catch((e: unknown) => alive.current && setErr(errMsg(e)));
  }, [poll, stopPolling]);

  // Mở hộp thì bắt đầu một phiên quét; đóng hộp thì huỷ. Chỉ phụ thuộc `open`: hàm start mới ở mỗi lần vẽ không được làm khởi động lại phiên
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    if (!open) return;
    alive.current = true;
    startRef.current();
    return () => {
      alive.current = false;
      stopPolling();
      const id = pairId.current;
      pairId.current = null;
      if (id) void api(`/channels/whatsapp-qr/pair/${id}`, { method: 'DELETE' }).catch(() => undefined);
    };
  }, [open, stopPolling]);

  const done = view.status === 'connected';
  return (
    <>
      <Button type={primary ? 'primary' : 'default'} onClick={() => setOpen(true)} title="Liên kết số WhatsApp bằng cách quét mã QR, giống WhatsApp Web">
        {label}
      </Button>
      <Modal open={open} centered width={520} className="pk-bot-modal" title="Nối WhatsApp bằng mã QR" onCancel={() => setOpen(false)} destroyOnClose footer={<Button type="primary" onClick={() => setOpen(false)}>{done ? 'Xong' : 'Đóng'}</Button>}>
        <Alert type="warning" showIcon message={WARNING} style={{ marginBottom: 12 }} />
        {!done && (
          <div className="pk-wa-help">
            Trên điện thoại mở WhatsApp › Thiết bị đã liên kết › Liên kết thiết bị, rồi quét mã bên dưới. Mã tự đổi khi hết hạn, không cần bấm gì.
          </div>
        )}
        {err && <Alert type="error" showIcon message={err} style={{ margin: '12px 0' }} action={<Button size="small" onClick={start}>Thử lại</Button>} />}
        {!err && (
          <div className="pk-waqr-box">
            {view.status === 'qr' && <QRCode value={view.qr} size={240} errorLevel="M" bordered={false} />}
            {view.status === 'starting' && <span className="pk-bot-muted">Đang lấy mã QR…</span>}
            {(view.status === 'expired' || view.status === 'failed') && (
              <div className="pk-waqr-note">
                <span>{view.status === 'expired' ? 'Mã đã hết hạn.' : 'Không nối được số này.'}</span>
                <Button type="primary" onClick={start}>Lấy mã mới</Button>
              </div>
            )}
            {view.status === 'connected' && (
              <div className="pk-waqr-note">
                <Tag color="green">Đã nối</Tag>
                <span>Gian WhatsApp mới đã được tạo ở trạng thái tắt, chưa gắn bot. Gắn bot và bật chế độ ở bảng gian.</span>
              </div>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}

interface Session { page_id: number; name: string; state: 'qr' | 'connecting' | 'open' | 'reconnecting' | 'relink' | 'closed' | 'none' | 'unreachable' }

const STATE: Record<Session['state'], { text: string; color: string }> = {
  open: { text: 'Đang kết nối', color: 'green' },
  connecting: { text: 'Đang kết nối…', color: 'blue' },
  qr: { text: 'Đang kết nối…', color: 'blue' },
  reconnecting: { text: 'Mất mạng, đang tự nối lại', color: 'orange' },
  relink: { text: 'Cần quét mã lại', color: 'red' },
  closed: { text: 'Đã dừng', color: 'red' },
  none: { text: 'Cần quét mã lại', color: 'red' },
  unreachable: { text: 'Chưa hỏi được dịch vụ WhatsApp', color: 'default' },
};

/** Trạng thái thật của các gian WhatsApp quét mã (hỏi cầu nối, làm mới 15 giây) kèm nút Ngắt kết nối. Không có gian nào thì không hiện gì. */
export function WhatsappQrSessions({ onChanged }: { onChanged: () => void }) {
  const toast = useNotify();
  const list = useApi<{ sessions: Session[] }>('/channels/whatsapp-qr/sessions');
  const [busy, setBusy] = useState<number | null>(null);
  const { reload } = list;
  useEffect(() => {
    const t = window.setInterval(reload, 15_000);
    return () => window.clearInterval(t);
  }, [reload]);
  const sessions = list.data?.sessions ?? [];
  if (!sessions.length) return null;

  const logout = (s: Session): void => {
    setBusy(s.page_id);
    api(`/channels/whatsapp-qr/pages/${s.page_id}/logout`, { method: 'POST', body: {} })
      .then(() => { toast(`Đã ngắt kết nối ${s.name}`); reload(); onChanged(); })
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setBusy(null));
  };
  const needRelink = sessions.filter((s) => s.state === 'relink' || s.state === 'none' || s.state === 'closed');
  return (
    <div className="pk-waqr-sessions">
      {needRelink.length > 0 && (
        <Alert type="error" showIcon message={`Cần quét mã lại: ${needRelink.map((s) => s.name).join(', ')}`} description="Phiên WhatsApp đã bị đăng xuất. Bấm Quét mã QR ở trên và quét lại bằng đúng số đó; gian và lịch sử tin giữ nguyên." />
      )}
      {sessions.map((s) => (
        <div key={s.page_id}>
          <div className="pk-waqr-row">
            <span className="pk-bot-ellipsis">{s.name}</span>
            <Tag color={STATE[s.state].color}>{STATE[s.state].text}</Tag>
            <Popconfirm title="Ngắt kết nối số này?" description="Thiết bị liên kết bị gỡ khỏi WhatsApp; muốn nhận tin lại phải quét mã." okText="Ngắt kết nối" cancelText="Giữ" onConfirm={() => logout(s)}>
              <Button size="small" danger loading={busy === s.page_id}>Ngắt kết nối</Button>
            </Popconfirm>
          </div>
          {s.state === 'open' && <WhatsappQrSync pageId={s.page_id} />}
        </div>
      ))}
    </div>
  );
}
