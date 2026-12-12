// Sửa dữ liệu cũ sau khi thêm luật nhận diện tin tự động theo mẫu câu đã học và lời chào mở đầu (npm run meta:fix-auto).
// - Học mẫu câu của từng Trang từ các tin đã gắn cờ tự động trong 30 ngày (bảng meta_auto_patterns bắt đầu trống).
// - Tin của Page từ app hộp thư Meta chưa gắn cờ mà khớp mẫu đã học hoặc là lời chào mở đầu: chỉ từ mốc `since` trở đi mới gắn cờ
//   và đổi trạng thái hội thoại chưa có câu trả lời thật. Tin cũ hơn mốc đó KHÔNG gắn cờ: gắn cờ sẽ làm các hội thoại cũ hiện lại là
//   chưa đọc (chưa đọc tính theo tin), trong khi không ai còn xem lại; chỉ đếm để báo.
// Mọi thay đổi chạy trong một giao dịch: xem trước (mặc định) huỷ giao dịch sau khi đếm, áp dụng thì chốt.
import { db } from '../db/index.js';
import { AUTO_FLAG, isOpeningGreeting, LEARNED_MIN_CONVERSATIONS, LEARNED_WINDOW_DAYS, META_INBOX_APP_IDS, patternHash, reconcileLateAuto, recomputeMarks, STAFF_REPLIED_NOTE, type Exec } from './meta-auto.js';

/** 00:00 ngày 09/12/2026 giờ Việt Nam */
export const DEFAULT_SINCE = '2026-12-08T17:00:00.000Z';
const VN_OFFSET_MS = 7 * 3600_000;
const IDS_SQL = META_INBOX_APP_IDS.map((id) => `'${id}'`).join(', ');

type Row = { id: number; conversation_id: number; page_id: number; customer_name: string | null; text: string; at: Date };

export interface DayStat { day: string; flagged: number; byPattern: number; byOpening: number; conversationsReverted: number }
interface Counts { unflaggedInboxAppMessages: number; staffRepliedConversations: number }
export interface BackfillResult {
  applied: boolean;
  since: string;
  seededMessages: number;
  seededPatterns: number;
  days: DayStat[];
  /** Tin cũ hơn mốc `since` khớp luật mới nhưng không được đụng tới */
  olderMatchedNotTouched: number;
  before: Counts;
  after: Counts;
  conversationsReverted: number;
}

const SELECT_MSGS = `SELECT m.id, m.conversation_id, c.page_id, c.customer_name, m.text, m.at
  FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id
  WHERE p.channel_kind = 'meta' AND p.platform IN ('facebook', 'instagram') AND c.source = 'inbox'
    AND m.sender = 'staff' AND m.staff_user_id IS NULL AND m.text <> '' AND m.at > now() - interval '${LEARNED_WINDOW_DAYS} days'`;

const dayOf = (d: Date): string => new Date(d.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);

