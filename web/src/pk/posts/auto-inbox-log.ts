// Tải nhật ký Auto inbox (20 lần chạy gần nhất của gian, hoặc của một bài) khi người dùng mở phần nhật ký.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import type { LogRow } from './auto-inbox-lib';

export function useLog(pageId: number, postRef: string | null, active: boolean): { rows: LogRow[] | null; loading: boolean; reload: () => void } {
  const [rows, setRows] = useState<LogRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    setLoading(true);
    api<{ items: LogRow[] }>(`/pk/auto-inbox/${pageId}/log${postRef ? `?post_ref=${encodeURIComponent(postRef)}` : ''}`)
      .then((r) => alive && setRows(r.items))
      .catch(() => alive && setRows((cur) => cur ?? []))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [pageId, postRef, active, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { rows, loading, reload };
}
