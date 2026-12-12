// Cài đặt › Translator (chỉ Quản trị): công tắc tổng, mô hình AI, giọng văn câu gửi đi; công tắc "Bot trả lời theo ngôn ngữ của khách".
// Công tắc "Translate" trên cửa sổ chat là lựa chọn riêng của từng nhân viên và chỉ hiện khi công tắc tổng bật.
import { Input, Select } from 'antd';
import { Robot, Translate } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { api, errMsg, useApi, type Loaded } from '../../api';
import { fmtVnd } from '../../lib';
import type { Provider } from '../../types';
import { Field, useNotify } from './bot-kit';
import { CardLoad, SaveBar, SettingCard, StatePill, ToggleRow, useDraft } from './settings-kit';

type ModelMode = 'fast' | 'high' | 'custom';
interface TranslatorSettings {
  enabled: boolean;
  model_mode: ModelMode;
  model: string;
  tone: string;
  bot_reply_in_customer_language: boolean;
}
const DEFAULTS: TranslatorSettings = { enabled: false, model_mode: 'fast', model: '', tone: '', bot_reply_in_customer_language: false };
const TONE_MAX = 200;
type SettingsLoad = Loaded<{ settings: Record<string, unknown> }>;

const readStored = (s: SettingsLoad): TranslatorSettings | null => (s.data ? { ...DEFAULTS, ...((s.data.settings.translator as Partial<TranslatorSettings> | undefined) ?? {}) } : null);

/** Lưu cả khối translator: các thẻ sửa phần khác nhau nên luôn ghép với giá trị đã lưu mới nhất */
async function saveTranslator(s: SettingsLoad, patch: Partial<TranslatorSettings>): Promise<void> {
  const base = readStored(s) ?? DEFAULTS;
  await api('/settings', { method: 'PUT', body: { translator: { ...base, ...patch } } });
}

/** Danh sách mô hình thật của nhà cung cấp AI loại OpenAI đang bật đầu tiên (AI loại Claude API không có danh sách) */
function useProviderModels(): { models: string[]; providerName: string | null; loading: boolean; error: string | null; hasOpenAi: boolean } {
  const providers = useApi<{ providers: Provider[] }>('/ai-providers');
  const first = providers.data?.providers.find((p) => p.enabled && p.kind === 'openai_compatible') ?? null;
  const models = useApi<{ models: string[] }>(first ? `/ai-providers/${first.id}/models` : null);
  return { models: models.data?.models ?? [], providerName: first?.name ?? null, loading: providers.loading || models.loading, error: models.error, hasOpenAi: first !== null };
}

