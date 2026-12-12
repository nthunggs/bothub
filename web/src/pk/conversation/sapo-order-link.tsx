// Mã đơn Sapo kèm nút "Xem đơn trên Sapo" (mũi tên ra ngoài): mở trang đơn ở tab mới. Địa chỉ do máy chủ dựng sẵn (sapo_order_url); không có thì chỉ hiện mã đơn.
// Bấm trong dòng có thể thu gọn/mở rộng thì không làm dòng đó đóng mở.
import { ArrowSquareOut } from '@phosphor-icons/react';

export function SapoOrderLink({ name, url }: { name: string; url: string | null | undefined }) {
  if (!url || !/^https:\/\//.test(url)) return <>{name}</>;
  return (
    <a className="pk-solink" href={url} target="_blank" rel="noopener noreferrer" title="Xem đơn trên Sapo" onClick={(e) => e.stopPropagation()}>
      {name}<ArrowSquareOut size={12} aria-label="Xem đơn trên Sapo" />
    </a>
  );
}
