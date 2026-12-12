// Danh sách hội thoại: trang đầu hỏi lại mỗi 3 giây, cuộn tới cuối thì tải thêm trang kế (nối vào, bỏ dòng trùng).
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg } from '../../api';
import { useLive } from '../../pages/inbox/use-live';
import type { ConvRow } from './types';
import { patchRows } from './utils';

interface ListResponse {
  conversations: ConvRow[];
  total: number;
  offset: number;
}

export const PAGE_SIZE = 50;

export function useConvList(qs: string): {
  rows: ConvRow[];
  total: number | null;
  loading: boolean;
  error: string | null;
  loadingMore: boolean;
  loadMore: () => void;
  reload: () => void;
  /** Ghi dữ liệu mới của một hội thoại vào dòng của nó ở các trang đã nối */
  patch: (row: ConvRow) => void;
} {
  const first = useLive<ListResponse>(`/pk/conversation/list?${qs}&limit=${PAGE_SIZE}`, { background: true });
  const [extra, setExtra] = useState<{ qs: string; rows: ConvRow[]; ended: boolean }>({ qs, rows: [], ended: false });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const busy = useRef(false);

  // Đổi bộ lọc thì bỏ các trang đã nối
  useEffect(() => {
    setExtra({ qs, rows: [], ended: false });
    setMoreError(null);
  }, [qs]);

  const head = first.data?.conversations ?? [];
  const tail = extra.qs === qs ? extra.rows : [];
  const seen = new Set(head.map((r) => r.id));
  const rows = [...head, ...tail.filter((r) => !seen.has(r.id))];
  const ended = extra.qs === qs && extra.ended;

  const loadMore = useCallback(() => {
    if (busy.current || !first.data || ended || rows.length >= first.data.total) return;
    busy.current = true;
    setLoadingMore(true);
    api<ListResponse>(`/pk/conversation/list?${qs}&limit=${PAGE_SIZE}&offset=${rows.length}`)
      .then((r) => setExtra((cur) => ({ qs, rows: [...(cur.qs === qs ? cur.rows : []), ...r.conversations], ended: r.conversations.length < PAGE_SIZE })))
      .catch((e: unknown) => setMoreError(errMsg(e)))
      .finally(() => {
        busy.current = false;
        setLoadingMore(false);
      });
  }, [first.data, ended, rows.length, qs]);

  // Trang đầu tự hỏi lại mỗi 3 giây, các trang đã nối thì không: hội thoại đang mở mà nằm ở trang sau (hội thoại cũ) thì dòng của nó
  // lấy theo dữ liệu vừa tải của chính hội thoại đó, để gắn sao, đổi thẻ, đổi người phụ trách hiện ngay trên danh sách.
  const patch = useCallback((row: ConvRow) => {
    setExtra((cur) => {
      const rows = patchRows(cur.rows, row);
      return rows === cur.rows ? cur : { ...cur, rows };
    });
  }, []);

  return { patch, rows, total: first.data?.total ?? null, loading: first.data === null && first.error === null, error: first.error ?? moreError, loadingMore, loadMore, reload: first.reload };
}
