// Biểu đồ SVG tự viết (không thêm gói npm): đường và cột hai trục, đường nhỏ, thanh ngang, vành khuyên và nửa vòng, cột theo giờ.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { fmtNum } from './format';

export const SERIES_COLORS = ['#0b9c69', '#eb4799', '#1677ff', '#fa8c16', '#722ed1', '#13c2c2'] as const;
/** Màu nhạt kiểu Pancake cho thanh và vành khuyên (thanh #d6e4ff, vành #ffe58f). */
export const SOFT_COLORS = ['#ffe58f', '#d6e4ff', '#b5f5ec', '#ffd8bf', '#efdbff', '#ffccc7'] as const;
/** Màu 6 sắc thẻ của hộp thư (tone 0–5). */
export const TONE_COLORS = ['#667085', '#1677ff', '#0b9c69', '#fa8c16', '#eb4799', '#722ed1'] as const;

function useWidth(): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Mốc trục đẹp: 4 khoảng, bước là 1, 2, 5 × 10^k. */
function niceScale(max: number): { top: number; ticks: number[] } {
  if (max <= 0) return { top: 4, ticks: [0, 1, 2, 3, 4] };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  return { top: step * 4, ticks: [0, 1, 2, 3, 4].map((i) => i * step) };
}

/** Đường cong mềm qua các điểm (Catmull-Rom → Bézier), kẹp trong trục để không lồi xuống dưới 0. */
function splinePath(pts: [number, number][], floor: number): string {
  if (!pts.length) return '';
  const clamp = (y: number): number => Math.min(floor, y);
  let d = `M${pts[0]![0].toFixed(1)},${pts[0]![1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[i + 2] ?? p2;
    const c1: [number, number] = [p1[0] + (p2[0] - p0[0]) / 6, clamp(p1[1] + (p2[1] - p0[1]) / 6)];
    const c2: [number, number] = [p2[0] - (p3[0] - p1[0]) / 6, clamp(p2[1] - (p3[1] - p1[1]) / 6)];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

export function ChartEmpty({ text = 'Không có số liệu' }: { text?: string }) {
  return <div className="pk-st-chart-empty">{text}</div>;
}

export interface LineSeries {
  name: string;
  color: string;
  values: number[];
  axis?: 'l' | 'r';
  type?: 'line' | 'bar';
}

export function LineBarChart({ labels, series, height = 260, fmtLabel = (s) => s }: { labels: string[]; series: LineSeries[]; height?: number; fmtLabel?: (s: string) => string }) {
  const [ref, w] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const hasRight = series.some((s) => s.axis === 'r');
  const padL = 40;
  const padR = hasRight ? 40 : 12;
  const padT = 12;
  const padB = 28;
  const n = labels.length;
  const innerW = Math.max(0, w - padL - padR);
  const innerH = height - padT - padB;
  const maxOf = (axis: 'l' | 'r'): number => Math.max(0, ...series.filter((s) => (s.axis ?? 'l') === axis).flatMap((s) => s.values));
  const left = niceScale(maxOf('l'));
  const right = niceScale(maxOf('r'));
  const empty = !n || series.every((s) => s.values.every((v) => v === 0));
  const xAt = (i: number): number => padL + (n <= 1 ? innerW / 2 : (i * innerW) / (n - 1));
  const slot = n ? innerW / n : 0;
  const yAt = (v: number, axis: 'l' | 'r'): number => padT + innerH - (v / (axis === 'r' ? right.top : left.top)) * innerH;
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(innerW / 70))));
  return (
    <div ref={ref} className="pk-st-chart" style={{ height }}>
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label="Biểu đồ">
          {left.ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={padL + innerW} y1={yAt(t, 'l')} y2={yAt(t, 'l')} stroke="#e6e6e6" />
              <text x={padL - 6} y={yAt(t, 'l') + 4} textAnchor="end" className="pk-st-axis">{fmtNum(t)}</text>
            </g>
          ))}
          {hasRight &&
            right.ticks.map((t) => (
              <text key={t} x={padL + innerW + 6} y={yAt(t, 'r') + 4} className="pk-st-axis">{fmtNum(t)}</text>
            ))}
          {labels.map((l, i) =>
            i % every === 0 ? (
              <text key={l} x={n <= 1 ? xAt(i) : xAt(i)} y={height - 8} textAnchor="middle" className="pk-st-axis">{fmtLabel(l)}</text>
            ) : null,
          )}
          {series
            .filter((s) => s.type === 'bar')
            .map((s, si) => {
              const bw = Math.min(24, slot * 0.5);
              return s.values.map((v, i) => (
                <rect key={`${si}-${i}`} x={xAt(i) - bw / 2} width={bw} y={yAt(v, s.axis ?? 'l')} height={Math.max(0, padT + innerH - yAt(v, s.axis ?? 'l'))} rx={Math.min(4, bw / 2)} fill={s.color} />
              ));
            })}
          {series
            .filter((s) => s.type !== 'bar')
            .map((s) => (
              <g key={s.name}>
                <path d={splinePath(s.values.map((v, i) => [xAt(i), yAt(v, s.axis ?? 'l')]), padT + innerH)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />
              </g>
            ))}
          {hover !== null && <line x1={xAt(hover)} x2={xAt(hover)} y1={padT} y2={padT + innerH} stroke="#98a2b3" strokeDasharray="3 3" />}
          {labels.map((l, i) => (
            <rect key={l} x={n <= 1 ? padL : xAt(i) - (innerW / Math.max(1, n - 1)) / 2} y={padT} width={n <= 1 ? innerW : innerW / Math.max(1, n - 1)} height={innerH} fill="transparent" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />
          ))}
        </svg>
      )}
      {empty && w > 0 && <ChartEmpty />}
      {hover !== null && !empty && (
        <div className="pk-st-tip" style={{ left: Math.min(Math.max(xAt(hover) + 12, 0), Math.max(0, w - 180)), top: 12 }}>
          <div className="pk-st-tip-title">{fmtLabel(labels[hover] ?? '')}</div>
          {series.map((s) => (
            <div key={s.name} className="pk-st-tip-row">
              <i style={{ background: s.color }} />
              {s.name}: <b>{fmtNum(s.values[hover] ?? 0)}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Legend({ items }: { items: { name: string; color: string; note?: string }[] }) {
  return (
    <div className="pk-st-legend">
      {items.map((i) => (
        <span key={i.name} className={i.note ? 'muted' : ''} title={i.note}>
          <i style={{ background: i.color }} />
          {i.name}
        </span>
      ))}
    </div>
  );
}

/** Chú thích dưới biểu đồ kiểu Pancake: ô màu 12 bo 4, chữ 14 #1d2939, cách nhau 32, căn giữa. */
export function LegendBottom({ items }: { items: { name: string; color: string; note?: string }[] }) {
  return (
    <div className="pk-st-legend-bottom">
      {items.map((i) => (
        <span key={i.name} className={i.note ? 'muted' : ''} title={i.note}>
          <i style={{ background: i.color }} />
          {i.name}
        </span>
      ))}
    </div>
  );
}

export function Sparkline({ values, color = SERIES_COLORS[0], h = 28 }: { values: number[]; color?: string; h?: number }) {
  const w = 120;
  const max = Math.max(1, ...values);
  const x = (i: number): number => (values.length <= 1 ? w / 2 : (i * (w - 2)) / (values.length - 1) + 1);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${(h - 3 - (v / max) * (h - 6)).toFixed(1)}`).join(' ');
  return (
    <svg className="pk-st-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      {values.length > 0 && <path d={d} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" />}
    </svg>
  );
}

