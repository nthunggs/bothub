// Dữ liệu và thao tác lưu dùng chung cho mọi mục Cài đặt: lưu từng tuỳ chọn ngay khi đổi, lỗi thì trả về giá trị cũ.
import { App as AntApp } from 'antd';
import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { api, errMsg, useApi } from '../../api';
import type { SettingKey, SettingValues, SettingsBundle } from './types';

interface Ctx {
  pageId: number;
  bundle: SettingsBundle;
  /** Có khoá: được sửa tuỳ chọn này không (theo vai của khoá). Không khoá: được làm việc hệ thống (thẻ, trả lời nhanh, công cụ…) không, chỉ Quản trị */
  can: (key?: SettingKey) => boolean;
  /** Lưu một hay nhiều tuỳ chọn; trả true khi lưu xong */
  save: (patch: Partial<SettingValues>, okText?: string) => Promise<boolean>;
  reload: () => void;
}

const SettingsCtx = createContext<Ctx | null>(null);

export function useSettings(): Ctx {
  const c = useContext(SettingsCtx);
  if (!c) throw new Error('Thiếu SettingsProvider');
  return c;
}

export const pageApi = (pageId: number, path = ''): string => `/pk/settings/${pageId}${path}`;

/** Tải gói cài đặt của gian. children chỉ vẽ khi đã có dữ liệu. */
export function SettingsProvider({ pageId, children, fallback }: { pageId: number; children: ReactNode; fallback: (s: { loading: boolean; error: string | null; retry: () => void }) => ReactNode }) {
  const { message } = AntApp.useApp();
  const res = useApi<SettingsBundle>(pageApi(pageId));
  const { data, reload } = res;

  const save = useCallback(
    async (patch: Partial<SettingValues>, okText = 'Đã lưu'): Promise<boolean> => {
      try {
        await api(pageApi(pageId, '/values'), { method: 'PUT', body: { values: patch } });
        message.success(okText);
        reload();
        return true;
      } catch (e) {
        message.error(errMsg(e));
        return false;
      }
    },
    [pageId, message, reload],
  );

  const value = useMemo<Ctx | null>(() => {
    if (!data) return null;
    return { pageId, bundle: data, reload, save, can: (key) => (key ? data.can_edit && !data.locked_keys.includes(key) : data.can_system) };
  }, [data, pageId, reload, save]);

  if (!value) return <>{fallback({ loading: res.loading, error: res.error, retry: reload })}</>;
  return <SettingsCtx.Provider value={value}>{children}</SettingsCtx.Provider>;
}
