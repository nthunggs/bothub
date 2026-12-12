// Chuông thông báo ở thanh trên: số việc đang chờ (khách chờ nhân viên, bot đánh dấu cần kiểm, hội thoại giao cho mình),
// bấm mở danh sách để vào thẳng hội thoại. Dữ liệu lấy từ /inbox/summary và /inbox/conversations, chỉ trong phạm vi gian của người xem.
import { Badge, Empty, Popover, Segmented, Spin } from 'antd';
import { Bell } from '@phosphor-icons/react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../api';
import { PlatformLogo } from '../pages/inbox/platform';
import { CustomerAvatar } from './conversation/customer-avatar';
import { fmtListTime } from './conversation/utils';

type Tab = 'unassigned' | 'needs_check' | 'mine';

interface Counts {
  unassigned: number;
  needs_check: number;
  mine: number;
}

interface Item {
  id: number;
  page_id: number;
  page_name: string;
  platform: string;
  customer_name: string | null;
  customer_avatar_url?: string | null;
  last_preview: string | null;
  last_message_at: string | null;
  handoff_note: string | null;
  needs_check_note: string | null;
}

const TABS: { key: Tab; label: string; empty: string }[] = [
  { key: 'unassigned', label: 'Chờ nhân viên', empty: 'Không có khách nào đang chờ' },
  { key: 'needs_check', label: 'Cần kiểm', empty: 'Bot không đánh dấu hội thoại nào cần kiểm' },
  { key: 'mine', label: 'Giao cho bạn', empty: 'Chưa có hội thoại nào giao cho bạn' },
];

function BellList({ counts, onPick }: { counts: Counts | null; onPick: (it: Item) => void }) {
  const first = TABS.find((t) => (counts?.[t.key] ?? 0) > 0)?.key ?? 'unassigned';
  const [tab, setTab] = useState<Tab>(first);
  const list = useApi<{ conversations: Item[] }>(`/inbox/conversations?${tab}=1&limit=20`);
  const rows = list.data?.conversations ?? [];
  const cur = TABS.find((t) => t.key === tab)!;
  return (
    <div className="pk-bell-pop">
      <div className="pk-bell-head">Thông báo</div>
      <Segmented
        block size="small" value={tab} onChange={(v) => setTab(v as Tab)}
        options={TABS.map((t) => ({ value: t.key, label: <span>{t.label}{counts ? ` (${counts[t.key]})` : ''}</span> }))}
      />
      <div className="pk-bell-list">
        {list.loading && rows.length === 0 && <div className="pk-bell-note"><Spin size="small" /></div>}
        {list.error && <div className="pk-bell-note">{list.error}</div>}
        {!list.loading && !list.error && rows.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={cur.empty} />}
        {rows.map((it) => {
          const note = tab === 'needs_check' ? it.needs_check_note : tab === 'unassigned' ? it.handoff_note : null;
          return (
            <button key={it.id} type="button" className="pk-bell-item" onClick={() => onPick(it)}>
              <span className="pk-bell-ava">
                <CustomerAvatar name={it.customer_name} src={it.customer_avatar_url ?? null} size="row" />
                <span className="pk-bell-plat"><PlatformLogo platform={it.platform} size={14} /></span>
              </span>
              <span className="pk-bell-main">
                <span className="pk-bell-top">
                  <span className="pk-bell-name">{it.customer_name ?? 'Khách chưa rõ tên'}</span>
                  <span className="pk-bell-time">{fmtListTime(it.last_message_at)}</span>
                </span>
                <span className="pk-bell-sub">{note || it.last_preview || '[Ảnh, nhãn dán hoặc thẻ sản phẩm]'}</span>
                <span className="pk-bell-page">{it.page_name}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function NotifyBell({ counts }: { counts: Counts | null }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const total = counts ? counts.unassigned + counts.needs_check : 0;
  return (
    <Popover
      open={open} onOpenChange={setOpen} trigger="click" placement="bottomRight" arrow={false} destroyOnHidden
      content={<BellList counts={counts} onPick={(it) => { setOpen(false); navigate(`/p/${it.page_id}?c=${it.id}`); }} />}
    >
      <button type="button" className="pk-bell" aria-label={`Thông báo${total ? `, ${total} việc đang chờ` : ''}`}>
        <Badge count={total} size="small" offset={[2, -2]}>
          <Bell size={20} weight="fill" color="#fff" />
        </Badge>
      </button>
    </Popover>
  );
}
