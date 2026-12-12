// Thẻ xem trước dưới tin có link (ảnh đại diện, tiêu đề, tên trang): máy chủ đọc trang đích một lần, kết quả nhớ trong phiên trình duyệt.
// Link của cửa hàng đã có thẻ sản phẩm thì không hiện thêm thẻ này. Trang không đọc được thì tin vẫn hiện link thường.
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';

interface Preview { title: string; description: string; site: string; has_image: boolean }

/** link → bản xem trước, hoặc null khi đã hỏi mà trang không có */
const known = new Map<string, Preview | null>();
const asking = new Map<string, Promise<Preview | null>>();
const URL_RE = /https:\/\/[^\s<>"']+/;

/** Link đầu tiên trong chữ của tin (bỏ dấu câu dính ở cuối) */
export function firstLink(text: string | null): string | null {
  const m = text ? URL_RE.exec(text) : null;
  return m ? m[0].replace(/[.,;:!?)\]]+$/, '') : null;
}

function ask(convId: number, url: string): Promise<Preview | null> {
  let p = asking.get(url);
  if (!p) {
    p = api<{ preview: Preview | null }>(`/pk/conversation/conversations/${convId}/link-preview?url=${encodeURIComponent(url)}`)
      .then((r) => r.preview)
      .catch(() => null)
      .then((v) => { known.set(url, v); asking.delete(url); return v; });
    asking.set(url, p);
  }
  return p;
}

export function LinkPreviewCard({ convId, text }: { convId: number; text: string | null }) {
  const url = firstLink(text);
  const [preview, setPreview] = useState<Preview | null>(url ? known.get(url) ?? null : null);
  const [noImage, setNoImage] = useState(false);
  const holder = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!url) return;
    if (known.has(url)) { setPreview(known.get(url) ?? null); return; }
    let stale = false;
    // Chờ một nhịp cho thẻ sản phẩm (nếu là link của cửa hàng) hiện trước: đã có thẻ sản phẩm thì không hỏi nữa
    const t = setTimeout(() => {
      if (holder.current?.parentElement?.querySelector('.pk-plink')) return;
      void ask(convId, url).then((v) => { if (!stale) setPreview(v); });
    }, 500);
    return () => { stale = true; clearTimeout(t); };
  }, [convId, url]);
  if (!url) return null;
  if (!preview) return <span ref={holder} hidden />;
  return (
    <a className="pk-linkprev" href={url} target="_blank" rel="noreferrer noopener" title={preview.description || preview.title}>
      {preview.has_image && !noImage && (
        <img src={`/api/pk/conversation/conversations/${convId}/link-preview/image?url=${encodeURIComponent(url)}`} alt="" loading="lazy" onError={() => setNoImage(true)} />
      )}
      <span className="pk-linkprev-title">{preview.title}</span>
      <span className="pk-linkprev-site">{preview.site}</span>
    </a>
  );
}
