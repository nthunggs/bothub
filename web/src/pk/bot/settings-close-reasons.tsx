// Lý do không chốt (tab Cảnh báo và báo cáo): giờ AI tự chấm mỗi ngày và trần số hội thoại mỗi lượt; danh sách lý do;
// số ngày tính đơn cho quảng cáo và ngưỡng đánh dấu Cần xem ở Dashboard Ads. Ba thẻ, mỗi thẻ lưu riêng phần của mình.
import { Button, Input, Select } from 'antd';
import { ChartBar, ListBullets, Plus, Question, Trash } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { fmtDateTime } from '../../lib';
import { Field, useNotify } from './bot-kit';
import { CardLoad, digits, outOfRange, SaveBar, SettingCard, StatePill, ToggleRow, useDraft } from './settings-kit';

interface Reason {
  key?: string;
  label: string;
}
export interface View {
  reasons: { key: string; label: string }[];
  enabled: boolean;
  run_hour: number;
  max_per_run: number;
  attribution_days: number;
  flag_no_order_days: number;
  flag_meta_ratio: number;
  last_run: { at: string; candidates: number; scored: number; failed: number; dropped: number; costVnd: number; stopped_early?: boolean } | null;
  run_requested: boolean;
}
const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: h, label: `${String(h).padStart(2, '0')}:00` }));
const hh = (h: number): string => `${String(h).padStart(2, '0')}:00`;

/** Nguồn chung của tab: lần tải đầu (`s`) và bản mới nhất sau mỗi lần lưu (`view`), để dải tình trạng và các thẻ cùng thấy. */
export function useCloseReasons() {
  const s = useApi<View>('/close-reasons/settings');
  const [view, setView] = useState<View | null>(null);
  useEffect(() => {
    if (s.data) setView(s.data);
  }, [s.data]);
  return { s, view, setView };
}

/**
 * Ba thẻ của tab Cảnh báo và báo cáo: Lý do không chốt (AI tự chấm), Danh sách lý do, Quảng cáo trên Dashboard Ads.
 * Mỗi thẻ lưu riêng phần của mình.
 */
