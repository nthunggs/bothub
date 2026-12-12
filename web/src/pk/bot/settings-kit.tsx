// Khung chung cho Cài đặt bot: thẻ có biểu tượng, mô tả ngắn và nhãn tình trạng; thanh Lưu ở chân thẻ (mỗi thẻ lưu riêng);
// dải tình trạng đầu tab; dòng bật tắt; cuộn tới một thẻ theo ?phan=.
import { Alert, Button, Skeleton, Switch } from 'antd';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Loaded } from '../../api';
import './settings.css';

export type Tone = 'ok' | 'info' | 'warn' | 'bad' | 'idle';

/** Nhãn tình trạng nhỏ có chấm màu */
export function StatePill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`pk-bs-pill is-${tone}`}>
      <i aria-hidden />
      {children}
    </span>
  );
}

/** Một thẻ cài đặt. `id` dùng cho ?phan= và dải tình trạng đầu tab. */
export function SettingCard({ id, icon, tone = 'info', title, desc, state, extra, footer, flush, children }: {
  id: string;
  icon: ReactNode;
  tone?: Tone;
  title: string;
  desc?: ReactNode;
  state?: ReactNode;
  extra?: ReactNode;
  footer?: ReactNode;
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <section id={id} className="pk-bs-card" aria-labelledby={`${id}-tieu-de`}>
      <header className="pk-bs-card-head">
        <span className={`pk-bs-icon is-${tone}`} aria-hidden>{icon}</span>
        <div className="pk-bs-card-titles">
          <div className="pk-bs-card-name">
            <h3 id={`${id}-tieu-de`}>{title}</h3>
            {state}
          </div>
          {desc && <p>{desc}</p>}
        </div>
        {extra && <div className="pk-bs-card-extra">{extra}</div>}
      </header>
      <div className={`pk-bs-card-body${flush ? ' flush' : ''}`}>{children}</div>
      {footer}
    </section>
  );
}

/** Chân thẻ: tình trạng lưu bên trái, Bỏ thay đổi và Lưu bên phải. `invalid` là câu báo ô nhập sai, có thì khoá nút Lưu. */
export function SaveBar({ dirty, busy, invalid, disabled, onSave, onReset }: { dirty: boolean; busy: boolean; invalid?: string | null; disabled?: boolean; onSave: () => void; onReset: () => void }) {
  const bad = dirty && !!invalid;
  return (
    <footer className="pk-bs-save">
      <span className={`pk-bs-save-state${bad ? ' is-bad' : dirty ? ' is-dirty' : ''}`} role="status">
        {bad ? invalid : dirty ? 'Có thay đổi chưa lưu' : 'Chưa có thay đổi'}
      </span>
      {dirty && <Button onClick={onReset} disabled={busy}>Bỏ thay đổi</Button>}
      <Button type="primary" loading={busy} disabled={disabled || !dirty || bad} onClick={onSave}>Lưu</Button>
    </footer>
  );
}

/** Dòng bật tắt: tên và giải thích bên trái, công tắc bên phải. */
export function ToggleRow({ label, hint, checked, onChange, disabled, title }: { label: string; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string }) {
  return (
    <div className="pk-bs-toggle">
      <div className="pk-bs-toggle-text">
        <strong>{label}</strong>
        {hint && <span>{hint}</span>}
      </div>
      <span title={title}>
        <Switch checked={checked} disabled={disabled} onChange={onChange} aria-label={label} />
      </span>
    </div>
  );
}

export interface SummaryItem {
  /** id của thẻ để bấm thì cuộn tới */
  id: string;
  label: string;
  value: ReactNode;
  tone: Tone;
}

/** Dải tình trạng đầu tab: mỗi ô một điều cần biết ngay, bấm thì cuộn tới thẻ đó. */
export function SummaryStrip({ items }: { items: SummaryItem[] }) {
  if (!items.length) return null;
  return (
    <div className="pk-bs-summary" role="list" aria-label="Tình trạng">
      {items.map((it) => (
        <button key={it.id + it.label} type="button" role="listitem" className={`pk-bs-summary-item is-${it.tone}`} onClick={() => scrollToCard(it.id)}>
          <span className="pk-bs-summary-label">{it.label}</span>
          <span className="pk-bs-summary-value"><i aria-hidden />{it.value}</span>
        </button>
      ))}
    </div>
  );
}

/** Khung tải cho một thẻ: chỉ hiện khung xương lần tải đầu, tải lại sau khi lưu thì giữ nội dung cũ để không nháy. */
export function CardLoad<T>({ s, rows = 3, children }: { s: Loaded<T>; rows?: number; children: (data: T) => ReactNode }) {
  if (s.data) return <>{children(s.data)}</>;
  if (s.error) return <Alert type="error" showIcon message={s.error} action={<Button size="small" onClick={s.reload}>Thử lại</Button>} />;
  return <Skeleton active paragraph={{ rows }} />;
}

/**
 * Bản nháp của một thẻ, theo giá trị đã lưu. Chỉ đặt lại khi phần đã lưu của chính thẻ này đổi,
 * nên lưu thẻ khác (tải lại cùng nguồn) không xoá chữ đang gõ dở ở thẻ này.
 */
export function useDraft<T>(saved: T | null): { v: T | null; set: (fn: (o: T) => T) => void; dirty: boolean; reset: () => void } {
  const key = JSON.stringify(saved);
  const [v, setV] = useState<T | null>(saved);
  useEffect(() => {
    setV(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const dirty = useMemo(() => saved !== null && JSON.stringify(v) !== key, [v, key, saved]);
  return {
    v,
    set: (fn) => setV((o) => (o === null ? o : fn(o))),
    dirty,
    reset: () => setV(saved),
  };
}

const reduceMotion = (): boolean => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

/** Cuộn tới thẻ và tô viền một lúc để mắt thấy ngay. */
export function scrollToCard(id: string): boolean {
  const el = document.getElementById(id);
  if (!el) return false;
  el.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
  el.classList.add('is-flash');
  window.setTimeout(() => el.classList.remove('is-flash'), 1600);
  return true;
}

/** Mở trang với ?phan=: chờ thẻ có mặt và các thẻ phía trên tải xong (tối đa 4 giây) rồi cuộn tới. */
export function useScrollToPart(part: string | null, onDone: () => void): void {
  useEffect(() => {
    if (!part) return;
    let n = 0;
    const t = window.setInterval(() => {
      n += 1;
      const ready = document.getElementById(part) && !document.querySelector('.pk-bs-tab .ant-skeleton');
      if (ready || n > 40) {
        window.clearInterval(t);
        scrollToCard(part);
        onDone();
      }
    }, 100);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [part]);
}

/** Giữ chữ số */
export const digits = (v: string): string => v.replace(/\D/g, '');

/** Câu báo khi số nằm ngoài khoảng, hoặc null */
export function outOfRange(label: string, raw: string, min: number, max: number): string | null {
  const n = Number(raw);
  if (raw === '' || !Number.isInteger(n) || n < min || n > max) return `${label}: từ ${new Intl.NumberFormat('vi-VN').format(min)} đến ${new Intl.NumberFormat('vi-VN').format(max)}`;
  return null;
}
