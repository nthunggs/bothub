// Bấm tên hoặc ảnh đại diện của khách để xem trang cá nhân trên nền tảng (mở thẻ mới).
// Instagram mở thẳng trang của khách. Facebook mở bình luận hoặc hội thoại trong hộp thư Meta; ở đó bấm tiếp tên khách là ra trang cá nhân.
// Kênh không có đường này thì hiện nguyên nội dung, không bấm được.
import type { ReactNode } from 'react';
import { App, Tooltip } from 'antd';
import { api, errMsg } from '../../api';

interface ProfileConv { id: number; platform: string; channel_kind: string; source: 'inbox' | 'comment' }

export function hasCustomerProfile(c: Pick<ProfileConv, 'platform' | 'channel_kind'>): boolean {
  return c.channel_kind === 'meta' && (c.platform === 'facebook' || c.platform === 'instagram');
}

function hint(c: ProfileConv): string {
  if (c.platform === 'instagram') return 'Mở trang Instagram của khách';
  return c.source === 'comment' ? 'Mở bình luận này trên Facebook để xem trang cá nhân của khách' : 'Mở khách này trong hộp thư Meta để xem trang cá nhân';
}

export function CustomerProfileLink({ conv, className, children }: { conv: ProfileConv; className?: string; children: ReactNode }) {
  const { message } = App.useApp();
  if (!hasCustomerProfile(conv)) return <>{children}</>;
  const open = (): void => {
    // Mở thẻ trống ngay trong lúc bấm (trình duyệt chặn thẻ mở sau khi chờ), có đường dẫn thì chuyển thẻ đó tới
    const tab = window.open('', '_blank');
    void api<{ url: string }>(`/inbox/conversations/${conv.id}/customer-profile`)
      .then((r) => {
        if (!tab) { window.open(r.url, '_blank', 'noopener,noreferrer'); return; }
        tab.opener = null;
        tab.location.replace(r.url);
      })
      .catch((e: unknown) => {
        tab?.close();
        void message.warning(errMsg(e));
      });
  };
  return (
    <Tooltip title={hint(conv)} mouseEnterDelay={0.4}>
      <button type="button" className={`pk-profile-link${className ? ` ${className}` : ''}`} onClick={open}>{children}</button>
    </Tooltip>
  );
}