export function TranslatorCard({ s }: { s: SettingsLoad }) {
  const toast = useNotify();
  const [busy, setBusy] = useState(false);
  const stored = useMemo(() => readStored(s), [s.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const d = useDraft(stored ? { enabled: stored.enabled, model_mode: stored.model_mode, model: stored.model, tone: stored.tone } : null);
  const v = d.v;
  const pm = useProviderModels();
  const cost = useApi<{ costMonthVnd: number; costTranslateMonthVnd?: number }>('/stats/today');

  const modelValue = v ? (v.model_mode === 'custom' ? `m:${v.model}` : v.model_mode) : 'fast';
  const options = [
    { label: 'Chọn nhanh', options: [{ value: 'fast', label: 'Nhanh, rẻ (mô hình nền của Cài đặt › Agent AI)' }, { value: 'high', label: 'Chất lượng cao (mô hình dịch chất lượng cao)' }] },
    ...(pm.models.length ? [{ label: `Mô hình của ${pm.providerName ?? 'nhà cung cấp AI'}`, options: pm.models.map((m) => ({ value: `m:${m}`, label: m })) }] : []),
    // Giá trị đã lưu mà danh sách hiện tại không còn: vẫn hiện để không mất lựa chọn
    ...(v?.model_mode === 'custom' && v.model && !pm.models.includes(v.model) ? [{ label: 'Đang dùng', options: [{ value: `m:${v.model}`, label: v.model }] }] : []),
  ];
  const tone = v?.tone ?? '';
  const invalid = v && v.enabled && v.model_mode === 'custom' && !v.model ? 'Chọn một mô hình trong danh sách' : tone.length > TONE_MAX ? `Giọng văn tối đa ${TONE_MAX} ký tự` : null;

  const save = async (): Promise<void> => {
    if (!v) return;
    setBusy(true);
    try {
      await saveTranslator(s, { enabled: v.enabled, model_mode: v.model_mode, model: v.model_mode === 'custom' ? v.model : '', tone: v.tone.trim() });
      toast('Đã lưu cài đặt Translator');
      s.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const on = stored?.enabled === true;
  const spent = cost.data?.costTranslateMonthVnd ?? null;
  return (
    <SettingCard
      id="translator"
      icon={<Translate size={20} />}
      tone={on ? 'ok' : 'idle'}
      title="Translator"
      state={s.data && <StatePill tone={on ? 'ok' : 'idle'}>{on ? 'Đang bật' : 'Đang tắt'}</StatePill>}
      desc="Dịch tự động trong khung chat ở mọi gian. Bật công tắc tổng thì mỗi nhân viên tự bật nút Translate trên cửa sổ chat (lưu theo tài khoản). Tin khách không phải tiếng Việt hiện bản dịch tiếng Việt bên dưới; câu tiếng Việt nhân viên gõ được dịch sang ngôn ngữ của khách rồi gửi luôn."
      footer={<SaveBar dirty={d.dirty} busy={busy} invalid={invalid} onSave={() => void save()} onReset={d.reset} />}
    >
      <CardLoad s={s} rows={3}>
        {() => v && (
          <>
            <ToggleRow
              label="Công tắc tổng Translator"
              hint="Tắt thì nút Translate không hiện với ai và không có lượt gọi AI dịch nào từ tính năng này. Luồng WhatsApp chuyển tin về Lark của từng gian có cài đặt riêng, không phụ thuộc công tắc này."
              checked={v.enabled}
              onChange={(enabled) => d.set((o) => ({ ...o, enabled }))}
            />
            <Field label="Mô hình AI dịch" hint={pm.error ? 'Chưa lấy được danh sách mô hình của nhà cung cấp AI, vẫn chọn được hai lựa chọn nhanh.' : !pm.loading && !pm.hasOpenAi ? 'Nhà cung cấp AI đang bật không có danh sách mô hình (AI loại Claude API dùng mô hình nền). Chỉ có hai lựa chọn nhanh.' : 'Chọn một mô hình thật của nhà cung cấp AI đang bật, hoặc một trong hai lựa chọn nhanh. Gian có cài đặt dịch riêng (WhatsApp chuyển tin về Lark) dùng cài đặt của gian.'}>
              <Select
                showSearch
                style={{ maxWidth: 520 }}
                value={modelValue}
                loading={pm.loading}
                options={options}
                aria-label="Mô hình AI dịch"
                onChange={(val: string) => d.set((o) => (val === 'fast' || val === 'high' ? { ...o, model_mode: val, model: '' } : { ...o, model_mode: 'custom', model: val.slice(2) }))}
              />
            </Field>
            <Field label="Giọng văn câu gửi đi" hint={`Mô tả ngắn giọng văn khi dịch câu nhân viên gửi khách (tối đa ${TONE_MAX} ký tự), ví dụ: lịch sự, thân thiện. Chỉ là mô tả giọng văn, không phải lệnh. Để trống thì dịch trung tính.`}>
              <Input value={v.tone} maxLength={TONE_MAX} showCount aria-label="Giọng văn câu gửi đi" onChange={(e) => d.set((o) => ({ ...o, tone: e.target.value }))} />
            </Field>
            <p className="pk-bot-field-hint">
              Chi phí dịch tháng này: {spent === null ? 'chưa có số liệu' : fmtVnd(spent)} (đã nằm trong tiền AI tháng này, cùng hạn mức).
              Mỗi tin chỉ dịch một lần, bản dịch lưu vào tin; tin tiếng Việt (có dấu hay không dấu) lọc trên máy, không tốn lượt AI.
            </p>
          </>
        )}
      </CardLoad>
    </SettingCard>
  );
}

/** Công tắc độc lập với công tắc tổng Translator: đụng tới khách thật nên mặc định tắt, thử ở màn Thử bot rồi mới bật */
export function BotLanguageCard({ s }: { s: SettingsLoad }) {
  const toast = useNotify();
  const [busy, setBusy] = useState(false);
  const stored = useMemo(() => readStored(s), [s.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const d = useDraft(stored ? { bot_reply_in_customer_language: stored.bot_reply_in_customer_language } : null);
  const on = stored?.bot_reply_in_customer_language === true;
  const save = async (): Promise<void> => {
    if (!d.v) return;
    setBusy(true);
    try {
      await saveTranslator(s, { bot_reply_in_customer_language: d.v.bot_reply_in_customer_language });
      toast('Đã lưu cài đặt ngôn ngữ trả lời của bot');
      s.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingCard
      id="bot-ngon-ngu"
      icon={<Robot size={20} />}
      tone={on ? 'warn' : 'idle'}
      title="Bot trả lời theo ngôn ngữ của khách"
      state={s.data && <StatePill tone={on ? 'warn' : 'idle'}>{on ? 'Đang bật' : 'Đang tắt'}</StatePill>}
      desc="Tắt: bot luôn trả lời bằng tiếng Việt. Bật: bot trả lời bằng đúng ngôn ngữ khách viết trong tin gần nhất (khách viết tiếng Việt, có dấu hay không dấu, hoặc bot không chắc thì vẫn tiếng Việt). Độc lập với công tắc tổng Translator."
      footer={<SaveBar dirty={d.dirty} busy={busy} onSave={() => void save()} onReset={d.reset} />}
    >
      <CardLoad s={s} rows={2}>
        {() => d.v && (
          <>
            <ToggleRow
              label="Bot trả lời theo ngôn ngữ của khách"
              hint="Câu trả lời tiếng Anh được kiểm giá, tồn kho, cụm cấm như tiếng Việt. Ngôn ngữ khác chưa kiểm được cụm cấm nên bot chỉ để nháp cho nhân viên, không tự gửi. Câu mẫu trong sổ tay (tiếng Việt) không gửi cho khách nước ngoài; lời tự giới thiệu đầu hội thoại dùng bản tiếng Anh."
              checked={d.v.bot_reply_in_customer_language}
              onChange={(bot_reply_in_customer_language) => d.set((o) => ({ ...o, bot_reply_in_customer_language }))}
            />
            <p className="pk-bot-field-hint">Thử trước ở Thử bot: chọn &quot;Thử: theo ngôn ngữ khách&quot; (không đổi cài đặt thật), rồi mới bật ở đây.</p>
          </>
        )}
      </CardLoad>
    </SettingCard>
  );
}

/** Nội dung mục Cài đặt › Translator */
export function TranslatorSettings() {
  const s = useApi<{ settings: Record<string, unknown> }>('/settings');
  return (
    <div className="pk-bot-main pk-bs-tab pk-agent-ai">
      <TranslatorCard s={s} />
      <BotLanguageCard s={s} />
    </div>
  );
}