export function CloseReasonsCards({ cr }: { cr: ReturnType<typeof useCloseReasons> }) {
  const { s, view, setView } = cr;
  const toast = useNotify();
  const [busy, setBusy] = useState<string | null>(null);
  const call = async (key: string, path: string, method: 'PUT' | 'POST', body: unknown, ok: string): Promise<void> => {
    setBusy(key);
    try {
      setView(await api<View>(path, { method, body }));
      toast(ok);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  // Thẻ AI tự chấm
  const sched = useDraft(view ? { enabled: view.enabled, runHour: view.run_hour, maxPerRun: String(view.max_per_run) } : null);
  // Thẻ danh sách lý do
  const list = useDraft<Reason[] | null>(view ? view.reasons.map((r) => ({ ...r })) : null);
  // Thẻ Dashboard Ads
  const ads = useDraft(view ? { attributionDays: String(view.attribution_days), flagNoOrderDays: String(view.flag_no_order_days), flagMetaRatio: String(view.flag_meta_ratio) } : null);

  const last = view?.last_run;
  const schedInvalid = sched.v ? outOfRange('Tối đa hội thoại mỗi lượt', sched.v.maxPerRun, 1, 2000) : null;
  const reasons = list.v ?? [];
  const listInvalid = reasons.filter((r) => r.label.trim()).length < 2 ? 'Cần ít nhất 2 lý do có chữ' : null;
  const adsInvalid = ads.v
    ? outOfRange('Số ngày tính đơn', ads.v.attributionDays, 1, 30) ?? outOfRange('Số ngày liền chưa có đơn', ads.v.flagNoOrderDays, 1, 14) ?? outOfRange('Số lần đơn Meta so với Sapo', ads.v.flagMetaRatio, 2, 20)
    : null;
  const setReason = (i: number, label: string): void => list.set((o) => (o ?? []).map((r, j) => (j === i ? { ...r, label } : r)));

  return (
    <>
      <SettingCard
        id="ly-do"
        icon={<Question size={20} />}
        tone={view?.enabled ? 'ok' : 'idle'}
        title="Lý do không chốt"
        state={view && <StatePill tone={view.enabled ? 'ok' : 'idle'}>{view.enabled ? `Tự chấm lúc ${hh(view.run_hour)}` : 'Chỉ chấm khi bấm'}</StatePill>}
        desc="Hội thoại đến từ quảng cáo mà chưa ra đơn được AI đọc và gán một lý do, mỗi ngày một lượt sau giờ hết ca. Kết quả xem ở Thống kê, Dashboard Ads; nhân viên sửa được lý do trong cửa sổ chat."
        extra={
          <Button loading={busy === 'run'} disabled={!view || view.run_requested} onClick={() => void call('run', '/close-reasons/run', 'POST', {}, 'Đã xếp một lượt chấm, bắt đầu trong vòng một phút')}>
            {view?.run_requested ? 'Đang chờ chạy' : 'Chấm ngay'}
          </Button>
        }
        footer={sched.v && <SaveBar dirty={sched.dirty} busy={busy === 'sched'} invalid={schedInvalid} onSave={() => sched.v && void call('sched', '/close-reasons/settings', 'PUT', { enabled: sched.v.enabled, run_hour: sched.v.runHour, max_per_run: Number(sched.v.maxPerRun) }, 'Đã lưu lịch chấm')} onReset={sched.reset} />}
      >
        <CardLoad s={s}>
          {() => sched.v && (
            <>
              <div className="pk-bs-note">
                {last ? (
                  <span>
                    Lượt gần nhất <b>{fmtDateTime(last.at)}</b>: chấm {last.scored}/{last.candidates} hội thoại{last.failed ? `, ${last.failed} lỗi` : ''}, tốn khoảng {new Intl.NumberFormat('vi-VN').format(last.costVnd)} đ tiền AI{last.stopped_early ? ' (dừng sớm vì AI lỗi liên tiếp)' : ''}.
                  </span>
                ) : (
                  <span>Chưa chạy lượt nào.</span>
                )}
              </div>
              <ToggleRow label="Tự chấm mỗi ngày" hint="Tắt thì chỉ chấm khi bấm Chấm ngay." checked={sched.v.enabled} onChange={(val) => sched.set((o) => ({ ...o, enabled: val }))} />
              <div className="pk-bot-form-grid">
                <Field label="Giờ chạy (giờ hết ca)" hint="Giờ Việt Nam. Lượt tự động bắt đầu sau giờ này.">
                  <Select<number> value={sched.v.runHour} options={HOURS} onChange={(val) => sched.set((o) => ({ ...o, runHour: val }))} />
                </Field>
                <Field label="Tối đa hội thoại mỗi lượt" hint="Trần để tiền AI không vượt dự tính. Phần chưa chấm để lượt sau.">
                  <Input inputMode="numeric" value={sched.v.maxPerRun} onChange={(e) => sched.set((o) => ({ ...o, maxPerRun: digits(e.target.value) }))} />
                </Field>
              </div>
            </>
          )}
        </CardLoad>
      </SettingCard>

      <SettingCard
        id="danh-sach-ly-do"
        icon={<ListBullets size={20} />}
        title="Danh sách lý do"
        state={view && <StatePill tone="info">{view.reasons.length} lý do</StatePill>}
        desc="AI chỉ chọn trong danh sách này, nên viết mỗi lý do thật rõ nghĩa. Đổi chữ của một lý do thì số liệu cũ vẫn giữ; xoá một lý do thì các hội thoại đã gán lý do đó hiện theo mã cũ."
        extra={<Button loading={busy === 'reset'} disabled={!view} onClick={() => void call('reset', '/close-reasons/settings/reset-reasons', 'POST', {}, 'Đã đưa danh sách về mặc định')}>Về mặc định</Button>}
        footer={list.v && (
          <SaveBar
            dirty={list.dirty}
            busy={busy === 'list'}
            invalid={listInvalid}
            onSave={() => void call('list', '/close-reasons/settings', 'PUT', { reasons: reasons.filter((r) => r.label.trim()).map((r) => ({ ...(r.key ? { key: r.key } : {}), label: r.label.trim() })) }, 'Đã lưu danh sách lý do')}
            onReset={list.reset}
          />
        )}
      >
        <CardLoad s={s}>
          {() => (
            <>
              <div className="pk-bs-reasons">
                {reasons.map((r, i) => (
                  <div key={r.key ?? `moi-${i}`} className="pk-bs-reason">
                    <span className="pk-bs-reason-no">{i + 1}</span>
                    <Input value={r.label} maxLength={80} placeholder="Lý do" aria-label={`Lý do ${i + 1}`} onChange={(e) => setReason(i, e.target.value)} />
                    <Button type="text" danger icon={<Trash size={16} />} disabled={reasons.length <= 2} aria-label={`Xoá lý do ${i + 1}`} title="Xoá" onClick={() => list.set((o) => (o ?? []).filter((_, j) => j !== i))} />
                  </div>
                ))}
              </div>
              <Button icon={<Plus size={16} />} disabled={reasons.length >= 30} onClick={() => list.set((o) => [...(o ?? []), { label: '' }])}>Thêm lý do</Button>
            </>
          )}
        </CardLoad>
      </SettingCard>

      <SettingCard
        id="dashboard-ads"
        icon={<ChartBar size={20} />}
        title="Quảng cáo trên Dashboard Ads"
        desc="Cách tính đơn cho quảng cáo, và khi nào một quảng cáo được đánh dấu Cần xem ở Thống kê, Dashboard Ads."
        footer={ads.v && (
          <SaveBar
            dirty={ads.dirty}
            busy={busy === 'ads'}
            invalid={adsInvalid}
            onSave={() => ads.v && void call('ads', '/close-reasons/settings', 'PUT', { attribution_days: Number(ads.v.attributionDays), flag_no_order_days: Number(ads.v.flagNoOrderDays), flag_meta_ratio: Number(ads.v.flagMetaRatio) }, 'Đã lưu cài đặt Dashboard Ads')}
            onReset={ads.reset}
          />
        )}
      >
        <CardLoad s={s}>
          {() => ads.v && (
            <div className="pk-bot-form-grid">
              <Field className="full" label="Số ngày tính đơn cho quảng cáo" hint="Từ 1 đến 30. Đơn tạo trong chừng này ngày sau khi khách bấm quảng cáo thì tính cho quảng cáo đó.">
                <Input style={{ maxWidth: 240 }} inputMode="numeric" value={ads.v.attributionDays} onChange={(e) => ads.set((o) => ({ ...o, attributionDays: digits(e.target.value) }))} />
              </Field>
              <Field label="Cần xem khi tiêu tiền mấy ngày liền mà chưa có đơn" hint="Từ 1 đến 14 ngày. Quảng cáo có chi phí ở từng ngày đó mà không có đơn Sapo nào thì được đánh dấu.">
                <Input inputMode="numeric" value={ads.v.flagNoOrderDays} onChange={(e) => ads.set((o) => ({ ...o, flagNoOrderDays: digits(e.target.value) }))} />
              </Field>
              <Field label="Cần xem khi đơn Meta báo gấp mấy lần đơn Sapo" hint="Từ 2 đến 20 lần. Chỉ xét quảng cáo có từ 3 đơn Meta báo trở lên.">
                <Input inputMode="numeric" value={ads.v.flagMetaRatio} onChange={(e) => ads.set((o) => ({ ...o, flagMetaRatio: digits(e.target.value) }))} />
              </Field>
            </div>
          )}
        </CardLoad>
      </SettingCard>
    </>
  );
}
