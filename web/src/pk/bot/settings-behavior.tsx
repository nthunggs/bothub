// Các thẻ đọc và ghi bảng cài đặt chung (/settings): số tin bot đọc và hai công tắc thẻ sản phẩm,
// hạn mức tiền AI, ngưỡng khách chờ nhân viên. Mỗi thẻ chỉ gửi những ô của chính nó khi lưu.
import { Input, Progress } from 'antd';
import { ChatCircleText, Clock, CurrencyCircleDollar } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { api, errMsg, useApi, type Loaded } from '../../api';
import { useUser } from '../../auth';
import { fmtVnd } from '../../lib';
import { Field, useNotify } from './bot-kit';
import { CardLoad, digits, outOfRange, SaveBar, SettingCard, StatePill, ToggleRow, useDraft } from './settings-kit';

export type SettingsLoad = Loaded<{ settings: Record<string, unknown> }>;

/** Bản nháp của một nhóm ô trong /settings; lưu chỉ gửi ô đã đổi (số thì gửi số). */
function useSettingsFields<K extends string>(s: SettingsLoad, spec: Record<K, { def: string; num?: boolean }>, okText: string) {
  const toast = useNotify();
  const keys = Object.keys(spec) as K[];
  const saved = useMemo(
    () => (s.data ? (Object.fromEntries(keys.map((k) => [k, String(s.data!.settings[k] ?? spec[k].def)])) as Record<K, string>) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.data],
  );
  const d = useDraft(saved);
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    if (!d.v || !saved) return;
    const body: Record<string, unknown> = {};
    for (const k of keys) if (d.v[k] !== saved[k]) body[k] = spec[k].num ? Number(d.v[k]) : d.v[k].trim();
    setBusy(true);
    try {
      await api('/settings', { method: 'PUT', body });
      toast(okText);
      s.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const set = (k: K, val: string): void => d.set((o) => ({ ...o, [k]: val }));
  return { v: d.v, dirty: d.dirty, reset: d.reset, set, busy, save };
}

const READ_SPEC = { context_messages: { def: '', num: true } };

export function ReadKeepCard({ s }: { s: SettingsLoad }) {
  const f = useSettingsFields(s, READ_SPEC, 'Đã lưu');
  const toast = useNotify();
  const isAdmin = useUser().role === 'admin';
  const [cardBusy, setCardBusy] = useState(false);
  const readCards = s.data?.settings.read_platform_cards === true;
  const readSharedCards = s.data?.settings.read_shared_product_cards === true;
  // Công tắc bấm là lưu ngay, không qua nút Lưu của hai ô số
  const setFlag = async (key: 'read_platform_cards' | 'read_shared_product_cards', val: boolean, on: string, off: string): Promise<void> => {
    setCardBusy(true);
    try {
      await api('/settings', { method: 'PUT', body: { [key]: val } });
      toast(val ? on : off);
      s.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setCardBusy(false);
    }
  };
  const setReadCards = (val: boolean): Promise<void> => setFlag('read_platform_cards', val, 'Đã bật: bot đọc thẻ sản phẩm và thẻ đơn của sàn', 'Đã tắt: bot không đọc thẻ của sàn');
  const setReadSharedCards = (val: boolean): Promise<void> => setFlag('read_shared_product_cards', val, 'Đã bật: bot trả lời khi khách chỉ gửi thẻ sản phẩm', 'Đã tắt: khách chỉ gửi thẻ sản phẩm thì chuyển nhân viên');
  const invalid = f.v ? outOfRange('Số tin bot đọc', f.v.context_messages, 5, 10) : null;
  return (
    <SettingCard
      id="doc-hoi-thoai"
      icon={<ChatCircleText size={20} />}
      title="Đọc hội thoại"
      desc="Bot đọc những gì để hiểu ngữ cảnh khi trả lời."
      footer={<SaveBar dirty={f.dirty} busy={f.busy} invalid={invalid} onSave={() => void f.save()} onReset={f.reset} />}
    >
      <CardLoad s={s}>
        {() => f.v && (
          <div className="pk-bot-form-grid">
            <Field label="Số tin trước đó bot đọc" hint="Từ 5 đến 10 tin. Trợ lý soạn trả lời đặt riêng ở Cài đặt › Agent AI.">
              <Input inputMode="numeric" value={f.v.context_messages} onChange={(e) => f.set('context_messages', digits(e.target.value))} />
            </Field>
            <div style={{ gridColumn: '1 / -1' }}>
            <ToggleRow
              label="Bot đọc thẻ sản phẩm và thẻ đơn của sàn"
              hint="Bật thì bot đọc tên sản phẩm, đơn trong thẻ và trả lời theo sổ tay. Tắt thì tin không có chữ chuyển nhân viên. Bấm là lưu ngay."
              checked={readCards}
              disabled={!isAdmin || cardBusy}
              title={isAdmin ? undefined : 'Chỉ Quản trị đổi được'}
              onChange={(val) => void setReadCards(val)}
            />
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
            <ToggleRow
              label="Bot trả lời khi khách chỉ gửi thẻ sản phẩm (Messenger, Instagram)"
              hint="Bật thì bot tra giá, tồn kho của sản phẩm đó và trả lời ngắn. Tắt thì tin chỉ có thẻ chuyển nhân viên. Bấm là lưu ngay."
              checked={readSharedCards}
              disabled={!isAdmin || cardBusy}
              title={isAdmin ? undefined : 'Chỉ Quản trị đổi được'}
              onChange={(val) => void setReadSharedCards(val)}
            />
            </div>
          </div>
        )}
      </CardLoad>
    </SettingCard>
  );
}

const BUDGET_SPEC = { ai_budget_vnd: { def: '', num: true } };

/** Hạn mức tiền AI mỗi tháng, kèm số đã dùng tháng này để thấy ngay còn bao nhiêu. */
export function BudgetCard({ s, usage }: { s: SettingsLoad; usage: Loaded<{ costMonthVnd: number; budgetVnd: number }> }) {
  const f = useSettingsFields(s, BUDGET_SPEC, 'Đã lưu hạn mức tiền AI');
  const invalid = f.v ? outOfRange('Hạn mức', f.v.ai_budget_vnd, 0, 1_000_000_000) : null;
  const cost = usage.data?.costMonthVnd ?? null;
  const budget = Number(s.data?.settings.ai_budget_vnd ?? 0);
  const pct = cost !== null && budget > 0 ? Math.min(100, Math.round((cost / budget) * 100)) : null;
  const tone = pct === null ? 'idle' : pct >= 100 ? 'bad' : pct >= 80 ? 'warn' : 'ok';
  return (
    <SettingCard
      id="han-muc"
      icon={<CurrencyCircleDollar size={20} />}
      tone={tone === 'idle' ? 'info' : tone}
      title="Hạn mức tiền AI mỗi tháng"
      state={pct !== null && <StatePill tone={tone}>Đã dùng {pct}%</StatePill>}
      desc="Tính chung cho bot và trợ lý soạn trả lời. Tới hạn mức thì bot dừng soạn bằng AI và chuyển hội thoại cho nhân viên đến hết tháng."
      footer={<SaveBar dirty={f.dirty} busy={f.busy} invalid={invalid} onSave={() => void f.save()} onReset={f.reset} />}
    >
      <CardLoad s={s}>
        {() => f.v && (
          <>
            {cost !== null && (
              <div className="pk-bs-meter">
                <div className="pk-bs-meter-row">
                  <span>Đã dùng tháng này <b>{fmtVnd(cost)}</b></span>
                  <span>{budget > 0 ? <>Hạn mức <b>{fmtVnd(budget)}</b></> : 'Hạn mức đang là 0 đ: bot không soạn bằng AI'}</span>
                </div>
                {budget > 0 && <Progress percent={pct ?? 0} showInfo={false} size="small" strokeColor={tone === 'bad' ? '#d92d20' : tone === 'warn' ? '#e59b12' : '#7c3aed'} aria-label="Đã dùng hạn mức tiền AI" />}
              </div>
            )}
            <div className="pk-bot-form-grid">
              <Field label="Hạn mức mỗi tháng (đ)" hint="Đặt 0 thì bot không soạn bằng AI. Hạn mức riêng của từng AI (nếu có) ghi ở thẻ Kết nối AI.">
                <Input inputMode="numeric" value={f.v.ai_budget_vnd} onChange={(e) => f.set('ai_budget_vnd', digits(e.target.value))} />
              </Field>
            </div>
          </>
        )}
      </CardLoad>
    </SettingCard>
  );
}

/** Dùng chung cho mục Agent AI: số tiền đã dùng tháng này */
export function useMonthUsage() {
  return useApi<{ costMonthVnd: number; budgetVnd: number }>('/stats/today');
}

const WAIT_SPEC = { inbox_wait_minutes: { def: '15', num: true } };

export function WaitCard({ s }: { s: SettingsLoad }) {
  const f = useSettingsFields(s, WAIT_SPEC, 'Đã lưu ngưỡng khách chờ');
  const invalid = f.v ? outOfRange('Số phút', f.v.inbox_wait_minutes, 1, 1440) : null;
  return (
    <SettingCard
      id="khach-cho"
      icon={<Clock size={20} />}
      tone="warn"
      title="Khách chờ nhân viên"
      state={s.data && <StatePill tone="info">Quá {String(s.data.settings.inbox_wait_minutes ?? 15)} phút</StatePill>}
      desc="Hội thoại chờ nhân viên quá số phút này thì báo đỏ trong hộp thư, và là mốc báo đỏ cho nhãn Chưa trả lời. Muốn nhận thêm tin qua Lark thì bật ở thẻ Cảnh báo Lark ngay dưới."
      footer={<SaveBar dirty={f.dirty} busy={f.busy} invalid={invalid} onSave={() => void f.save()} onReset={f.reset} />}
    >
      <CardLoad s={s} rows={1}>
        {() => f.v && (
          <div className="pk-bot-form-grid">
            <Field label="Chờ quá (phút)" hint="Từ 1 đến 1440 phút, mặc định 15.">
              <Input inputMode="numeric" value={f.v.inbox_wait_minutes} onChange={(e) => f.set('inbox_wait_minutes', digits(e.target.value))} />
            </Field>
          </div>
        )}
      </CardLoad>
    </SettingCard>
  );
}
