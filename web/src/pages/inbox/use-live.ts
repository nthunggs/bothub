// Tải GET rồi hỏi lại mỗi 3 giây khi tab đang hiện. Không dùng websocket.
// `background`: vẫn hỏi khi tab bị che nhưng thưa hơn (15 giây), để số chưa đọc và âm báo không bị lỡ.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg } from '../../api';

export const POLL_MS = 3000;
export const BACKGROUND_POLL_MS = 15_000;

export function useLive<T>(path: string | null, opts: { background?: boolean } = {}): { data: T | null; error: string | null; reload: () => void } {
  const background = opts.background === true;
  const [state, setState] = useState<{ path: string; data: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const busy = useRef(false);

  useEffect(() => {
    if (path === null) return;
    let alive = true;
    let lastLoad = 0;
    const load = (): void => {
      if (busy.current) return;
      if (document.visibilityState !== 'visible' && (!background || Date.now() - lastLoad < BACKGROUND_POLL_MS - 1000)) return;
      busy.current = true;
      lastLoad = Date.now();
      api<T>(path)
        .then((d) => {
          if (!alive) return;
          setState({ path, data: d });
          setError(null);
        })
        .catch((e: unknown) => alive && setError(errMsg(e)))
        .finally(() => {
          busy.current = false;
        });
    };
    busy.current = false;
    load();
    // Tab bị che: trình duyệt có thể làm chậm bộ hẹn giờ, nên vẫn hẹn mỗi 3 giây và để `load` tự bỏ qua lượt chưa tới hạn
    const timer = setInterval(load, POLL_MS);
    // Tab hiện lại: làm mới ngay (lượt đang treo quá 20 giây thì bỏ để hỏi lại)
    const onVisible = (): void => {
      if (document.visibilityState !== 'visible') return;
      if (busy.current && Date.now() - lastLoad > 20_000) busy.current = false;
      load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [path, tick, background]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: state && state.path === path ? state.data : null, error, reload };
}