export interface BarItem {
  label: ReactNode;
  value: number;
  text: string;
  color?: string;
  /** Phần thứ hai (vd. lượt gỡ) vẽ nhạt hơn, nối sau phần đầu */
  value2?: number;
}

export function HBars({ items, empty = 'Không có số liệu' }: { items: BarItem[]; empty?: string }) {
  const max = Math.max(...items.map((i) => i.value + (i.value2 ?? 0)), 0);
  if (!items.length || max <= 0) return <div className="pk-st-chart-empty static">{empty}</div>;
  return (
    <div className="pk-st-hbars">
      {items.map((it, i) => (
        <div key={i} className="pk-st-hbar">
          <div className="pk-st-hbar-label" title={typeof it.label === 'string' ? it.label : undefined}>{it.label}</div>
          <div className="pk-st-hbar-track">
            <span style={{ width: `${(it.value / max) * 100}%`, background: it.color ?? SERIES_COLORS[i % SERIES_COLORS.length] }} />
            {it.value2 ? <span style={{ width: `${(it.value2 / max) * 100}%`, background: it.color ?? SERIES_COLORS[i % SERIES_COLORS.length], opacity: 0.35 }} /> : null}
          </div>
          <div className="pk-st-hbar-val">{it.text}</div>
        </div>
      ))}
    </div>
  );
}

