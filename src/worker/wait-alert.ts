// Báo Lark (bật ở Cài đặt bot → Cảnh báo Lark, mặc định tắt; tin riêng cho một người hoặc bot nhóm) khi hội thoại "Chờ nhân viên" (đã giao cho nhân viên mà chưa ai nhận) quá lâu: một tin cho mỗi lượt chờ.
import { env } from '../config.js';
import { getSetting, query } from '../db/index.js';
import { loadLarkAlertState } from '../lib/lark-alert-settings.js';
import { logger } from './log.js';
import { notIgnoredPostSql } from '../inbox/ignored-posts.js';
import { larkAlertConfigured, sendLarkAlert, type LarkAlertConfig } from '../lib/lark-alert.js';

export const WAIT_ALERT_EVERY_MS = 60_000;
/** Tối đa mỗi phút, để một đợt dồn việc không bắn cả loạt tin; phần còn lại báo ở phút sau. */
export const WAIT_ALERT_BATCH = 5;
/**
 * Chỉ báo hội thoại vừa quá ngưỡng trong khoảng này. Hội thoại đã chờ lâu hơn (tồn từ trước khi bật cảnh báo, lúc Lark hỏng lâu,
 * hay khi hạ ngưỡng) không báo nữa: báo bù từng cái một sẽ dồn hàng trăm tin vào người nhận (đã xảy ra 08/12/2026).
 */
export const WAIT_ALERT_MAX_AGE_MINUTES = 120;
const DEFAULT_WAIT_MINUTES = 15;
const MAX_BACKOFF_MS = 15 * 60_000;

export interface WaitingConv {
  id: number;
  page_id: number;
  page_code: string | null;
  page_name: string;
  customer_name: string | null;
  waited_minutes: number;
}

export interface WaitAlertDeps {
  /** Nơi nhận cảnh báo (tin riêng qua app Lark, hoặc webhook nhóm); không có đường nào thì bỏ qua âm thầm */
  alert: LarkAlertConfig;
  /** Gốc địa chỉ trang quản trị, vd https://bot.example.com */
  baseUrl: string;
  minutes: number;
  /** Chọn các hội thoại chờ quá `minutes` phút mà chưa báo, đánh dấu đã báo ngay (nên hai tiến trình không báo trùng) */
  claim: (minutes: number, limit: number, since?: string | null) => Promise<WaitingConv[]>;
  /** Lúc bật cảnh báo này (ISO): chỉ báo hội thoại quá ngưỡng sau mốc đó */
  since?: string | null;
  /** Bỏ dấu đã báo của các hội thoại gửi lỗi để phút sau thử lại */
  unclaim: (ids: number[]) => Promise<void>;
  fetchFn?: typeof fetch;
}

/**
 * Hội thoại chờ nhân viên quá ngưỡng (và chưa quá ngưỡng + WAIT_ALERT_MAX_AGE_MINUTES), chưa báo lần nào trong lượt chờ này. Đánh dấu alerted_at trong cùng câu lệnh;
 * nhận việc, đóng hay giao lại bot thì alerted_at và waiting_since được xoá (xem setStatus).
 * `since`: lúc bật cảnh báo; hội thoại đã quá ngưỡng từ trước mốc này không báo (bật lên không dồn tin của phần đang tồn).
 */
export async function claimWaiting(minutes: number, limit: number, since: string | null = null): Promise<WaitingConv[]> {
  const rows = await query<WaitingConv>(
    `UPDATE conversations c SET alerted_at = now() FROM pages p
     WHERE p.id = c.page_id AND c.status = 'staff' AND c.assignee_user_id IS NULL AND c.alerted_at IS NULL
       AND ${notIgnoredPostSql('c')}
       AND c.id IN (SELECT id FROM conversations WHERE status = 'staff' AND assignee_user_id IS NULL AND alerted_at IS NULL AND waiting_since IS NOT NULL
                      AND waiting_since <= now() - make_interval(mins => $1::int)
                      AND waiting_since > now() - make_interval(mins => $1::int + $3::int)
                      AND ($4::timestamptz IS NULL OR waiting_since + make_interval(mins => $1::int) > $4::timestamptz)
                      ORDER BY waiting_since LIMIT $2 FOR UPDATE SKIP LOCKED)
     RETURNING c.id, c.page_id, p.code AS page_code, p.name AS page_name, c.customer_name, GREATEST(0, floor(extract(epoch FROM now() - c.waiting_since) / 60))::int AS waited_minutes`,
    [minutes, limit, WAIT_ALERT_MAX_AGE_MINUTES, since],
  );
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}

export async function unclaimWaiting(ids: number[]): Promise<void> {
  if (ids.length) await query("UPDATE conversations SET alerted_at = NULL WHERE id = ANY($1::bigint[]) AND status = 'staff' AND assignee_user_id IS NULL", [ids]);
}

