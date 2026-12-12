// Thẻ "Model cho việc chạy nền" (Cài đặt › Agent AI): model hoặc combo gửi cho AI loại openai_compatible (vd 9router) khi chấm điểm CS và chấm lý do không chốt.
import { Input } from 'antd';
import { Lightning } from '@phosphor-icons/react';
import { useState } from 'react';
import { api, errMsg, type Loaded } from '../../api';
import { Field, useNotify } from './bot-kit';
import { CardLoad, SaveBar, SettingCard, StatePill } from './settings-kit';

export function BackgroundModelCard({ s }: { s: Loaded<{ settings: Record<string, unknown> }> }) {
  const toast = useNotify();
  const saved = typeof s.data?.settings.background_model === 'string' ? s.data.settings.background_model : '';
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const value = draft ?? saved;
  const dirty = draft !== null && draft.trim() !== saved;
  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      await api('/settings', { method: 'PUT', body: { background_model: value.trim() } });
      toast('Đã lưu model cho việc chạy nền');
      setDraft(null);
      s.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingCard
      id="model-chay-nen"
      icon={<Lightning size={20} />}
      title="Model cho việc chạy nền (chấm điểm CS, lý do không chốt)"
      state={s.data && <StatePill tone={saved ? 'ok' : 'idle'}>{saved ? saved : 'Dùng model của bot'}</StatePill>}
      desc="Tên model hoặc tên combo gửi cho AI loại 9router/OpenAI khi chấm điểm CS (chấm tay và tự chấm mỗi đêm) và chấm lý do không chốt. Để trống thì dùng model của bot như bình thường. AI loại Claude API vẫn dùng Claude Haiku."
      footer={<SaveBar dirty={dirty} busy={busy} onSave={() => void save()} onReset={() => setDraft(null)} />}
    >
      <CardLoad s={s} rows={2}>
        {() => (
          <Field label="Model hoặc combo" hint="Chọn model rẻ hơn model của bot để việc chạy nền không ăn lượt của bot. Tên viết đúng như trong 9router.">
            <Input value={value} maxLength={120} placeholder="Để trống = model của bot" aria-label="Model cho việc chạy nền" onChange={(e) => setDraft(e.target.value)} />
          </Field>
        )}
      </CardLoad>
    </SettingCard>
  );
}
