// Bổ sung nội dung thẻ cho tin Messenger/Instagram có attachment `template` mà webhook không kèm payload: hỏi Graph một lần, ghi vào messages.meta.shared_cards.
// Dùng ở worker (tin mới, có hạn chờ ngắn, lỗi không chặn việc xử lý tin) và ở script sửa tin 30 ngày (npm run meta:fix-shared-cards).
// Chỉ ghi meta của tin và dòng xem trước khi tin đó đang là tin cuối của hội thoại; không đổi trạng thái, chưa đọc, giờ tin hay giờ cập nhật hội thoại.
import { credentialFor } from '../channels/meta/send.js';
import { fetchSharedCards, type SharedCardsResult } from '../channels/meta/graph-shares.js';
import { one, query } from '../db/index.js';
import { sharedCardsPreview, type SharedCard } from './shared-cards.js';

/** Nhãn xem trước cũ của tin có thẻ mà không có chữ: chỉ dòng mang nhãn này mới được thay bằng tên thẻ */
export const TEMPLATE_PREVIEW_LABEL = '[template]';

export interface SharedCardsDeps {
  graph?: (account: string, messageId: string) => Promise<SharedCardsResult>;
}

export type SyncOutcome = 'stored' | 'empty' | 'skipped' | 'retry' | 'rate_limited';

const defaultGraph = (account: string, messageId: string): Promise<SharedCardsResult> => fetchSharedCards(account, messageId, { credentialFor, timeoutMs: 6_000 });

/**
 * Hỏi Graph thẻ của một tin và ghi lại. `stored` = đã ghi thẻ; `empty` = Graph không trả thẻ (ghi dấu đã hỏi, không hỏi lại);
 * `skipped` = tin đã có thẻ hoặc đã hỏi rồi; `rate_limited` = Meta báo hết hạn mức; `retry` = lỗi mạng hay chưa có token (cả hai không ghi dấu, lần sau hỏi lại được).
 */
export async function syncSharedCards(row: { id: number; account: string; externalId: string }, deps: SharedCardsDeps = {}): Promise<SyncOutcome> {
  const cur = await one<{ meta: Record<string, unknown> | null }>('SELECT meta FROM messages WHERE id=$1', [row.id]);
  if (!cur || cur.meta?.shared_cards !== undefined || cur.meta?.shared_cards_checked === true) return 'skipped';
  const res = await (deps.graph ?? defaultGraph)(row.account, row.externalId);
  if (!res.ok) {
    if (res.reason === 'rate_limited') return 'rate_limited';
    if (res.reason !== 'not_found') return 'retry';
    await markChecked(row.id);
    return 'empty';
  }
  if (!res.cards.length) {
    await markChecked(row.id);
    return 'empty';
  }
  await storeSharedCards(row.id, res.cards);
  return 'stored';
}

async function markChecked(messageId: number): Promise<void> {
  await query(`UPDATE messages SET meta = COALESCE(meta, '{}'::jsonb) || '{"shared_cards_checked": true}'::jsonb WHERE id=$1 AND NOT (COALESCE(meta, '{}'::jsonb) ? 'shared_cards')`, [messageId]);
}

/** Ghi thẻ vào tin (một lần, không ghi đè) và đổi dòng xem trước "[template]" thành tên thẻ khi tin này không có chữ và đang là tin cuối của hội thoại */
export async function storeSharedCards(messageId: number, cards: SharedCard[]): Promise<boolean> {
  const row = await one<{ text: string }>(
    `UPDATE messages SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('shared_cards', $2::jsonb)
     WHERE id=$1 AND NOT (COALESCE(meta, '{}'::jsonb) ? 'shared_cards') RETURNING text`,
    [messageId, JSON.stringify(cards)],
  );
  if (!row) return false;
  if (!row.text) {
    // So giờ ngay trong SQL: giờ tin có độ chính xác micro giây, đọc qua JavaScript sẽ lệch
    await query(
      `UPDATE conversations c SET last_preview = $2 FROM messages m
       WHERE m.id = $1 AND c.id = m.conversation_id AND c.last_message_at = m.at AND c.last_preview = $3`,
      [messageId, sharedCardsPreview(cards), TEMPLATE_PREVIEW_LABEL],
    );
  }
  return true;
}

/** Tin có attachment template (phần tử nào cũng được) */
export const hasTemplateAttachment = (attachments: ReadonlyArray<{ type?: string }> | undefined): boolean => !!attachments?.some((a) => a?.type === 'template');