/** Tên khách do khách tự đặt: bỏ ký tự xuống dòng và < >, cắt còn 60 ký tự để tin báo gọn và không bị chèn nội dung. */
export function cleanName(name: string | null): string {
  const t = (name ?? '').replace(/[<>\r\n\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return t || 'chưa rõ tên';
}

export function alertText(c: WaitingConv, baseUrl: string): string {
  // Mở thẳng hội thoại ở hộp thư mới (hộp thư cũ /hop-thu đã bỏ)
  const link = `${baseUrl.replace(/\/+$/, '')}/admin/p/${c.page_id}?c=${c.id}`;
  return [
    `[botHub] Khách chờ nhân viên ${c.waited_minutes} phút chưa ai nhận`,
    `Gian: ${cleanName(c.page_code ?? c.page_name)}${c.page_code ? ` · ${cleanName(c.page_name)}` : ''}`,
    `Khách: ${cleanName(c.customer_name)}`,
    `Mở: ${link}`,
  ].join('\n');
}

/** Một lượt kiểm. Chưa cấu hình nơi nhận thì không làm gì. */
export async function runWaitAlert(d: WaitAlertDeps): Promise<{ sent: number; failed: number }> {
  if (!larkAlertConfigured(d.alert)) return { sent: 0, failed: 0 };
  const items = await d.claim(d.minutes, WAIT_ALERT_BATCH, d.since ?? null);
  // Gửi song song: Lark chậm thì cả lượt vẫn chỉ mất tối đa một lần hết giờ
  const results = await Promise.allSettled(items.map((c) => sendLarkAlert(d.alert, alertText(c, d.baseUrl), d.fetchFn)));
  const failed: number[] = [];
  let sent = 0;
  results.forEach((r, i) => {
    if (r.status === 'fulfilled' && r.value) sent++;
    else failed.push(items[i]!.id);
  });
  if (failed.length) {
    await d.unclaim(failed);
    logger.warn({ failed: failed.length }, 'báo Lark hội thoại chờ nhân viên lỗi, thử lại ở lượt sau');
  }
  return { sent, failed: failed.length };
}

export async function maybeAlertWaiting(): Promise<{ sent: number; failed: number }> {
  // Đọc lại mỗi lượt: Quản trị bật/tắt hay đổi nơi nhận ở Cài đặt bot → Cảnh báo Lark là có hiệu lực trong một phút, không cần khởi động lại
  const st = await loadLarkAlertState();
  if (!st.waitEnabled) return { sent: 0, failed: 0 };
  const v = await getSetting<unknown>('inbox_wait_minutes', DEFAULT_WAIT_MINUTES);
  const minutes = typeof v === 'number' && Number.isFinite(v) && v >= 1 ? v : DEFAULT_WAIT_MINUTES;
  const r = await runWaitAlert({ alert: st.config, baseUrl: env().APP_ORIGIN, minutes, since: st.waitOnAt, claim: claimWaiting, unclaim: unclaimWaiting });
  if (r.sent) logger.info({ sent: r.sent }, 'đã báo Lark hội thoại chờ nhân viên');
  return r;
}

/** Lượt kế tiếp sau bao lâu: lỗi hết (Lark từ chối hay mạng đứt) thì gấp đôi, tối đa 15 phút; có tin đi được hoặc không có gì để báo thì về 1 phút. */
export function nextAlertDelay(current: number, r: { sent: number; failed: number }): number {
  if (r.failed > 0 && r.sent === 0) return Math.min(current * 2, MAX_BACKOFF_MS);
  return WAIT_ALERT_EVERY_MS;
}

/**
 * Vòng báo Lark riêng, không nằm trong vòng xử lý tin: Lark chậm hay lỗi không làm trễ tin khách.
 * Mỗi lúc chỉ một lượt chạy (lượt sau hẹn sau khi lượt trước xong).
 * Trả hàm dừng.
 */
export function startWaitAlertLoop(run: () => Promise<{ sent: number; failed: number }> = maybeAlertWaiting): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let delay = WAIT_ALERT_EVERY_MS;
  let inFlight = false;
  const schedule = (): void => {
    if (!stopped) timer = setTimeout(() => void tickOnce(), delay);
  };
  const tickOnce = async (): Promise<void> => {
    if (inFlight) return;
    inFlight = true;
    try {
      delay = nextAlertDelay(delay, await run());
    } catch (e) {
      logger.warn({ err: (e as Error).name }, 'kiểm hội thoại chờ nhân viên lỗi');
      delay = Math.min(delay * 2, MAX_BACKOFF_MS);
    } finally {
      inFlight = false;
      schedule();
    }
  };
  schedule();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
