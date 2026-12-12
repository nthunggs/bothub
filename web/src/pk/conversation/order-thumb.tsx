// Ảnh nhỏ của sản phẩm (40x40; small: 28x28 trong danh sách tìm): lấy bản thu nhỏ của CDN Sapo (chèn /thumb/small sau tên miền), lỗi thì thử ảnh gốc một lần, rồi hiện ô trống.
import { Image as ImageIcon } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';

const CDN = 'https://bizweb.dktcdn.net/';

/** https://bizweb.dktcdn.net/100/x.jpg → https://bizweb.dktcdn.net/thumb/small/100/x.jpg */
export const thumbUrl = (src: string): string => (src.startsWith(CDN) && !src.startsWith(`${CDN}thumb/`) ? `${CDN}thumb/small/${src.slice(CDN.length)}` : src);

export function Thumb({ src, small = false }: { src: string | null | undefined; small?: boolean }) {
  const [stage, setStage] = useState<'thumb' | 'original' | 'none'>(src ? 'thumb' : 'none');
  useEffect(() => setStage(src ? 'thumb' : 'none'), [src]);
  if (!src || stage === 'none') return <span className={`pk-ob-thumb pk-ob-thumb-empty${small ? ' sm' : ''}`} aria-hidden><ImageIcon size={small ? 14 : 18} /></span>;
  return (
    <span className={`pk-ob-thumb${small ? ' sm' : ''}`}>
      <img
        src={stage === 'thumb' ? thumbUrl(src) : src} alt="" loading="lazy" referrerPolicy="no-referrer"
        onError={() => setStage(stage === 'thumb' && thumbUrl(src) !== src ? 'original' : 'none')}
      />
    </span>
  );
}
