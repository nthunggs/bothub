// Translate: công tắc tổng (Cài đặt › Translator) và lựa chọn của chính người đang đăng nhập, dùng ở mọi gian, mọi hội thoại.
import { useCallback, useState } from 'react';
import { api, errMsg, useApi } from '../../api';

export interface TranslatorState {
  /** Công tắc tổng; tắt thì nút Translate không hiện */
  enabled: boolean;
  /** Người này đang bật Translate (luôn false khi công tắc tổng tắt) */
  on: boolean;
}

export function useTranslator(): { state: TranslatorState | null; busy: boolean; error: string | null; setOn: (on: boolean) => Promise<void> } {
  const s = useApi<TranslatorState>('/translator/state');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { reload } = s;
  const setOn = useCallback(async (on: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await api('/translator/me', { method: 'PUT', body: { on } });
      reload();
    } catch (e) {
      setError(errMsg(e));
      reload();
    } finally {
      setBusy(false);
    }
  }, [reload]);
  return { state: s.data, busy, error, setOn };
}
