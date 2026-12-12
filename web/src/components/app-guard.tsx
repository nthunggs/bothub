// Hai lớp chống "màn hình trắng": thanh nhắc tải lại khi máy chủ đã có bản giao diện mới, và khung bắt lỗi hiển thị.
import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { isOutdated, onOutdated } from '../app-build';
import { reportClientError } from '../client-errors';

const RELOADED_KEY = 'bothub-auto-reloaded';

/** Thanh nhỏ ở góc dưới: không tự tải lại để nhân viên không mất chữ đang gõ. */
export function OutdatedBar() {
  const [show, setShow] = useState(isOutdated());
  useEffect(() => onOutdated(() => setShow(true)), []);
  if (!show) return null;
  return (
    <div role="status" style={{ position: 'fixed', left: 16, bottom: 16, zIndex: 3000, display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderRadius: 10, background: '#fff7e0', border: '1px solid #f0c36d', color: '#5b4300', boxShadow: '0 6px 20px rgba(16,24,40,.18)', fontSize: 14 }}>
      <span>botHub vừa cập nhật. Tải lại trang để dùng bản mới.</span>
      <button type="button" onClick={() => location.reload()} style={{ border: 0, borderRadius: 6, padding: '6px 12px', background: '#0f6b5c', color: '#fff', cursor: 'pointer', font: 'inherit', fontWeight: 600 }}>Tải lại</button>
    </div>
  );
}

/** Bắt lỗi hiển thị của cả ứng dụng. Giao diện đã cũ thì tự tải lại một lần; còn lại hiện lời báo và nút tải lại thay vì màn trắng. */
export class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Lỗi hiển thị botHub', error, info.componentStack);
    reportClientError('render', error, info.componentStack ?? undefined);
    let already = false;
    try { already = sessionStorage.getItem(RELOADED_KEY) === '1'; } catch { /* không có sessionStorage */ }
    if (isOutdated() && !already) {
      try { sessionStorage.setItem(RELOADED_KEY, '1'); } catch { /* bỏ qua */ }
      location.reload();
    }
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#e9f2ef', color: '#17312b', padding: 24 }}>
        <div style={{ maxWidth: 440, textAlign: 'center' }}>
          <h1 style={{ fontSize: 20, margin: '0 0 8px' }}>Màn hình vừa gặp lỗi</h1>
          <p style={{ margin: '0 0 16px', lineHeight: 1.6 }}>Dữ liệu của anh chị không mất. Bấm tải lại trang để làm tiếp. Nếu lỗi lặp lại ở cùng một chỗ, chụp màn hình gửi Quản trị.</p>
          <button type="button" onClick={() => location.reload()} style={{ border: 0, borderRadius: 8, padding: '10px 18px', background: '#0f6b5c', color: '#fff', cursor: 'pointer', font: 'inherit', fontWeight: 600 }}>Tải lại trang</button>
        </div>
      </div>
    );
  }
}
