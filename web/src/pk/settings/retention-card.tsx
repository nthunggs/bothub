// Thẻ "Tin nhắn trong botHub": số ngày giữ tin nhắn, dùng chung cho mọi gian, chỉ Quản trị sửa (máy chủ ghi nhật ký thay đổi).
// Giá trị lưu ở khoá retention_days của /settings (7 đến 3650 ngày).
import { App as AntApp, Button, Card, Input } from 'antd';
import { Database } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { Group } from './option-row';
import { useSettings } from './settings-context';

const MIN_DAYS = 7;
const MAX_DAYS = 3650;

export function RetentionCard() {
  const { can } = useSettings();
  const { message } = AntApp.useApp();
  const res = useApi<{ settings: { retention_days?: number } }>('/settings');
  const saved = res.data?.settings.retention_days;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(saved === undefined ? '' : String(saved)), [saved]);
  // Vai không được xem cài đặt hệ thống thì máy chủ không trả mục này: không vẽ thẻ
  if (saved === undefined) return null;

  const n = Number(text);
  const valid = /^\d+$/.test(text) && n >= MIN_DAYS && n <= MAX_DAYS;
  const dirty = text !== String(saved);
  const save = async (): Promise<void> => {
    if (!valid) return;
    setBusy(true);
    try {
      await api('/settings', { method: 'PUT', body: { retention_days: n } });
      message.success('Đã lưu số ngày giữ tin nhắn');
      res.reload();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="pk-set-card" title="Tin nhắn trong botHub" variant="borderless">
      <Group
        icon={<Database size={20} />}
        title="Giữ tin nhắn trong botHub (ngày)"
        desc="Tin cũ hơn số ngày này bị xóa khỏi botHub mỗi đêm; tin trên nền tảng không bị ảnh hưởng. Ảnh và tệp có hạn riêng."
        control={
          <span style={{ display: 'inline-flex', gap: 8 }}>
            <Input
              style={{ width: 100 }}
              inputMode="numeric"
              aria-label="Giữ tin nhắn trong botHub (ngày)"
              value={text}
              disabled={!can()}
              status={dirty && !valid ? 'error' : undefined}
              onChange={(e) => setText(e.target.value.replace(/\D/g, '').slice(0, 4))}
            />
            <Button type="primary" disabled={!can() || !dirty || !valid} loading={busy} onClick={() => void save()}>Lưu</Button>
          </span>
        }
        note={dirty && !valid ? `Nhập từ ${MIN_DAYS} đến ${MAX_DAYS} ngày` : undefined}
      />
    </Card>
  );
}
