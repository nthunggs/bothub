// Thẻ gian 349×84 kiểu Pancake: ảnh 64 (chữ cái), tên, logo nền tảng 14 + ký hiệu, viên cam số chưa đọc góc phải trên. Rê chuột: viền xanh, bóng, 2 nút tròn 20 (ghim, ẩn).
import { Eye, EyeSlash, PushPin } from '@phosphor-icons/react';
import { Checkbox, Tooltip } from 'antd';
import type { ReactNode } from 'react';
import { PlatformLogo, platformStyle, shopCode } from '../../pages/inbox/platform';
import { PageLogoImg, pageLogoSrc } from '../page-avatar-img';
import type { DashboardPage } from './types';

export function PageAvatar({ page }: { page: DashboardPage }) {
  const letter = (page.name.trim()[0] ?? '?').toUpperCase();
  return (
    <span className="pk-db-avatar" style={{ background: page.color ?? platformStyle(page.platform).tile }} aria-hidden="true">
      <PageLogoImg src={pageLogoSrc(page)}>{letter}</PageLogoImg>
    </span>
  );
}

interface Props {
  page: DashboardPage;
  unread: number;
  onOpen: () => void;
  selected?: boolean;
  onPin?: () => void;
  onHide?: () => void;
  /** Ghim và ẩn bấm được hay không (đang gửi lệnh thì khoá) */
  busy?: boolean;
  extra?: ReactNode;
  /** Có hàm này thì thẻ hiện ô tích chọn (rê chuột, hoặc luôn hiện khi đã có thẻ được chọn); bấm ô không mở trang */
  onToggle?: () => void;
}

export function PageCard({ page, unread, onOpen, selected, onPin, onHide, busy, extra, onToggle }: Props) {
  const stop = (fn?: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn?.();
  };
  return (
    <div role="button" tabIndex={0} className={`pk-db-page${selected ? ' sel' : ''}`} onClick={onOpen} onKeyDown={(e) => e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen())}>
      {page.pinned && !page.hidden ? <PushPin className="pk-db-pinned" size={16} weight="fill" /> : null}
      <PageAvatar page={page} />
      <span className="pk-db-info">
        <div className="pk-db-name" title={page.name}>{page.name}</div>
        <div className="pk-db-sub">
          <PlatformLogo platform={page.platform} size={14} />
          <span className="pk-db-code">{shopCode(page.platform, page.name, page.code)}</span>
        </div>
      </span>
      {unread > 0 ? <span className="pk-db-unread" aria-label={`${unread} chưa đọc`}>{unread > 99 ? '99+' : unread}</span> : null}
      {extra}
      {onToggle ? (
        <span className="pk-db-chk" onClick={stop()}>
          <Checkbox checked={!!selected} aria-label={`Chọn trang ${page.name}`} onChange={() => onToggle()} />
        </span>
      ) : null}
      {onPin || onHide ? (
        <span className="pk-db-acts">
          {onPin && !page.hidden ? (
            <Tooltip title={page.pinned ? 'Bỏ ghim trang' : 'Ghim trang'}>
              <button type="button" className={`pk-db-act${page.pinned ? ' on' : ''}`} disabled={busy} aria-label={page.pinned ? 'Bỏ ghim trang' : 'Ghim trang'} onClick={stop(onPin)}>
                <PushPin size={14} weight="fill" />
              </button>
            </Tooltip>
          ) : null}
          {onHide ? (
            <Tooltip title={page.hidden ? 'Hiện trang' : 'Ẩn trang'}>
              <button type="button" className="pk-db-act" disabled={busy} aria-label={page.hidden ? 'Hiện trang' : 'Ẩn trang'} onClick={stop(onHide)}>
                {page.hidden ? <Eye size={14} weight="fill" /> : <EyeSlash size={14} weight="fill" />}
              </button>
            </Tooltip>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
