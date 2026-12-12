// Gọi API: tự thêm header chống giả mạo, 401 thì về trang đăng nhập.
import { useCallback, useEffect, useState } from 'react';
import { noteBuild } from './app-build';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

interface Options {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
}

const NO_REDIRECT = ['/auth/login', '/auth/me', '/auth/options'];

const RETURN_KEY = 'botcs_return_to';
const RETURN_MAX_AGE_MS = 10 * 60_000;
/** Đường dẫn quay lại hợp lệ: chỉ trong /admin/ của chính trang này, không có //, không phải trang đăng nhập. */
export function isSafeReturnPath(p: unknown): p is string {
  return typeof p === 'string' && p.length <= 300 && /^\/admin\/[A-Za-z0-9/_.,%=&?-]*$/.test(p) && !p.includes('//') && !p.includes('..') && !/^\/admin\/login/.test(p);
}

/** Nhớ trang đang mở trước khi sang hub lấy vé mới, để quay lại đúng chỗ (vd ?c=<hội thoại>). */
export function rememberReturn(): void {
  try {
    const here = location.pathname + location.search;
    if (isSafeReturnPath(here)) sessionStorage.setItem(RETURN_KEY, JSON.stringify({ p: here, t: Date.now() }));
  } catch {
    // Trình duyệt chặn lưu trữ: vẫn vào được, chỉ mất chỗ cũ
  }
}

/** Lấy (một lần) trang đã nhớ, dạng đường dẫn trong ứng dụng (đã bỏ /admin). Không bao giờ nhận địa chỉ từ chuỗi truy vấn. */
export function takeReturn(): string | null {
  try {
    const raw = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { p?: unknown; t?: unknown };
    if (typeof v.t !== 'number' || Date.now() - v.t > RETURN_MAX_AGE_MS || !isSafeReturnPath(v.p)) return null;
    return v.p.slice('/admin'.length) || '/';
  } catch {
    return null;
  }
}

let renewing = false;
/** Hết phiên: bản thật xin vé mới ở hub (hub còn phiên thì vào lại êm); bản demo về trang đăng nhập. */
async function renewSession(): Promise<void> {
  if (renewing) return;
  renewing = true;
  try {
    const r = await fetch('/api/auth/options', { headers: { 'X-Requested-With': 'fetch' }, credentials: 'same-origin' });
    const o = (await r.json()) as { hub?: string | null };
    if (o.hub) rememberReturn();
    location.assign(o.hub ? o.hub : '/admin/login');
  } catch {
    location.assign('/admin/login');
  }
}

export async function api<T = unknown>(path: string, opts: Options = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? 'GET',
    headers: { 'X-Requested-With': 'fetch', ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  noteBuild(res.headers.get('X-App-Build'));
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // Không phải JSON
  }
  if (!res.ok) {
    if (res.status === 401 && !NO_REDIRECT.includes(path) && !location.pathname.endsWith('/login')) {
      void renewSession();
    }
    const { error, ...extra } = data;
    throw new ApiError(res.status, typeof error === 'string' ? error : 'Có lỗi, thử lại sau', extra);
  }
  return data as T;
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : 'Có lỗi, thử lại sau';
}

export interface Loaded<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/** Tải dữ liệu GET. path = null thì không tải. */
export function useApi<T>(path: string | null): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (path === null) return;
    let alive = true;
    setLoading(true);
    api<T>(path)
      .then((d) => {
        if (!alive) return;
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => alive && setError(errMsg(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [path, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, loading, error, reload };
}
