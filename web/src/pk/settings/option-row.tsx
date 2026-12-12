// Dòng tuỳ chọn và nhóm cấu hình kiểu Pancake: tên nhóm 14/500 có biểu tượng, dòng mô tả 14 #344054, điều khiển canh phải;
// công tắc 40×22 và ô chọn 32 tự lưu khi đổi.
import { Select, Switch, Tag, Tooltip } from 'antd';
import { Info } from '@phosphor-icons/react';
import { useEffect, useState, type ReactNode } from 'react';
import { useSettings } from './settings-context';
import type { SettingKey, SettingValues } from './types';

export const UNSUPPORTED_TEXT = 'Chưa hỗ trợ';

export function Unsupported() {
  return (
    <Tooltip title="Giá trị được lưu nhưng hệ thống chưa dùng tới">
      <Tag className="pk-set-unsup" bordered={false}>{UNSUPPORTED_TEXT}</Tag>
    </Tooltip>
  );
}

/** Nhóm cấu hình kiểu Pancake: cột biểu tượng 24 + tên nhóm 14/500; control (nếu có) canh phải hàng tên; desc là dòng 14 #344054 dưới tên. */
export function Group({ icon, title, desc, control, unsupported, note, children }: { icon?: ReactNode; title: ReactNode; desc?: ReactNode; control?: ReactNode; unsupported?: boolean; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="pk-set-group">
      <span className="pk-set-group-ico">{icon}</span>
      <div className="pk-set-group-body">
        <div className="pk-set-group-head">
          <div className="pk-set-group-title">
            {title}
            {unsupported && <Unsupported />}
          </div>
          {control && !desc && <div className="pk-set-row-ctl">{control}</div>}
        </div>
        {desc && (
          <div className="pk-set-row">
            <div className="pk-set-row-text"><div className="pk-set-row-title">{desc}</div></div>
            {control && <div className="pk-set-row-ctl">{control}</div>}
          </div>
        )}
        {note && <div className="pk-set-row-note"><Info size={13} /> {note}</div>}
        {children}
      </div>
    </div>
  );
}

/** Ô chọn rộng vừa chữ dài nhất (Pancake: "Mặc định" 118px, "Tắt" 81px). */
export function fitWidth(labels: string[]): number {
  return Math.max(80, Math.round(Math.max(...labels.map((l) => l.length), 2) * 7.6 + 46));
}

export function OptionRow({ title, desc, control, unsupported, indent, note }: { title: ReactNode; desc?: ReactNode; control?: ReactNode; unsupported?: boolean; indent?: boolean; note?: ReactNode }) {
  return (
    <div className={`pk-set-row${indent ? ' indent' : ''}`}>
      <div className="pk-set-row-text">
        <div className="pk-set-row-title">
          {title}
          {unsupported && <Unsupported />}
        </div>
        {desc && <div className="pk-set-row-desc">{desc}</div>}
        {note && <div className="pk-set-row-note"><Info size={13} /> {note}</div>}
      </div>
      {control && <div className="pk-set-row-ctl">{control}</div>}
    </div>
  );
}

/** Giá trị đang chờ lưu hiện ngay; lưu lỗi thì quay về giá trị trong gói. */
function useOptimistic<T>(server: T): [T, (v: T | null) => void] {
  const [local, setLocal] = useState<T | null>(null);
  useEffect(() => setLocal(null), [server]);
  return [local ?? server, setLocal];
}

type BoolKey = { [K in SettingKey]: SettingValues[K] extends boolean ? K : never }[SettingKey];

export function SwitchOpt({ k, title, desc, indent, note, unsupported, icon }: { k: BoolKey; title: ReactNode; desc?: ReactNode; indent?: boolean; note?: ReactNode; unsupported?: boolean; /** Có biểu tượng: vẽ thành một nhóm riêng (tên nhóm = title, dòng dưới = desc) */ icon?: ReactNode }) {
  const { bundle, save, can } = useSettings();
  const [val, setVal] = useOptimistic<boolean>(bundle.values[k] as boolean);
  const [busy, setBusy] = useState(false);
  const onChange = async (v: boolean): Promise<void> => {
    setVal(v);
    setBusy(true);
    const ok = await save({ [k]: v } as Partial<SettingValues>);
    setBusy(false);
    if (!ok) setVal(null);
  };
  const control = <Switch checked={val} loading={busy} disabled={!can(k)} onChange={(v) => void onChange(v)} />;
  const unsup = unsupported ?? !bundle.supported[k];
  if (icon) return <Group icon={icon} title={title} desc={desc} unsupported={unsup} control={control} />;
  return <OptionRow title={title} desc={desc} indent={indent} note={note} unsupported={unsup} control={control} />;
}

export function SelectOpt<K extends SettingKey>({ k, title, desc, options, width, indent, unsupported, icon }: { k: K; title: ReactNode; desc?: ReactNode; options: { value: NonNullable<SettingValues[K]>; label: string }[]; width?: number; indent?: boolean; unsupported?: boolean; icon?: ReactNode }) {
  const { bundle, save, can } = useSettings();
  const [val, setVal] = useOptimistic<SettingValues[K]>(bundle.values[k]);
  const onChange = async (v: SettingValues[K]): Promise<void> => {
    setVal(v);
    if (!(await save({ [k]: v } as Partial<SettingValues>))) setVal(null);
  };
  const control = (
    <Select
      className="pk-set-select-lock"
      style={{ width: width ?? fitWidth(options.map((o) => o.label)) }}
      popupMatchSelectWidth={false}
      value={val as string | number | null}
      options={options as { value: string | number; label: string }[]}
      disabled={!can(k)}
      onChange={(v) => void onChange(v as SettingValues[K])}
    />
  );
  const unsup = unsupported ?? !bundle.supported[k];
  if (icon) return <Group icon={icon} title={title} desc={desc} unsupported={unsup} control={control} />;
  return <OptionRow title={title} desc={desc} indent={indent} unsupported={unsup} control={control} />;
}
