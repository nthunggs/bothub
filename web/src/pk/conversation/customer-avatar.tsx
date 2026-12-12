// Ảnh đại diện khách: ảnh thật (qua máy chủ bot) phủ lên nền chữ cái; chưa có ảnh hoặc tải lỗi thì giữ chữ cái.
import type { CSSProperties } from 'react';
import { PageLogoImg } from '../page-avatar-img';
import { avatarOf } from './utils';

export function CustomerAvatar({ name, src, size, style }: { name: string | null; src?: string | null; size: 'row' | 'lg' | 'msg' | 'info'; style?: CSSProperties }) {
  const av = avatarOf(name);
  return (
    <span className={`pk-ava ${size}`} style={{ background: av.bg, ...style }}>
      <PageLogoImg src={src}>{av.letter}</PageLogoImg>
    </span>
  );
}
