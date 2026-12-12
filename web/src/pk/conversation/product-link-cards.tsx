// Thẻ xem trước dưới tin có link sản phẩm của cửa hàng (https://<tên miền cửa hàng>/<alias>): ảnh, tên, giá. Một API gộp tra nhiều link cùng lúc,
// kết quả (kể cả "không phải sản phẩm của cửa hàng") nhớ trong phiên trình duyệt. Không tra được thì tin vẫn hiện link thường.
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { vnd } from './money';
import { Thumb } from './order-thumb';

interface Item { title: string; price_vnd: number; image_url: string | null; url: string }

/** host/alias → sản phẩm, hoặc null khi đã tra mà không khớp */
const known = new Map<string, Item | null>();
const waiting = new Map<number, Set<string>>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
const MAX_PER_CALL = 20;
const LINK_RE = /https:\/\/([a-z0-9]([a-z0-9.-]*[a-z0-9])?)\/([a-z0-9][a-z0-9._-]{0,199})(?![a-z0-9._-])/gi;

/** Các khoá host/alias có trong chữ của tin (tối đa 3 link mỗi tin) */
export function linkKeys(text: string | null): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const m of text.matchAll(LINK_RE)) {
    const key = `${m[1]!.toLowerCase()}/${m[3]!.toLowerCase()}`;
    if (!out.includes(key)) out.push(key);
    if (out.length >= 3) break;
  }
  return out;
}

function flush(): void {
  timer = null;
  const jobs = [...waiting.entries()];
  waiting.clear();
  for (const [convId, keys] of jobs) {
    const list = [...keys];
    for (let i = 0; i < list.length; i += MAX_PER_CALL) {
      const chunk = list.slice(i, i + MAX_PER_CALL);
      api<{ items: Record<string, Item> }>(`/pk/conversation/conversations/${convId}/product-links?links=${encodeURIComponent(chunk.join(','))}`)
        .then((r) => { for (const k of chunk) known.set(k, r.items[k] ?? null); })
        .catch(() => { for (const k of chunk) known.set(k, null); })
        .finally(() => listeners.forEach((l) => l()));
    }
  }
}

function want(convId: number, keys: string[]): void {
  const fresh = keys.filter((k) => !known.has(k));
  if (!fresh.length) return;
  for (const k of fresh) known.set(k, null); // đang tra: chưa hiện gì, tránh hỏi lặp
  waiting.set(convId, new Set([...(waiting.get(convId) ?? []), ...fresh]));
  if (!timer) timer = setTimeout(flush, 80);
}

export function ProductLinkCards({ convId, text }: { convId: number; text: string | null }) {
  const keys = linkKeys(text);
  const [, tick] = useState(0);
  useEffect(() => {
    const l = (): void => tick((n) => n + 1);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  useEffect(() => { want(convId, keys); }, [convId, keys.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  const items = keys.map((k) => known.get(k)).filter((x): x is Item => !!x);
  if (!items.length) return null;
  return (
    <>
      {items.map((p) => (
        <a key={p.url} className="pk-plink" href={p.url} target="_blank" rel="noopener noreferrer" title="Mở trang sản phẩm">
          <Thumb src={p.image_url} />
          <span className="pk-ocard-main"><span className="pk-clip">{p.title}</span><span className="pk-dim">{vnd(p.price_vnd)}</span></span>
        </a>
      ))}
    </>
  );
}
