// Âm báo tin mới, thông báo máy tính và số chưa đọc trên tiêu đề tab. Âm tạo bằng Web Audio, không cần file âm thanh.
import { useEffect, useRef, useState } from 'react';

const MUTE_KEY = 'inbox_sound_muted';
let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  if (ctx) return ctx;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  ctx = new Ctor();
  return ctx;
}

/** Hai nốt ngắn. Trình duyệt chỉ cho phát sau khi người dùng đã bấm vào trang một lần. */
export function beep(): void {
  const a = audio();
  if (!a) return;
  void a.resume().catch(() => undefined);
  if (a.state !== 'running') return;
  const t0 = a.currentTime;
  [880, 1175].forEach((freq, i) => {
    const osc = a.createOscillator();
    const gain = a.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const start = t0 + i * 0.14;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.12);
    osc.connect(gain).connect(a.destination);
    osc.start(start);
    osc.stop(start + 0.13);
  });
}

export function readMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeMuted(v: boolean): void {
  try {
    localStorage.setItem(MUTE_KEY, v ? '1' : '0');
  } catch {
    // Trình duyệt chặn lưu trữ: chỉ giữ cho phiên này
  }
}

const NOTIFY_KEY = 'inbox_notify';

/** unsupported = trình duyệt không có; blocked = người dùng đã chặn trong trình duyệt */
export type NotifyState = 'on' | 'off' | 'blocked' | 'unsupported';

export interface LatestMessage {
  conversation_id: number;
  customer_name: string | null;
  page_code: string | null;
  page_name: string;
  preview: string;
}

const hasNotification = (): boolean => typeof window !== 'undefined' && 'Notification' in window;

function readNotifyWanted(): boolean {
  try {
    return localStorage.getItem(NOTIFY_KEY) === '1';
  } catch {
    return false;
  }
}

function writeNotifyWanted(v: boolean): void {
  try {
    localStorage.setItem(NOTIFY_KEY, v ? '1' : '0');
  } catch {
    // Trình duyệt chặn lưu trữ: chỉ giữ cho phiên này
  }
}

/** Trạng thái nút "Thông báo" từ lựa chọn của người dùng và quyền trình duyệt đang cấp. */
export function notifyStateOf(wanted: boolean, permission: NotificationPermission | null): NotifyState {
  if (permission === null) return 'unsupported';
  if (permission === 'denied') return 'blocked';
  return wanted && permission === 'granted' ? 'on' : 'off';
}

/** Chỉ báo khi đã bật và cửa sổ hộp thư đang không ở trước mặt (tab bị che hoặc cửa sổ mất tiêu điểm). */
export function shouldNotify(state: NotifyState, visible: boolean, focused: boolean): boolean {
  return state === 'on' && !(visible && focused);
}

/** Tiêu đề và nội dung thông báo: tên khách, ký hiệu gian, đoạn đầu tin nhắn. */
export function notificationText(m: LatestMessage): { title: string; body: string } {
  return { title: `${m.customer_name?.trim() || 'Khách'} · ${m.page_code ?? m.page_name}`, body: m.preview.trim() || 'Có tin nhắn mới' };
}

/** Tin khách mới hơn lần trước thì true (lần đầu có dữ liệu không tính: đó là tin cũ). */
export function isNewerMessage(prev: number | null | undefined, next: number | null): boolean {
  return prev !== undefined && next !== null && (prev === null || next > prev);
}

/**
 * Theo dõi số tin khách mới nhất trong phạm vi: tăng thì phát âm (trừ khi tắt tiếng), hiện thông báo máy tính (khi đã bật
 * và cửa sổ đang bị che), và đặt tiêu đề tab "(N) Hộp thư". `onOpen` chạy khi người dùng bấm vào thông báo.
 */
export function useInboxAlerts(
  latestId: number | null | undefined,
  unreadTotal: number | undefined,
  latest: LatestMessage | null | undefined,
  onOpen: (conversationId: number) => void,
): { muted: boolean; toggleMute: () => void; notify: NotifyState; toggleNotify: () => Promise<NotifyState> } {
  const [muted, setMuted] = useState(readMuted);
  const [wanted, setWanted] = useState(readNotifyWanted);
  const [permission, setPermission] = useState<NotificationPermission | null>(() => (hasNotification() ? Notification.permission : null));
  const notify = notifyStateOf(wanted, permission);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const prev = useRef<number | null | undefined>(undefined);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  // Mở khoá âm thanh ở lần bấm đầu tiên
  useEffect(() => {
    const unlock = (): void => {
      const a = audio();
      if (a) void a.resume().catch(() => undefined);
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  useEffect(() => {
    if (latestId === undefined) return; // chưa tải xong lần đầu
    if (isNewerMessage(prev.current, latestId)) {
      if (!mutedRef.current) beep();
      const m = latestRef.current;
      if (m && shouldNotify(notifyRef.current, document.visibilityState === 'visible', document.hasFocus())) {
        try {
          const { title, body } = notificationText(m);
          // Cùng một khách nhắn liên tiếp thì thay thông báo cũ, không xếp chồng
          const n = new Notification(title, { body, tag: `inbox-${m.conversation_id}`, icon: `${import.meta.env.BASE_URL}icon-192.png` });
          n.onclick = () => {
            window.focus();
            onOpenRef.current(m.conversation_id);
            n.close();
          };
        } catch {
          // Trình duyệt không cho tạo thông báo ở ngữ cảnh này: vẫn còn âm báo và số trên tiêu đề
        }
      }
    }
    prev.current = latestId;
  }, [latestId]);

  const originalTitle = useRef(document.title);
  useEffect(() => {
    document.title = unreadTotal ? `(${unreadTotal}) botHub` : 'botHub';
  }, [unreadTotal]);
  useEffect(() => {
    const original = originalTitle.current;
    return () => {
      document.title = original;
    };
  }, []);

  return {
    muted,
    toggleMute: () => {
      const next = !mutedRef.current;
      writeMuted(next);
      setMuted(next);
      if (!next) beep(); // nghe thử khi bật lại
    },
    notify,
    /** Bật thì xin quyền trình duyệt (chỉ hỏi được sau một lần bấm). Trả trạng thái mới để nơi gọi báo cho người dùng. */
    toggleNotify: async () => {
      if (!hasNotification()) return 'unsupported';
      if (notifyRef.current === 'on') {
        writeNotifyWanted(false);
        setWanted(false);
        return 'off';
      }
      const p = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      setPermission(p);
      writeNotifyWanted(p === 'granted');
      setWanted(p === 'granted');
      return notifyStateOf(p === 'granted', p);
    },
  };
}
