// Trợ lý soạn trả lời (nút "AI soạn trả lời" trong khung chat các kênh): bật tắt, gian dùng được, số tin AI đọc,
// giọng văn thêm, giới hạn lượt mỗi ngày, sổ tay cho gian chưa gắn bot. Khác bot: chỉ soạn vào ô soạn, nhân viên tự gửi.
import { Input, Select } from 'antd';
import { PencilLine } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { api, errMsg, useApi, type Loaded } from '../../api';
import { useUser } from '../../auth';
import { platformLabel } from '../../lib';
import type { Bot, PagesResponse } from '../../types';
import { Field, useNotify } from './bot-kit';
import { CardLoad, digits, outOfRange, SaveBar, SettingCard, StatePill, ToggleRow, useDraft } from './settings-kit';

interface AssistSettings {
  enabled: boolean;
  page_ids: number[];
  context_messages: number;
  tone: string;
  daily_limit: number;
  fallback_bot_id: number | null;
}
const DEFAULTS: AssistSettings = { enabled: true, page_ids: [], context_messages: 20, tone: '', daily_limit: 500, fallback_bot_id: null };
interface Draft extends Omit<AssistSettings, 'context_messages' | 'daily_limit'> {
  context_messages: string;
  daily_limit: string;
}

/** Thẻ Trợ lý soạn trả lời (Cài đặt › Agent AI). Lưu cả khối ai_assist như trước. */
export function AiAssistCard({ s, bots }: { s: Loaded<{ settings: Record<string, unknown> }>; bots: Loaded<{ bots: Bot[] }> }) {
  const toast = useNotify();
  const isAdmin = useUser().role === 'admin';
  const pages = useApi<PagesResponse>('/pages');
  const [busy, setBusy] = useState(false);
  const stored = useMemo<AssistSettings | null>(
    () => (s.data ? { ...DEFAULTS, ...((s.data.settings.ai_assist as Partial<AssistSettings> | undefined) ?? {}) } : null),
    [s.data],
  );
  const saved = useMemo<Draft | null>(() => (stored ? { ...stored, context_messages: String(stored.context_messages), daily_limit: String(stored.daily_limit) } : null), [stored]);
  const d = useDraft(saved);
  const v = d.v;

  const pageOptions = (pages.data?.groups ?? []).flatMap((g) => g.pages)
    .filter((p) => p.platform !== 'google')
    .map((p) => ({ value: p.id, label: `${p.name} · ${platformLabel(p.platform)}` }));
  const invalid = v ? outOfRange('Số tin AI đọc', v.context_messages, 5, 50) ?? outOfRange('Giới hạn lượt mỗi ngày', v.daily_limit, 1, 100_000) : null;

  const save = async (): Promise<void> => {
    if (!v) return;
    setBusy(true);
    try {
      await api('/settings', { method: 'PUT', body: { ai_assist: { ...v, context_messages: Number(v.context_messages), daily_limit: Number(v.daily_limit) } } });
      toast('Đã lưu cài đặt trợ lý soạn trả lời');
      s.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const on = stored?.enabled === true;
  const scope = stored ? (stored.page_ids.length ? `${stored.page_ids.length} gian` : 'mọi gian') : '';
  return (
    <SettingCard
      id="tro-ly-soan"
      icon={<PencilLine size={20} />}
      tone={on ? 'ok' : 'idle'}
      title="Trợ lý soạn trả lời"
      state={stored && <StatePill tone={on ? 'ok' : 'idle'}>{on ? `Đang bật, ${scope}` : 'Đang tắt'}</StatePill>}
      desc="Nút AI soạn trả lời trong khung chat: AI đọc các tin gần nhất, tra sản phẩm, giá, tồn, chính sách theo sổ tay của bot rồi soạn vào ô soạn. Nhân viên sửa rồi tự bấm gửi; trợ lý không tự gửi, không đổi trạng thái hội thoại, không tính vào bảng điểm bot."
      footer={<SaveBar dirty={d.dirty} busy={busy} invalid={invalid} disabled={!isAdmin} onSave={() => void save()} onReset={d.reset} />}
    >
      <CardLoad s={s}>
        {() => v && (
          <>
            <ToggleRow
              label="Bật trợ lý soạn trả lời"
              hint="Tắt thì nút AI soạn trả lời ẩn ở mọi kênh. Thẻ đánh giá Google có nút riêng, không theo công tắc này."
              checked={v.enabled}
              disabled={!isAdmin}
              onChange={(enabled) => d.set((o) => ({ ...o, enabled }))}
            />
            <div className="pk-bot-form-grid">
              <Field className="full" label="Gian dùng được" hint="Để trống là mọi gian.">
                <Select
                  mode="multiple" allowClear showSearch optionFilterProp="label" placeholder="Mọi gian" style={{ width: '100%' }} disabled={!isAdmin}
                  loading={pages.loading} options={pageOptions} value={v.page_ids} onChange={(page_ids: number[]) => d.set((o) => ({ ...o, page_ids }))}
                />
              </Field>
              <Field label="Số tin gần nhất AI đọc" hint="Từ 5 đến 50 tin (mặc định 20). Nhiều tin thì hiểu ngữ cảnh hơn nhưng tốn token hơn.">
                <Input inputMode="numeric" disabled={!isAdmin} value={v.context_messages} onChange={(e) => d.set((o) => ({ ...o, context_messages: digits(e.target.value) }))} />
              </Field>
              <Field label="Giới hạn lượt soạn mỗi ngày" hint="Cả hệ thống, mặc định 500. Mỗi người tối đa 10 lượt mỗi phút. Tiền AI tính chung vào hạn mức tháng ở trên.">
                <Input inputMode="numeric" disabled={!isAdmin} value={v.daily_limit} onChange={(e) => d.set((o) => ({ ...o, daily_limit: digits(e.target.value) }))} />
              </Field>
              <Field className="full" label="Sổ tay cho gian chưa gắn bot" hint="Gian đã gắn bot dùng sổ tay và nguồn giá của bot đó. Gian chưa gắn bot dùng bot chọn ở đây; để trống thì AI chỉ đọc hội thoại và danh mục của sàn.">
                <Select
                  allowClear placeholder="Không dùng" style={{ maxWidth: 360, width: '100%' }} disabled={!isAdmin} loading={bots.loading}
                  options={(bots.data?.bots ?? []).map((b) => ({ value: b.id, label: b.name }))}
                  value={v.fallback_bot_id ?? undefined} onChange={(id?: number) => d.set((o) => ({ ...o, fallback_bot_id: id ?? null }))}
                />
              </Field>
              <Field className="full" label="Hướng dẫn giọng văn thêm" hint="Tuỳ chọn, tối đa 2000 ký tự. Ưu tiên hơn mục Giọng văn trong sổ tay của bot khi nói khác.">
                <Input.TextArea rows={4} maxLength={2000} showCount disabled={!isAdmin} value={v.tone} onChange={(e) => d.set((o) => ({ ...o, tone: e.target.value }))} placeholder="Ví dụ: xưng em, gọi anh/chị, câu ngắn, kết bằng một câu hỏi để khách trả lời tiếp" />
              </Field>
            </div>
          </>
        )}
      </CardLoad>
    </SettingCard>
  );
}
