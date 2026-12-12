// Ghi tin chuẩn vào hàng chờ hộp thư (bảng events). Dùng chung cho webhook (server) và đồng bộ lịch sử cầu nối (worker).
import { query } from '../db/index.js';
import type { InboundMessage } from './types.js';

/**
 * Ghi tin chuẩn vào hàng chờ hộp thư. Gian phải đã thêm vào bot với đúng kênh + tài khoản;
 * chưa có thì ghi 'skipped' và bỏ chữ, tên, id khách (không giữ dữ liệu của gian lạ).
 */
export async function queueInbound(m: InboundMessage): Promise<void> {
  const rows = await query<{ status: string; pancake_page_id: string }>(
    `INSERT INTO events (dedupe_key, pancake_page_id, event_type, payload, status)
     SELECT $1::text, COALESCE(p.pancake_page_id, $2::text || ':' || $3::text), 'inbox',
            CASE WHEN p.pancake_page_id IS NOT NULL THEN $4::jsonb
                 ELSE ($4::jsonb - 'text' - 'attachments' - 'customerName' - 'customerAvatar' - 'accountLogo' - 'customerId' - 'meta' - 'conversationId' - 'ad') END,
            CASE WHEN p.pancake_page_id IS NOT NULL THEN 'queued' ELSE 'skipped' END
     FROM (SELECT 1) x
     LEFT JOIN LATERAL (SELECT pancake_page_id FROM pages WHERE channel_kind=$2 AND external_id=$3 LIMIT 1) p ON true
     ON CONFLICT (dedupe_key) DO NOTHING RETURNING status, pancake_page_id`,
    [m.dedupeKey, m.channel, m.account, JSON.stringify(m)],
  );
  if (rows[0]?.status === 'queued') await query('UPDATE pages SET last_event_at=now() WHERE pancake_page_id=$1', [rows[0].pancake_page_id]);
}
