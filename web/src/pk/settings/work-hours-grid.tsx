// Lưới giờ làm việc 7 ngày × 24 giờ: kéo chuột trên một ngày để đặt khoảng giờ, bấm một ô trong dải để bỏ; ô nhập tay cho giờ lẻ.
import { Button, TimePicker } from 'antd';
import dayjs from 'dayjs';
import { useRef, useState } from 'react';
import type { WorkDay } from './types';

export const DAY_NAMES = ['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy', 'Chủ nhật'];
export const fmtMin = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const toDayjs = (m: number): dayjs.Dayjs => dayjs().startOf('day').add(m, 'minute');

/** Ô chọn giờ không có 24:00: 23:59 ở ô kết thúc lưu thành 1440. */
const fromDayjs = (d: dayjs.Dayjs, isEnd: boolean): number => {
  const m = d.hour() * 60 + d.minute();
  return isEnd && m === 1439 ? 1440 : m;
};

export function WorkHoursGrid({ value, onChange, disabled }: { value: (WorkDay | null)[]; onChange: (v: (WorkDay | null)[]) => void; disabled: boolean }) {
  const [draft, setDraft] = useState<{ day: number; a: number; b: number } | null>(null);
  const gridRefs = useRef<(HTMLDivElement | null)[]>([]);
  const hourAt = (day: number, clientX: number): number => {
    const el = gridRefs.current[day];
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return Math.min(23, Math.max(0, Math.floor(((clientX - r.left) / r.width) * 24)));
  };
  const set = (day: number, v: WorkDay | null): void => onChange(value.map((d, i) => (i === day ? v : d)));
  const finish = (): void => {
    if (!draft) return;
    const lo = Math.min(draft.a, draft.b);
    const hi = Math.max(draft.a, draft.b);
    const cur = value[draft.day];
    if (lo === hi && cur && lo * 60 >= cur.start && (lo + 1) * 60 <= cur.end) set(draft.day, null);
    else set(draft.day, { start: lo * 60, end: (hi + 1) * 60 });
    setDraft(null);
  };
  const shown = (i: number): WorkDay | null => (draft?.day === i ? { start: Math.min(draft.a, draft.b) * 60, end: (Math.max(draft.a, draft.b) + 1) * 60 } : (value[i] ?? null));
  return (
    <div className="pk-set-wh" onMouseUp={finish} onMouseLeave={() => draft && finish()}>
      <div className="pk-set-wh-scale">
        <span className="pk-set-wh-day" />
        <div className="pk-set-wh-tick">{Array.from({ length: 24 }, (_, h) => <span key={h}>{h % 3 === 0 ? h : ''}</span>)}</div>
      </div>
      {DAY_NAMES.map((name, i) => {
        const d = shown(i);
        const v = value[i] ?? null;
        return (
          <div className="pk-set-wh-row" key={name}>
            <span className="pk-set-wh-day">{name}</span>
            <div
              className="pk-set-wh-grid"
              ref={(el) => { gridRefs.current[i] = el; }}
              onMouseDown={(e) => {
                if (disabled) return;
                const h = hourAt(i, e.clientX);
                setDraft({ day: i, a: h, b: h });
              }}
              onMouseMove={(e) => draft?.day === i && setDraft({ ...draft, b: hourAt(i, e.clientX) })}
              role="group"
              aria-label={`Giờ làm việc ${name}`}
            >
              {Array.from({ length: 24 }, (_, h) => <i key={h} />)}
              {d && (
                <div className={`pk-set-wh-bar${draft?.day === i ? ' draft' : ''}`} style={{ left: `${(d.start / 1440) * 100}%`, width: `${((d.end - d.start) / 1440) * 100}%` }}>
                  Lịch làm {fmtMin(d.start)} - {fmtMin(d.end)}
                </div>
              )}
            </div>
            <TimePicker.RangePicker
              size="small"
              format="HH:mm"
              minuteStep={15}
              allowClear
              disabled={disabled}
              style={{ width: 128 }}
              placeholder={['Nghỉ', '']}
              value={v ? [toDayjs(v.start), toDayjs(Math.min(v.end, 1439))] : null}
              onChange={(r) => {
                if (!r?.[0] || !r[1]) return set(i, null);
                const start = fromDayjs(r[0], false);
                const end = fromDayjs(r[1], true);
                if (end > start) set(i, { start, end });
              }}
            />
          </div>
        );
      })}
      {!disabled && (
        <div>
          <Button size="small" type="link" onClick={() => onChange(value.map(() => value[0] ?? null))}>Áp giờ Thứ Hai cho cả tuần</Button>
        </div>
      )}
    </div>
  );
}
