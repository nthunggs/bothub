// Gửi lỗi màn hình về máy chủ để tra khi có người báo "mất trang". Chỉ gửi lời lỗi, vết gọi hàm và đường dẫn trang; không gửi nội dung đang gõ.
import { currentBuild } from './app-build';

const MAX_PER_LOAD = 5;
let sent = 0;

export function reportClientError(kind: 'render' | 'error' | 'rejection', error: unknown, component?: string): void {
  if (sent >= MAX_PER_LOAD) return;
  sent++;
  const err = error instanceof Error ? error : null;
  const body = {
    kind,
    message: (err ? `${err.name}: ${err.message}` : String(error)).slice(0, 500),
    stack: err?.stack?.slice(0, 4000),
    component: component?.slice(0, 2000),
    path: location.pathname.slice(0, 200),
    build: currentBuild() ?? undefined,
  };
  try {
    void fetch('/api/client-errors', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => undefined);
  } catch {
    // không báo được thì thôi
  }
}

/** Bắt lỗi ngoài khung hiển thị React: lỗi trong sự kiện, hẹn giờ và lời hứa không ai bắt. Bỏ qua lỗi của tiện ích trình duyệt. */
export function installClientErrorReporting(): void {
  const ours = (src: string | undefined): boolean => !src || src.startsWith(location.origin);
  window.addEventListener('error', (e) => {
    if (!ours(e.filename)) return;
    reportClientError('error', e.error ?? e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const stack = e.reason instanceof Error ? e.reason.stack ?? '' : '';
    if (/(chrome|moz|safari)-extension:\/\//.test(stack)) return;
    reportClientError('rejection', e.reason);
  });
}
