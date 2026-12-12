// Nút "Nối WhatsApp Business" trên thẻ WhatsApp của trang Kết nối. Chỉ Quản trị thấy (cha kiểm quyền).
import { Button } from 'antd';
import { useEffect, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { useNotify } from './bot-kit';
import { loadFacebookSdk, runEmbeddedSignup, type FbSdk } from './whatsapp-signup';

type WaConfig = { enabled: false } | { enabled: true; app_id: string; config_id: string; graph_version: string };

/** `label` đổi chữ trên nút (mặc định ghi rõ dùng song song app trên điện thoại); `primary` tô nút chính. */
export function WhatsappConnectButton({ onDone, label = 'Nối WhatsApp Business (dùng song song app trên điện thoại)', primary }: { onDone: () => void; label?: string; primary?: boolean }) {
  const toast = useNotify();
  const cfg = useApi<WaConfig>('/channels/whatsapp/config');
  const [fb, setFb] = useState<FbSdk | null>(null);
  const [busy, setBusy] = useState(false);
  const c = cfg.data?.enabled ? cfg.data : null;

  // Nạp SDK ngay khi cấu hình đã bật để bấm nút là mở được cửa sổ (trình duyệt chặn popup nếu phải đợi mạng)
  useEffect(() => {
    if (!c) return;
    let alive = true;
    loadFacebookSdk(c.app_id, c.graph_version).then((s) => alive && setFb(s)).catch((e: unknown) => alive && toast(errMsg(e), 'error'));
    return () => {
      alive = false;
    };
  }, [c, toast]);

  const click = (): void => {
    if (!c || !fb) return;
    setBusy(true);
    runEmbeddedSignup(fb, c.config_id)
      .then((r) => api<{ name: string; refreshed: boolean }>('/channels/whatsapp/signup', { method: 'POST', body: { code: r.code, waba_id: r.wabaId, phone_number_id: r.phoneNumberId } }))
      .then((r) => {
        toast(r.refreshed ? `Đã làm mới quyền của ${r.name}` : `Đã nối ${r.name}. Gian đang tắt, gắn bot và bật chế độ ở bảng bên dưới. Lịch sử tin nhắn sẽ đồng bộ về trong vài phút`);
        onDone();
      })
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setBusy(false));
  };

  const off = cfg.data !== null && !cfg.data.enabled;
  return (
    <Button
      type={primary ? 'primary' : 'default'}
      onClick={click}
      loading={busy}
      disabled={!c || !fb}
      title={off ? 'Chờ cấu hình trên Meta (biến META_WA_CONFIG_ID)' : 'Nối số WhatsApp Business, điện thoại vẫn dùng app như cũ'}
    >
      {off ? `${label}: chờ cấu hình trên Meta` : label}
    </Button>
  );
}
