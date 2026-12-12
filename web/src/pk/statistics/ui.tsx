// Phần dựng chung của các tab Thống kê: thẻ, ô số kèm % so kỳ trước, khung tải/lỗi, ghi chú chưa hỗ trợ.
import { Alert, Empty, Radio, Select, Skeleton, Tooltip } from 'antd';
import { ArrowDown, ArrowUp, Info } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { fmtChange, fmtNum, pctChange } from './format';
import { UNSUPPORTED, type StaffOption } from './types';

/** Thẻ trắng bo 8 đệm 24: tiêu đề 16/500, mô tả 12 #667085 ngay dưới, công cụ bên phải; thân cách đầu 24. */
export function Card({ title, desc, extra, children, className = '' }: { title?: ReactNode; desc?: ReactNode; extra?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`pk-st-card ${className}`}>
      {(title || extra) && (
        <div className="pk-st-card-head">
          <div>
            <div className="pk-st-card-title">{title}</div>
            {desc && <div className="pk-st-card-desc">{desc}</div>}
          </div>
          {extra && <div className="pk-st-card-tools">{extra}</div>}
        </div>
      )}
      <div className="pk-st-card-body">{children}</div>
    </section>
  );
}

/** Tăng xanh, giảm đỏ có mũi tên; không so được (kỳ trước bằng 0) thì "—". */
export function Change({ cur, prev, inverse = false }: { cur: number; prev: number; inverse?: boolean }) {
  const p = pctChange(cur, prev);
  if (p === null) return <span className="pk-st-change flat">—</span>;
  const up = p > 0;
  const good = inverse ? !up : up;
  return (
    <span className={`pk-st-change ${p === 0 ? 'flat' : good ? 'up' : 'down'}`}>
      {p !== 0 && (up ? <ArrowUp size={12} weight="bold" /> : <ArrowDown size={12} weight="bold" />)} {fmtChange(p)}
    </span>
  );
}

export function StatCell({ label, value, prev, cur, spark, hint }: { label: string; value: ReactNode; prev?: number; cur?: number; spark?: ReactNode; hint?: string }) {
  return (
    <div className="pk-st-cell">
      <div className="pk-st-cell-label">
        {label}
        {hint && (
          <Tooltip title={hint}>
            <Info size={13} className="pk-st-info" />
          </Tooltip>
        )}
      </div>
      <div className="pk-st-cell-value">{value}</div>
      {prev !== undefined && cur !== undefined && <Change cur={cur} prev={prev} />}
      {spark}
    </div>
  );
}

export function Unsupported({ text = UNSUPPORTED, empty = true }: { text?: string; empty?: boolean }) {
  return empty ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={text} /> : <span className="pk-st-note">{text}</span>;
}

export function Loadable<T>({ state, children, height = 220 }: { state: { data: T | null; loading: boolean; error: string | null }; children: (d: T) => ReactNode; height?: number }) {
  if (state.error && !state.data) return <Alert type="error" showIcon message={state.error} />;
  if (!state.data) return <Skeleton active paragraph={{ rows: Math.max(2, Math.round(height / 40)) }} />;
  return <div className={state.loading ? 'pk-st-reloading' : undefined}>{children(state.data)}</div>;
}

export function StaffFilter({ options, value, onChange, disabled }: { options: StaffOption[]; value: number | undefined; onChange: (v: number | undefined) => void; disabled?: boolean }) {
  return (
    <Select
      className="pk-st-filter"
      value={value ?? 'all'}
      disabled={disabled}
      onChange={(v) => onChange(v === 'all' ? undefined : Number(v))}
      options={[{ value: 'all', label: 'Tất cả tài khoản' }, ...options.map((o) => ({ value: o.id, label: o.name }))]}
      popupMatchSelectWidth={false}
    />
  );
}

export const n = fmtNum;

/** Nhóm nút "Theo ngày | Theo giờ": chọn nền #105ce2 chữ trắng, thường nền #eaecf0. */
export function ModeSwitch<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  return (
    <Radio.Group className="pk-st-mode" optionType="button" buttonStyle="solid" value={value} onChange={(e) => onChange(e.target.value as T)} options={options} />
  );
}
