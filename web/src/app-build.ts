// Phát hiện giao diện đang mở đã cũ: máy chủ gửi dấu bản giao diện (X-App-Build) trong mọi câu trả lời /api.
// Tab mở từ trước một lần cài sẽ thấy dấu đổi; khi đó hiện thanh nhắc tải lại, vì mã cũ gọi API mới có thể lỗi màn hình.
let first: string | null = null;
let outdated = false;
const listeners = new Set<() => void>();

export function noteBuild(h: string | null): void {
  if (!h || h === 'dev') return;
  if (first === null) { first = h; return; }
  if (h !== first && !outdated) {
    outdated = true;
    listeners.forEach((f) => f());
  }
}

export const isOutdated = (): boolean => outdated;

export function onOutdated(f: () => void): () => void {
  listeners.add(f);
  return () => { listeners.delete(f); };
}

/** Dấu bản giao diện tab này đang chạy (null khi chưa gọi API lần nào) */
export const currentBuild = (): string | null => first;