export async function runMetaAutoBackfill(opts: { apply: boolean; since?: string }): Promise<BackfillResult> {
  const since = new Date(opts.since ?? DEFAULT_SINCE);
  if (Number.isNaN(since.getTime())) throw new Error('Mốc since không hợp lệ');
  const client = await db().connect();
  const exec: Exec = async (text, params) => (await client.query(text, params)).rows as never;
  const count = async (): Promise<Counts> => {
    const u = (await exec<{ n: number }>(`SELECT count(*) AS n FROM (${SELECT_MSGS} AND (m.meta->>'auto') IS NULL AND (m.meta->>'app_id') IN (${IDS_SQL}) AND m.at >= $1) t`, [since]))[0];
    const s = (await exec<{ n: number }>(
      `SELECT count(*) AS n FROM conversations c JOIN pages p ON p.id = c.page_id
       WHERE p.channel_kind = 'meta' AND c.status = 'staff' AND c.assignee_user_id IS NULL AND c.handoff_note = '${STAFF_REPLIED_NOTE}'`,
    ))[0];
    return { unflaggedInboxAppMessages: Number(u?.n ?? 0), staffRepliedConversations: Number(s?.n ?? 0) };
  };
  try {
    await client.query('BEGIN');
    const before = await count();

    // Mẫu đã học: tin đã gắn cờ từ app hộp thư Meta (hoặc tin đọc lại từ Graph); mỗi (Trang, mẫu) một tập hội thoại
    const seen = new Map<string, Set<number>>();
    const seeds = new Map<string, { page: number; hash: string; conv: number; at: Date }>();
    const learn = (r: Row): void => {
      const hash = patternHash(r.text, r.customer_name);
      if (!hash) return;
      const key = `${r.page_id}|${hash}`;
      if (!seen.has(key)) seen.set(key, new Set());
      seen.get(key)!.add(Number(r.conversation_id));
      const sk = `${key}|${r.conversation_id}`;
      const prev = seeds.get(sk);
      if (!prev || prev.at < r.at) seeds.set(sk, { page: Number(r.page_id), hash, conv: Number(r.conversation_id), at: r.at });
    };
    const flaggedRows = await exec<Row>(`${SELECT_MSGS} AND (m.meta->>'auto') IS NOT NULL AND ((m.meta->>'app_id') IN (${IDS_SQL}) OR (m.meta->>'synced') = 'true')`);
    for (const r of flaggedRows) learn(r);

    const cands = await exec<Row>(`${SELECT_MSGS} AND (m.meta->>'auto') IS NULL AND (m.meta->>'app_id') IN (${IDS_SQL}) ORDER BY m.at, m.id`);
    // Luật lời chào mở đầu trước (làm giàu mẫu), rồi mẫu đã học
    const opening = new Set<number>();
    for (const r of cands) if (await isOpeningGreeting(Number(r.conversation_id), Number(r.id), r.at.toISOString(), exec)) opening.add(Number(r.id));
    for (const r of cands) if (opening.has(Number(r.id))) learn(r);
    const hits: { row: Row; rule: 'pattern' | 'opening' }[] = [];
    for (const r of cands) {
      if (opening.has(Number(r.id))) {
        hits.push({ row: r, rule: 'opening' });
        continue;
      }
      const hash = patternHash(r.text, r.customer_name);
      const convs = hash ? seen.get(`${r.page_id}|${hash}`) : undefined;
      const others = convs ? convs.size - (convs.has(Number(r.conversation_id)) ? 1 : 0) : 0;
      if (others >= LEARNED_MIN_CONVERSATIONS) hits.push({ row: r, rule: 'pattern' });
    }
    const recent = hits.filter((h) => h.row.at >= since);
    const olderMatchedNotTouched = hits.length - recent.length;

    if (seeds.size) {
      const list = [...seeds.values()];
      await exec(
        `INSERT INTO meta_auto_patterns (page_id, pattern_hash, conversation_id, seen_at)
         SELECT * FROM unnest($1::bigint[], $2::text[], $3::bigint[], $4::timestamptz[])
         ON CONFLICT (page_id, pattern_hash, conversation_id) DO UPDATE SET seen_at = GREATEST(meta_auto_patterns.seen_at, EXCLUDED.seen_at)`,
        [list.map((s) => s.page), list.map((s) => s.hash), list.map((s) => s.conv), list.map((s) => s.at)],
      );
    }
    if (recent.length) {
      await exec(`UPDATE messages SET meta = COALESCE(meta, '{}'::jsonb) || $2::jsonb WHERE id = ANY($1::bigint[])`, [recent.map((h) => h.row.id), JSON.stringify({ auto: AUTO_FLAG })]);
    }

    // Trạng thái: chỉ hội thoại có tin vừa gắn cờ; hội thoại đã có câu trả lời thật sau tin khách thì reconcileLateAuto bỏ qua
    const days = new Map<string, DayStat>();
    const stat = (day: string): DayStat => {
      if (!days.has(day)) days.set(day, { day, flagged: 0, byPattern: 0, byOpening: 0, conversationsReverted: 0 });
      return days.get(day)!;
    };
    const firstDayOfConv = new Map<number, string>();
    for (const h of recent) {
      const s = stat(dayOf(h.row.at));
      s.flagged++;
      if (h.rule === 'pattern') s.byPattern++;
      else s.byOpening++;
      const c = Number(h.row.conversation_id);
      if (!firstDayOfConv.has(c)) firstDayOfConv.set(c, dayOf(h.row.at));
    }
    let conversationsReverted = 0;
    for (const [conv, day] of firstDayOfConv) {
      await recomputeMarks(conv, exec);
      if (await reconcileLateAuto(conv, { alerted: true }, exec)) {
        stat(day).conversationsReverted++;
        conversationsReverted++;
      }
    }
    const after = await count();
    await client.query(opts.apply ? 'COMMIT' : 'ROLLBACK');
    return {
      applied: opts.apply, since: since.toISOString(), seededMessages: flaggedRows.length, seededPatterns: seen.size,
      days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)), olderMatchedNotTouched, before, after, conversationsReverted,
    };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
