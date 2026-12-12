// Khoảng ngày giờ của Thống kê: chọn nhanh Hôm nay … 180 ngày, Tuần này/trước, Tháng này/trước. Giờ luôn hiểu là giờ Việt Nam (+07:00).
import { ArrowRight, CalendarBlank } from '@phosphor-icons/react';
import { DatePicker, message } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';

export const VN = '+07:00';
export const MAX_DAYS = 180;

/** Giờ treo tường Việt Nam hiện tại, dựng như giờ địa phương để dayjs tính theo lịch. */
export function nowVn(): Dayjs {
  return dayjs(new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 19));
}

export const toApi = (d: Dayjs): string => `${d.format('YYYY-MM-DDTHH:mm:ss')}${VN}`;

export type DayRange = [Dayjs, Dayjs];

const startOfWeek = (d: Dayjs): Dayjs => d.startOf('day').subtract((d.day() + 6) % 7, 'day');

/** 30 ngày gần nhất tính cả hôm nay. */
export function defaultRange(): DayRange {
  const t = nowVn();
  return [t.subtract(29, 'day').startOf('day'), t.endOf('day')];
}

export function presets(): { label: string; value: DayRange }[] {
  const t = nowVn();
  const day = (n: number): DayRange => [t.subtract(n, 'day').startOf('day'), t.endOf('day')];
  const lastWeekStart = startOfWeek(t).subtract(7, 'day');
  const lastMonth = t.subtract(1, 'month');
  return [
    { label: 'Hôm nay', value: [t.startOf('day'), t.endOf('day')] },
    { label: 'Hôm qua', value: [t.subtract(1, 'day').startOf('day'), t.subtract(1, 'day').endOf('day')] },
    { label: 'Tuần này', value: [startOfWeek(t), t.endOf('day')] },
    { label: 'Tuần trước', value: [lastWeekStart, lastWeekStart.add(6, 'day').endOf('day')] },
    { label: '7 ngày trước', value: day(6) },
    { label: 'Tháng này', value: [t.startOf('month'), t.endOf('day')] },
    { label: 'Tháng trước', value: [lastMonth.startOf('month'), lastMonth.endOf('month')] },
    { label: '30 ngày trước', value: day(29) },
    { label: '60 ngày trước', value: day(59) },
    { label: '90 ngày trước', value: day(89) },
    { label: '180 ngày trước', value: day(179) },
  ];
}

/** Kỳ gửi lên máy chủ: [từ, đến) nên đến = cuối kỳ + 1 giây. */
export function rangeToApi(r: DayRange): { from: string; to: string } {
  return { from: toApi(r[0]), to: toApi(r[1].add(1, 'second').startOf('second')) };
}

/** Kỳ chọn nhanh ở tab Tổng quan (nút "30 ngày" góc phải tiêu đề), đúng thứ tự và nhãn Pancake. */
export function overviewPeriods(): { label: string; value: DayRange }[] {
  const all = presets();
  const pick = (label: string): DayRange => all.find((p) => p.label === label)!.value;
  return [
    { label: 'Hôm nay', value: pick('Hôm nay') },
    { label: 'Hôm qua', value: pick('Hôm qua') },
    { label: 'Tuần này', value: pick('Tuần này') },
    { label: 'Tuần trước', value: pick('Tuần trước') },
    { label: 'Tháng này', value: pick('Tháng này') },
    { label: 'Tháng trước', value: pick('Tháng trước') },
    { label: '7 ngày', value: pick('7 ngày trước') },
    { label: '30 ngày', value: pick('30 ngày trước') },
    { label: '90 ngày', value: pick('90 ngày trước') },
    { label: '180 ngày', value: pick('180 ngày trước') },
  ];
}

export function StatDateRange({ value, onChange }: { value: DayRange; onChange: (r: DayRange) => void }) {
  return (
    <DatePicker.RangePicker
      className="pk-st-range"
      value={value}
      showTime={{ format: 'HH:mm' }}
      format="D/M/YYYY - HH:mm"
      prefix={<CalendarBlank size={20} />}
      suffixIcon={null}
      separator={<ArrowRight size={14} color="#344054" />}
      allowClear={false}
      presets={presets()}
      disabledDate={(d) => d.isAfter(nowVn().endOf('day')) || d.isBefore(nowVn().subtract(MAX_DAYS, 'day').startOf('day'))}
      onChange={(v) => {
        if (!v?.[0] || !v[1]) return;
        if (v[1].diff(v[0], 'day', true) > MAX_DAYS) {
          void message.warning('Chỉ xem được tối đa 180 ngày');
          return;
        }
        onChange([v[0], v[1]]);
      }}
    />
  );
}
