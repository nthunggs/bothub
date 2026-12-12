// Kéo lịch sử hội thoại của một gian cầu nối khi mới thêm gian (hoặc Quản trị bấm "Kéo lịch sử"), giống Pancake.
// Với mỗi việc 'queued': hỏi GET /internal/bot/conversations (danh sách hội thoại có tin trong N ngày), rồi GET /internal/bot/history
// từng hội thoại, ghi mọi tin (cả tin khách) vào hàng chờ theo thứ tự thời gian với meta.backfill = true. Phía hộp thư coi đó là lịch sử:
// không bot soạn, không học, không báo chờ, không tính chưa đọc (xem responder + inbox/repo.applyBackfillState).
// - Giãn ~300 ms giữa các lời gọi cầu nối để không dồn API sàn. Một hội thoại lỗi không làm hỏng cả việc.
// - Chạy lại không tạo tin trùng: dedupe_key của events và (conversation_id, external_id) của messages.
import { bridgeTarget } from '../channels/bridge/client.js';
import { parseBridgeEvents } from '../channels/bridge/parse.js';
import { bridgeHeaders } from '../channels/bridge/signature.js';
import { one, query } from '../db/index.js';
import { bridgeSourceOfPage, supportsBackfill, type BackfillJob } from '../inbox/page-backfill-jobs.js';
import { queueInbound } from '../inbox/queue-inbound.js';
import type { BridgeSource, InboundMessage } from '../inbox/types.js';
import { logger } from './log.js';

export const BACKFILL_CONV_LIMIT = 200;
export const BACKFILL_HISTORY_LIMIT = 50;
export const BACKFILL_GAP_MS = 300;
const TIMEOUT_MS = 15_000;
const POLL_MS = 5_000;

export interface BackfillDeps {
  fetchFn: typeof fetch;
  queue: (m: InboundMessage) => Promise<void>;
  /** Giãn giữa hai lời gọi cầu nối; test thay bằng hàm không chờ */
  sleep: (ms: number) => Promise<void>;
}

