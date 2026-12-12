// Worker canh máy chủ botHub: hỏi /healthz mỗi 30 giây, hỏng 3 lần liền (khoảng 90 giây) thì báo Lark một tin (tin riêng cho một người, hoặc webhook nhóm nếu chưa đặt người nhận), sống lại thì báo một tin.
// Mỗi lần cài chỉ ngắt vài giây nên không báo nhầm. Không đặt WATCH_SERVER_URL thì không làm gì; chưa cấu hình nơi nhận Lark thì chỉ ghi log.
import { env } from '../config.js';
import { logger } from './log.js';
import { sendLarkAlert, type LarkAlertConfig } from '../lib/lark-alert.js';
import { envLarkAlertConfig, loadLarkAlertState } from '../lib/lark-alert-settings.js';

export const WATCH_EVERY_MS = 30_000;
export const WATCH_FAILS_TO_ALERT = 3;
const CHECK_TIMEOUT_MS = 5000;

export interface ServerWatchDeps {
  /** Địa chỉ /healthz của máy chủ trong mạng nội bộ */
  url: string;
  /** Nơi nhận cảnh báo (tin riêng qua app Lark, hoặc webhook nhóm); không có đường nào thì chỉ ghi log. Dạng hàm: hỏi lại lúc gửi, trả null khi cảnh báo này đang tắt */
  alert: LarkAlertConfig | (() => Promise<LarkAlertConfig | null>);
  fetchFn?: typeof fetch;
}

export type WatchStep = 'ok' | 'fail' | 'alerted' | 'recovered';

async function healthy(url: string, fetchFn: typeof fetch): Promise<boolean> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (!res.ok) return false;
    const body = (await res.json().catch(() => null)) as { ok?: unknown } | null;
    return body?.ok === true;
  } catch {
    return false;
  }
}

async function tell(alert: ServerWatchDeps['alert'], text: string, fetchFn: typeof fetch): Promise<void> {
  const config = typeof alert === 'function' ? await alert() : alert;
  if (!config) {
    logger.info('cảnh báo máy chủ đang tắt trong Cài đặt, không gửi Lark');
    return;
  }
  await sendLarkAlert(config, text, fetchFn);
}

/** Cài đặt hiện hành; không đọc được DB (hay gặp đúng lúc máy chủ hỏng) thì gửi theo .env để tin vẫn đi. */
export async function currentServerWatchAlert(load: typeof loadLarkAlertState = loadLarkAlertState): Promise<LarkAlertConfig | null> {
  try {
    const st = await load();
    return st.serverWatchEnabled ? st.config : null;
  } catch {
    return envLarkAlertConfig();
  }
}

/** Trả hàm chạy một lượt kiểm; trạng thái (số lần hỏng liên tiếp, đã báo chưa) giữ trong hàm. */
export function createServerWatch(d: ServerWatchDeps): () => Promise<WatchStep> {
  const fetchFn = d.fetchFn ?? fetch;
  let fails = 0;
  let alerted = false;
  return async () => {
    if (await healthy(d.url, fetchFn)) {
      fails = 0;
      if (!alerted) return 'ok';
      alerted = false;
      logger.info('máy chủ botHub trả lời lại');
      await tell(d.alert, '[botHub] Máy chủ đã trả lời lại bình thường.', fetchFn);
      return 'recovered';
    }
    fails++;
    if (fails < WATCH_FAILS_TO_ALERT || alerted) return 'fail';
    alerted = true;
    logger.error({ fails }, 'máy chủ botHub không trả lời');
    await tell(d.alert, `[botHub] Máy chủ không trả lời ${fails} lần kiểm liên tiếp (khoảng ${Math.round((fails * WATCH_EVERY_MS) / 1000)} giây). Nhân viên có thể đang không vào được botHub. Cần Dev kiểm ngay.`, fetchFn);
    return 'alerted';
  };
}

/** Bật vòng canh khi có WATCH_SERVER_URL. Timer không giữ tiến trình sống. */
export function startServerWatchLoop(): void {
  const { WATCH_SERVER_URL } = env();
  if (!/^https?:\/\//.test(WATCH_SERVER_URL)) return;
  const tick = createServerWatch({ url: WATCH_SERVER_URL, alert: () => currentServerWatchAlert() });
  setInterval(() => void tick().catch(() => undefined), WATCH_EVERY_MS).unref();
}
