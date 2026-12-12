// Bổ sung nội dung thẻ cho tin Messenger/Instagram có attachment `template` trong N ngày gần đây (npm run meta:fix-shared-cards).
// Tin khách và tin phía Trang do app khác gửi (Pancake, Business Suite); bỏ tin do botHub tự gửi (đã có thẻ riêng ở product_cards, order_card).
// Xem trước (mặc định): chỉ đếm, và hỏi thử Graph vài tin để biết Meta có trả thẻ không; không ghi gì. `--apply` hỏi Graph từng tin, chậm vừa phải, ghi thẻ vào meta của tin.
// Không đổi trạng thái hội thoại, chưa đọc, giờ tin, người giữ; chỉ đổi dòng xem trước nếu tin đó là tin cuối và đang mang nhãn chung "[template]".
import { credentialFor } from '../channels/meta/send.js';
import { fetchSharedCards, type SharedCardsResult } from '../channels/meta/graph-shares.js';
import { ownMetaAppIds } from '../channels/meta/apps.js';
import { query } from '../db/index.js';
import { syncSharedCards, type SharedCardsDeps } from './shared-cards-sync.js';

export const DEFAULT_DAYS = 30;
/** Nghỉ giữa hai lần hỏi Graph (mili giây): khoảng 2 lần mỗi giây, thấp hơn nhiều so với hạn mức của token Trang */
export const DEFAULT_DELAY_MS = 500;
const PROBE_SAMPLE = 10;

export interface Candidate { id: number; external_id: string; account: string; sender: string }

export interface BackfillCounts { customer: number; page: number }
export interface SharedCardsBackfillResult {
  applied: boolean;
  days: number;
  candidates: BackfillCounts;
  /** Chỉ khi xem trước: số tin hỏi thử và số tin Graph trả thẻ */
  probe?: { asked: number; withCards: number; failed: number };
  /** Chỉ khi áp dụng */
  stored?: BackfillCounts;
  withoutCards?: number;
  retry?: number;
  /** Meta báo hết hạn mức: dừng sớm, chạy lại để làm tiếp phần còn lại */
  stoppedByRateLimit?: boolean;
}

export interface BackfillDeps extends SharedCardsDeps {
  sleep?: (ms: number) => Promise<void>;
  delayMs?: number;
}

/** Tin template trong N ngày chưa có thẻ, chưa từng hỏi Graph; tin phía Trang chỉ lấy tin do app khác gửi */
export async function findCandidates(days: number): Promise<Candidate[]> {
  const own = ownMetaAppIds();
  return query<Candidate>(
    `SELECT m.id::int AS id, m.external_id, p.external_id AS account, m.sender
     FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id
     WHERE p.channel_kind = 'meta' AND p.platform IN ('facebook', 'instagram') AND c.source = 'inbox'
       AND m.at > now() - ($1::int * interval '1 day') AND m.external_id IS NOT NULL
       AND jsonb_typeof(m.attachments) = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(m.attachments) a WHERE a->>'type' = 'template')
       AND NOT (COALESCE(m.meta, '{}'::jsonb) ? 'shared_cards') AND NOT (COALESCE(m.meta, '{}'::jsonb) ? 'shared_cards_checked')
       AND (m.sender = 'customer'
            OR (m.sender = 'staff' AND m.staff_user_id IS NULL AND NOT (COALESCE(m.meta, '{}'::jsonb) ?| ARRAY['product_cards', 'order_card', 'message_type'])
                AND (m.meta->>'app_id' IS NULL OR m.meta->>'app_id' <> ALL($2::text[]))))
     ORDER BY m.at DESC, m.id DESC`,
    [days, own],
  );
}

const count = (rows: Candidate[]): BackfillCounts => ({ customer: rows.filter((r) => r.sender === 'customer').length, page: rows.filter((r) => r.sender !== 'customer').length });

export async function runSharedCardsBackfill(opts: { apply: boolean; days?: number }, deps: BackfillDeps = {}): Promise<SharedCardsBackfillResult> {
  const days = opts.days ?? DEFAULT_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error('Số ngày phải từ 1 đến 90');
  const rows = await findCandidates(days);
  const result: SharedCardsBackfillResult = { applied: opts.apply, days, candidates: count(rows) };
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const delay = deps.delayMs ?? DEFAULT_DELAY_MS;

  if (!opts.apply) {
    const graph = deps.graph ?? ((account: string, mid: string): Promise<SharedCardsResult> => fetchSharedCards(account, mid, { credentialFor }));
    const probe = { asked: 0, withCards: 0, failed: 0 };
    for (const r of rows.slice(0, PROBE_SAMPLE)) {
      const res = await graph(r.account, r.external_id);
      probe.asked++;
      if (!res.ok) probe.failed++;
      else if (res.cards.length) probe.withCards++;
      await sleep(delay);
    }
    return { ...result, probe };
  }

  const stored: BackfillCounts = { customer: 0, page: 0 };
  let withoutCards = 0;
  let retry = 0;
  let stoppedByRateLimit = false;
  for (const r of rows) {
    const out = await syncSharedCards({ id: r.id, account: r.account, externalId: r.external_id }, deps);
    if (out === 'stored') stored[r.sender === 'customer' ? 'customer' : 'page']++;
    else if (out === 'empty') withoutCards++;
    else if (out === 'retry') retry++;
    else if (out === 'rate_limited') {
      stoppedByRateLimit = true;
      break;
    }
    await sleep(delay);
  }
  return { ...result, stored, withoutCards, retry, stoppedByRateLimit };
}