export const defaultBackfillDeps: BackfillDeps = { fetchFn: fetch, queue: queueInbound, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

export interface BackfillResult {
  status: 'done' | 'failed';
  conversations: number;
  messages: number;
  failed: number;
  error: string | null;
}

const fail = (error: string, r: Partial<BackfillResult> = {}): BackfillResult => ({ status: 'failed', conversations: 0, messages: 0, failed: 0, ...r, error });

/** Lỗi cầu nối (thân { ok:false, error }) sang lời tiếng Việt cho Quản trị. */
function bridgeErrorText(code: string | null): string {
  if (code === 'account_not_enabled') return 'Gian chưa bật trong BOT_BRIDGE_ACCOUNTS của cầu nối';
  return `Cầu nối báo lỗi${code ? ` (${code.slice(0, 60)})` : ''}`;
}

async function bridgeGet(source: BridgeSource, path: string, params: Record<string, string>, deps: BackfillDeps): Promise<{ status: number; body: unknown }> {
  const { base, secret } = bridgeTarget(source);
  const url = new URL(path, base);
  url.search = new URLSearchParams(params).toString();
  // Hợp đồng: GET ký trên chuỗi rỗng thay thân
  const res = await deps.fetchFn(url, { headers: bridgeHeaders(secret, ''), signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const asRecord = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Danh sách mã hội thoại cầu nối trả về (mới nhất trước); null + lý do nếu cầu nối không trả được. */
async function listConversations(source: BridgeSource, account: string, days: number, deps: BackfillDeps): Promise<{ ids: string[] } | { error: string }> {
  let r: { status: number; body: unknown };
  try {
    r = await bridgeGet(source, '/internal/bot/conversations', { source, account, days: String(days), limit: String(BACKFILL_CONV_LIMIT) }, deps);
  } catch {
    return { error: 'Không gọi được cầu nối (mạng hoặc quá thời gian)' };
  }
  if (r.status === 404 || r.status === 405 || r.status === 501) return { error: 'Cầu nối chưa hỗ trợ lấy danh sách hội thoại (cần cập nhật app nguồn)' };
  if (r.status === 401) return { error: 'Cầu nối từ chối chữ ký (kiểm khoá bí mật hai bên)' };
  if (r.status === 503) return { error: 'Cầu nối đang tắt' };
  const body = asRecord(r.body);
  if (r.status >= 400 || !body || body.ok === false) return { error: bridgeErrorText(typeof body?.error === 'string' ? body.error : r.status >= 400 ? `http_${r.status}` : null) };
  const list = Array.isArray(body.conversations) ? body.conversations : [];
  const ids: string[] = [];
  for (const c of list.slice(0, BACKFILL_CONV_LIMIT)) {
    const id = asRecord(c)?.conversation_id;
    if (typeof id === 'string' && id) ids.push(id);
    else if (typeof id === 'number') ids.push(String(id));
  }
  return { ids };
}

/** Lịch sử một hội thoại: tin cũ → mới, đánh dấu backfill, ghi vào hàng chờ. Trả số tin, ném lỗi nếu hỏi hỏng. */
async function backfillConversation(source: BridgeSource, account: string, conversation: string, deps: BackfillDeps): Promise<number> {
  const r = await bridgeGet(source, '/internal/bot/history', { source, account, conversation_id: conversation, limit: String(BACKFILL_HISTORY_LIMIT) }, deps);
  const body = asRecord(r.body);
  if (r.status >= 400 || !body || body.ok === false) throw new Error(`history_${r.status}`);
  const msgs = parseBridgeEvents(source, body)
    .filter((m) => m.account === account && m.conversationId === conversation)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  // Hàng chờ xử lý theo thứ tự ghi: ghi tuần tự cũ → mới để trạng thái hội thoại dựa đúng tin cuối
  for (const m of msgs) await deps.queue({ ...m, meta: { ...m.meta, backfill: true } });
  return msgs.length;
}

/** Chạy một việc kéo lịch sử (không đụng DB việc; lưu kết quả do vòng gọi làm). */
export async function runBackfill(source: BridgeSource, account: string, days: number, deps: BackfillDeps = defaultBackfillDeps): Promise<BackfillResult> {
  if (!supportsBackfill(source)) return fail('Kênh này chưa hỗ trợ kéo lịch sử');
  const { base, secret } = bridgeTarget(source);
  if (!base || !secret) return fail('Cầu nối của kênh này chưa được cấu hình trên máy chủ');
  const list = await listConversations(source, account, days, deps);
  if ('error' in list) return fail(list.error);
  let messages = 0;
  let failed = 0;
  for (const id of list.ids) {
    await deps.sleep(BACKFILL_GAP_MS);
    try {
      messages += await backfillConversation(source, account, id, deps);
    } catch {
      failed++;
    }
  }
  const out = { conversations: list.ids.length, messages, failed };
  if (list.ids.length > 0 && failed === list.ids.length) return fail('Hỏi lịch sử không được hội thoại nào (cầu nối lỗi)', out);
  return { status: 'done', ...out, error: failed ? `${failed} hội thoại hỏi lịch sử bị lỗi, bấm kéo lại để bù` : null };
}

/** Nhận việc 'queued' cũ nhất (một worker nên không tranh nhau; SKIP LOCKED cho chắc). */
async function claimJob(): Promise<(BackfillJob & { channel_kind: string; platform: string; account: string | null }) | null> {
  return one(
    `WITH j AS (
       UPDATE page_backfills SET status='running', started_at=now()
       WHERE id = (SELECT id FROM page_backfills WHERE status='queued' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id, page_id, days, status, conversations, messages, failed_conversations, error, created_at::text AS created_at, finished_at::text AS finished_at)
     SELECT j.*, p.channel_kind, p.platform, p.external_id AS account FROM j LEFT JOIN pages p ON p.id = j.page_id`,
  );
}

/** Xử lý một việc nếu có. Trả true khi đã nhận một việc. */
export async function processNextBackfill(deps: BackfillDeps = defaultBackfillDeps): Promise<boolean> {
  const job = await claimJob();
  if (!job) return false;
  let r: BackfillResult;
  try {
    const source = job.account ? bridgeSourceOfPage(job.channel_kind, job.platform) : null;
    r = source && job.account ? await runBackfill(source, job.account, job.days, deps) : fail('Không tìm thấy gian hoặc gian không phải gian cầu nối');
  } catch (e) {
    r = fail('Lỗi không lường trước khi kéo lịch sử');
    logger.warn({ job: job.id, err: (e as Error).name }, 'kéo lịch sử lỗi');
  }
  await query(
    'UPDATE page_backfills SET status=$2, conversations=$3, messages=$4, failed_conversations=$5, error=$6, finished_at=now() WHERE id=$1',
    [job.id, r.status, r.conversations, r.messages, r.failed, r.error],
  );
  logger.info({ job: job.id, page: job.page_id, status: r.status, conversations: r.conversations, messages: r.messages, failed: r.failed }, 'kéo lịch sử xong');
  return true;
}

/** Bật vòng nhận việc; trả hàm dừng. Việc đang 'running' từ lần worker trước (tắt giữa chừng) được xếp lại: chạy lại không tạo tin trùng. */
export function startPageBackfillLoop(deps: BackfillDeps = defaultBackfillDeps): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  const tick = async (): Promise<void> => {
    let more = false;
    try {
      more = await processNextBackfill(deps);
    } catch (e) {
      logger.warn({ err: (e as Error).name }, 'vòng kéo lịch sử lỗi');
    }
    if (!stopped) timer = setTimeout(() => void tick(), more ? 0 : POLL_MS);
  };
  query("UPDATE page_backfills SET status='queued', started_at=NULL WHERE status='running'")
    .catch((e: unknown) => logger.warn({ err: (e as Error).name }, 'không xếp lại được việc kéo lịch sử dở'))
    .finally(() => {
      if (!stopped) timer = setTimeout(() => void tick(), POLL_MS);
    });
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
