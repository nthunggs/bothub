// Việc kéo lịch sử hội thoại của gian cầu nối (bảng page_backfills): nguồn được hỗ trợ, tạo việc, đọc trạng thái.
// Server (route) và worker dùng chung; phần chạy việc nằm ở worker/page-backfill.ts.
import { one, query } from '../db/index.js';
import type { BridgeSource } from './types.js';

/** Nguồn cầu nối đã có GET /internal/bot/conversations. Bật thêm tiktok_shop, zalo_oa khi cầu nối đó làm xong lệnh. */
export const BACKFILL_SOURCES: BridgeSource[] = ['shopee'];
export const BACKFILL_DEFAULT_DAYS = 7;

export interface BackfillJob {
  id: number;
  page_id: number;
  days: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  conversations: number;
  messages: number;
  failed_conversations: number;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

const COLS = 'id, page_id, days, status, conversations, messages, failed_conversations, error, created_at::text AS created_at, finished_at::text AS finished_at';

/** Nguồn cầu nối của một gian (theo kênh + nền tảng đã lưu); null nếu không phải gian cầu nối. */
export function bridgeSourceOfPage(channelKind: string, platform: string): BridgeSource | null {
  if (channelKind === 'shopee' && platform === 'shopee') return 'shopee';
  if (channelKind === 'tiktok') return platform === 'tiktok_shop' ? 'tiktok_shop' : platform === 'tiktok' ? 'tiktok_comment' : null;
  if (channelKind === 'zalo') return platform === 'zalo_oa' ? 'zalo_oa' : platform === 'zalo_personal' ? 'zalo_personal' : null;
  return null;
}

export const supportsBackfill = (source: BridgeSource | null): boolean => source !== null && BACKFILL_SOURCES.includes(source);

/** Xếp việc kéo lịch sử cho gian. Trả null nếu gian đã có việc đang chờ hoặc đang chạy (chỉ mục duy nhất chặn trùng, kể cả hai lệnh đua nhau). */
export async function enqueueBackfill(pageId: number, days: number, userId: number | null): Promise<BackfillJob | null> {
  const rows = await query<BackfillJob>(
    `INSERT INTO page_backfills (page_id, days, requested_by) VALUES ($1, $2, $3)
     ON CONFLICT (page_id) WHERE status IN ('queued', 'running') DO NOTHING RETURNING ${COLS}`,
    [pageId, days, userId],
  );
  return rows[0] ?? null;
}

/** Việc gần nhất của một gian (null nếu chưa từng kéo). */
export async function latestBackfill(pageId: number): Promise<BackfillJob | null> {
  return one<BackfillJob>(`SELECT ${COLS} FROM page_backfills WHERE page_id=$1 ORDER BY id DESC LIMIT 1`, [pageId]);
}

/** Việc gần nhất của mọi gian, để bảng gian hiện trạng thái một lần hỏi. */
export async function latestBackfills(): Promise<BackfillJob[]> {
  return query<BackfillJob>(`SELECT DISTINCT ON (page_id) ${COLS} FROM page_backfills ORDER BY page_id, id DESC`);
}
