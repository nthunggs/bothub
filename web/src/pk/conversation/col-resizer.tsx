// Vạch kéo giữa các cột của màn hội thoại: nhân viên tự chỉnh độ rộng danh sách hội thoại, cột thông tin và màn tạo đơn theo ý mình
// (yêu cầu 06/12/2026). Độ rộng nhớ trong trình duyệt theo từng người; bấm đúp vạch để về mặc định. Chỉ máy tính.
import { useCallback, useEffect, useRef, useState } from 'react';

export type ColKey = 'list' | 'info' | 'obChat' | 'obSide';
export type ColWidths = Partial<Record<ColKey, number>>;

/** Khoảng cho phép (px) của từng cột; cột khung chat luôn giữ tối thiểu CHAT_MIN. */
export const COL_LIMITS: Record<ColKey, { min: number; max: number }> = { list: { min: 280, max: 640 }, info: { min: 300, max: 900 }, obChat: { min: 320, max: 900 }, obSide: { min: 300, max: 760 } };
/** Cột co giãn nhường chỗ cho từng cột kéo được (tìm trong phần tử cha của vạch kéo) */
const FLEX_PEER: Record<ColKey, string> = { list: '.pk-chat-col', info: '.pk-chat-col', obChat: '.pk-ob', obSide: '.pk-ob-main' };
const CHAT_MIN = 360;
const KEY_STEP = 16;

const storageKey = (userId: number): string => `pk_col_widths:${userId}`;

export function clampWidth(key: ColKey, px: number, roomPx: number): number {
  const { min, max } = COL_LIMITS[key];
  return Math.round(Math.max(min, Math.min(px, max, Math.max(min, roomPx))));
}

function load(userId: number): ColWidths {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(userId)) ?? '{}') as Record<string, unknown>;
    const out: ColWidths = {};
    for (const k of Object.keys(COL_LIMITS) as ColKey[]) {
      const v = raw[k];
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.max(COL_LIMITS[k].min, Math.min(v, COL_LIMITS[k].max));
    }
    return out;
  } catch {
    return {};
  }
}

/** Độ rộng cột của người đang dùng (đọc lúc mở, ghi mỗi lần đổi). */
export function useColWidths(userId: number): { widths: ColWidths; set: (k: ColKey, px: number | null) => void } {
  const [widths, setWidths] = useState<ColWidths>(() => load(userId));
  useEffect(() => setWidths(load(userId)), [userId]);
  const set = useCallback((k: ColKey, px: number | null): void => {
    setWidths(() => {
      // Ghép với bản đang lưu: màn hội thoại và màn tạo đơn cùng dùng một khoá, mỗi nơi chỉ đổi cột của mình
      const next = load(userId);
      if (px === null) delete next[k];
      else next[k] = px;
      try {
        localStorage.setItem(storageKey(userId), JSON.stringify(next));
      } catch {
        // trình duyệt chặn lưu: vẫn đổi được trong phiên này
      }
      return next;
    });
  }, [userId]);
  return { widths, set };
}

interface Props {
  col: ColKey;
  /** Cột được đổi độ rộng nằm bên trái vạch (danh sách, khung chat ở màn tạo đơn) hay bên phải (cột thông tin) */
  side: 'left' | 'right';
  label: string;
  onChange: (px: number | null) => void;
}

/** Vạch kéo dọc. Đo cột kề bên lúc bắt đầu kéo, nên không cần biết độ rộng mặc định (px, vw hay %). */
export function ColResizer({ col, side, label, onChange }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const target = (): HTMLElement | null => {
    const el = ref.current;
    return (side === 'left' ? el?.previousElementSibling : el?.nextElementSibling) as HTMLElement | null;
  };
  /** Chỗ còn lại cho cột này: bề ngang cả màn trừ các cột khác và phần tối thiểu của khung chat (ở màn tạo đơn là phần tối thiểu của bảng tạo đơn). */
  const room = (cur: number): number => {
    const wrap = ref.current?.parentElement;
    const chat = wrap?.querySelector<HTMLElement>(FLEX_PEER[col]);
    return cur + Math.max(0, (chat?.getBoundingClientRect().width ?? CHAT_MIN) - CHAT_MIN);
  };
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    const t = target();
    if (!t || e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = t.getBoundingClientRect().width;
    const limit = room(startW);
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    setDragging(true);
    const move = (ev: PointerEvent): void => onChange(clampWidth(col, startW + (side === 'left' ? ev.clientX - startX : startX - ev.clientX), limit));
    const up = (): void => {
      setDragging(false);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const t = target();
    if (!t) return;
    e.preventDefault();
    const cur = t.getBoundingClientRect().width;
    const grow = (e.key === 'ArrowRight') === (side === 'left');
    onChange(clampWidth(col, cur + (grow ? KEY_STEP : -KEY_STEP), room(cur)));
  };
  return (
    <div
      ref={ref} className={`pk-resizer pk-resizer-${col}${dragging ? ' dragging' : ''}`} role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0}
      title={`${label} (kéo để chỉnh, bấm đúp để về mặc định)`} onPointerDown={onPointerDown} onDoubleClick={() => onChange(null)} onKeyDown={onKeyDown}
    />
  );
}
