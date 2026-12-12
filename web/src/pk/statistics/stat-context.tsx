// Tham số dùng chung của các tab Thống kê (gian, khoảng thời gian, lần làm mới) và chỗ để tab đăng ký nội dung cho nút "Tải xuống".
import { createContext, useContext } from 'react';
import { useApi, type Loaded } from '../../api';
import type { ExportSpec } from './table-export';

export interface StatParams {
  pageIds: number[];
  /** ISO có múi giờ +07:00 */
  from: string;
  to: string;
  tick: number;
}

export interface StatCtxValue {
  params: StatParams;
  setDownload: (spec: ExportSpec | null) => void;
}

export const StatCtx = createContext<StatCtxValue | null>(null);

export function useStatCtx(): StatCtxValue {
  const v = useContext(StatCtx);
  if (!v) throw new Error('Thiếu StatCtx');
  return v;
}

export function statPath(tab: string, p: StatParams, extra: Record<string, string | number | undefined> = {}): string | null {
  if (!p.pageIds.length) return null;
  const q = new URLSearchParams({ page_ids: p.pageIds.join(','), from: p.from, to: p.to, _: String(p.tick) });
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') q.set(k, String(v));
  return `/pk/statistics/${tab}?${q.toString()}`;
}

/** Tải số liệu một tab theo tham số chung (thêm `extra` như mode, user_ids). */
export function useStat<T>(tab: string, extra: Record<string, string | number | undefined> = {}, enabled = true): Loaded<T> {
  const { params } = useStatCtx();
  return useApi<T>(enabled ? statPath(tab, params, extra) : null);
}