const polar = (cx: number, cy: number, r: number, a: number): [number, number] => [cx + r * Math.cos(a), cy + r * Math.sin(a)];

export interface DonutItem {
  label: string;
  value: number;
  color: string;
}

/** Vành khuyên; half = nửa vòng phía trên. center là chữ ở giữa. */
export function Donut({ items, half = false, size = 180, thickness = 22, center }: { items: DonutItem[]; half?: boolean; size?: number; thickness?: number; center?: ReactNode }) {
  const total = items.reduce((s, i) => s + i.value, 0);
  const r = (size - thickness) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const span = half ? Math.PI : Math.PI * 2;
  const start = half ? Math.PI : -Math.PI / 2;
  let acc = 0;
  const h = half ? size / 2 + thickness / 2 : size;
  return (
    <div className="pk-st-donut" style={{ width: size, height: h }}>
      <svg width={size} height={h} role="img" aria-label="Biểu đồ vành khuyên">
        {half ? (
          <path d={`M${polar(cx, cy, r, start)[0]},${polar(cx, cy, r, start)[1]} A${r},${r} 0 0,1 ${polar(cx, cy, r, start + span - 0.0001)[0]},${polar(cx, cy, r, start + span - 0.0001)[1]}`} fill="none" stroke="#eef0f4" strokeWidth={thickness} />
        ) : (
          <circle cx={cx} cy={cy} r={r} fill="none" stroke="#eef0f4" strokeWidth={thickness} />
        )}
        {total > 0 &&
          items
            .filter((i) => i.value > 0)
            .map((i) => {
              const a0 = start + (acc / total) * span;
              acc += i.value;
              const a1 = start + (acc / total) * span - (i.value === total ? 0.0001 : 0);
              const [x0, y0] = polar(cx, cy, r, a0);
              const [x1, y1] = polar(cx, cy, r, a1);
              const large = a1 - a0 > Math.PI ? 1 : 0;
              return <path key={i.label} d={`M${x0},${y0} A${r},${r} 0 ${large},1 ${x1},${y1}`} fill="none" stroke={i.color} strokeWidth={thickness}><title>{`${i.label}: ${fmtNum(i.value)}`}</title></path>;
            })}
      </svg>
      {center && <div className="pk-st-donut-center" style={{ top: half ? size / 2 - 44 : size / 2 - 24 }}>{center}</div>}
    </div>
  );
}

/** Cột theo 24 khung giờ trong ngày. */
export function HourColumns({ values, height = 180 }: { values: number[]; height?: number }) {
  const [ref, w] = useWidth();
  const padL = 34;
  const padB = 22;
  const padT = 8;
  const max = Math.max(0, ...values);
  const sc = niceScale(max);
  const slot = (w - padL - 6) / 24;
  const innerH = height - padB - padT;
  return (
    <div ref={ref} className="pk-st-chart" style={{ height }}>
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label="Số hội thoại theo khung giờ">
          {sc.ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={w - 6} y1={padT + innerH - (t / sc.top) * innerH} y2={padT + innerH - (t / sc.top) * innerH} stroke="#e6e6e6" />
              <text x={padL - 6} y={padT + innerH - (t / sc.top) * innerH + 4} textAnchor="end" className="pk-st-axis">{fmtNum(t)}</text>
            </g>
          ))}
          {values.map((v, h) => {
            const bh = (v / sc.top) * innerH;
            return (
              <g key={h}>
                <rect x={padL + slot * h + slot * 0.18} width={slot * 0.64} y={padT + innerH - bh} height={bh} rx={4} fill="#87e8de">
                  <title>{`${String(h).padStart(2, '0')}:00 - ${String(h).padStart(2, '0')}:59: ${fmtNum(v)}`}</title>
                </rect>
                {h % 3 === 0 && <text x={padL + slot * h + slot / 2} y={height - 6} textAnchor="middle" className="pk-st-axis">{h}h</text>}
              </g>
            );
          })}
        </svg>
      )}
      {max === 0 && w > 0 && <ChartEmpty />}
    </div>
  );
}
