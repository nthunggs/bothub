// Nút dừng khẩn "Tạm dừng toàn bộ" (global_kill): dừng mọi page, có xác nhận. Bot đang chạy thì chỉ có nút; khi đang tạm dừng mới hiện nhãn "Bot đang tạm dừng" và nút đổi thành Bật lại bot.
import { Button, Tag } from 'antd';
import { Pause, Play } from '@phosphor-icons/react';
import { useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { atLeast, useUser } from '../../auth';
import { ConfirmModal, useNotify } from './bot-kit';

export function PauseControl() {
  const user = useUser();
  const toast = useNotify();
  const { data, reload } = useApi<{ settings: { global_kill?: boolean } }>('/settings');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const paused = data?.settings.global_kill === true;

  const set = async (v: boolean): Promise<void> => {
    setBusy(true);
    try {
      await api('/settings', { method: 'PUT', body: { global_kill: v } });
      toast(v ? 'Đã tạm dừng toàn bộ bot' : 'Đã bật lại bot');
      reload();
      setConfirm(false);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!data) return null;
  return (
    <>
      {paused && <Tag color="error" className="pk-bot-paused">Bot đang tạm dừng</Tag>}
      {atLeast(user, 'manager') &&
        (paused ? (
          <Button block type="primary" icon={<Play size={16} weight="fill" />} loading={busy} onClick={() => void set(false)}>
            Bật lại bot
          </Button>
        ) : (
          <Button block type="primary" danger className="pk-bot-pause-btn" icon={<Pause size={16} weight="fill" />} onClick={() => setConfirm(true)}>
            Tạm dừng toàn bộ
          </Button>
        ))}
      {confirm && (
        <ConfirmModal title="Tạm dừng toàn bộ bot?" confirmLabel="Tạm dừng" danger busy={busy} onConfirm={() => void set(true)} onCancel={() => setConfirm(false)}>
          <p>Mọi gian ngừng soạn và ngừng gửi ngay. Nhân viên vẫn trả lời bình thường. Bật lại bằng nút cùng chỗ này.</p>
        </ConfirmModal>
      )}
    </>
  );
}
