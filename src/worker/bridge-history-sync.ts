// Đồng bộ tin phía shop từ app sàn về hộp thư. Shopee chỉ đẩy (push) tin khách cho app, không đẩy tin shop gửi đi,
// nên tin nhân viên trả thẳng trên Kênh Người Bán / app Shopee không bao giờ tới botHub (nhân viên báo 03/12/2026
// "tin nhắn 2 chiều không đồng bộ"). Vòng này hỏi lịch sử các hội thoại đang hoạt động qua GET /internal/bot/history
// của cầu nối và ghi những tin phía shop còn thiếu vào hàng chờ như một webhook bình thường.
// - Chỉ nhận tin phía shop (nhân viên, bot). Tin khách vẫn đi đường push; lấy tin khách cũ từ lịch sử có thể làm bot trả lời tin đã qua.
// - Khử trùng nhờ dedupe_key của events và (conversation_id, external_id) của messages; tin botHub tự gửi được ghép theo message_id.
// - Tin nhân viên mới làm bot im với khách đó (đúng hợp đồng cầu nối: sender shop_staff).
import { bridgeTarget } from '../channels/bridge/client.js';
import { parseBridgeEvents } from '../channels/bridge/parse.js';
import { bridgeHeaders } from '../channels/bridge/signature.js';
import { query } from '../db/index.js';
import { queueInbound } from '../inbox/queue-inbound.js';
import type { BridgeSource, InboundMessage } from '../inbox/types.js';
import { logger } from './log.js';

/** Nguồn cầu nối không tự đẩy tin phía shop về: phải hỏi lịch sử. */
export const HISTORY_SYNC_SOURCES: { source: BridgeSource; channel: string }[] = [{ source: 'shopee', channel: 'shopee' }];
/** Hai nhịp: hội thoại đang nói chuyện (có tin trong 30 phút) hỏi 20 giây/lần để tin nhân viên trả trên app sàn hiện gần như ngay;
 * còn lại (có tin trong 24 giờ) hỏi 2 phút/lần. Mỗi lượt giới hạn số hội thoại để giữ nhịp gọi API sàn thấp. */
export const HOT_SYNC_MS = 20_000;
export const FULL_SYNC_EVERY = 6; // 6 × 20 giây = 2 phút
// Giới hạn nới ngày 03/12/2026 khi nối 9 gian Shopee (trước đó 15 và 40)
export const HOT_WINDOW = { minutes: 30, max: 40 };
export const FULL_WINDOW = { minutes: 24 * 60, max: 150 };
const HISTORY_LIMIT = 20;
const TIMEOUT_MS = 10_000;

export interface HistorySyncDeps {
  fetchFn: typeof fetch;
  queue: (m: InboundMessage) => Promise<void>;
  activeConversations: (channel: string, window: { minutes: number; max: number }) => Promise<{ account: string; conversation: string }[]>;
}

async function activeConversations(channel: string, window: { minutes: number; max: number }): Promise<{ account: string; conversation: string }[]> {
  return query<{ account: string; conversation: string }>(
    `SELECT p.external_id AS account, c.external_id AS conversation
     FROM conversations c JOIN pages p ON p.id = c.page_id
     WHERE p.channel_kind = $1 AND c.last_message_at > now() - make_interval(mins => $2::int)
     ORDER BY c.last_message_at DESC LIMIT $3`,
    [channel, window.minutes, window.max],
  );
}

export const defaultHistorySyncDeps: HistorySyncDeps = { fetchFn: fetch, queue: queueInbound, activeConversations };

/** Hỏi lịch sử một hội thoại và ghi tin phía shop vào hàng chờ; trả số tin đã ghi, null nếu hỏi lỗi. */
export async function syncConversationHistory(
  source: BridgeSource, account: string, conversation: string, deps: Pick<HistorySyncDeps, 'fetchFn' | 'queue'> = defaultHistorySyncDeps,
): Promise<number | null> {
  const { base, secret } = bridgeTarget(source);
  if (!base || !secret) return 0;
  try {
    const url = new URL('/internal/bot/history', base);
    url.search = new URLSearchParams({ source, account, conversation_id: conversation, limit: String(HISTORY_LIMIT) }).toString();
    // Hợp đồng: GET ký trên chuỗi rỗng thay thân
    const res = await deps.fetchFn(url, { headers: bridgeHeaders(secret, ''), signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    if (!res.ok) return null;
    const body = (await res.json()) as unknown;
    let queued = 0;
    for (const m of parseBridgeEvents(source, body)) {
      if (m.sender === 'customer') continue;
      await deps.queue(m);
      queued++;
    }
    return queued;
  } catch {
    return null;
  }
}

/** Một vòng cho một nguồn: trả số tin phía shop đã ghi vào hàng chờ (kể cả tin đã có, hàng chờ tự bỏ trùng). */
export async function syncBridgeHistory(source: BridgeSource, channel: string, deps: HistorySyncDeps = defaultHistorySyncDeps, window = FULL_WINDOW): Promise<{ conversations: number; queued: number; failed: number }> {
  const { base, secret } = bridgeTarget(source);
  if (!base || !secret) return { conversations: 0, queued: 0, failed: 0 };
  const convs = await deps.activeConversations(channel, window);
  let queued = 0;
  let failed = 0;
  for (const c of convs) {
    const n = await syncConversationHistory(source, c.account, c.conversation, deps);
    if (n === null) failed++;
    else queued += n;
  }
  return { conversations: convs.length, queued, failed };
}

/**
 * Khi nhân viên mở một hội thoại trong botHub: hỏi lịch sử ngay (chạy nền), để cả hội thoại cũ hơn 24 giờ
 * (vòng định kỳ không quét) cũng hiện tin nhân viên đã trả trên app sàn. Mỗi hội thoại tối đa một lần mỗi 20 giây.
 */
const openedAt = new Map<string, number>();
export function syncOnOpen(conv: { channel_kind: string; account: string; external_id: string }, now = Date.now(), deps: Pick<HistorySyncDeps, 'fetchFn' | 'queue'> = defaultHistorySyncDeps): Promise<number | null> | null {
  const src = HISTORY_SYNC_SOURCES.find((s) => s.channel === conv.channel_kind);
  if (!src) return null;
  const key = `${conv.channel_kind}:${conv.account}:${conv.external_id}`;
  if (now - (openedAt.get(key) ?? 0) < HOT_SYNC_MS) return null;
  if (openedAt.size > 5000) openedAt.clear();
  openedAt.set(key, now);
  return syncConversationHistory(src.source, conv.account, conv.external_id, deps);
}

/** Bật vòng đồng bộ; trả hàm dừng. Một vòng chạy xong mới hẹn vòng sau (không chồng lượt). */
export function startBridgeHistorySync(deps: HistorySyncDeps = defaultHistorySyncDeps): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let round = 0;
  const tick = async (): Promise<void> => {
    const window = round++ % FULL_SYNC_EVERY === 0 ? FULL_WINDOW : HOT_WINDOW;
    for (const { source, channel } of HISTORY_SYNC_SOURCES) {
      try {
        const r = await syncBridgeHistory(source, channel, deps, window);
        if (r.failed) logger.warn({ source, ...r }, 'đồng bộ lịch sử cầu nối có lỗi');
      } catch (e) {
        logger.warn({ source, err: (e as Error).name }, 'đồng bộ lịch sử cầu nối lỗi');
      }
    }
    if (!stopped) timer = setTimeout(() => void tick(), HOT_SYNC_MS);
  };
  timer = setTimeout(() => void tick(), 15_000);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
