// Thẻ Threads ở Connect: nút nối tài khoản Threads (Threads Login, mỗi tài khoản một gian), báo kết quả nối khi Threads chuyển về,
// dòng trạng thái đồng bộ từng tài khoản và nút đồng bộ ngay.
import { Button, Tag, Tooltip } from 'antd';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, errMsg } from '../../api';
import { timeAgo } from '../../lib';
import { useNotify } from './bot-kit';

export interface ThreadsAccount {
  page_id: number;
  name: string;
  username: string | null;
  connected: boolean;
  expires_at: string | null;
  synced_at: string | null;
  sync_error: string | null;
  imported: boolean;
}

export interface ThreadsStatus {
  enabled: boolean;
  redirect_uri: string;
  accounts: ThreadsAccount[];
}

const RESULT: Record<string, string> = {
  chua_bat: 'Chưa cấu hình app Threads: nhập Threads App ID và Threads App Secret ở tab Cấu hình',
  het_han: 'Phiên nối đã hết hạn, bấm nối lại',
  khong_co_quyen: 'Chỉ Quản trị được nối tài khoản Threads',
  huy: 'Đã huỷ nối Threads',
  thieu_quyen: 'Tài khoản chưa cấp đủ quyền, hoặc chưa là người thử Threads của ứng dụng (xem tab Hướng dẫn)',
  loi: 'Threads báo lỗi khi nối, thử lại sau',
};

/** Đọc kết quả nối do máy chủ gắn lên địa chỉ khi Threads chuyển về (?threads=ok…), báo rồi tải lại danh sách gian. */
export function useThreadsConnectResult(onConnected: () => void): void {
  const [params, setParams] = useSearchParams();
  const toast = useNotify();
  useEffect(() => {
    const r = params.get('threads');
    if (!r) return;
    if (r === 'ok') toast('Đã nối tài khoản Threads. Câu trả lời trong 7 ngày gần nhất đang về hộp thư');
    else if (r === 'cap_nhat') toast('Đã cập nhật quyền của tài khoản Threads');
    else toast(RESULT[r] ?? 'Nối Threads không thành công', 'error');
    if (r === 'ok' || r === 'cap_nhat') onConnected();
    const next = new URLSearchParams(params);
    next.delete('threads');
    setParams(next, { replace: true });
  }, [params, setParams, toast, onConnected]);
}

export function ThreadsConnectButton({ status }: { status: ThreadsStatus | null }) {
  if (!status) return null;
  if (!status.enabled) return <Button disabled title="Nhập Threads App ID và Threads App Secret ở tab Cấu hình trước">Nối tài khoản Threads</Button>;
  return (
    <Button type="primary" href="/api/channels/threads/connect" title="Đăng nhập Threads để botHub đọc và trả lời câu trả lời dưới bài của tài khoản">
      Nối tài khoản Threads
    </Button>
  );
}

/** Trạng thái đồng bộ từng tài khoản Threads, kèm nút đồng bộ ngay (tự đồng bộ 10 phút một lần). */
export function ThreadsAccountsNote({ status, onChanged }: { status: ThreadsStatus | null; onChanged: () => void }) {
  const toast = useNotify();
  const [busy, setBusy] = useState<number | null>(null);
  if (!status || !status.accounts.length) return null;
  const sync = async (a: ThreadsAccount): Promise<void> => {
    setBusy(a.page_id);
    try {
      const r = await api<{ ok: boolean; skipped?: boolean; status?: string; fresh?: number; mentions_skipped?: boolean }>(`/channels/threads/pages/${a.page_id}/sync`, { method: 'POST' });
      if (r.skipped) toast('Vừa đồng bộ xong, thử lại sau một phút');
      else if (!r.ok) toast(`${a.name}: chưa đồng bộ được, xem dòng lỗi bên cạnh`, 'error');
      else toast(r.fresh ? `${a.name}: có ${r.fresh} hội thoại có câu trả lời mới` : `${a.name}: không có câu trả lời mới`);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  return (
    <div className="pk-conn-threads" style={{ display: 'grid', gap: 6, marginBottom: 12 }}>
      {status.accounts.map((a) => (
        <div key={a.page_id} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <b>{a.name}</b>
          {a.connected ? <Tag color="green">Đã nối</Tag> : <Tag color="red">Mất kết nối, bấm nối lại</Tag>}
          <span className="pk-bot-muted">
            {a.synced_at ? `Đồng bộ ${timeAgo(a.synced_at)}` : a.imported ? '' : 'Đang nhập lần đầu'}
          </span>
          {a.sync_error && (
            <Tooltip title={a.sync_error}>
              <span className="pk-bot-muted" style={{ color: 'var(--pk-warn, #b45309)' }}>{a.sync_error.length > 70 ? `${a.sync_error.slice(0, 70)}…` : a.sync_error}</span>
            </Tooltip>
          )}
          <Button size="small" icon={<ArrowsClockwise size={14} />} loading={busy === a.page_id} disabled={!a.connected} onClick={() => void sync(a)}>Đồng bộ ngay</Button>
        </div>
      ))}
    </div>
  );
}
