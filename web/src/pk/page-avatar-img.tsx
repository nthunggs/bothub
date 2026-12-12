// Logo thật của gian (avatar_url nội bộ của máy chủ), phủ lên nền chữ cái; lỗi tải hoặc chưa có thì giữ chữ cái.
import { useEffect, useState, type ReactNode } from 'react';

/** Ảnh mặc định của gian Google Business chưa đặt logo riêng (biểu tượng cửa hàng), thay cho chữ cái đầu. */
const GOOGLE_PAGE_LOGO = `${import.meta.env.BASE_URL}platform-google-business.png`;

/** Logo để hiện cho một gian: logo riêng nếu có, không thì ảnh mặc định theo nền tảng (hiện chỉ Google), không có thì null (hiện chữ cái). */
export const pageLogoSrc = (p: { avatar_url?: string | null; platform: string }): string | null => p.avatar_url || (p.platform === 'google' ? GOOGLE_PAGE_LOGO : null);

export function PageLogoImg({ src, children }: { src: string | null | undefined; children: ReactNode }) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  useEffect(() => setState('idle'), [src]);
  return (
    <>
      {state === 'ok' ? null : children}
      {src && state !== 'fail' && <img className="pk-logo-img" src={src} alt="" loading="lazy" onLoad={() => setState('ok')} onError={() => setState('fail')} style={{ opacity: state === 'ok' ? 1 : 0 }} />}
    </>
  );
}
