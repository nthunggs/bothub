// Ô "Auto inbox" của một dòng bài: nhãn trạng thái ON/OFF (chỉ để xem) và nút bánh răng mở hộp cấu hình, hai phần cao bằng nhau;
// bên dưới là số bình luận đang chờ nhắn. Công tắc bật tắt chỉ có một chỗ, ở đầu hộp cấu hình.
import { GearSix } from '@phosphor-icons/react';
import { Tooltip } from 'antd';
import './auto-inbox.css';
import type { PostItem } from './types';

/** Chỉ gian Facebook, Instagram có Auto inbox. */
export const hasAutoInbox = (platform: string): boolean => platform === 'facebook' || platform === 'instagram';

interface Props {
  post: PostItem;
  onGear: () => void;
}

export function AutoInboxCell({ post: p, onGear }: Props) {
  if (!hasAutoInbox(p.platform)) return <span className="pk-ai-na">—</span>;
  const on = p.auto_inbox_enabled;
  return (
    <div className="pk-ai-cell" onClick={(e) => e.stopPropagation()}>
      <div className="pk-ai-cell-row">
        <span className={`pk-ai-state ${on ? 'on' : 'off'}`} title={on ? 'Auto inbox đang bật cho bài này' : 'Auto inbox đang tắt cho bài này'}>{on ? 'ON' : 'OFF'}</span>
        <Tooltip title={p.can_write ? 'Bật tắt và cấu hình Auto inbox của bài' : 'Xem cấu hình Auto inbox của bài'}>
          <button type="button" className="pk-ai-gear" aria-label="Cấu hình Auto inbox của bài" onClick={onGear}>
            <GearSix size={16} />
          </button>
        </Tooltip>
      </div>
      {p.auto_inbox_pending > 0 && <div className="pk-ai-pending" title="Bình luận đang chờ nhắn riêng">{p.auto_inbox_pending.toLocaleString('vi-VN')} đang chờ</div>}
    </div>
  );
}
