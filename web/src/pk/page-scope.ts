// Gian (page) đang mở trong giao diện kiểu Pancake. Đường dẫn: /p/<id> một gian, /p/multi?ids=1,2 chế độ gộp trang.
import { useParams, useSearchParams } from 'react-router-dom';

export interface PageScope {
  /** Phần :pageKey trên đường dẫn ('12' hoặc 'multi') để dựng link con */
  key: string;
  /** Id các gian đang xem (một hoặc nhiều) */
  ids: number[];
  merged: boolean;
}

export function usePageScope(): PageScope {
  const { pageKey = '' } = useParams();
  const [sp] = useSearchParams();
  if (pageKey === 'multi') {
    const ids = (sp.get('ids') ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
    return { key: 'multi', ids, merged: true };
  }
  const id = Number(pageKey);
  return { key: pageKey, ids: Number.isInteger(id) && id > 0 ? [id] : [], merged: false };
}

/** Đường dẫn trong cùng phạm vi gian, giữ ?ids khi đang gộp trang. */
export function scopePath(scope: PageScope, sub = ''): string {
  const base = `/p/${scope.key}${sub ? `/${sub}` : ''}`;
  return scope.merged ? `${base}?ids=${scope.ids.join(',')}` : base;
}

const LAST_SCOPE_KEY = 'pk:last-scope';

/** Nhớ gian đang mở (theo tab) để menu trên cùng vẫn dẫn đúng khi sang khu không gắn với gian nào (Bot, Kết nối). */
export function rememberScope(scope: PageScope): void {
  if (!scope.ids.length) return;
  try {
    sessionStorage.setItem(LAST_SCOPE_KEY, JSON.stringify(scope));
  } catch {
    // Trình duyệt chặn bộ nhớ tab: menu sẽ dẫn về Bảng điều khiển
  }
}

/** Gian mở gần nhất trong tab này; null khi chưa mở gian nào. */
export function lastScope(): PageScope | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(LAST_SCOPE_KEY) ?? 'null') as Partial<PageScope> | null;
    if (!v || typeof v.key !== 'string' || !Array.isArray(v.ids)) return null;
    const ids = v.ids.filter((n) => Number.isInteger(n) && n > 0);
    if (!ids.length || !/^(multi|\d+)$/.test(v.key)) return null;
    return { key: v.key, ids, merged: v.key === 'multi' };
  } catch {
    return null;
  }
}
