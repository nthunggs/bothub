// Ảnh đại diện Lark của một người (từ /api/users/:id/avatar) và logo Lark. Không có ảnh thì hiện chữ cái đầu.
// Dùng: <UserAvatar userId={u.id} name={u.display_name} size={20} /> trước tên người. Truyền `lark` khi biết tài khoản gắn Lark
// (hiện logo Lark nhỏ ở góc kể cả khi chưa có ảnh); không truyền thì logo chỉ hiện khi ảnh tải được (ảnh chỉ có khi người đó từng đăng nhập Lark).
import { useEffect, useState, type CSSProperties } from 'react';
import larkIcon from '../assets/lark-64.png';

export function LarkLogo({ size = 14, className }: { size?: number; className?: string }) {
  return <img className={className} src={larkIcon} width={size} height={size} alt="" aria-hidden="true" draggable={false} />;
}

interface Props {
  userId: number | null | undefined;
  name: string;
  size?: number;
  /** Tài khoản gắn Lark (đã biết); undefined = suy ra từ việc có ảnh hay không */
  lark?: boolean;
  /** Đã biết chắc không có ảnh (khỏi gọi máy chủ) */
  noPhoto?: boolean;
  /** Logo Lark ở góc: kích thước riêng (mặc định 10 khi ảnh ≤ 24px, 14 khi lớn hơn) */
  badge?: number;
  style?: CSSProperties;
}

export function UserAvatar({ userId, name, size = 20, lark, noPhoto, badge, style }: Props) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setLoaded(false);
    setFailed(false);
  }, [userId]);
  const showImg = !!userId && !noPhoto && !failed;
  const showBadge = lark === undefined ? loaded : lark;
  const b = badge ?? (size <= 24 ? 10 : 14);
  const letter = ([...name.trim()][0] ?? '?').toUpperCase();
  return (
    <span className="pk-uav" style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.45)), ...style }} aria-hidden="true">
      <span className="pk-uav-face">
        {loaded && showImg ? null : letter}
        {showImg && <img src={`/api/users/${userId}/avatar`} alt="" loading="lazy" onLoad={() => setLoaded(true)} onError={() => setFailed(true)} style={{ opacity: loaded ? 1 : 0 }} />}
      </span>
      {showBadge && <LarkLogo size={b} className="pk-uav-lark" />}
    </span>
  );
}
